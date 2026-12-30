import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page, Route } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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
const active = () => (s.engine as unknown as { active(): Page }).active();
const edit = (html: string): Promise<void> => active().evaluate((h) => void (document.body.innerHTML = h), html);
const redirect = (to: string): string => `/redirect?to=${encodeURIComponent(to)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
interface Guard {
  tabs: WeakMap<Page, { attached: Promise<void>; passed: Set<string> }>;
  moving(): boolean;
}
const inner = () => s.engine as unknown as { context: BrowserContext; guard: Guard };

/** 목록 안의 서버. 같은 주소에 다르게 답해야 하는 시험이 쓴다 */
const inside = { url: '', hits: [] as string[], answer: (_req: IncomingMessage, res: ServerResponse): unknown => res.end() };
const insideServer = createServer((req, res) => {
  inside.hits.push(`${req.method} ${req.url}`);
  req.resume();
  res.setHeader('cache-control', 'no-store');
  inside.answer(req, res);
});
beforeAll(async () => {
  await new Promise<void>((r) => insideServer.listen(0, '127.0.0.1', r));
  inside.url = `http://127.0.0.1:${(insideServer.address() as AddressInfo).port}`;
});
beforeEach(() => void (inside.hits.length = 0));
afterAll(() => (insideServer.close(), insideServer.closeAllConnections()));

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

