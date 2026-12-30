import { describe, expect, it } from 'vitest';
import { EscapedText } from '../../src/core/escapes.js';
import { Redactor, SecretUnavailableError } from '../../src/core/redact.js';
import { MemorySecretStore } from '../../src/core/secrets.js';
import { cpuTimer } from './cpu.js';

function redactorWith(secrets: Record<string, string>): Redactor {
  const store = new MemorySecretStore();
  for (const [name, value] of Object.entries(secrets)) store.set(name, value);
  return new Redactor(store);
}

it('등록된 값을 이름으로 바꾼다', () => {
  expect(redactorWith({ 'qa-password': 'S3cret!x' }).text('pw=S3cret!x')).toBe('pw=‹qa-password›');
});

it('URL 인코딩된 값도 바꾼다', () => {
  const r = redactorWith({ 'qa-password': 'S3cret!x y' });
  expect(r.text('?p=S3cret%21x%20y')).toBe('?p=‹qa-password›');
  expect(r.text('?p=S3cret!x%20y')).toBe('?p=‹qa-password›');
  expect(r.text('?p=S3cret%21x+y')).toBe('?p=‹qa-password›');
});

it('객체 안쪽의 글자도 바꾼다', () => {
  const r = redactorWith({ 'qa-password': 'S3cret!x' });
  expect(r.deep({ a: [{ b: '앞S3cret!x뒤' }], n: 1, z: null })).toEqual({ a: [{ b: '앞‹qa-password›뒤' }], n: 1, z: null });
});

it('한 값이 다른 값을 품고 있어도 긴 값이 통째로 가려진다', () => {
  expect(redactorWith({ short: 'abcdef', long: 'abcdefgh' }).text('x abcdefgh y')).toBe('x ‹long› y');
});

it('뒤에 등록한 값도 가린다', () => {
  const store = new MemorySecretStore();
  const r = new Redactor(store);
  store.set('late', 'later-value');
  expect(r.text('later-value')).toBe('‹late›');
});

it('6글자보다 짧은 값은 등록을 거절한다', () => {
  const store = new MemorySecretStore();
  expect(() => store.set('pin', '12345')).toThrow();
  store.set('pin', '123456');
  expect(store.list().map((s) => s.name)).toEqual(['pin']);
});

it('이름에 값이 들어 있으면 거절한다', () => {
  expect(() => new MemorySecretStore().set('my-hunter22', 'hunter22')).toThrow();
});

it('바꾸거나 지운 옛 값도 계속 가린다', () => {
  const store = new MemorySecretStore();
  const r = new Redactor(store);
  store.set('pw', 'first-value');
  r.text('');
  store.set('pw', 'second-value');
  expect(r.text('first-value second-value')).toBe('‹pw› ‹pw›');
  store.remove('pw');
  expect(r.text('first-value second-value')).toBe('‹pw› ‹pw›');
});

describe('값을 읽지 못할 때', () => {
  const broken = (get: () => string | undefined): Redactor =>
    new Redactor({ get, set() {}, remove() {}, list: () => [{ name: 'pw', hosts: [], stamp: '1' }] });

  it('가리지 못한 글을 돌려주지 않고 거절한다', () => {
    expect(() => broken(() => undefined).text('아무 글')).toThrow(SecretUnavailableError);
    expect(() => broken(() => { throw new Error('잠김'); }).deep({ a: ['아무 글'] })).toThrow(SecretUnavailableError);
  });

  it('가릴 글이 없으면 보관함을 읽지 않는다', () => {
    expect(broken(() => undefined).deep({ type: 'stopped', n: 1 }, new Set(['type']))).toEqual({ type: 'stopped', n: 1 });
  });
});

