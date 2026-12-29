import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Page, Request } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventLog } from '../../src/core/events.js';
import { profileDir, runDir } from '../../src/core/paths.js';
import { MemorySecretStore } from '../../src/core/secrets.js';
import type { ActionRequest } from '../../src/core/types.js';
import { RunController } from '../../src/daemon/run.js';
import { PlaywrightEngine } from '../../src/engine/playwright.js';
import { code, isolateHome, recorded, sleep } from '../daemon/helpers.js';
import { startOutside } from './helpers.js';
import type { Outside } from './helpers.js';

/** 까다로운 사이트를 지어내, 제어기와 진짜 브라우저를 이어서 본다 */
isolateHome();
const PASSWORD = 'made-up-pass-1';
type Pages = Record<string, string | ((req: IncomingMessage, res: ServerResponse) => void)>;
let pages: Pages = {};
const server = createServer((req, res) => {
  const page = pages[req.url!.split('?')[0]!];
  if (typeof page === 'function') return page(req, res);
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(page ?? '');
});
let base = '';
let outside: Outside;
let engine: PlaywrightEngine;
let run: RunController;

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  outside = await startOutside();
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
  outside.close();
});
async function begin(o: { performMs?: number } = {}): Promise<void> {
  await engine?.close();
  engine = new PlaywrightEngine(300);
  const secrets = new MemorySecretStore();
  secrets.set('pw', PASSWORD, ['127.0.0.1']);
  const runId = `r${Math.floor(performance.now())}`;
  run = new RunController({
    runId, engine, secrets, dwellMs: 0, ownPorts: [1], onChange() {}, ...o,
    config: { name: '연습', hosts: ['127.0.0.1'], profile: 'default', accounts: [] },
    log: new EventLog(join(runDir(runId), 'events.jsonl')),
  });
  await run.launch({ profileDir: profileDir('default'), headless: true });
  const plan = { title: '연습', cases: [{ id: '1', title: '연습', steps: ['해 보기'], expectations: [{ text: '좋음', verify: 'agent', basis: '화면' }] }] };
  run.approve(run.submitPlan(plan).revision);
}
beforeEach(async () => {
  pages = {};
  outside.hits.length = 0;
  await begin();
});
afterEach(() => engine.close());

const page = (): Page => (engine as unknown as { active(): Page }).active();
const act = (r: Partial<ActionRequest> & Pick<ActionRequest, 'kind'>, o: { signal?: AbortSignal } = {}) => run.act({ caseId: '1', step: 0, say: '해 보기', ...r }, o);
const show = async (html: string): Promise<void> => {
  pages['/'] = html;
  await act({ kind: 'goto', url: `${base}/` });
};
const find = async (role: string, name?: string) => {
  const { elements } = await run.snapshot();
  const found = elements.find((e) => e.role === role && (name === undefined || e.name === name));
  if (!found) throw new Error(`없는 요소: ${role} ${name} / ${JSON.stringify(elements)}`);
  return found;
};
const last = () => run.view().cases[0]!.actions.at(-1)!;
const result = () => run.view().cases[0]!.result;
const value = (selector = 'input'): Promise<string> => page().locator(selector).inputValue();
/** 엔진이 입력을 시작할 때까지 기다린다 */
describe('비밀값은 http(s) 주소의 등록한 사이트에만 들어간다', () => {
  it('사이트가 연 about:blank 창의 칸에는 넣지 않는다', async () => {
    await show(`<button onclick="const w = window.open('about:blank'); w.document.body.innerHTML = '<input type=password aria-label=가짜>'">열기</button>`);
    await act({ kind: 'click', ref: (await find('button')).ref });
    await expect(act({ kind: 'fill', ref: (await find('textbox', '가짜')).ref, secretName: 'pw' })).rejects.toEqual(code('secret_site'));
    expect(await value()).toBe('');
  });

  it('등록한 사이트에 끼워진 틀이라도 about:blank면 넣지 않고, srcdoc이면 품은 화면을 따른다', async () => {
    await show(`<iframe id="f" src="${outside.url}/x"></iframe><iframe srcdoc="<input aria-label=안쪽>"></iframe>`);
    await page().evaluate(() => {
      const f = document.getElementById('f') as HTMLIFrameElement;
      return new Promise<void>((done) => {
        f.onload = () => {
          f.contentDocument!.body.innerHTML = '<input aria-label=가짜>';
          done();
        };
        f.src = 'about:blank';
      });
    });
    await expect(act({ kind: 'fill', ref: (await find('textbox', '가짜')).ref, secretName: 'pw' })).rejects.toEqual(code('secret_site'));
    await act({ kind: 'fill', ref: (await find('textbox', '안쪽')).ref, secretName: 'pw' });
    expect(await page().frames().find((f) => f.url() === 'about:srcdoc')!.locator('input').inputValue()).toBe(PASSWORD);
  });
});