describe('새 탭의 첫 요청이 감시보다 먼저 나가고, 그 알림은 감시가 붙은 뒤에 닿아도', () => {
  /** 지금까지 차례를 뒤집은 새 탭 */
  let late: Set<Page>;
  let hold: (route: Route) => Promise<void>;
  /** 감시가 붙은 뒤, 앞의 알림이 닿기 전에 할 일 */
  let between: ((page: Page) => Promise<void>) | undefined;
  /** 감시가 붙기 전에 나가야 하는 요청의 수 */
  let early: number;

  // 시간을 재지 않고 차례를 정한다: 새 탭의 요청이 나감 → 감시가 붙음 → 요청의 알림이 도구에 닿음
  beforeEach(async () => {
    while ((await s.engine.snapshot()).tabs.length > 1) await active().close();
    await open('docs.html');
    late = new Set();
    between = undefined;
    early = 1;
    const { context, guard } = inner();
    const known = new Set(context.pages());
    const sent = new Map<Page, { promise: Promise<void>; resolve(): void }>();
    const sentBy = (page: Page) => {
      let resolve = (): void => {};
      if (!sent.has(page)) sent.set(page, { promise: new Promise<void>((r) => (resolve = r)), resolve: () => resolve() });
      return sent.get(page)!;
    };
    const attach = context.newCDPSession.bind(context);
    vi.spyOn(context, 'newCDPSession').mockImplementation(async (page) => {
      if (!known.has(page as Page)) await sentBy(page as Page).promise;
      return attach(page);
    });
    hold = async (route) => {
      let page: Page | undefined;
      try {
        page = route.request().frame().page();
      } catch {
        // 아직 탭으로 나타나지 않은 새 창. 이 요청에 답해야 탭이 나타나므로 감시가 먼저 붙을 수 없다
      }
      if (page && !known.has(page)) {
        const sender = sentBy(page);
        if (--early <= 0) sender.resolve();
        await vi.waitFor(() => expect(guard.tabs.get(page)).toBeDefined());
        await guard.tabs.get(page)!.attached;
        const first = !late.has(page);
        late.add(page);
        if (first) await between?.(page);
      }
      await route.fallback();
    };
    await context.route('**/*', hold);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await inner().context.unroute('**/*', hold);
  });

  /** 이동이 모두 끝나기를 기다린다. 나가 있는 요청이 없으므로, 이 뒤에 서버에 닿는 것도 없다 */
  const quiet = async (): Promise<void> => {
    const still = () => vi.waitFor(() => expect(inner().guard.moving()).toBe(false), 10_000);
    await still();
    // 화면이 다시 읽기를 청했다면 그 알림이 이 답보다 먼저 온다
    for (const page of late) await page.evaluate(() => 0).catch(() => {});
    await still();
  };
  const go = async (script: string): Promise<void> => {
    await active().evaluate((code) => {
      document.body.innerHTML = '<a href="#">가기</a>';
      document.querySelector('a')!.onclick = () => (new Function(code)(), false);
    }, script);
    await perform({ kind: 'click', ref: (await find('link', '가기')).ref });
  };
  const blank = (then: string): string => `const w = window.open('about:blank', 'later'); ${then}`;
  const link = (to: string): string => `const a = document.body.appendChild(document.createElement('a')); a.target = 'later'; a.href = '${to}'; a.click();`;

  it.each([
    ['스크립트가 보냄', (to: string) => blank(`w.location = '${to}';`)],
    ['그 탭으로 여는 링크', (to: string) => blank(link(to))],
    ['새 탭이 연 새 탭', (to: string) => blank(`const v = w.open('about:blank'); v.location = '${to}';`)],
  ])('리다이렉트로 목록 밖에 닿지 않는다: %s', async (_how, script) => {
    await go(script(redirect(redirect(`${outside.url}/e`))).replaceAll("'/redirect", `'${s.demo.appUrl}/redirect`));
    await expect.poll(() => s.blocked).toEqual([`${outside.url}/e`]);
    await quiet();
    expect(late.size).toBeGreaterThan(0);
    expect(outside.hits).toEqual([]);
    expect(s.engine.currentUrl()).not.toContain(outside.url);
  });

  it('붙기 전에 나간 것과 같은 주소로 다시 가서 감시가 그 주소를 보았어도, 앞의 요청은 목록 밖에 닿지 않는다', async () => {
    const to = `${inside.url}/f`;
    inside.answer = (_req, res) => res.writeHead(302, { location: `${outside.url}/f` }).end();
    const opener = active();
    between = async (page) => {
      await opener.evaluate((url) => void (window.open('', 'later')!.location = url), to);
      await vi.waitFor(() => expect(inner().guard.tabs.get(page)!.passed).toContain(to));
    };
    await go(blank(`w.location = '${to}';`));
    await expect.poll(() => s.blocked).toEqual([`${outside.url}/f`]);
    await quiet();
    expect(late.size).toBe(1);
    expect(inside.hits).toEqual(['GET /f']); // 앞의 것은 브라우저가 거두어 목록 안의 서버에도 닿지 않는다
    expect(outside.hits).toEqual([]);
  });

  it('감시가 같은 주소를 다운로드에서 보았어도, 탭의 요청을 본 것으로 치지 않는다', async () => {
    const to = `${inside.url}/h`;
    inside.answer = (_req, res) => (res.setHeader('content-type', 'text/html'), res.end('<p>여는 화면</p>'));
    await open(inside.url); // 출처가 다르면 download 속성이 무시되어 보통 이동이 된다
    inside.hits.length = 0;
    // 다운로드에는 파일을, 이동에는 리다이렉트를 준다. 다운로드는 앞의 이동을 거두지 않는다
    inside.answer = (_req, res) => (inside.hits.length === 1 ? res.end('파일') : res.writeHead(302, { location: `${outside.url}/h` }).end());
    const opener = active();
    between = async () => {
      await opener.evaluate((url) => {
        const { document } = window.open('', 'later')!;
        const a = document.body.appendChild(document.createElement('a'));
        a.download = 'x';
        a.href = url;
        a.click();
      }, to);
      await vi.waitFor(() => expect(inside.hits).toHaveLength(1));
    };
    await go(blank(`w.location = '${to}';`));
    await expect.poll(() => inside.hits).toEqual(['GET /h', 'GET /h']);
    await quiet();
    expect(outside.hits).toEqual([]);
    expect(s.blocked).toEqual([`${outside.url}/h`]);
  });

  it.each([
    ['감시가 붙은 뒤에 다른 주소로', 'after', '/post'],
    ['감시가 붙기 전에 다른 주소로', 'before', '/post'],
    ['감시가 붙기 전에 같은 주소로', 'before', '/first'],
  ])('곧이어 보낸 폼이 앞의 요청을 거두면, 그 폼을 다시 보내지 않는다: %s', async (_how, when, path) => {
    let shown = (): void => {};
    const handled = new Promise<void>((r) => (shown = r));
    inside.answer = async (_req, res) => {
      if (when === 'after') await handled; // 앞의 요청의 알림을 다 다룬 뒤에 뜨게 한다
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end('<p>보냈습니다</p>');
    };
    const submit = `const f = document.body.appendChild(document.createElement('form')); f.method = 'post'; f.target = 'later'; f.action = '${inside.url}${path}'; f.submit();`;
    const opener = active();
    if (when === 'before') early = 2;
    else {
      between = async () => {
        await opener.evaluate((code) => void new Function(code)(), submit);
        await vi.waitFor(() => expect(inside.hits).toHaveLength(1));
        setTimeout(() => void opener.evaluate(() => 0).then(shown), 0);
      };
    }
    await go(blank(`w.location = '${inside.url}/first';${when === 'before' ? `setTimeout(() => { ${submit} }, 50);` : ''}`));
    await expect.poll(() => s.engine.visibleText()).toContain('보냈습니다');
    await quiet();
    expect(late.size).toBe(1);
    expect(inside.hits).toEqual([`POST ${path}`]);
    // 화면을 한 번 띄운 탭이므로, 그 뒤의 이동이 막혀도 닫지 않는다
    await active().evaluate((url) => void (location.href = url), `${outside.url}/i`);
    await expect.poll(() => s.blocked).toEqual([`${outside.url}/i`]);
    await quiet();
    expect((await s.engine.snapshot()).tabs).toHaveLength(2);
    expect(await s.engine.visibleText()).toContain('보냈습니다');
  });

  it('감시가 같은 주소를 새 탭 안의 틀에서 보았어도, 탭의 요청을 본 것으로 치지 않는다', async () => {
    const to = s.demo.appUrl + redirect(`http://127.0.0.1:${own.port}/g`);
    const opener = active();
    between = async () => {
      await opener.evaluate((url) => {
        const { document } = window.open('', 'later')!;
        document.body.appendChild(document.createElement('iframe')).src = url;
      }, to);
      await vi.waitFor(() => expect(s.blocked).toHaveLength(1)); // 틀이 돌아 나가는 것은 감시가 막는다
    };
    await go(blank(`w.location = '${to}';`));
    await expect.poll(() => s.blocked).toHaveLength(2);
    await quiet();
    expect(own.hits).toEqual([]);
  });

  it('목록 안이면 리다이렉트를 거쳐도 그대로 열린다', async () => {
    await go(blank(`w.location = '${s.demo.appUrl}${redirect('/settings.html')}';`));
    await expect.poll(() => s.engine.currentUrl()).toBe(`${s.demo.appUrl}/settings.html`);
    expect(late.size).toBe(1);
    expect(await s.engine.visibleText()).not.toBe('');
    expect((await s.engine.snapshot()).tabs).toHaveLength(2);
    expect(s.blocked).toEqual([]);
  });
});

