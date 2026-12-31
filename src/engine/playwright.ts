import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import type { BrowserContext, Dialog, ElementHandle, Frame, Page } from 'playwright';
import { hostAllowed } from '../core/hosts.js';
import type { ActionRequest, ProgramCheck } from '../core/types.js';
import type { BrowserEngine, CheckResult, LaunchOptions, PerformOptions, PerformResult, Scene, SnapElement, Snapshot } from './engine.js';
import { bounded, engineError, EngineError, StaleRefError, StoppedError } from './errors.js';
import { NavigationGuard } from './guard.js';
import { focusedFrame, frameAllowed, Input, needsElement, whenAllowed } from './input.js';
import { drawOverlay, showOverlay } from './overlay.js';
import { holdResize, setHold } from './hold.js';
import { inPage, PAGE_ATTRS, PASSWORD_ATTR, REF_ATTR, SECRET_ATTR } from './page-script.js';
import type { FoundElement, PageRequest, PageResults } from './page-script.js';

const REF = /^(?:f(\d+))?[em]\d+$/;
const NAVIGATION_MS = 30_000;
const SCRIPT_MS = 10_000;
/** 새 화면의 글을 다 받기를 기다리는 시간과, 그 뒤에 그림 같은 것까지 기다리는 시간 */
const LOAD_MS = 10_000;
const COMPLETE_MS = 2_000;
/** 답하지 않는 끼워진 틀을 기다리는 시간 */
const CHILD_FRAME_MS = 3_000;
const CHECK_MS = 3_000;
const MOVE_MS = 300;
const MAX_ELEMENTS = 3_000;
const MAX_CHARS = 600_000;
/** 장면으로 담는 페이지의 한 변(CSS 픽셀)과 넓이(실제 픽셀)의 상한. 더 크면 브라우저가 그림의 아래를 깨뜨리거나 메모리를 너무 쓴다 */
const MAX_SIDE = 15_000;
const MAX_PIXELS = 96_000_000;
/** 전체를 찍는 데 쓰는 시간. 넘으면 보이는 부분만 찍는다 */
const WHOLE_MS = 9_000;
/** 틀 하나가 창 크기 사건을 막거나 다시 받기를 기다리는 시간 */
const HOLD_MS = 1_000;
/** 푸는 말이 화면에 닿지 않아도 스스로 풀리는 시간. 전체를 찍는 시간보다 조금 길다 */
const HOLD_LIMIT_MS = WHOLE_MS + 2_000;
/** 줄의 모양을 볼 때 살피는 줄의 수 */
const MAX_LINES = 50;
/** 언제나 가리는 칸: 비밀값을 넣은 칸, 모양이 바뀐 비밀번호 칸, 카드 칸 */
const ALWAYS_MASKED = `[${SECRET_ATTR}], [${PASSWORD_ATTR}]:not([type="password"]), [autocomplete*="cc-" i]`;

/** 답하지 않는 틀 때문에 맞는지 틀리는지 말할 수 없음 */
const NO_ANSWER: CheckResult = { ok: false, actual: '답하지 않는 틀이 있어 확인하지 못함', unseen: 'frame' };

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return ms <= 0 ? Promise.resolve() : bounded(sleep(ms), { ms: ms + 1000, signal });
}