describe('일시중지 중에는 입력이 나가지 않는다', () => {
  it('늦게 켜지는 버튼을 기다리는 사이에 일시중지하면, 재개한 뒤에 누른다', async () => {
    await show('<button disabled onclick="document.title += \'눌림\'">늦음</button>');
    const performed = vi.spyOn(engine, 'perform');
    const acting = act({ kind: 'click', ref: (await find('button')).ref });
    await expect.poll(() => performed.mock.calls.length).toBe(1);
    const held = vi.spyOn(performed.mock.calls[0]![1], 'resumed');
    run.pause();
    await page().evaluate(() => { document.querySelector('button')!.disabled = false; });
    await expect.poll(() => held.mock.calls.length, { timeout: 10_000 }).toBe(1); // 준비를 마치고 관문에 붙잡혔다
    await sleep(100);
    expect(await page().title()).toBe('');
    // 재개하기 전에 다시 꺼지면, 준비됐는지부터 다시 본다
    await page().evaluate(() => { document.querySelector('button')!.disabled = true; });
    run.resume();
    await sleep(200);
    expect(await page().title()).toBe('');
    await page().evaluate(() => { document.querySelector('button')!.disabled = false; });
    expect((await acting).ok).toBe(true);
    expect(await page().title()).toBe('눌림');
  });

  it('글자를 넣는 도중에 일시중지하면 글자 사이에서 멈췄다가, 재개하면 이어서 넣는다', async () => {
    await show('<input aria-label="칸">');
    const text = '가나다라마바사아자차'.repeat(15);
    const acting = act({ kind: 'fill', ref: (await find('textbox')).ref, text });
    await expect.poll(async () => (await value()).length, { interval: 2 }).toBeGreaterThan(3);
    run.pause();
    await sleep(100); // 이미 나간 글자 하나가 닿을 틈
    const at = (await value()).length;
    expect(at).toBeLessThan(text.length);
    await sleep(300);
    expect(await value()).toHaveLength(at);
    run.resume();
    expect((await acting).ok).toBe(true);
    expect(await value()).toBe(text);
  });

  it('글자를 넣다 일시중지한 사이에 초점이 옮겨 갔으면 이어서 넣지 않는다', async () => {
    await show('<input id="a" aria-label="첫째"><input id="b" aria-label="둘째">');
    const acting = act({ kind: 'fill', ref: (await find('textbox', '첫째')).ref, text: 'a'.repeat(150) });
    await expect.poll(async () => (await value('#a')).length, { interval: 2 }).toBeGreaterThan(3);
    run.pause();
    await sleep(100);
    await page().locator('#b').focus();
    run.resume();
    expect(await acting).toMatchObject({ ok: false, error: expect.stringContaining('초점') });
    expect(await value('#b')).toBe('');
  });
});

it('시간이 지나 실패했다고 답한 뒤에는 글자가 더 들어가지 않는다', async () => {
  await begin({ performMs: 600 });
  await show('<input aria-label="칸"><script>document.querySelector("input").addEventListener("keydown", () => { const t = Date.now(); while (Date.now() - t < 100); })</script>');
  const ref = (await find('textbox')).ref;
  expect(await act({ kind: 'fill', ref, text: 'a'.repeat(100) })).toMatchObject({ ok: false, error: expect.stringContaining('시간') });
  const at = (await value()).length;
  await sleep(500);
  expect(await value()).toHaveLength(at);
});

