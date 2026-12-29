import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startOutside, useEngine } from './helpers.js';
import type { Outside } from './helpers.js';

let outside: Outside;
let own: Outside; // 도구 자신의 서버 자리
beforeAll(async () => {
  outside = await startOutside();
  own = await startOutside();
});
beforeEach(() => void (outside.hits.length = own.hits.length = 0));
afterAll(() => (outside.close(), own.close()));

const { s, perform, open, find } = useEngine(() => [own.port]);
const active = () => (s.engine as unknown as { active(): import('playwright').Page }).active();
const edit = (html: string): Promise<void> => active().evaluate((h) => void (document.body.innerHTML = h), html);
const redirect = (to: string): string => `/redirect?to=${encodeURIComponent(to)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('목록 밖으로 나가지 않는다', () => {
  beforeEach(async () => {
    while ((await s.engine.snapshot()).tabs.length > 1) await active().close();
    await open('docs.html');
  });

  it.each([
    ['바로', () => `${outside.url}/a`],
    ['리다이렉트로', () => s.demo.appUrl + redirect(`${outside.url}/a`)],
    ['두 번 이어진 리다이렉트로', () => s.demo.appUrl + redirect(redirect(`${outside.url}/a`))],
  ])('%s 가는 goto는 실패가 아니라 막힘이다', async (_how, url) => {
    await perform({ kind: 'goto', url: url() });
    expect(s.blocked).toEqual([`${outside.url}/a`]);
    expect(s.engine.currentUrl()).toBe(`${s.demo.appUrl}/docs.html`);
    expect(outside.hits).toEqual([]);
  });

  it.each(['링크', '리다이렉트 링크', '스크립트', '폼'])('%s를 눌러 나가는 것도 막고, 답하기 전에 알린다', async (how) => {
    const to = `${outside.url}/b`;
    await edit({
      '링크': `<a href="${to}">가기</a>`,
      '리다이렉트 링크': `<a href="${redirect(to)}">가기</a>`,
      '스크립트': `<a href="#" onclick="location.href='${to}'">가기</a>`,
      '폼': `<form method="post" action="${to}"><a href="#" onclick="this.closest('form').submit()">가기</a></form>`,
    }[how]!);
    await perform({ kind: 'click', ref: (await find('link', '가기')).ref });
    expect(s.blocked).toEqual([to]);
    expect(outside.hits).toEqual([]);
    expect(s.engine.currentUrl()).toMatch(/docs\.html/);
  });

  it.each([
    ['바로', (to: string) => to, ''],
    ['리다이렉트로', redirect, ''],
    ['리다이렉트로(noopener)', redirect, 'rel="noopener"'],
  ])('목록 밖 주소를 여는 새 탭도 %s 막고 탭을 남기지 않는다', async (_how, wrap, rel) => {
    await edit(`<a target="_blank" ${rel} href="${wrap(`${outside.url}/c`)}">새 탭</a>`);
    await perform({ kind: 'click', ref: (await find('link', '새 탭')).ref });
    await sleep(200);
    expect(s.blocked).toEqual([`${outside.url}/c`]);
    expect(outside.hits).toEqual([]);
    expect((await s.engine.snapshot()).tabs).toHaveLength(1);
    expect(s.engine.currentUrl()).toMatch(/docs\.html/);
  });

  it('스크립트가 연 빈 새 탭을 나중에 밖으로 보내는 것도 막는다', async () => {
    await edit(`<a href="#" onclick="const w = window.open('about:blank'); w.location = '${redirect(`${outside.url}/d`)}'">가기</a>`);
    await perform({ kind: 'click', ref: (await find('link', '가기')).ref });
    await sleep(300);
    expect(outside.hits).toEqual([]);
    expect(s.blocked).toEqual([`${outside.url}/d`]);
  });

  it('목록 안의 새 탭은 리다이렉트를 거쳐도 열린다', async () => {
    await edit(`<a target="_blank" href="${redirect('/settings.html')}">새 탭</a>`);
    await perform({ kind: 'click', ref: (await find('link', '새 탭')).ref });
    expect(s.engine.currentUrl()).toBe(`${s.demo.appUrl}/settings.html`);
    expect((await s.engine.snapshot()).tabs).toHaveLength(2);
    expect(s.blocked).toEqual([]);
  });

  it('끼워진 틀은 목록 밖에서 와도 막지 않는다', async () => {
    await edit(`<iframe src="${outside.url}/frame"></iframe>`);
    await expect.poll(() => s.engine.visibleText()).toContain('바깥 화면');
    expect(s.blocked).toEqual([]);
  });
});

describe('도구 자신의 포트는 목록에 있는 호스트여도 언제나 막는다', () => {
  beforeEach(() => open('docs.html'));
  const to = (host = '127.0.0.1') => `http://${host}:${own.port}/panel.html`;

  it('이동과 리다이렉트', async () => {
    await perform({ kind: 'goto', url: to() });
    await perform({ kind: 'goto', url: s.demo.appUrl + redirect(to()) });
    expect(s.blocked).toEqual([to(), to()]);
    expect(own.hits).toEqual([]);
  });

  it.each(['틀', '리다이렉트하는 틀', '다른 이름의 틀', '그림', '새 탭', 'fetch', '리다이렉트하는 fetch'])('%s', async (how) => {
    await edit(`<a href="#" id="go">가기</a>`);
    await active().evaluate(({ how, url, local, via }) => {
      document.getElementById('go')!.onclick = () => {
        const add = (tag: string, src: string): void => void (document.body.appendChild(document.createElement(tag)) as HTMLIFrameElement).setAttribute('src', src);
        if (how === '틀') add('iframe', url);
        if (how === '리다이렉트하는 틀') add('iframe', via);
        if (how === '다른 이름의 틀') add('iframe', local);
        if (how === '그림') add('img', url);
        if (how === '새 탭') open(url);
        if (how === 'fetch') void fetch(url, { mode: 'no-cors' }).catch(() => {});
        if (how === '리다이렉트하는 fetch') void fetch(via, { mode: 'no-cors' }).catch(() => {});
        return false;
      };
    }, { how, url: to(), local: to('localhost'), via: redirect(to()) });
    await perform({ kind: 'click', ref: (await find('link', '가기')).ref });
    await sleep(200);
    expect(own.hits).toEqual([]);
    expect(s.blocked.length).toBeGreaterThan(0);
  });
});
