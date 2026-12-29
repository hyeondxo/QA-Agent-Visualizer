import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { KeyringSecretStore, MemorySecretStore } from '../../src/core/secrets.js';
import { tempDir } from '../temp.js';

/** 진짜 열쇠 보관함을 건드리지 않도록 메모리로 대신한다 */
function setup() {
  const vault = new Map<string, string>();
  const namesFile = join(tempDir(), 'home', 'secret-names.json');
  const open = (name: string) => ({
    getPassword: () => vault.get(name) ?? null,
    setPassword: (v: string) => void vault.set(name, v),
    deletePassword: () => vault.delete(name),
  });
  return { store: new KeyringSecretStore({ namesFile, open }), namesFile };
}

it('값은 보관함에만 있고 파일에는 이름만 있다', () => {
  const { store, namesFile } = setup();
  store.set('qa-password', 'S3cret!x', ['*.example.com']);
  expect(readFileSync(namesFile, 'utf8')).not.toContain('S3cret!x');
  expect(store.get('qa-password')).toBe('S3cret!x');
  expect(JSON.parse(readFileSync(namesFile, 'utf8'))).toMatchObject([{ name: 'qa-password', hosts: ['*.example.com'] }]);
  expect(statSync(namesFile).mode & 0o777).toBe(0o600);
});

it('지우면 값과 이름이 모두 없어진다', () => {
  const { store } = setup();
  store.set('qa-password', 'S3cret!x');
  store.remove('qa-password');
  expect(store.get('qa-password')).toBeUndefined();
  expect(store.list()).toEqual([]);
});

it('등록하지 않은 이름은 undefined 다', () => {
  expect(setup().store.get('none')).toBeUndefined();
});

it('기록에 섞이면 헷갈리는 이름을 거절한다', () => {
  expect(() => setup().store.set('a b\n', 'S3cret!x')).toThrow();
});

it('보관함에 쓰지 못하면 이름도 남기지 않는다', () => {
  const namesFile = join(tempDir(), 'secret-names.json');
  const open = () => ({
    getPassword: () => null,
    setPassword: () => { throw new Error('잠김'); },
    deletePassword: () => false,
  });
  const store = new KeyringSecretStore({ namesFile, open });
  expect(() => store.set('qa-password', 'S3cret!x')).toThrow('잠김');
  expect(store.list()).toEqual([]);
});

it.each([' S3cret!x', 'S3cret!x ', 'S3cret!x\n', '\tS3cret!x', 'S3cret!x\u00a0'])('앞뒤에 공백이 붙은 값 %j 를 거절한다', (value) => {
  const { store } = setup();
  expect(() => store.set('qa-password', value)).toThrow(/공백/);
  expect(store.list()).toEqual([]);
});

it.each(['\u200b', '\u200c', '\u200d', '\u2060', '\ufeff'])('앞이나 뒤에 폭 없는 글자 %j 가 붙은 값을 거절한다', (mark) => {
  const { store } = setup();
  for (const value of [`${mark}S3cret!x`, `S3cret!x${mark}`]) expect(() => store.set('qa-password', value)).toThrow(/폭 없는/);
  store.set('qa-password', `S3c${mark}ret!x`);
  expect(store.list()).toMatchObject([{ name: 'qa-password' }]);
});

it('256자를 넘는 값을 거절한다', () => {
  const { store } = setup();
  expect(() => store.set('long', 'a'.repeat(257))).toThrow(/256/);
  store.set('long', 'abcd'.repeat(64));
  expect(store.list()).toMatchObject([{ name: 'long' }]);
});

it.each([['한 글자', '1'.repeat(33)], ['두 글자', 'ab'.repeat(20)]])('%s만 길게 되풀이한 값은 받지 않는다', (_name, value) => {
  expect(() => new MemorySecretStore().set('pw', value)).toThrow(/되풀이/);
});

it('짧으면 같은 글자뿐이어도 받는다', () => {
  expect(() => new MemorySecretStore().set('pw', '1'.repeat(32))).not.toThrow();
});

it('넣을 사이트의 모양이 틀리면 받지 않는다', () => {
  const { store } = setup();
  for (const host of ['http://a.example', 'a.example:80', '*']) expect(() => store.set('pw', 'S3cret!x', [host])).toThrow(/사이트/);
  expect(store.list()).toEqual([]);
});

it('값을 바꾸면 표시(stamp)도 바뀌고, 저장하는 도중에는 믿을 수 없는 것으로 보인다', () => {
  const namesFile = join(tempDir(), 'secret-names.json');
  const during: string[] = [];
  const store: KeyringSecretStore = new KeyringSecretStore({
    namesFile,
    open: () => ({ getPassword: () => null, setPassword: () => void during.push(store.list()[0]!.stamp), deletePassword: () => true }),
  });
  store.set('pw', 'S3cret!x');
  const first = store.list()[0]!.stamp;
  store.set('pw', 'S3cret!y');
  expect(during).toEqual(['', '']);
  expect(first).not.toBe('');
  expect(store.list()).toHaveLength(1);
  expect(store.list()[0]!.stamp).not.toBe(first);
});

/** 확인 창이 뜰 수 있어 켰을 때만 돈다. 항목 하나를 쓰고 지운다 */
it.runIf(process.env.QAV_TEST_KEYRING === '1')('진짜 열쇠 보관함에 쓰고 읽고 지운다', () => {
  const store = new KeyringSecretStore({ namesFile: join(tempDir(), 'names.json') });
  const name = `qav-test-${process.pid}`;
  try {
    store.set(name, 'made-up-value');
    expect(store.get(name)).toBe('made-up-value');
  } finally {
    store.remove(name);
  }
  expect(store.get(name)).toBeUndefined();
});