describe('끊긴 이동', () => {
  it.each(['취소', '멈춤'])('답하지 않는 주소로 가던 중의 %s은 끊긴 액션으로 남고, 케이스가 통과가 되지 않는다', async (how) => {
    let asked = false;
    pages['/never'] = () => void (asked = true);
    const agent = new AbortController();
    const acting = expect(act({ kind: 'goto', url: `${base}/never` }, { signal: agent.signal })).rejects.toEqual(code(how === '취소' ? 'cancelled' : 'stopped'));
    await expect.poll(() => asked).toBe(true);
    if (how === '취소') agent.abort();
    else run.stop();
    await acting;
    expect(last()).toMatchObject({ status: 'interrupted' });
    if (how === '취소') {
      await run.check('1', 0, { verdict: 'pass', reason: '좋음' });
      await run.endCase('1');
    }
    expect(result()).toBe('unchecked');
  });

  it('눌러서 생긴 이동이 끝나기 전에 끊겨도 마찬가지다', async () => {
    let asked = false;
    pages['/never'] = () => void (asked = true);
    await show('<a href="/never">가기</a>');
    const agent = new AbortController();
    const acting = expect(act({ kind: 'click', ref: (await find('link')).ref }, { signal: agent.signal })).rejects.toEqual(code('cancelled'));
    await expect.poll(() => asked).toBe(true);
    agent.abort();
    await acting;
    expect(last()).toMatchObject({ status: 'interrupted' });
  });
});

describe('컴퓨터가 바빠 이동이 늦게 나타나도, 나타난 뒤에 답한다', () => {
  /** 고른 사건을 ms만큼 늦게 알린다 */
  const delay = (source: object, ms: number, which: (event: string, value: unknown) => boolean): void => {
    const emitter = source as { emit(event: string, value: unknown): boolean };
    const emit = emitter.emit.bind(emitter);
    emitter.emit = (event, value) => (which(event, value) ? (setTimeout(() => emit(event, value), ms), true) : emit(event, value));
  };
  /** 화면이 청한 이동의 요청이 300ms 뒤에야 도구에 닿는다 */
  const slowRequests = async (path: string): Promise<void> => {
    delay(page(), 300, (event, request) => event === 'request' && (request as Request).url().endsWith(path));
  };

  /** 엔진이 다 했다고 답한 순간의 주소. 그 뒤의 스크린샷도 이동을 기다려, 액션의 답만 보면 알 수 없다 */
  const arrived = (): Promise<string> => new Promise((resolve) => {
    const perform = engine.perform.bind(engine);
    vi.spyOn(engine, 'perform').mockImplementation(async (...args) => {
      const result = await perform(...args);
      resolve(engine.currentUrl());
      return result;
    });
  });

  it.each([['링크', '<a href="/late">가기</a>'], ['스크립트', '<button onclick="location.href = \'/late\'">가기</button>'], ['양식', '<form action="/late"><button>가기</button></form>']])('%s', async (_name, html) => {
    pages['/late'] = (_req, res) => void setTimeout(() => res.setHeader('content-type', 'text/html; charset=utf-8').end('<h1>늦은 화면</h1>'), 500);
    await show(html);
    const { ref } = (await run.snapshot()).elements[0]!;
    await slowRequests(html.includes('form') ? '/late?' : '/late');
    const at = arrived();
    expect((await act({ kind: 'click', ref })).ok).toBe(true);
    expect(await at).toMatch(/\/late\??$/);
  });

  it('새 탭', async () => {
    pages['/late'] = (_req, res) => void res.setHeader('content-type', 'text/html; charset=utf-8').end('<h1>늦은 화면</h1>');
    await show('<form method="post" action="/late" target="_blank"><button>열기</button></form>');
    delay(page().context(), 400, (event) => event === 'page');
    const { ref } = await find('button');
    const at = arrived();
    await act({ kind: 'click', ref });
    expect(await at).toMatch(/\/late$/);
  });

  it('화면이 시계를 멈춰 놓았거나, 청한 이동을 스스로 거두어도 오래 붙잡히지 않는다', async () => {
    await show('<button>보통</button><button onclick="window.setTimeout = () => 0">시계</button><a href="mailto:a@b.test">편지</a><a href="#here">자리</a>');
    const spent: number[] = [];
    for (const e of (await run.snapshot()).elements) {
      const from = performance.now();
      await act({ kind: 'click', ref: e.ref });
      spent.push(performance.now() - from);
    }
    const [usual, ...others] = spent as [number, ...number[]];
    expect(others).toHaveLength(3);
    for (const ms of others) expect(ms - usual).toBeLessThan(2500); // 끝까지 기다렸으면 3초가 더 걸린다
  });
});