describe('감시가 본 주소를 적어 두는 것', () => {
  beforeEach(() => open('docs.html'));
  const passed = () => inner().guard.tabs.get(active())!.passed;

  it('개수에 끝이 있고, 오래된 것부터 버린다', async () => {
    for (let i = 0; i < 25; i++) await open(`docs.html?n=${i}`);
    await open('docs.html?n=10'); // 다시 본 것은 새것이다
    for (let i = 25; i < 35; i++) await open(`docs.html?n=${i}`);
    expect(passed().size).toBe(20);
    expect(passed()).toContain(`${s.demo.appUrl}/docs.html?n=34`);
    expect(passed()).toContain(`${s.demo.appUrl}/docs.html?n=10`);
    expect(passed()).not.toContain(`${s.demo.appUrl}/docs.html?n=11`);
  });

  it('버린 주소의 알림이 뒤늦게 닿으면 빈 화면을 거쳐 다시 읽는다', async () => {
    inside.answer = (_req, res) => (res.setHeader('content-type', 'text/html; charset=utf-8'), res.end('<p>다시 읽음</p>'));
    let dropped = 0;
    const drop = async (route: Route): Promise<void> => {
      if (dropped++ === 0) expect(passed().delete(`${inside.url}/late`)).toBe(true);
      await route.fallback();
    };
    await inner().context.route(`${inside.url}/late`, drop);
    try {
      await active().evaluate((url) => void (location.href = url), `${inside.url}/late`);
      await expect.poll(() => s.engine.visibleText()).toContain('다시 읽음');
      expect(dropped).toBe(2);
      expect(inside.hits).toEqual(['GET /late']);
      expect(s.blocked).toEqual([]);
    } finally {
      await inner().context.unroute(`${inside.url}/late`, drop);
    }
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