describe('다른 모양으로 나타난 값', () => {
  const value = `a"b\\c&d<e'f g/h`;
  const r = redactorWith({ pw: value, card: '4111111111111111' });
  const html = value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  it.each([
    ['그대로', value],
    ['두 번 URL 인코딩', encodeURIComponent(encodeURIComponent(value))],
    ['소문자 URL 인코딩', encodeURIComponent(value).toLowerCase()],
    ['JSON', JSON.stringify(value).slice(1, -1)],
    ['JSON 안의 JSON', JSON.stringify(JSON.stringify(value)).slice(3, -3)],
    ['유니코드 이스케이프', [...value].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`).join('')],
    ['HTML', html],
    ['HTML 숫자', [...value].map((c) => `&#x${c.charCodeAt(0).toString(16)};`).join('')],
  ])('%s', (_name, shape) => {
    expect(r.text(`앞[${shape}]뒤`)).toBe('앞[‹pw›]뒤');
  });

  it.each(['4111 1111 1111 1111', '4111-1111-1111-1111', '4111\n1111\n1111\n1111', '4111%201111%201111%201111', '4111111111111111'])(
    '카드 번호 %j',
    (shape) => expect(r.text(`앞 ${shape} 뒤`)).toBe('앞 ‹card› 뒤'),
  );

  it('나눠 적어 등록한 번호도 붙여 쓴 모양까지 가린다', () => {
    expect(redactorWith({ card: '4111-1111 1111-1111' }).text('4111111111111111')).toBe('‹card›');
  });
});

it('겹친 두 비밀값은 구간을 합쳐 남는 글자가 없다', () => {
  expect(redactorWith({ a: 'abcdef', b: 'defghi' }).text('xabcdefghiy')).toBe('x‹a›‹b›y');
});

it('스스로 겹쳐 나타나도 꼬리가 남지 않는다', () => {
  expect(redactorWith({ a: 'abcabca' }).text('xabcabcabcay')).toBe('x‹a›y');
});

describe('걸리는 시간', () => {
  const run = '\\'.repeat(4);
  // 길이는 개발용 노트북에서 30~100ms(&#0 사슬은 1ms 아래)가 걸리게 정했다. 느린 실행기에서는 다섯 배까지 걸렸다.
  // 제곱으로 느려지면 10만 자에 50억 걸음이 넘어 어느 컴퓨터에서도 1초를 넘는다
  it.each<[string, Record<string, string>, string, number]>([
    ['역슬래시 20만 자', { pw: 'S3cret!x' }, '\\', 200_000],
    ['역슬래시 네 개가 이어진 비밀값과 역슬래시 20만 자', { pw: `${run}ab` }, '\\', 200_000],
    ['역슬래시로만 된 비밀값과 역슬래시 10만 자', { pw: `${run}${run}` }, '\\', 100_000],
    ['%25 사슬', { pw: '%%%%%%a' }, '%25', 100_000],
    ['&amp; 사슬', { pw: '&&&&&&a' }, '&amp;', 100_000],
    ['&#0 사슬', { pw: 'S3cret!x' }, '0', 200_000],
    ['나눠 쓴 숫자', { card: '11111111111111112' }, '1    ', 40_000],
  ])('%s', (_name, secrets, unit, times) => {
    const r = redactorWith(secrets);
    /** 세 번 가운데 가장 빠른 것. 처음 한 번에는 엔진이 코드를 준비하는 시간이 섞인다 */
    const cost = (n: number): number => {
      const text = (unit === '0' ? '&#' : '') + unit.repeat(n);
      let best = Infinity;
      for (let i = 0; i < 3 && !(best > 1000 && i > 0); i++) {
        const spent = cpuTimer();
        r.text(text);
        best = Math.min(best, spent());
      }
      return best;
    };
    // 짧은 것부터 늘려, 느린 코드면 오래 멈추지 않고 실패하게 한다
    let before = Infinity;
    for (const n of [times / 16, times / 4, times]) {
      const now = cost(n);
      expect(now).toBeLessThan(1000);
      // 네 배로 늘리면 네 배쯤 걸려야 한다. 제곱이면 열여섯 배다. 아주 짧은 시간은 잴 때마다 달라 100ms를 더 준다
      expect(now).toBeLessThan(before * 10 + 100);
      before = now;
    }
  });

  it('상한보다 긴 글은 가리지 않은 채 돌려주지 않고 거절한다', () => {
    expect(() => redactorWith({ pw: 'S3cret!x' }).text('가'.repeat(1_000_001))).toThrow(/너무 깁니다/);
  });
});

it('역슬래시가 이어진 비밀값도 겹쳐 이스케이프한 모양까지 가린다', () => {
  const value = '\\\\host\\x9';
  const r = redactorWith({ pw: value });
  expect(r.text(`[${value}]`)).toBe('[‹pw›]');
  expect(r.text(`[${JSON.stringify(JSON.stringify(value)).slice(3, -3)}]`)).toBe('[‹pw›]');
});

it('한글과 그림 글자가 든 비밀값의 이스케이프된 모양도 가린다', () => {
  const value = '비밀번호🔑x';
  const r = redactorWith({ pw: value });
  const units = Array.from({ length: value.length }, (_, i) => `\\u${value.charCodeAt(i).toString(16).padStart(4, '0')}`).join('');
  for (const shape of [value, encodeURIComponent(value), encodeURIComponent(encodeURIComponent(value)), units]) {
    expect(r.text(`[${shape}]`)).toBe('[‹pw›]');
  }
});

it('공백이 +로 바뀐 뒤 한 번 더 인코딩된 값도 가린다', () => {
  const r = redactorWith({ pw: 'correct horse battery', card: '4111111111111111' });
  expect(r.text('/login?next=%2Fgo%3Fp%3Dcorrect%2Bhorse%2Bbattery')).toBe('/login?next=%2Fgo%3Fp%3D‹pw›');
  expect(r.text('c=4111%2B1111%2B1111%2B1111;')).toBe('c=‹card›;');
  expect(r.text('correct%252Bhorse%252Bbattery')).toBe('‹pw›');
});

it.each(['%20', '%20%20', '%2520', '%2B%20'])('숫자 사이의 %s 와 겹치는 숫자가 있어도 앞자리가 남지 않는다', (separator) => {
  for (const value of ['20002220', '20202020', '25202520']) {
    expect(redactorWith({ a: value }).text(`앞 ${[...value].join(separator)} 뒤`)).toBe('앞 ‹a› 뒤');
  }
});

describe('섞어 이스케이프한 값', () => {
  const json = (s: string): string => JSON.stringify(s).slice(1, -1);
  const html = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const url = encodeURIComponent;
  const orders: [string, ((s: string) => string)[]][] = [
    ['JSON → URL', [json, url]],
    ['JSON → HTML', [json, html]],
    ['HTML → URL', [html, url]],
    ['HTML → JSON', [html, json]],
    ['URL → HTML', [url, html]],
    ['JSON → URL → URL', [json, url, url]],
    ['JSON → HTML → URL', [json, html, url]],
    ['JSON → URL → JSON → URL', [json, url, json, url]],
  ];
  it.each(orders)('%s', (_name, steps) => {
    for (const value of ['hunt"er2pw', 'hunt\\er2pw', `a"b\\c&d<e'f g/h`, '비밀"번호&🔑', 'p"q\\n&z']) {
      const shape = steps.reduce((s, step) => step(s), value);
      expect(redactorWith({ pw: value }).text(`[${shape}]`)).toBe('[‹pw›]');
    }
  });

  it('주소의 쿼리에 든 JSON', () => {
    expect(redactorWith({ pw: 'hunt"er2pw' }).text('https://a.example/?d=%7B%22p%22%3A%22hunt%5C%22er2pw%22%7D')).toBe(
      'https://a.example/?d=%7B%22p%22%3A%22‹pw›%22%7D',
    );
  });
});

describe('길게 이어진 역슬래시', () => {
  it('앞자리에 이어 읽어도, 끝자리마다 가장 앞선 시작은 그대로다', () => {
    const source = new EscapedText(`${'\\'.repeat(40)}n ${'\\'.repeat(3)}x`);
    const firsts = (follows: boolean): Record<string, number> => {
      const seen: Record<string, number> = {};
      for (let p = 0; p < source.text.length; p++) source.read(p, (c, end) => void (seen[`${c}${end}`] ??= p), follows && p > 0);
      return seen;
    };
    expect(firsts(true)).toEqual(firsts(false));
  });

  it.each([1, 2, 3, 15, 16, 17, 31, 32, 33, 48, 140])('역슬래시 %i개가 끼어 있어도 가린다', (n) => {
    const run = '\\'.repeat(n);
    for (const k of [1, 2, 3]) {
      const own = '\\'.repeat(k);
      expect(redactorWith({ pw: `abc${own}def` }).text(`[abc${run}def]`)).toBe(n >= k ? '[‹pw›]' : `[abc${run}def]`);
      expect(redactorWith({ pw: `${own}abcdef` }).text(`x${run}abcdef`)).toBe(n >= k ? 'x‹pw›' : `x${run}abcdef`);
    }
  });
});

describe('가리는 데 쓸 수 없는 값', () => {
  const stored = (value: string): Redactor => new Redactor({ get: () => value, set() {}, remove() {}, list: () => [{ name: 'pw', hosts: [], stamp: '1' }] });
  it.each([['너무 긴 값', 'a'.repeat(257)], ['폭 없는 글자가 붙은 값', 'S3cret!x\u200b'], ['공백이 붙은 값', 'S3cret!x ']])(
    '이미 저장된 %s은 읽지 못한 것과 같다',
    (_name, value) => expect(() => stored(value).text('아무 글')).toThrow(SecretUnavailableError),
  );

  it('화면에 다시 보일 때는 공백을 떼어 낸 값이라도 가린다', () => {
    expect(stored('S3cret!x\n').deep('값은 S3cret!x', undefined, { lenient: true })).toBe('값은 ‹pw›');
  });

  it('가장 긴 비밀값도 오래 걸리지 않는다', () => {
    const r = redactorWith({ pw: '123'.repeat(85), pw2: 'abc'.repeat(85) });
    const spent = cpuTimer();
    r.text('123'.repeat(7_000) + 'abc'.repeat(7_000));
    expect(spent()).toBeLessThan(1000);
  });
});

describe('가장 나쁜 입력에서도 2초를 넘지 않는다', () => {
  const M = 1_000_000;
  const cases: [string, string[], string][] = [
    ['세 글자를 되풀이한 비밀값', ['abc'.repeat(85)], 'abc'.repeat(M / 3)],
    ['되풀이한 숫자를 나눠 쓴 글', ['123'.repeat(85)], '1 2 3 '.repeat(M / 6)],
    ['역슬래시가 이어진 비밀값', ['\\\\ab'.repeat(64)], '\\'.repeat(M)],
    ['역슬래시뿐인 짧은 비밀값', ['\\'.repeat(32)], '\\'.repeat(M)],
    ['퍼센트가 이어진 비밀값', ['%2a'.repeat(85)], '%25'.repeat(M / 3)],
    ['퍼센트뿐인 짧은 비밀값', ['%'.repeat(32)], '%25'.repeat(M / 3)],
    ['앰퍼샌드가 이어진 비밀값', ['&'.repeat(32)], '&amp;'.repeat(M / 5)],
    ['비슷한 비밀값 여러 개', Array.from({ length: 20 }, (_, i) => 'xyz'.repeat(80) + i), 'xyz'.repeat(M / 3)],
    ['보통 비밀값 여러 개', Array.from({ length: 20 }, (_, i) => `S3cret!x${i}`), 'S3cret!'.repeat(M / 7)],
  ];
  const within = (work: () => unknown): void => {
    const spent = cpuTimer();
    try {
      work();
    } catch (e) {
      expect(String(e)).toMatch(/너무 (길|복잡)/); // 다 살피지 못했으면 그대로 내보내지 않고 거절한다
    }
    expect(spent()).toBeLessThan(2000);
  };
  it.each(cases)('%s', (_name, values, text) => {
    const r = redactorWith(Object.fromEntries(values.map((v, i) => [`s${i}`, v])));
    within(() => r.text(text.slice(0, M)));
    // 잘게 나뉜 글도 모두 합쳐 한 번으로 센다
    const pieces = Array.from({ length: 100 }, (_, i) => text.slice(i * 10_000, (i + 1) * 10_000));
    within(() => r.deep(pieces));
  }); // 재는 것은 CPU 시간이다

  it('흔한 비밀값은 백만 자에서도 거절하지 않고 가린다', () => {
    const r = redactorWith({ pw: 'S3cret!x', card: '4111111111111111', long: 'k9Zp'.repeat(4) });
    expect(r.text('4111 1111 '.repeat(M / 10 - 10) + 'S3cret!x')).toMatch(/‹pw›$/);
  });
});
