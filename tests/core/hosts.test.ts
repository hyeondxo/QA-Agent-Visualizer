import { expect, it } from 'vitest';
import { hostAllowed, hostPatternProblem, pointsHere, secretAllowed } from '../../src/core/hosts.js';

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

it.each([
  ['https://app.example.com/login', true],
  ['http://app.example.com/login', false],
  ['http://localhost:3000/', true],
  ['http://web.localhost/', true],
  ['http://127.0.0.1:8080/', true],
  ['http://[::1]:8080/', true],
  ['http://127.0.0.1.example.com/', false],
  ['about:blank', false],
  ['about:srcdoc', false],
  ['blob:https://app.example.com/x', false],
  ['data:text/html,x', false],
  ['', false],
  ['https://other.example.org/', false],
])('비밀값은 등록한 사이트의 https나 이 컴퓨터의 http에만 넣는다(%s → %s)', (url, want) => {
  const hosts = ['app.example.com', 'localhost', '*.localhost', '127.0.0.1', '::1', '[::1]', '127.0.0.1.example.com'];
  expect(secretAllowed(url, hosts, [])).toBe(want);
});

it.each(['0.0.0.0', '[::]', '[::ffff:7f00:1]', '[::ffff:0:0]', '[::7f00:1]'])('대상 주소를 견줄 때 이 컴퓨터로 보는 %s에도, 비밀값은 http로 넣지 않는다', (host) => {
  expect(pointsHere(host)).toBe(true);
  expect(secretAllowed(`http://${host}:8080/`, [host], [])).toBe(false);
});
