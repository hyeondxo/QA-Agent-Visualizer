import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { KeyringSecretStore } from '../../src/core/secrets.js';

/** 진짜 열쇠 보관함을 건드리지 않도록 메모리로 대신한다 */
function setup() {
  const vault = new Map<string, string>();
  const namesFile = join(mkdtempSync(join(tmpdir(), 'qav-secrets-')), 'home', 'secret-names.json');
  const open = (name: string) => ({
    getPassword: () => vault.get(name) ?? null,
    setPassword: (v: string) => void vault.set(name, v),
    deletePassword: () => vault.delete(name),
  });
  return { store: new KeyringSecretStore({ namesFile, open }), namesFile };
}

it('값은 보관함에만 있고 파일에는 이름만 있다', () => {
  const { store, namesFile } = setup();
  store.set('qa-password', 'S3cret!x');
  expect(store.get('qa-password')).toBe('S3cret!x');
  expect(JSON.parse(readFileSync(namesFile, 'utf8'))).toEqual(['qa-password']);
  expect(statSync(namesFile).mode & 0o777).toBe(0o600);
});

it('지우면 값과 이름이 모두 없어진다', () => {
  const { store } = setup();
  store.set('qa-password', 'S3cret!x');
  store.remove('qa-password');
  expect(store.get('qa-password')).toBeUndefined();
  expect(store.names()).toEqual([]);
});

it('등록하지 않은 이름은 undefined 다', () => {
  expect(setup().store.get('none')).toBeUndefined();
});

it('기록에 섞이면 헷갈리는 이름을 거절한다', () => {
  expect(() => setup().store.set('a b\n', 'S3cret!x')).toThrow();
});

it('보관함에 쓰지 못하면 이름도 남기지 않는다', () => {
  const namesFile = join(mkdtempSync(join(tmpdir(), 'qav-secrets-')), 'secret-names.json');
  const open = () => ({
    getPassword: () => null,
    setPassword: () => { throw new Error('잠김'); },
    deletePassword: () => false,
  });
  const store = new KeyringSecretStore({ namesFile, open });
  expect(() => store.set('qa-password', 'S3cret!x')).toThrow('잠김');
  expect(store.names()).toEqual([]);
});

it.each([' S3cret!x', 'S3cret!x ', 'S3cret!x\n', '\tS3cret!x', 'S3cret!x\u00a0'])('앞뒤에 공백이 붙은 값 %j 를 거절한다', (value) => {
  const { store } = setup();
  expect(() => store.set('qa-password', value)).toThrow(/공백/);
  expect(store.names()).toEqual([]);
});

it.each(['\u200b', '\u200c', '\u200d', '\u2060', '\ufeff'])('앞이나 뒤에 폭 없는 글자 %j 가 붙은 값을 거절한다', (mark) => {
  const { store } = setup();
  for (const value of [`${mark}S3cret!x`, `S3cret!x${mark}`]) expect(() => store.set('qa-password', value)).toThrow(/폭 없는/);
  store.set('qa-password', `S3c${mark}ret!x`);
  expect(store.names()).toEqual(['qa-password']);
});

it('256자를 넘는 값을 거절한다', () => {
  const { store } = setup();
  expect(() => store.set('long', 'a'.repeat(257))).toThrow(/256/);
  store.set('long', 'a'.repeat(256));
  expect(store.names()).toEqual(['long']);
});