describe('반만 온 화면에서 끊김', () => {
  it.each(['click', 'goto'] as const)('%s로 간 화면을 다 받기 전에 끊기면 끊긴 액션으로 남는다', async (kind) => {
    pages['/half'] = (_req, res) => {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.write(`<h1>앞</h1>${' '.repeat(2000)}`);
    };
    await show('<a href="/half">가기</a>');
    const { ref } = await find('link');
    const agent = new AbortController();
    const acting = expect(act(kind === 'click' ? { kind, ref } : { kind, url: `${base}/half` }, { signal: agent.signal })).rejects.toEqual(code('cancelled'));
    await expect.poll(() => engine.visibleText()).toContain('앞');
    agent.abort();
    await acting;
    expect(last()).toMatchObject({ status: 'interrupted' });
    expect((await run.snapshot()).elements).toMatchObject([{ name: '앞' }]);
  });
});

describe('POST로 연 새 창', () => {
  const form = '<form method="post" action="/post" target="_blank"><button>보내기</button></form>';

  it('리다이렉트로 목록 밖에 나가면 막힘으로 알리고 닫는다', async () => {
    pages['/post'] = (_req, res) => void res.writeHead(302, { location: `${outside.url}/z` }).end();
    await show(form);
    await expect(act({ kind: 'click', ref: (await find('button')).ref })).rejects.toMatchObject({ code: 'host', blockedNavigations: [`${outside.url}/z`] });
    const seen = await run.snapshot();
    expect(seen.tabs).toHaveLength(1);
    expect(seen.url).toBe(`${base}/`);
    expect(JSON.stringify(seen)).not.toContain('바깥 화면');
  });

  it('컴퓨터가 바빠 탭이 늦게 닫혀도, 닫힌 뒤에 답한다', async () => {
    pages['/post'] = (_req, res) => void res.writeHead(302, { location: `${outside.url}/z` }).end();
    await show(form);
    const { ref } = await find('button');
    page().context().prependListener('page', (opened) => {
      const close = opened.close.bind(opened);
      opened.close = () => sleep(500).then(() => close());
    });
    await expect(act({ kind: 'click', ref })).rejects.toEqual(code('host'));
    expect((await run.snapshot()).tabs).toHaveLength(1);
  });

  it('목록 안이면 그대로 열린다', async () => {
    pages['/post'] = '<h1>받음</h1>';
    await show(form);
    expect((await act({ kind: 'click', ref: (await find('button')).ref })).ok).toBe(true);
    expect((await find('heading')).name).toBe('받음');
  });
});

describe('에이전트의 조작 실수는 사이트의 실패가 아니다', () => {
  it.each<[string, Partial<ActionRequest> & Pick<ActionRequest, 'kind'>, string]>([
    ['checkbox', { kind: 'fill', text: 'a' }, 'wrong_element'],
    ['textbox', { kind: 'select', text: 'a' }, 'wrong_element'],
    ['textbox', { kind: 'fill', text: '틀림' }, 'bad_value'],
    ['', { kind: 'tab', tabIndex: 9 }, 'no_tab'],
  ])('%s에 %j → %s', async (role, request, reason) => {
    await show('<input type="checkbox" aria-label="고르기"><input type="date" aria-label="날짜">');
    const ref = role ? { ref: (await find(role)).ref } : {};
    await expect(act({ ...request, ...ref })).rejects.toEqual(code(reason as never));
    expect(last()).toMatchObject({ status: 'blocked', blockedReason: reason });
    await run.check('1', 0, { verdict: 'pass', reason: '좋음' });
    expect(result()).toBe('pass');
  });
});

