import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { launchEngine, startOutside, useEngine } from './helpers.js';
import type { Outside } from './helpers.js';

/** 무인 주행에서 목록 밖의 사이트에 입력이나 폼의 내용이 나가지 않는지 진짜 브라우저로 본다 */
let outside: Outside;
const inside = { url: '', hits: [] as string[], answer: (_req: IncomingMessage, res: ServerResponse): unknown => res.end() };
const server = createServer((req, res) => {
  inside.hits.push(`${req.method} ${req.url}`);
  req.resume();
  res.setHeader('content-type', 'text/html; charset=utf-8');
  inside.answer(req, res);
});
beforeAll(async () => {
  outside = await startOutside();
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  inside.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => (outside.close(), server.close(), server.closeAllConnections()));

const { s, perform: any, open, find } = useEngine(() => [], { unattended: true });
const perform: typeof any = (req, o) => any(req, { listedFramesOnly: true, ...o });
const active = () => (s.engine as unknown as { active(): Page }).active();
const edit = (html: string): Promise<void> => active().evaluate((h) => void (document.body.innerHTML = h), html);
const outsideError = expect.objectContaining({ kind: 'outside' });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(async () => {
  while ((await s.engine.snapshot()).tabs.length > 1) await active().close();
  inside.answer = (_req, res) => res.end('<p>안쪽 답</p>');
  await open('docs.html');
  s.blocked.length = outside.hits.length = inside.hits.length = 0;
});

/** 바깥 틀이 받은 누르기와 글쇠 */
async function watched(): Promise<() => Promise<string>> {
  await expect.poll(() => active().frames().length).toBe(2);
  const frame = active().frames()[1]!;
  await expect.poll(() => frame.evaluate(() => document.body?.textContent ?? '').catch(() => '')).toContain('바깥 화면');
  await frame.evaluate(() => {
    document.body.innerHTML = '<input style="position:fixed;inset:0;width:100%;height:100%">';
    for (const type of ['mousedown', 'keydown']) addEventListener(type, () => void (document.title += type), true);
  });
  return () => frame.title();
}
const FRAME = () => `<iframe src="${outside.url}/x" style="width:300px;height:100px;border:0"></iframe>`;
const closedRoot = (html: string) => active().evaluate((h) => {
  const host = document.querySelector('#host')!;
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = h;
  (window as unknown as { inner: Element }).inner = root.querySelector('iframe')!;
}, html);

/** 숨은 틀을 쉬지 않고 넣고 뺀다 */
const flicker = (ms: number) => active().evaluate((every) => {
  const at = document.querySelector('#flicker')!;
  setInterval(() => void (at.firstChild ? at.firstChild.remove() : (at.innerHTML = '<iframe style="display:none"></iframe>')), every);
}, ms);

describe('누를 자리에 목록 밖의 틀이 있으면 누르지 않는다', () => {
  it.each([
    ['버튼', 'button', (f: string) => `<button aria-label="가기">${f}</button>`],
    ['링크', 'link', (f: string) => `<a href="#" aria-label="가기" style="display:block;width:300px">${f}</a>`],
    ['보통 div', 'button', (f: string) => `<div role="button" tabindex="0" aria-label="가기" style="width:300px">${f}</div>`],
  ])('바깥 틀을 품은 %s', async (_what, role, html) => {
    await edit(html(FRAME()));
    const seen = await watched();
    await expect(perform({ kind: 'click', ref: (await find(role, '가기')).ref })).rejects.toEqual(outsideError);
    expect(await seen()).toBe('');
  });

  it('닫힌 shadow DOM 안의 바깥 틀', async () => {
    await edit('<div role="button" tabindex="0" aria-label="가기" id="host" style="width:300px;height:100px"></div>');
    await closedRoot(FRAME());
    const seen = await watched();
    await expect(perform({ kind: 'click', ref: (await find('button', '가기')).ref })).rejects.toEqual(outsideError);
    expect(await seen()).toBe('');
  });

  it('커서가 닿으면 그 자리로 틀을 옮기는 화면', async () => {
    await edit(`<button aria-label="가기" style="position:fixed;left:0;top:300px;width:300px;height:100px">가기</button><div id="box" style="position:fixed;left:0;top:0">${FRAME()}</div>`);
    await active().evaluate(() => { document.querySelector('button')!.onmousemove = () => void (document.querySelector<HTMLElement>('#box')!.style.top = '300px'); });
    const seen = await watched();
    await expect(perform({ kind: 'click', ref: (await find('button', '가기')).ref })).rejects.toEqual(outsideError);
    expect(await seen()).toBe('');
  });

  it.each([0, 16])('보는 사이에 틀이 생기고 없어지는 화면(%dms마다)', async (ms) => {
    await edit(`<button aria-label="가기">${FRAME()}</button><div id="flicker"></div>`);
    const seen = await watched();
    await flicker(ms);
    for (let i = 0; i < 40; i++) await expect(perform({ kind: 'click', ref: (await find('button', '가기')).ref })).rejects.toEqual(outsideError);
    expect(await seen()).toBe('');
  });

  it.each([['위', 'top:0', 'start'], ['아래', 'bottom:0', 'end']] as const)('%s의 고정 막대에 가려진 버튼은 옮겨서 바로 누른다', async (_where, side, block) => {
    await edit(`<div style="height:3000px"></div><button onclick="document.title='눌림'">가려짐</button><div style="height:3000px"></div><div style="position:fixed;left:0;right:0;${side};height:80px;background:#ccc">막대</div>`);
    await active().evaluate((to) => document.querySelector('button')!.scrollIntoView({ block: to }), block);
    const { ref } = await find('button', '가려짐');
    const from = Date.now();
    await perform({ kind: 'click', ref });
    expect(await active().title()).toBe('눌림');
    expect(Date.now() - from).toBeLessThan(3000);
  });

  it('틀 위를 덮은 것, 틀 옆에 있는 것, 목록 안의 틀은 누른다', async () => {
    await edit(`<div style="position:relative">${FRAME()}<button style="position:absolute;left:0;top:0;width:300px;height:100px" onclick="document.title='덮음'">덮음</button></div><button onclick="document.title='옆'">옆</button>`);
    await watched();
    for (const name of ['덮음', '옆']) {
      await perform({ kind: 'click', ref: (await find('button', name)).ref });
      expect(await active().title()).toBe(name);
    }
    inside.answer = (_req, res) => res.end(`<body style="margin:0"><button style="width:300px;height:100px" onclick="document.title='안'">안쪽</button>`);
    await edit(`<div role="button" tabindex="0" aria-label="품음"><iframe src="${inside.url}/f" style="width:300px;height:100px;border:0;margin:20px"></iframe></div>`);
    await expect.poll(async () => (await s.engine.visibleText())).toContain('안쪽');
    await perform({ kind: 'click', ref: (await find('button', '안쪽')).ref });
    expect(await active().frames()[1]!.title()).toBe('안');
  });
});

describe('초점이 목록 밖의 틀에 있으면 글쇠를 보내지 않는다', () => {
  it('닫힌 shadow DOM 안의 틀에 초점이 있음', async () => {
    await edit('<div id="host"></div>');
    await closedRoot(FRAME());
    const seen = await watched();
    await active().frames()[1]!.locator('input').focus();
    await expect(perform({ kind: 'press', key: 'Enter' })).rejects.toEqual(outsideError);
    expect(await seen()).toBe('');
  });

  it.each([0, 16])('보는 사이에 틀이 생기고 없어지는 화면(%dms마다)', async (ms) => {
    await edit(`${FRAME()}<div id="flicker"></div>`);
    const seen = await watched();
    await active().frames()[1]!.locator('input').focus();
    await flicker(ms);
    for (let i = 0; i < 40; i++) await expect(perform({ kind: 'press', key: 'Enter' })).rejects.toEqual(outsideError);
    expect(await seen()).toBe('');
  });

  it('초점을 받자마자 틀로 넘기는 요소에 누르거나 넣음', async () => {
    await edit(`<input aria-label="넘기는 칸"><div contenteditable role="textbox" aria-label="품은 칸" style="min-height:20px">${FRAME()}</div>`);
    const seen = await watched();
    await active().evaluate(() => {
      const to = document.querySelector('iframe')!;
      document.querySelector('input')!.onfocus = () => to.focus();
      document.querySelector<HTMLElement>('[contenteditable]')!.onfocus = () => to.focus();
    });
    await expect(perform({ kind: 'press', key: 'Enter', ref: (await find('textbox', '넘기는 칸')).ref })).rejects.toEqual(outsideError);
    await expect(perform({ kind: 'fill', text: '글', ref: (await find('textbox', '품은 칸')).ref })).rejects.toMatchObject({ kind: expect.stringMatching(/outside|focus_moved/) });
    expect(await seen()).toBe('');
  });

  it('목록 안의 칸에는 그대로 넣고 누른다', async () => {
    await edit(`<input aria-label="칸">${FRAME()}`);
    await watched();
    const { ref } = await find('textbox', '칸');
    await perform({ kind: 'fill', ref, text: '글' });
    await perform({ kind: 'press', ref, key: 'a' });
    await perform({ kind: 'press', key: 'b' });
    expect(await active().locator('input').inputValue()).toBe('글ab');
  });
});

describe('스크립트가 연 빈 창', () => {
  const popup = async (script: string) => {
    await edit(`<button onclick="${script}">열기</button>`);
    await perform({ kind: 'click', ref: (await find('button', '열기')).ref });
    await expect.poll(async () => (await s.engine.snapshot()).tabs.length).toBe(2);
  };

  it('목록 안의 화면이 써 넣은 빈 창은 누르고 넣을 수 있다', async () => {
    await popup(`const w = window.open(''); w.document.body.innerHTML = '<input aria-label=칸>'`);
    await perform({ kind: 'fill', ref: (await find('textbox', '칸')).ref, text: '글' });
    await perform({ kind: 'press', key: 'a' });
    expect(await active().locator('input').inputValue()).toBe('글a');
  });

  it('목록 밖의 틀이 써 넣은 빈 창은 누르지 못한다', async () => {
    await edit(FRAME());
    await watched();
    await active().frames()[1]!.evaluate(() => {
      const w = window.open('')!;
      w.document.body.innerHTML = '<button>속임</button>';
      Object.defineProperty(w, 'origin', { value: 'http://127.0.0.1' });
    });
    await expect.poll(async () => (await s.engine.snapshot()).tabs.length).toBe(2);
    await expect(perform({ kind: 'click', ref: (await find('button', '속임')).ref })).rejects.toEqual(outsideError);
  });
});

describe('폼의 내용이 목록 밖으로 나가지 않는다', () => {
  const send = async (html: string) => {
    await edit(html);
    await perform({ kind: 'click', ref: (await find('button', '보내기')).ref });
    await sleep(300);
  };
  const form = (action: string, target: string) => `<form method="post" action="${action}" target="${target}"><input name="a" value="내용"><button>보내기</button></form>`;
  const redirecting = (status: number) => (inside.answer = (req, res) => (req.url === '/go' ? res.writeHead(status, { location: `${outside.url}/got` }).end() : res.end('<p>안쪽 답</p>')));

  it('바깥으로 보내는, 틀을 과녁으로 한 폼', async () => {
    await send(`<iframe name="f"></iframe>${form(`${outside.url}/got`, 'f')}`);
    expect(outside.hits).toEqual([]);
    expect(s.blocked).toEqual([`${outside.url}/got`]);
  });

  it('이 컴퓨터의 서버가 307로 바깥에 넘기는, 틀을 과녁으로 한 폼', async () => {
    redirecting(307);
    await send(`<iframe name="f"></iframe>${form(`${inside.url}/go`, 'f')}`);
    expect(inside.hits).toContain('POST /go');
    expect(outside.hits).toEqual([]);
    expect(s.blocked).toEqual([`${outside.url}/got`]);
  });

  it('바깥 화면이 떠 있는 틀을 과녁으로 해도, 넘어가는 것까지 막는다', async () => {
    redirecting(307);
    await send(`<iframe name="f" src="${outside.url}/x"></iframe>${form(`${inside.url}/go`, 'f')}`);
    expect(inside.hits).toEqual(['POST /go']);
    expect(outside.hits).toEqual(['/x']);
    expect(s.blocked).toEqual([`${outside.url}/got`]);
  });

  it('바깥 화면 안의 틀을 과녁으로 해도, 넘어가는 것까지 막는다', async () => {
    redirecting(307);
    await edit(`<iframe src="${outside.url}/x"></iframe>`);
    await expect.poll(() => active().frames().length).toBe(2);
    const frame = active().frames()[1]!;
    await frame.waitForLoadState();
    await frame.evaluate(() => void (document.body.innerHTML = '<iframe name="f"></iframe>'));
    await active().evaluate((html) => document.body.insertAdjacentHTML('beforeend', html), form(`${inside.url}/go`, 'f'));
    await perform({ kind: 'click', ref: (await find('button', '보내기')).ref });
    await sleep(300);
    expect((await s.engine.snapshot()).tabs).toHaveLength(1);
    expect([inside.hits, outside.hits, s.blocked]).toEqual([['POST /go'], ['/x'], [`${outside.url}/got`]]);
  });

  it.each([['틀로', 'f'], ['그 창으로', '_self']])('감시가 붙기 전의 새 창에서 %s 보내는 폼은, 넘어가는 것을 볼 수 없어 안쪽으로 가도 막는다', async (_how, target) => {
    redirecting(307);
    const { context } = s.engine as unknown as { context: BrowserContext };
    const attach = context.newCDPSession.bind(context);
    const late = vi.spyOn(context, 'newCDPSession').mockImplementation(async (page) => (await sleep(700), attach(page)));
    await edit('<button>열기</button>');
    await active().evaluate((html) => {
      document.querySelector('button')!.onclick = () => {
        const w = window.open('')!;
        w.document.body.innerHTML = html;
        w.document.querySelector('form')!.submit();
      };
    }, `<iframe name="f"></iframe>${form(`${inside.url}/go`, target)}`);
    await perform({ kind: 'click', ref: (await find('button', '열기')).ref });
    await sleep(1000);
    late.mockRestore();
    expect([inside.hits, outside.hits, s.blocked]).toEqual([[], [], [`${inside.url}/go`]]);
    expect((await s.engine.snapshot()).tabs).toHaveLength(target === '_self' ? 1 : 2); // 막힌 빈 창은 남기지 않는다
  });

  it.each(['_blank', '_blank" rel="noopener'])('새 창으로 보내는 폼(%s)은 어디로든 보내지 않고 창도 남기지 않는다', async (target) => {
    redirecting(307);
    await send(form(`${inside.url}/go`, target));
    expect(inside.hits).toEqual([]);
    expect(outside.hits).toEqual([]);
    expect(s.blocked).toEqual([`${inside.url}/go`]);
    expect((await s.engine.snapshot()).tabs).toHaveLength(1);
  });

  it('안쪽 틀과 같은 창으로 보내는 폼은 그대로 간다. 303으로 바깥에 넘어가는 틀은 내용이 없어 막지 않는다', async () => {
    await send(`<iframe name="f"></iframe>${form(`${inside.url}/in`, 'f')}`);
    expect(inside.hits).toEqual(['POST /in']);
    redirecting(303);
    await send(`<iframe name="f"></iframe>${form(`${inside.url}/go`, 'f')}`);
    expect(outside.hits).toEqual(['/got']);
    expect(s.blocked).toEqual([]);
    await send(form(`${inside.url}/in`, '_self'));
    expect(s.engine.currentUrl()).toBe(`${inside.url}/in`);
  });
});

it('사람이 보는 주행에서는 틀과 새 창으로 보내는 폼을 막지 않는다', async () => {
  const t = { blocked: [] as string[], closed: 0 };
  const engine = await launchEngine(t);
  const signal = new AbortController().signal;
  const go = (req: object) => engine.perform({ caseId: '1', step: 0, say: '시험', kind: 'click', ...req }, { beforeInput() {}, resumed: async () => {}, signal });
  try {
    await go({ kind: 'goto', url: `${s.demo.appUrl}/docs.html` });
    await (engine as unknown as { active(): Page }).active().evaluate((url) => void (document.body.innerHTML = `<iframe name="f"></iframe><form method="post" action="${url}/got" target="f"><button>보내기</button></form>`), outside.url);
    await go({ ref: (await engine.snapshot()).elements.find((e) => e.role === 'button')!.ref });
    await expect.poll(() => outside.hits).toEqual(['/got']);
    expect(t.blocked).toEqual([]);
  } finally {
    await engine.close();
  }
});
