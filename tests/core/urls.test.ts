import { expect, it } from 'vitest';
import { cleanUrl, cleanUrlsIn } from '../../src/core/urls.js';
import { cpuTimer } from './cpu.js';

it.each([
  ['https://a.example/p?x=1#access_token=abc', 'https://a.example/p?x=1'],
  ['https://user:pass@a.example/p', 'https://a.example/p'],
  ['https://a.example/cb?code=abc&x=1&ID_TOKEN=def', 'https://a.example/cb?code=‹가림›&x=1&ID_TOKEN=‹가림›'],
  ['https://a.example/?%63ode=abc', 'https://a.example/?%63ode=‹가림›'],
  ['https://a.example/?q=%ED%95%9C&sig=1=2', 'https://a.example/?q=%ED%95%9C&sig=‹가림›'],
  ['http://127.0.0.1:4010/a', 'http://127.0.0.1:4010/a'],
  ['about:blank', 'about:blank'],
  ['data:text/html,secret', 'data:…'],
])('%s → %s', (url, want) => {
  expect(cleanUrl(url)).toBe(want);
});

it.each(['code', 'token', 'access_token', 'id_token', 'key', 'secret', 'password', 'session', 'sig', 'signature',
  'auth_token', 'api_key', 'jwt', 'SAMLResponse', 'ticket', 'otp', 'X-Amz-Signature', 'session_id', 'passwd', 'token[]', '%2574oken', 'pwd', 'pin', 'credentials'])(
  '쿼리의 %s 값을 가린다',
  (name) => expect(cleanUrl(`https://a.example/?${name}=abc`)).toBe(`https://a.example/?${name}=‹가림›`),
);

it('글 안의 주소도 정리한다', () => {
  expect(cleanUrlsIn('이동 실패: "https://a.example/?token=abc#t" 에서')).toBe('이동 실패: "https://a.example/?token=‹가림›" 에서');
});

it.each([
  ['wss://u:p@a.example/s?token=abc#x', 'wss://a.example/s?token=‹가림›'],
  ['ws://a.example/s?x=1', 'ws://a.example/s?x=1'],
  ['https://a.example:99999/?token=abc', 'https://a.example:99999/?token=‹가림›'],
  ['a.example/cb?token=abc#x', 'a.example/cb?token=‹가림›'],
  ['https:\\\\u:p@a.example\\cb?token=abc', 'https://a.example\\cb?token=‹가림›'],
  ['https://a.example/cb?a=1;token=abc', 'https://a.example/cb?a=1;token=‹가림›'],
  ['https://a.example/cb;jsessionid=abc/x', 'https://a.example/cb;jsessionid=‹가림›/x'],
  ['https://a.example/?next=https%3A%2F%2Fb.example%2F%3Ftoken%3Dabc', 'https://a.example/?next=‹가림›'],
  ['https://a.example/?next=https://b.example/?token=abc', 'https://a.example/?next=‹가림›'],
])('%s → %s', (url, want) => {
  expect(cleanUrl(url)).toBe(want);
});

it('이미 정리한 주소와 가린 이름은 그대로 둔다', () => {
  for (const url of ['https://a.example/‹pw›/p?x=‹pw›&token=‹가림›', 'https://a.example/p']) expect(cleanUrl(url)).toBe(url);
});

it('글 안의 따옴표가 든 주소와 ws 주소도 끝까지 정리한다', () => {
  expect(cleanUrlsIn("https://a.example/?q='x'&token=abc 끝")).toBe("https://a.example/?q='x'&token=‹가림› 끝");
  expect(cleanUrlsIn('WSS://a.example/?token=abc 끝')).toBe('WSS://a.example/?token=‹가림› 끝');
});