describe('요소의 종류에 맞지 않는 액션', () => {
  const html = `<h1>제목</h1><p>문단</p><a href="#">링크</a><button>버튼</button><button disabled>꺼진 버튼</button>
    <input type="checkbox" aria-label="체크"><input type="radio" aria-label="라디오"><input type="submit" value="보내기"><input type="file" aria-label="파일">
    <div role="checkbox" aria-label="div 체크" tabindex="0">x</div><div role="combobox" aria-label="div 콤보" tabindex="0">y</div>
    <div role="textbox" aria-label="div 글칸" tabindex="0">z</div><select aria-label="고름"><option>가</option></select>`;
  const fillable = `<input aria-label="칸"><input type="email" aria-label="칸"><input type="number" aria-label="칸"><input type="date" aria-label="칸">
    <input role="combobox" aria-label="칸"><textarea aria-label="칸"></textarea><div contenteditable aria-label="칸"></div>`;

  it('글을 받지 않는 요소의 fill은 기다리지 않고 막히며, 케이스의 실패가 되지 않는다', async () => {
    await show(html);
    const { elements } = await run.snapshot();
    expect(elements).toHaveLength(13);
    for (const { ref, name } of elements) {
      await expect(act({ kind: 'fill', ref, text: '1' }), name).rejects.toEqual(code('wrong_element'));
      expect(last(), name).toMatchObject({ status: 'blocked', blockedReason: 'wrong_element' });
      expect(last().inputSent, name).toBeUndefined();
    }
    expect(result()).not.toBe('fail');
  });

  it('글을 받는 요소의 fill은 모두 된다', async () => {
    await show(fillable);
    const { elements } = await run.snapshot();
    expect(elements).toHaveLength(7);
    for (const [i, { ref }] of elements.entries()) {
      expect(await act({ kind: 'fill', ref, text: i === 3 ? '2026-01-02' : i === 1 ? 'a@b.co' : '1' }), String(i)).toEqual({ ok: true, url: `${base}/` });
    }
  });

  it('select는 꺼진 버튼이어도 기다리지 않고, press는 초점을 받지 못하는 요소면 막힌다', async () => {
    await show(html);
    for (const name of ['꺼진 버튼', '제목', 'div 콤보']) {
      const { ref } = (await run.snapshot()).elements.find((e) => e.name === name)!;
      await expect(act({ kind: 'select', ref, text: '가' }), name).rejects.toEqual(code('wrong_element'));
    }
    for (const name of ['제목', '문단']) {
      const { ref } = (await run.snapshot()).elements.find((e) => e.name === name)!;
      await expect(act({ kind: 'press', ref, key: 'a' }), name).rejects.toEqual(code('wrong_element'));
    }
    expect((await act({ kind: 'press', ref: (await find('checkbox', 'div 체크')).ref, key: 'a' })).ok).toBe(true);
    expect(result()).not.toBe('fail');
  });
});

describe('대화 상자', () => {
  const html = `<button onclick="document.title = String(confirm('정말 ${PASSWORD} 지울까요?'))">지우기</button><button onclick="document.title = String(prompt('이름?'))">묻기</button>`;

  it('기본은 닫고, 무엇이 떴는지 응답과 기록에 남긴다', async () => {
    await show(html);
    const reply = await act({ kind: 'click', ref: (await find('button', '지우기')).ref });
    const dialog = { type: 'confirm', message: '정말 ‹pw› 지울까요?', handled: 'dismissed' };
    expect(reply).toMatchObject({ ok: true, dialogs: [dialog] });
    expect(await page().title()).toBe('false');
    expect(run.view().dialogs).toMatchObject([dialog]);
    expect(await run.snapshot()).not.toHaveProperty('dialogs');
  });

  it('onDialog: accept는 그 액션이 띄운 것만 수락하고, 글을 묻는 창은 닫는다', async () => {
    await show(html);
    const ref = (await find('button', '지우기')).ref;
    expect(await act({ kind: 'click', ref, onDialog: 'accept' })).toMatchObject({ dialogs: [{ handled: 'accepted' }] });
    expect(await page().title()).toBe('true');
    expect(await act({ kind: 'click', ref })).toMatchObject({ dialogs: [{ handled: 'dismissed' }] });
    expect(await act({ kind: 'click', ref: (await find('button', '묻기')).ref, onDialog: 'accept' })).toMatchObject({ dialogs: [{ type: 'prompt', handled: 'dismissed' }] });
    expect(await page().title()).toBe('null');
  });

  it('수락하는 액션이 끝난 뒤에 뜬 창은 수락하지 않는다', async () => {
    await show(html);
    expect((await act({ kind: 'click', ref: (await find('button', '지우기')).ref, onDialog: 'accept' })).ok).toBe(true);
    await page().evaluate(() => void setTimeout(() => (document.title = `늦게 ${String(confirm('또?'))}`), 0));
    await expect.poll(() => page().title()).toBe('늦게 false');
    expect((await run.snapshot()).dialogs).toMatchObject([{ message: '또?', handled: 'dismissed' }]);
  });

  it('떠나는 것을 막는 창은 지금까지처럼 떠난다', async () => {
    await show('<input aria-label="칸"><script>onbeforeunload = (e) => { e.preventDefault(); return "x"; }</script>');
    await act({ kind: 'fill', ref: (await find('textbox')).ref, text: 'a' });
    pages['/next'] = '<h1>다음</h1>';
    expect((await act({ kind: 'goto', url: `${base}/next` })).ok).toBe(true);
    expect((await find('heading')).name).toBe('다음');
  });
});

