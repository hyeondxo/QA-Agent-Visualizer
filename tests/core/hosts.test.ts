import { expect, it } from 'vitest';
import { hostAllowed, hostPatternProblem } from '../../src/core/hosts.js';

it.each([
  ['https://app.example.com/a', ['app.example.com'], true],
  ['https://APP.example.com/a', ['app.EXAMPLE.com'], true],
  ['https://evil.com/?u=app.example.com', ['app.example.com'], false],
  ['https://app.example.com.evil.com/', ['app.example.com'], false],
  ['https://app.example.com@evil.com/', ['app.example.com'], false],
  ['https://pay.example.com/', ['*.example.com'], true],
  ['https://example.com/', ['*.example.com'], false],
  ['https://evilexample.com/', ['*.example.com'], false],
  ['http://127.0.0.1:4010/x', ['127.0.0.1'], true],
  ['about:blank', [], true],
  ['javascript:alert(1)', ['app.example.com'], false],
  ['file:///etc/hosts', ['app.example.com'], false],
  ['주소가 아닌 글', ['app.example.com'], false],
])('%s (목록 %j) → %s', (url, patterns, want) => {
  expect(hostAllowed(url, patterns)).toBe(want);
});

it('도구 자신의 포트는 목록에 호스트가 있어도, 어떤 이름으로 불러도 막힌다', () => {
  const hosts = ['127.0.0.1', 'localhost', 'app.example.com'];
  expect(hostAllowed('http://127.0.0.1:4555/panel.html', hosts, [4555])).toBe(false);
  expect(hostAllowed('http://localhost:4555/', hosts, [4555])).toBe(false);
  expect(hostAllowed('http://app.example.com:4555/', hosts, [4555])).toBe(false);
  expect(hostAllowed('http://127.0.0.1:4010/', hosts, [4555])).toBe(true);
  expect(hostAllowed('http://app.example.com/', hosts, [80])).toBe(false);
});

it.each(['app.example.com', 'APP.example.com', '*.example.com', 'localhost', '127.0.0.1', '[::1]', 'xn--9n2bp8q.example'])(
  '목록에 적을 수 있다: %s',
  (p) => expect(hostPatternProblem(p)).toBeUndefined(),
);

it.each([
  ['127.0.0.1:4010', '포트'],
  ['https://app.example.com', '호스트 이름만'],
  ['app.example.com/a', '호스트 이름만'],
  ['한글.example', 'xn--'],
  ['::1', '괄호'],
  ['*.com', '두 마디'],
  ['*', '두 마디'],
  ['a.*.com', '맨 앞'],
  ['*.0.0.1', '숫자'],
  ['127.1', '127.0.0.1'],
  ['', '비어'],
  ['a b', '호스트 이름만'],
])('목록에 적을 수 없다: %j (%s)', (p, reason) => {
  expect(hostPatternProblem(p)).toContain(reason);
});
