import { afterEach, beforeEach, expect, it } from 'vitest';
import { startDemo } from '../../demo/server.js';

let demo: Awaited<ReturnType<typeof startDemo>>;
beforeEach(async () => { demo = await startDemo(); });
afterEach(() => demo.close());

it('설정 화면을 내보내고, 결제 틀은 다른 포트와 다른 호스트 이름에서 온다', async () => {
  const res = await fetch(`${demo.appUrl}/settings.html`);
  expect(res.status).toBe(200);
  const body = await res.text();
  expect(body).toContain('예상 결제');
  expect(body).toContain(`${demo.payUrl}/pay-frame.html`);
  expect(new URL(demo.payUrl).port).not.toBe(new URL(demo.appUrl).port);
  expect(new URL(demo.payUrl).hostname).not.toBe(new URL(demo.appUrl).hostname);
  expect((await fetch(`${demo.payUrl}/pay-frame.html`)).status).toBe(200);
});

it('없는 파일과 폴더 밖은 내보내지 않는다', async () => {
  for (const path of ['/none.html', '/..%2fserver.ts', '/%2e%2e/server.ts', '/%zz']) {
    expect((await fetch(demo.appUrl + path)).status).toBe(404);
  }
});

it('리다이렉트를 흉내 낸다', async () => {
  const res = await fetch(`${demo.appUrl}/redirect?to=/docs.html`, { redirect: 'manual' });
  expect([res.status, res.headers.get('location')]).toEqual([302, '/docs.html']);
});

it('닫으면 연결이 거절된다', async () => {
  const other = await startDemo();
  await other.close();
  await expect(fetch(other.appUrl)).rejects.toThrow();
  await expect(fetch(other.payUrl)).rejects.toThrow();
});