describe('넣은 값', () => {
  it.each([
    ['숫자 칸의 글자', '<input type="number" aria-label="칸">', 'abc'],
    ['커서를 옮기는 칸', '<input aria-label="칸" value="OLD" onfocus="setTimeout(() => this.setSelectionRange(9, 9))">', 'new'],
    ['모양을 바꾸는 칸', '<input aria-label="칸" oninput="this.value = this.value.toUpperCase()">', 'abc'],
  ])('%s처럼 넣은 글과 다르면 알린다', async (_name, html, text) => {
    await show(html);
    const { ref } = (await run.snapshot()).elements[0]!;
    expect(await act({ kind: 'fill', ref, text })).toMatchObject({ ok: true, valueMatched: false });
    expect(last()).toMatchObject({ status: 'done', valueMatched: false });
    expect(result()).not.toBe('fail');
  });

  it('비밀값은 같은지만 알리고, 같으면 아무것도 붙이지 않는다', async () => {
    await show('<input aria-label="칸" maxlength="5"><textarea aria-label="메모"></textarea>');
    expect(await act({ kind: 'fill', ref: (await find('textbox', '칸')).ref, secretName: 'pw' })).toMatchObject({ valueMatched: false });
    expect(recorded(run.view().runId)).not.toContain(PASSWORD.slice(0, 5));
    expect(await act({ kind: 'fill', ref: (await find('textbox', '메모')).ref, text: '첫 줄\n둘째 줄' })).not.toHaveProperty('valueMatched');
  });
});

describe('천천히 오는 화면', () => {
  it.each(['click', 'goto'] as const)('%s로 연 화면을 다 받은 뒤에 답한다', async (kind) => {
    pages['/slow'] = (_req, res) => {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.write(`<h1>앞</h1>${' '.repeat(2000)}`);
      setTimeout(() => res.end('<p>뒷부분</p>'), 800);
    };
    await show('<a href="/slow">가기</a>');
    const { ref } = await find('link');
    await act(kind === 'click' ? { kind, ref } : { kind, url: `${base}/slow` });
    const seen = await run.snapshot();
    expect(JSON.stringify(seen.elements)).toContain('뒷부분');
    expect(seen.truncated).toBeUndefined();
  });

  it('아직 받는 중인 화면은 덜 읽은 것으로 표시하고, 없다는 확인을 통과시키지 않는다', async () => {
    pages['/half'] = (_req, res) => {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.write(`<h1>앞</h1>${' '.repeat(2000)}`);
    };
    await page().goto(`${base}/half`, { waitUntil: 'commit' });
    await expect.poll(() => engine.visibleText()).toContain('앞');
    expect((await run.snapshot()).truncated).toBe(true);
    expect(await engine.check({ kind: 'state', role: 'button', name: '지우기', state: 'hidden' })).toMatchObject({ ok: false });
  });
});

it('찾은 바로 뒤에 나머지 화면이 다 와도, 없다는 확인은 찾던 때의 화면으로 답한다', async () => {
  let rest = (): void => {};
  pages['/half'] = (_req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.write(`<h1>앞</h1>${' '.repeat(2000)}`);
    rest = () => void res.end('<button>오류 안내</button>');
  };
  await page().goto(`${base}/half`, { waitUntil: 'commit' });
  await expect.poll(() => engine.visibleText()).toContain('앞');
  // 요소를 찾은 결과를 받자마자 나머지가 도착하게 한다
  const inner = engine as unknown as { run(frame: unknown, request: { op: string }): Promise<unknown> };
  const original = inner.run.bind(engine);
  inner.run = async (frame, request) => {
    const found = await original(frame, request);
    if (request.op === 'find') {
      rest();
      await page().waitForLoadState('load');
    }
    return found;
  };
  expect(await engine.check({ kind: 'state', role: 'button', name: '오류 안내', state: 'hidden' })).toMatchObject({ ok: false });
});

it('비밀번호와 카드 칸의 값은 역할을 바꿔도 이름으로 나오지 않고, 모르는 역할은 내보내지 않는다', async () => {
  await show(`<input type="password" role="button" value="hidden-aaa"><input type="submit" autocomplete="cc-number" value="hidden-bbb">
    <input role="button" autocomplete="billing&#9;cc-csc" value="hidden-ccc"><button role="hiddenddd">누름</button><input type="submit" value="보내기">`);
  const seen = JSON.stringify(await run.snapshot());
  expect(seen).not.toContain('hidden');
  await find('button', '누름');
  await find('button', '보내기');
});