it.each([
  ['_www.evil.test/?token=TOK', '_www.evil.test/?token=‹가림›'],
  ['a_www.evil.test/?token=TOK', 'a_www.evil.test/?token=‹가림›'],
  ['1www.evil.test/?token=TOK 끝', '1www.evil.test/?token=‹가림› 끝'],
  ['ftp://u:p@e.test/?token=TOK', 'ftp:…'],
  ['가(FTPS://e.test/?token=TOK', '가(ftps:…'],
  ['myapp://callback?code=TOK', 'myapp:…'],
  ['https:/e.test/?token=TOK', 'https://e.test/?token=‹가림›'],
  ['https://e.test/?a="&token=TOK', 'https://e.test/?a="&token=‹가림›'],
  ['https://e.test/?a=<b>&token=TOK&x=1', 'https://e.test/?a=<b>&token=‹가림›&x=1'],
  ['https://e.test/?token="TOK"', 'https://e.test/?token=‹가림›"'],
  ['https://e.test/"?token=TOK', 'https://e.test/"?token=‹가림›'],
  ['["https://a.test/1","https://u:TOK@b.test/2"]', '["https://a.test/1","https://b.test/2"]'],
  ['<a href="https://a.test">me@b.test</a>', '<a href="https://‹가림›@b.test</a>'],
  ['https://u"x:TOK@b.test/', 'https://‹가림›@b.test/'],
  ['www。e.test/?token=TOK', 'www。e.test/?token=‹가림›'],
  ['www．e.test/?token=TOK', 'www．e.test/?token=‹가림›'],
  ['https：//u:p@e.test/?token=TOK', 'https://e.test/?token=‹가림›'],
  ['https:／／e.test/?token=TOK', 'https://e.test/?token=‹가림›'],
  ['가 //u:p@e.test/?token=TOK 끝', '가 //e.test/?token=‹가림› 끝'],
  ['mailto:a@b.test?token=TOK', 'mailto:…'],
  ['xmpp:a@b.test?password=TOK', 'xmpp:…'],
  ['mailto:a@b.test 로', 'mailto:a@b.test 로'],
  ['a // b.c 와 a//b, //주석', 'a // b.c 와 a//b, //주석'],
  ['//cdn.example.com,https://user:pw@host/x', '//cdn.example.com,https://host/x'],
  ['https://a.b/?token="//b.c/SECRET', 'https://a.b/?token=‹가림›'],
  ['https://a.b/?token="mailto:x@b.c?SECRET', 'https://a.b/?token=‹가림›'],
  ['https://a.b/?token="https：//b.c/SECRET', 'https://a.b/?token=‹가림›'],
  ['https:／／a.b,https://user:pw@host/x', 'https://a.b,https://host/x'],
  ['["//a.b/1#x","//u:p@c.d/2"]', '["//a.b/1","//c.d/2"]'],
  ['서버1://user:pw@host.com/x', '서버1://host.com/x'],
  ['링크 2://host.com/?token=SECRET', '링크 2://host.com/?token=‹가림›'],
  ['10://u:pw@h.com', '10://h.com'],
  ['3:////u:pw@h.com', '3:////h.com'],
  ['https://e.test/?to\u200bken=TOK', 'https://e.test/?to\u200bken=‹가림›'],
  ['https://e.test/?to%E2%80%8Bken=TOK', 'https://e.test/?to%E2%80%8Bken=‹가림›'],
])('글 안의 %s → %s', (text, want) => expect(cleanUrlsIn(text)).toBe(want));

it('긴 글도 빨리 정리한다', () => {
  const spent = cpuTimer();
  for (const unit of ['https://a.example/?x=', 'https://', ';a', '&key', '%25', '@']) {
    cleanUrlsIn(`https://a.example/?q=${unit.repeat(20_000)}`);
    cleanUrlsIn(unit.repeat(20_000));
  }
  expect(spent()).toBeLessThan(1000);
});

it.each(['shipping', 'mapping', 'spinner', 'Shipping', 'laptop', 'hotpink'])('쿼리의 %s 값은 가리지 않는다', (name) => {
  expect(cleanUrl(`https://a.example/?${name}=abc`)).toBe(`https://a.example/?${name}=abc`);
});

it.each(['pin', 'PIN', 'user_pin', 'pin-code', 'userPin', 'pinNumber', 'PINNumber', 'otp', 'smsOtp', 'OTPValue', 'otp2', 'pin[]', 'user%5Fpin', 'user%50in', 'pins'])(
  '쿼리의 %s 값은 가린다',
  (name) => expect(cleanUrl(`https://a.example/?${name}=abc`)).toBe(`https://a.example/?${name}=‹가림›`),
);