function matchesPattern(url: string, pattern: string): boolean {
  const parts = pattern.split('*');
  if (parts.length === 1) return url === pattern;
  const first = parts.shift()!;
  const last = parts.pop()!;
  if (!url.startsWith(first)) return false;
  let at = first.length;
  for (const part of parts) {
    const found = url.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return url.length - last.length >= at && url.endsWith(last);
}

/** 사람이 보는 전용 브라우저. 디버깅 포트를 열지 않고 파이프로만 다룬다 */
export class PlaywrightEngine implements BrowserEngine {
  private context: BrowserContext | undefined;
  private guard: NavigationGuard | undefined;
  /** 목록 안의 사이트가 그린 틀인지. 파일은 이런 틀에만 넘긴다 */
  private takesFiles: (frame: Frame) => Promise<boolean> = async () => false;
  private closing = false;
  /** 지금까지 막은 이동의 수 */
  private blocks = 0;
  /** 지금 도는 액션이 띄운 alert, confirm을 수락할지 */
  private accepting = false;
  /** 열린 순서가 아니라 본 순서. 마지막이 활성 탭이다 */
  private seen: Page[] = [];
  /** 탭마다, 요소 번호의 f1, f2가 가리키는 틀 */
  private readonly frames = new WeakMap<Page, Frame[]>();
  /** 창 크기 사건을 막고 푸는 신호의 이름. 화면이 맞힐 수 없게 띄울 때마다 새로 짓는다 */
  private readonly holdEvent = `qav-${randomUUID()}`;
  /** 에이전트가 마지막으로 읽은 탭 */
  private readTab: Page | undefined;

  /** checkMs는 확인이 참이 되기를 기다리는 시간 */
  constructor(private readonly checkMs = CHECK_MS) {}

  async launch(o: LaunchOptions): Promise<void> {
    const context = await chromium
      .launchPersistentContext(o.profileDir, {
        headless: o.headless ?? false,
        viewport: null,
        // 틀 안의 낯선 화면도 열리므로, Playwright가 끄는 격리를 다시 켠다
        chromiumSandbox: true,
        // 서비스 워커가 대신 답하면 이동을 볼 수 없다
        serviceWorkers: 'block',
        args: ['--window-position=0,0', '--window-size=1200,900'],
      })
      .catch((e) => { throw engineError(e); });
    this.context = context;
    await context.addInitScript(holdResize, this.holdEvent);
    const gone = (): void => {
      if (this.closing) return;
      this.closing = true;
      o.onClosed();
      void context.close().catch(() => {});
    };
    const track = (page: Page): void => {
      this.seen.push(page);
      page.on('close', () => {
        this.seen = this.seen.filter((p) => p !== page);
        if (this.seen.length === 0) gone(); // macOS에서는 마지막 창을 닫아도 브라우저가 남는다
      });
      page.on('crash', () => void page.close().catch(() => {}));
    };
    context.on('close', gone);
    context.on('dialog', (dialog) => this.answer(dialog, o));
    const onBlocked = (url: string): void => {
      this.blocks++;
      o.onBlocked(url);
    };
    this.takesFiles = (frame) => frameAllowed(frame, (url) => hostAllowed(url, o.hosts, o.denyPorts));
    this.guard = new NavigationGuard(context, { hosts: o.hosts, denyPorts: o.denyPorts, unattended: o.unattended === true, onBlocked, onTab: track });
    if (context.pages().length === 0) await context.newPage();
    context.pages().forEach(track);
    await this.guard.install();
  }

  /** 답하지 않으면 화면이 멈춘다. 떠나는 것을 막는 창은 언제나 떠나고, 글을 묻는 창은 언제나 닫는다 */
  private answer(dialog: Dialog, o: LaunchOptions): void {
    const type = dialog.type();
    const accept = type === 'beforeunload' || (this.accepting && type !== 'prompt');
    void (accept ? dialog.accept() : dialog.dismiss()).catch(() => {});
    o.onDialog({ type, message: dialog.message(), handled: accept ? 'accepted' : 'dismissed' });
  }

  async snapshot(): Promise<Snapshot> {
    const page = this.active();
    const { frames, missing } = await this.visibleFrames(page);
    this.frames.set(page, frames);
    this.readTab = page;
    const elements: SnapElement[] = [];
    let truncated = missing;
    let chars = 0;
    for (const [i, frame] of frames.entries()) {
      const request = { op: 'snapshot', prefix: i === 0 ? '' : `f${i}`, maxElements: MAX_ELEMENTS - elements.length, maxChars: MAX_CHARS - chars } as const;
      const read = await this.run(frame, request).catch((e) => {
        if (i === 0) throw e;
        return { elements: [], truncated: true };
      });
      truncated ||= read.truncated;
      chars += read.elements.reduce((n, e) => n + e.name.length + (e.value?.length ?? 0), 0);
      elements.push(...read.elements.map((e) => (i === 0 ? e : { ...e, frame: frame.url() })));
    }
    const tabs = this.context!.pages().map((p, index) => ({ index, url: p.url(), active: p === page }));
    return { url: page.url(), title: await page.title().catch(() => ''), tabs, elements, ...(truncated ? { truncated: true as const } : {}) };
  }

  async point(ref: string | null, label: string, dwellMs: number, signal: AbortSignal): Promise<void> {
    try {
      const page = this.active();
      let box: { x: number; y: number; width: number; height: number } | null = null;
      if (ref !== null) {
        const { el } = await this.locate(ref);
        // 아직 보이지 않는 요소를 기다리는 것은 perform이 한다
        await el.scrollIntoViewIfNeeded({ timeout: 1000, signal }).catch(() => {});
        box = await el.boundingBox();
      }
      const moveMs = Math.min(MOVE_MS, dwellMs);
      await bounded(page.evaluate(drawOverlay, { box, label, moveMs }), { ms: SCRIPT_MS, signal });
      await pause(moveMs + dwellMs, signal);
    } catch (e) {
      if (signal.aborted) throw new StoppedError('취소됨');
      throw engineError(e);
    }
  }

  async perform(req: ActionRequest, o: PerformOptions): Promise<PerformResult> {
    this.accepting = req.onDialog === 'accept';
    const arrivals = this.guard!.arrivals;
    const page = this.active();
    try {
      const result = await this.input(req, o);
      if (!(await this.guard!.settle(o.signal, page))) throw new StoppedError('이동하던 도중에 취소됨');
      if (this.guard!.arrivals > arrivals && !(await this.loaded(o.signal))) throw new StoppedError('새 화면을 받던 도중에 취소됨');
      return result ?? {};
    } catch (e) {
      if (o.signal.aborted) await bounded(this.guard!.halt(this.seen.at(-1)), { ms: 500 }).catch(() => {});
      throw engineError(e);
    } finally {
      this.accepting = false;
    }
  }

  /** 새 화면이 천천히 오면 글을 다 받을 때까지 정해진 시간만큼 기다린다. 그 전에 signal이 오면 false */
  private async loaded(signal: AbortSignal): Promise<boolean> {
    const at = Date.now();
    let state = 'loading';
    while (!signal.aborted && this.seen.length > 0) {
      const read = await bounded(this.active().evaluate(() => document.readyState), { ms: 1000, signal }).catch(() => undefined);
      state = read ?? (signal.aborted ? state : 'loading');
      if (state === 'complete' || Date.now() - at > (state === 'interactive' ? COMPLETE_MS : LOAD_MS)) return true;
      await sleep(30);
    }
    return !signal.aborted || state !== 'loading';
  }

  private async input(req: ActionRequest, o: PerformOptions): Promise<PerformResult | void> {
    const page = this.active();
    const here = (): string => page.url();
    const nothing = async (): Promise<void> => {};
    if (req.kind === 'goto') return whenAllowed(o, here, nothing, () => this.goto(page, req.url!, o.signal));
    if (req.kind === 'tab') {
      const tab = this.context!.pages()[req.tabIndex!];
      if (!tab) throw new EngineError('no_tab');
      if (!this.guard!.windowAllowed(tab.url())) throw new EngineError('outside');
      return whenAllowed(o, () => tab.url(), nothing, () => {
        this.seen = [...this.seen.filter((p) => p !== tab), tab];
        return tab.bringToFront();
      });
    }
    if (!needsElement(req)) return whenAllowed(o, here, async () => o.listedFramesOnly && this.assertListed(await focusedFrame(page.mainFrame())), () => page.keyboard.press(req.key!));
    const { el, frame } = await this.locate(req.ref!);
    if (o.listedFramesOnly) await this.assertListed(frame);
    const input = new Input(page, frame, el, o, this.takesFiles, o.listedFramesOnly && ((f) => this.assertListed(f)));
    if (req.kind === 'click') return input.click();
    if (req.kind === 'fill') return input.fill(o.secret ?? req.text!);
    if (req.kind === 'select') return input.select(o.secret ?? req.text!);
    if (req.kind === 'upload') return input.upload(o.file!);
    return input.press(req.key!);
  }

  private async assertListed(frame: Frame): Promise<void> {
    if (await this.takesFiles(frame)) return;
    // 스크립트가 연 빈 창에는 주소가 없다. 창을 연 화면의 출처를 이어받으므로 그것으로 본다
    if (!frame.parentFrame() && /^about:blank(?:#|$)/.test(frame.url()) && this.guard!.windowAllowed(await this.guard!.originOf(frame.page()))) return;
    throw new EngineError('outside');
  }

  private async goto(page: Page, url: string, signal: AbortSignal): Promise<void> {
    const before = this.blocks;
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAVIGATION_MS, signal });
    } catch (e) {
      if (this.blocks > before) return; // 막힌 것은 onBlocked로 알렸다
      if (signal.aborted) throw new StoppedError('이동하던 도중에 취소됨');
      throw engineError(e, 'navigation');
    }
  }

  async check(c: ProgramCheck, signal?: AbortSignal): Promise<CheckResult> {
    const until = Date.now() + this.checkMs;
    for (;;) {
      const seen = await this.look(c).catch((e) => {
        const error = engineError(e);
        // 화면이 바뀌는 사이에 읽었으면 다시 읽는다
        if (error instanceof StaleRefError && Date.now() < until) return undefined;
        throw error;
      });
      if (seen && (seen.ok || Date.now() >= until)) return seen;
      if (signal?.aborted) throw new StoppedError('취소됨');
      await sleep(100);
    }
  }

  private async look(c: ProgramCheck): Promise<CheckResult> {
    if (c.kind === 'url') {
      const url = this.currentUrl();
      return { ok: matchesPattern(url, c.pattern), actual: url };
    }
    if (c.kind === 'text') {
      const want = squash(c.value);
      const { text, missing } = await this.texts();
      // 줄의 일부만 돌려주면 비밀값이 잘려 가려지지 않으므로 줄째 돌려준다
      const lines = text.split('\n').map(squash).filter((l) => l.includes(want));
      if (lines.length === 0 && !squash(text).includes(want)) return missing ? NO_ANSWER : { ok: false, actual: '화면에 이 글자가 없음', text };
      const actual = lines[0] === undefined || lines[0].length > 1000 ? c.value : lines[0];
      const { spaced, whole, clipped } = await this.lines([actual, ...new Set(lines.slice(0, MAX_LINES))], want);
      return { ok: true, actual, ...(spaced === undefined || spaced === squash(actual) ? {} : { spaced }), ...(clipped > 0 && whole === 0 ? { clipped: true as const } : {}) };
    }
    const { frames, missing } = await this.visibleFrames(this.active());
    const looked = await Promise.all(frames.map((f) => this.run(f, { op: 'find', role: c.role, name: c.name })));
    const found = looked.flatMap((l) => l.found);
    const shown = found.filter((x) => x.visible);
    const seen = this.compare(c.state, found, shown);
    // 보이지 않는 틀에 같은 요소가 있으면 뒤집힐 답만 보지 못한 것이다. 이미 어긋난 것은 실패다
    if (missing && (seen.ok || shown.length === 0)) return NO_ANSWER;
    if (c.state === 'hidden' && seen.ok && looked.some((l) => l.receiving)) return { ok: false, actual: '화면을 아직 다 받지 못해 확인하지 못함', unseen: 'loading' };
    return seen;
  }

  private compare(state: string, found: FoundElement[], shown: FoundElement[]): CheckResult {
    if (state === 'hidden') return shown.length === 0 ? { ok: true, actual: found.length ? 'hidden' : '화면에 없음' } : { ok: false, actual: 'visible' };
    if (shown.length !== 1) return { ok: false, actual: `맞는 요소가 ${shown.length}개` };
    const [el] = shown as [(typeof shown)[number]];
    if (state.startsWith('value=')) {
      if (el.withheld) return { ok: false, actual: '비밀번호나 카드 칸의 값은 확인하지 않음', unseen: 'withheld' };
      return { ok: el.value === state.slice('value='.length), actual: el.value === undefined ? '값이 없는 요소' : `value=${el.value}` };
    }
    const actual = { visible: 'visible', checked: '', unchecked: '', enabled: '', disabled: '' } as Record<string, string>;
    actual.checked = actual.unchecked = el.checked ? 'checked' : 'unchecked';
    actual.enabled = actual.disabled = el.enabled ? 'enabled' : 'disabled';
    const now = actual[state];
    return now === undefined ? { ok: false, actual: '모르는 상태' } : { ok: now === state, actual: now };
  }

  async spaced(line: string): Promise<string | undefined> {
    const { spaced } = await this.lines([line], line);
    return spaced === squash(line) ? undefined : spaced;
  }

  /** 읽은 줄이 화면에서 어떻게 보이는지. 보이는 모양을 알리는 데만 쓰므로, 보지 못해도 판정을 바꾸지 않는다 */
  private async lines(lines: string[], want: string): Promise<PageResults['lines']> {
    const { frames } = await this.visibleFrames(this.active());
    const seen = await Promise.all(frames.map((f) => this.run(f, { op: 'lines', lines: [...new Set(lines)], want }).catch(() => undefined)));
    const known = seen.filter((x) => x !== undefined);
    const spaced = known.find((x) => x.spaced !== undefined)?.spaced;
    return { ...(spaced === undefined ? {} : { spaced }), whole: known.reduce((n, x) => n + x.whole, 0), clipped: known.reduce((n, x) => n + x.clipped, 0) };
  }

  async visibleText(): Promise<string> {
    const { text, missing } = await this.texts();
    if (missing) throw new EngineError('timeout', '답하지 않는 틀이 있음');
    return text;
  }

  private async texts(): Promise<{ text: string; missing: boolean }> {
    const { frames, missing } = await this.visibleFrames(this.active());
    return { text: (await Promise.all(frames.map((f) => this.run(f, { op: 'text' })))).join('\n'), missing };
  }

  async fieldValues(): Promise<{ ref: string; value: string }[]> {
    const page = this.active();
    const { frames: shown, missing } = await this.visibleFrames(page);
    if (missing) throw new EngineError('timeout', '답하지 않는 틀이 있음');
    const known = this.frames.get(page) ?? [page.mainFrame()];
    for (const frame of shown) if (!known.includes(frame)) known.push(frame);
    this.frames.set(page, known);
    const read = shown.map((frame) => {
      const i = known.indexOf(frame);
      return this.run(frame, { op: 'fields', prefix: i === 0 ? '' : `f${i}` });
    });
    return (await Promise.all(read)).flat();
  }

  async scene(o: { maskRefs: string[] }): Promise<Scene> {
    const main = this.active();
    const { width, height, area, inner } = await this.run(main.mainFrame(), { op: 'layout' });
    const { frames } = await this.visibleFrames(main);
    const nested = await Promise.all(frames.slice(1).map((f) => this.run(f, { op: 'layout', minArea: area / 4 }).catch(() => undefined)));
    const ratio = await main.evaluate(() => devicePixelRatio).catch((e) => { throw engineError(e); });
    const fullPage = Math.max(width, height) <= MAX_SIDE && width * height * ratio ** 2 <= MAX_PIXELS;
    const scrolls = [inner, ...nested.map((x) => x?.inner)];
    const hidden = scrolls.includes('large') ? 'inner_scroll' : scrolls.includes('small') ? 'small_scroll' : undefined;
    const size = { width, height };
    if (fullPage) {
      const png = await this.wholePage(o.maskRefs).catch((e) => {
        if (e instanceof EngineError && e.kind === 'closed') throw e;
        return undefined;
      });
      if (png) return { png, page: size, ...(hidden ? { clipped: hidden } : {}) };
    }
    const png = await this.screenshot({ ...o, hideMarks: true });
    return { png, page: size, clipped: fullPage ? 'capture_failed' : 'page_size' };
  }

  /** 창보다 긴 페이지를 찍으면 브라우저가 resize와 matchMedia의 change를 낸다. 거기에 닫히는 메뉴가 찍기 전에 사라지지 않도록 그동안 화면이 받지 못하게 한다 */
  private async wholePage(maskRefs: string[]): Promise<Buffer> {
    const page = this.active();
    const hold = (on: boolean): Promise<unknown> =>
      Promise.all(page.frames().map((f) => bounded(f.evaluate(setHold, { event: this.holdEvent, on, limit: HOLD_LIMIT_MS }), { ms: HOLD_MS }).catch(() => {})));
    await hold(true);
    try {
      return await this.screenshot({ maskRefs, hideMarks: true, fullPage: true });
    } finally {
      await hold(false);
    }
  }

  async screenshot(o: { maskRefs: string[]; hideMarks?: boolean; fullPage?: boolean }): Promise<Buffer> {
    const page = this.active();
    const known = this.frames.get(page) ?? [page.mainFrame()];
    const refs = o.maskRefs.flatMap((ref) => {
      const m = REF.exec(ref);
      const frame = m ? known[Number(m[1] ?? 0)] : undefined;
      return frame && !frame.isDetached() ? [frame.locator(`[${REF_ATTR}="${ref}"]`)] : [];
    });
    const always = page.frames().map((f) => f.locator(ALWAYS_MASKED));
    try {
      if (o.hideMarks) await bounded(page.evaluate(showOverlay, false), { ms: SCRIPT_MS });
      return await page.screenshot({ fullPage: o.fullPage ?? false, mask: [...refs, ...always], maskColor: '#333333', timeout: o.fullPage ? WHOLE_MS : SCRIPT_MS });
    } catch (e) {
      throw engineError(e);
    } finally {
      if (o.hideMarks) await bounded(page.evaluate(showOverlay, true), { ms: 1000 }).catch(() => {});
    }
  }

  currentUrl(): string {
    return this.seen.at(-1)?.url() ?? 'about:blank';
  }

  async close(): Promise<void> {
    this.closing = true;
    await this.context?.close().catch(() => {});
  }

  private active(): Page {
    const page = this.seen.at(-1);
    if (!page || this.closing) throw new EngineError('closed');
    return page;
  }

  /** 에이전트가 읽은 화면의 번호가 지금도 요소 하나를 가리킬 때만 돌려준다 */
  private async locate(ref: string): Promise<{ el: ElementHandle<HTMLElement | SVGElement>; frame: Frame }> {
    const page = this.active();
    const m = REF.exec(ref);
    const frame = m ? this.frames.get(page)?.[Number(m[1] ?? 0)] : undefined;
    if (this.readTab !== page || !frame || frame.isDetached()) throw new StaleRefError('낡은 번호');
    const found = await bounded(frame.locator(`[${REF_ATTR}="${ref}"]`).elementHandles(), { ms: SCRIPT_MS });
    if (found.length !== 1) throw new StaleRefError('낡은 번호');
    return { el: found[0] as ElementHandle<HTMLElement | SVGElement>, frame };
  }

  /** 맨 위 틀과, 화면에 보이는 끼워진 틀. 답하지 않는 틀이 있으면 missing */
  private async visibleFrames(page: Page): Promise<{ frames: Frame[]; missing: boolean }> {
    let missing = false;
    const children = page.frames().filter((f) => f !== page.mainFrame());
    const shown = await Promise.all(children.map(async (frame) => {
      try {
        const host = await bounded(frame.frameElement(), { ms: CHILD_FRAME_MS });
        if (!(await bounded(host.isVisible(), { ms: CHILD_FRAME_MS }))) return undefined;
        await bounded(frame.evaluate(() => 1), { ms: CHILD_FRAME_MS });
        return frame;
      } catch {
        if (!frame.isDetached()) missing = true;
        return undefined;
      }
    }));
    return { frames: [page.mainFrame(), ...shown.filter((f) => f !== undefined)], missing };
  }

  private async run<R extends PageRequest>(frame: Frame, request: R): Promise<PageResults[R['op']]> {
    const evaluate = (): Promise<unknown> => bounded(frame.evaluate(inPage, { request: request as PageRequest, attrs: PAGE_ATTRS }), { ms: SCRIPT_MS });
    try {
      return (await evaluate().catch((e) => {
        // 화면이 바뀌는 사이였으면 새 화면에서 한 번 더 한다
        if (engineError(e) instanceof StaleRefError && !frame.isDetached()) return evaluate();
        throw e;
      })) as PageResults[R['op']];
    } catch (e) {
      throw engineError(e);
    }
  }
}
