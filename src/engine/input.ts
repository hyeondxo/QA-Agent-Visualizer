import type { ElementHandle, FileChooser, Frame, Page } from 'playwright';
import type { ActionRequest } from '../core/types.js';
import { bounded, engineError, EngineError, PausedError, StoppedError } from './errors.js';
import type { PerformOptions, PerformResult, UploadFile } from './engine.js';
import { SECRET_ATTR } from './page-script.js';

type Handle = ElementHandle<HTMLElement | SVGElement>;

const READY_MS = 10_000;
/** 관문 뒤에 쓰는 시간 제한. 준비가 끝난 뒤이므로 짧다 */
const NOW_MS = 2_000;
/** 이보다 긴 글은 몇 글자씩 묶어 넣는다. 묶음마다 관문을 지난다 */
const MAX_PIECES = 200;
/** 글자를 하나씩 넣을 수 없어 한 번에 값을 정하는 칸 */
const WHOLE = new Set(['color', 'date', 'time', 'datetime-local', 'month', 'week', 'range']);
const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv', json: 'application/json', zip: 'application/zip',
};

/** 끼워진 틀의 주소. about:srcdoc은 품은 화면이 쓴 것이므로 그 화면의 주소로 본다. about:blank는 다른 틀도 그릴 수 있어 그대로 둔다 */
export function frameAddress(frame: Frame): string {
  let at: Frame | null = frame;
  while (at?.url() === 'about:srcdoc') at = at.parentFrame();
  return (at ?? frame).url();
}

/**
 * 틀의 화면을 허용된 사이트가 그렸는지. 주소가 없는 틀(about:blank, blob:null, data: 등)은 그 주소만으로는 알 수 없어 품은 화면들을 본다.
 * 품은 화면이 모두 허용돼도, 목록 밖의 사이트가 제 틀을 빈 화면으로 옮긴 것일 수 있다. 그런 틀은 품은 화면이 들여다보지 못한다.
 */
export async function frameAllowed(frame: Frame, allowed: (url: string) => boolean): Promise<boolean> {
  const web = (f: Frame): string | undefined => /^(?:blob:)?(https?:.*)$/is.exec(f.url())?.[1];
  const own = web(frame);
  if (own !== undefined) return allowed(own);
  const parent = frame.parentFrame();
  if (!parent) return false;
  for (let at: Frame | null = parent; at; at = at.parentFrame()) {
    const url = web(at);
    if (url === undefined ? !at.parentFrame() : !allowed(url)) return false;
  }
  if (!(await frameAllowed(parent, allowed))) return false;
  // srcdoc은 품은 화면만 쓸 수 있다
  if (/^about:srcdoc(?:#|$)/.test(frame.url())) return true;
  return (await frame.frameElement()).evaluate((el) => (el as HTMLIFrameElement).contentDocument !== null);
}

interface Point {
  x: number;
  y: number;
}

/** frame 안에 끼워진 틀 가운데 fits인 것을 끝까지 따라간다. 틀의 요소에서 바깥으로 살피므로 닫힌 shadow DOM 안에 있어도 안다 */
async function innermost(frame: Frame, fits: (el: ElementHandle) => Promise<boolean>): Promise<Frame> {
  // 목록은 한 번만 읽는다. 보는 사이에 틀이 생기거나 없어져도 답과 틀이 어긋나지 않는다
  const children = frame.childFrames();
  const inside = await Promise.all(children.map(async (child) => {
    try {
      return await fits(await child.frameElement());
    } catch (e) {
      if (child.isDetached()) return false; // 보는 사이에 없어진 틀은 받지 못한다
      throw e;
    }
  }));
  const next = children[inside.indexOf(true)];
  return next ? innermost(next, fits) : frame;
}

/** 글쇠를 받을 틀. 끼워진 틀에 초점이 있으면 그 틀이다 */
export const focusedFrame = (frame: Frame): Promise<Frame> => innermost(frame, (el) => el.evaluate((node) => {
  for (let at = node as Element; ;) {
    const root = at.getRootNode() as Document | ShadowRoot;
    if (root.activeElement !== at) return false;
    if (!(root instanceof ShadowRoot)) return true;
    at = root.host;
  }
}));

/** 창의 그 자리를 누르면 받을 틀 */
export const frameAt = (frame: Frame, point: Point): Promise<Frame> => innermost(frame, async (el) => {
  const box = await el.boundingBox();
  if (!box || box.width === 0 || box.height === 0) return false;
  const [x, y] = [(point.x - box.x) / box.width, (point.y - box.y) / box.height];
  if (x < 0 || y < 0 || x > 1 || y > 1) return false;
  // 다른 것이 덮고 있으면 틀이 받지 않는다
  return el.evaluate((node, at) => {
    const r = (node as Element).getBoundingClientRect();
    return ((node as Element).getRootNode() as Document | ShadowRoot).elementFromPoint(r.left + at.x * r.width, r.top + at.y * r.height) === node;
  }, { x, y });
});

/** 준비한 뒤 관문을 지나 그 자리에서 입력한다. 일시중지면 재개를 기다렸다가 준비부터 다시 한다 */
export async function whenAllowed<P, T>(o: PerformOptions, address: () => string, prepare: () => Promise<P>, input: (prepared: P) => Promise<T>): Promise<T> {
  for (;;) {
    const prepared = await prepare();
    try {
      o.beforeInput(address());
    } catch (e) {
      if (!(e instanceof PausedError)) throw e;
      await o.resumed();
      continue;
    }
    return input(prepared);
  }
}

/** 요소가 입력을 받을 수 있을 때까지 기다린 뒤, 관문을 지나 바로 입력한다 */
export class Input {
  constructor(
    private readonly page: Page,
    private readonly frame: Frame,
    private readonly el: Handle,
    private readonly o: PerformOptions,
    /** 파일을 넘겨도 되는 틀인지 */
    private readonly takesFiles: (frame: Frame) => Promise<boolean>,
    /** 입력해도 되는 틀이 아니면 던진다. 없으면 어느 틀이든 된다 */
    private readonly assertListed?: (frame: Frame) => Promise<void>,
  ) {}

  /** 할 수 없는 요소면 준비를 기다리지 않고 바로 알린다. 기다린 뒤에 보면 조작 실수가 사이트의 실패로 남는다 */
  private async require(fits: (el: Element) => boolean): Promise<void> {
    if (!(await this.el.evaluate(fits))) throw new EngineError('wrong_element');
  }

  async click(): Promise<void> {
    if (!this.assertListed) return this.pass(() => this.clickPoint(), (at) => this.page.mouse.click(at.x, at.y));
    // Playwright가 미리 눌러 보는 것은 다른 사이트의 틀에는 진짜로 눌린다. 그 틀에는 가로채는 것이 없다
    await this.pass(() => this.hovered(), async () => {
      await this.page.mouse.down();
      await this.page.mouse.up();
    });
  }

  /** 누를 자리에 커서를 올려 두고, 그대로 누르면 이 요소가 받을 때까지 기다린다. 커서가 닿자 화면이 그 자리에 다른 틀을 옮겨 놓을 수 있어 올린 뒤에 다시 본다 */
  private async hovered(): Promise<void> {
    for (const state of ['visible', 'enabled', 'stable'] as const) await this.ready(() => this.el.waitForElementState(state, this.limits()), 'not_ready');
    await this.ready(() => this.el.scrollIntoViewIfNeeded(this.limits()), 'not_ready');
    const until = Date.now() + READY_MS;
    for (let tries = 0; ; tries++) {
      this.assertGoing();
      const at = await this.point();
      if (await this.receives(at)) {
        await this.page.mouse.move(at.x, at.y);
        if (await this.receives(at)) return;
      }
      if (Date.now() > until) throw new EngineError('not_ready');
      // 이미 창 안에 있으면 위의 스크롤은 아무것도 하지 않는다. 고정된 막대에 가려졌을 수 있어 자리를 바꿔 가며 다시 본다
      const block = (['center', 'end', 'start'] as const)[tries % 3]!;
      await this.el.evaluate((el, to) => el.scrollIntoView({ block: to, inline: to, behavior: 'instant' }), block);
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  /** 그 자리를 누르면 이 요소나 그 안의 것이 받는지. 입력하면 안 되는 틀이 받으면 던진다 */
  private async receives(at: Point): Promise<boolean> {
    const receiver = await frameAt(this.page.mainFrame(), at);
    await this.assertListed!(receiver);
    let inside: Frame | null = receiver;
    while (inside && inside !== this.frame) inside = inside.parentFrame();
    const box = await this.el.boundingBox();
    if (!inside || !box) return false;
    return this.el.evaluate((el, by) => {
      const r = el.getBoundingClientRect();
      const [x, y] = [r.left + by.x * r.width, r.top + by.y * r.height];
      for (let node: Element = el; ;) {
        const root = node.getRootNode() as Document | ShadowRoot;
        if (!node.contains(root.elementFromPoint(x, y))) return false;
        if (!(root instanceof ShadowRoot)) return true;
        node = root.host;
      }
    }, { x: (at.x - box.x) / box.width, y: (at.y - box.y) / box.height });
  }

  /** 글쇠는 고른 요소가 아니라 초점이 있는 틀이 받는다 */
  private async assertFocusListed(): Promise<void> {
    if (this.assertListed) await this.assertListed(await focusedFrame(this.page.mainFrame()));
  }

  async fill(text: string): Promise<PerformResult> {
    const chars = await this.pass(() => this.fillable(text), async ({ whole, multiline }) => {
      if (whole) {
        await this.el.fill(text, { force: true, timeout: NOW_MS });
        return undefined;
      }
      await this.el.evaluate((el) => {
        (el as HTMLElement).focus();
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.select();
        else getSelection()?.selectAllChildren(el);
      });
      return [...(multiline ? text : text.replace(/[\r\n]+/g, ' '))];
    });
    if (chars) await this.type(chars);
    return this.compare(chars ? chars.join('') : text);
  }

  /** 글을 넣을 수 있는 칸이 될 때까지 기다리고, 어떻게 넣을지 정한다 */
  private async fillable(text: string): Promise<{ whole: boolean; multiline: boolean }> {
    await this.require((el) => {
      if (el instanceof HTMLInputElement) return !/^(checkbox|radio|file|button|submit|reset|image|hidden)$/.test(el.type);
      return el instanceof HTMLTextAreaElement || (el instanceof HTMLElement && el.isContentEditable);
    });
    await this.ready(() => this.el.waitForElementState('editable', this.limits()), 'not_ready');
    await this.ready(() => this.el.scrollIntoViewIfNeeded(this.limits()), 'not_ready');
    const field = await this.el.evaluate((el) => ({ tag: el.tagName, type: el instanceof HTMLInputElement ? el.type : '' }));
    // 틀린 값은 브라우저가 말없이 빈 칸으로 바꾸므로, 넣기 전에 같은 종류의 칸으로 시험해 본다
    if (WHOLE.has(field.type) && !(await this.el.evaluate(accepts, text))) throw new EngineError('bad_value');
    if (this.o.secret !== undefined) await this.markSecret();
    return { whole: WHOLE.has(field.type), multiline: field.tag !== 'INPUT' };
  }

  private async type(chars: string[]): Promise<void> {
    if (chars.length === 0) return this.pass(() => this.assertFocused(), () => this.page.keyboard.press('Delete'));
    const size = Math.ceil(chars.length / MAX_PIECES);
    for (let i = 0; i < chars.length; i += size) {
      const piece = chars.slice(i, i + size).join('');
      // 앞의 글자 때문에 초점이 옮겨 갔으면, 남은 글자(비밀값일 수 있다)가 다른 칸에 들어간다
      await this.pass(() => this.assertFocused(), () =>
        size > 1 || piece === '\t' ? this.page.keyboard.insertText(piece) : this.page.keyboard.type(piece));
    }
  }

  /** 칸에 든 값이 넣은 글과 같은지 본다. 칸이 없어졌거나 답하지 않으면 모르는 것으로 둔다 */
  private async compare(text: string): Promise<PerformResult> {
    const same = this.el.evaluate((el, want) => {
      if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return true;
      const plain = (s: string): string => s.replace(/\r\n?/g, '\n');
      return plain(el.value) === plain(want) || (el.type === 'color' && el.value === want.toLowerCase());
    }, text);
    const matched = await bounded(same, { ms: NOW_MS, signal: this.o.signal }).catch(() => true);
    return matched ? {} : { valueMatched: false };
  }

  async select(text: string): Promise<void> {
    await this.pass(() => this.optionIndex(text), async (index) => void (await this.el.selectOption({ index }, { force: true, timeout: NOW_MS })));
  }

  private async optionIndex(text: string): Promise<number> {
    await this.require((el) => el instanceof HTMLSelectElement);
    await this.ready(() => this.el.waitForElementState('enabled', this.limits()), 'not_ready');
    const until = Date.now() + READY_MS;
    let value: string | null;
    for (;;) {
      this.assertGoing();
      value = await this.el.evaluate((el, want) => {
        if (!(el instanceof HTMLSelectElement)) return null;
        const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();
        const options = [...el.options].filter((x) => !x.disabled);
        return String([...el.options].indexOf((options.find((x) => squash(x.label) === squash(want)) ?? options.find((x) => x.value === want))!));
      }, text);
      if (value === null) throw new EngineError('wrong_element');
      if (value !== '-1') break;
      if (Date.now() > until) throw new EngineError('bad_value');
      await new Promise((r) => setTimeout(r, 100));
    }
    if (this.o.secret !== undefined) await this.markSecret();
    return Number(value);
  }

  async press(key: string): Promise<void> {
    // 초점을 받지 못하는 요소면 키가 다른 곳으로 간다
    await this.require((el) => {
      const active = (el.getRootNode() as Document | ShadowRoot).activeElement;
      return (el as HTMLElement).tabIndex >= 0 || el.hasAttribute('tabindex') || (el as HTMLElement).isContentEditable
        || el.shadowRoot?.delegatesFocus === true || (active !== null && active !== document.body && el.contains(active));
    });
    for (;;) {
      await this.pass(() => this.ready(() => this.el.waitForElementState('enabled', this.limits()), 'not_ready'), () => this.el.focus());
      await this.assertFocusListed();
      try {
        this.o.beforeInput(frameAddress(this.frame));
      } catch (e) {
        if (!(e instanceof PausedError)) throw e;
        await this.o.resumed(); // 그 사이에 초점이 옮겨 갔을 수 있어 초점부터 다시 둔다
        continue;
      }
      return this.page.keyboard.press(key);
    }
  }

  async upload(file: UploadFile): Promise<void> {
    const extension = file.name.split('.').pop()!.toLowerCase();
    const payload = { name: file.name, mimeType: MIME[extension] ?? 'application/octet-stream', buffer: file.content };
    const input = await this.el.evaluateHandle((el) => (el instanceof HTMLLabelElement ? el.control : el));
    const direct = input.asElement() as Handle | null;
    if (direct && (await direct.evaluate((el) => el instanceof HTMLInputElement && el.type === 'file'))) {
      return this.pass(
        async () => {
          await this.assertTakesFiles(this.frame);
          await this.ready(() => direct.waitForElementState('enabled', this.limits()), 'not_ready');
        },
        () => direct.setInputFiles(payload, { timeout: READY_MS }),
      );
    }
    const chooser = await this.openChooser();
    if (!chooser) throw new EngineError('wrong_element');
    // 누른 버튼이 다른 틀의 파일 칸을 열었을 수 있다. 그 칸이 든 틀에 넘어간다
    const owner = await chooser.element().ownerFrame();
    await this.pass(() => this.assertTakesFiles(owner), () => chooser.setFiles(payload, { timeout: READY_MS }));
  }

  /**
   * 파일 칸을 숨기고 버튼으로 여는 화면. 고르는 창은 뜨지 않고 여기로 온다.
   * 가로채기를 켜자마자 누르면 브라우저가 창의 신호를 잃을 때가 있어, 준비하기 전에 먼저 켠다.
   */
  private async openChooser(): Promise<FileChooser | undefined> {
    let arrived = (_: FileChooser): void => {};
    const listener = (chooser: FileChooser): void => arrived(chooser);
    const release = (): void => void this.page.off('filechooser', listener);
    // 일시중지한 동안에는 사람이 직접 파일을 고를 수 있게 놓아준다
    const o = { ...this.o, resumed: () => (release(), this.o.resumed()) };
    try {
      return await whenAllowed(o, () => frameAddress(this.frame), () => {
        this.page.on('filechooser', listener);
        return this.clickPoint();
      }, async (at) => {
        const choosing = new Promise<FileChooser>((r) => (arrived = r));
        await this.page.mouse.click(at.x, at.y);
        return bounded(choosing, { ms: NOW_MS, signal: this.o.signal }).catch((e) => {
          if (e instanceof StoppedError) throw e;
          return undefined;
        });
      });
    } finally {
      release();
    }
  }

  /** 누를 자리. 보이고, 켜져 있고, 움직임이 멎고, 다른 것에 가려지지 않을 때까지 기다린다 */
  private async clickPoint(): Promise<Point> {
    await this.ready(() => this.el.waitForElementState('visible', this.limits()), 'not_ready');
    await this.ready(() => this.el.scrollIntoViewIfNeeded(this.limits()), 'not_ready');
    const offset = await this.offset();
    const position = { x: offset.x - offset.left, y: offset.y - offset.top };
    await this.ready(() => this.el.click({ trial: true, position, ...this.limits() }), 'not_ready');
    return this.point(offset);
  }

  /** 요소의 어디를 누를지. 여러 줄로 나뉜 링크는 전체의 가운데가 빈 곳일 수 있어 첫 조각의 가운데를 누른다 */
  private offset(): Promise<Point & { left: number; top: number }> {
    return this.el.evaluate((el) => {
      const whole = el.getBoundingClientRect();
      const r = [...el.getClientRects()].find((x) => x.width > 0 && x.height > 0) ?? whole;
      const clamp = (a: number, b: number, max: number): number => (Math.max(a, 0) + Math.min(b, max)) / 2;
      return { x: clamp(r.left, r.right, innerWidth) - whole.left, y: clamp(r.top, r.bottom, innerHeight) - whole.top, left: el.clientLeft, top: el.clientTop };
    });
  }

  /** 그 자리의 창에서의 좌표 */
  private async point(offset?: Point): Promise<Point> {
    const by = offset ?? await this.offset();
    const box = await this.el.boundingBox();
    if (!box) throw new EngineError('not_ready');
    return { x: box.x + by.x, y: box.y + by.y };
  }

  /** 기다리는 도중에 멈추면 바로 그만둔다 */
  private async ready(wait: () => Promise<unknown>, kind: 'not_ready'): Promise<void> {
    this.assertGoing();
    try {
      await wait();
    } catch (e) {
      this.assertGoing();
      throw engineError(e, kind);
    }
    this.assertGoing();
  }

  private async assertTakesFiles(frame: Frame | null): Promise<void> {
    if (!frame || !(await this.takesFiles(frame))) throw new EngineError('outside');
  }

  private limits(): { timeout: number; signal: AbortSignal } {
    return { timeout: READY_MS, signal: this.o.signal };
  }

  private assertGoing(): void {
    if (this.o.signal.aborted) throw new StoppedError('취소됨');
  }

  private pass<P, T>(prepare: () => Promise<P>, input: (prepared: P) => Promise<T>): Promise<T> {
    return whenAllowed(this.o, () => frameAddress(this.frame), prepare, input);
  }

  private async markSecret(): Promise<void> {
    await this.el.evaluate((el, name) => el.setAttribute(name, ''), SECRET_ATTR);
  }

  /** 글자를 받을 곳이 아직 이 요소인지. 끼워진 틀이면 바깥의 틀들도 그 틀에 초점이 있어야 한다 */
  private async assertFocused(): Promise<void> {
    const focused = (el: Element): boolean => {
      const active = (el.getRootNode() as Document | ShadowRoot).activeElement;
      return active === el || (active !== null && el.contains(active));
    };
    let ok = await this.el.evaluate(focused);
    for (let frame: Frame = this.frame; ok && frame.parentFrame(); frame = frame.parentFrame()!) {
      ok = await (await frame.frameElement()).evaluate(focused as (el: Node) => boolean);
    }
    if (!ok) throw new EngineError('focus_moved');
    // 품은 칸이면 안쪽의 틀에 초점이 있어도 위에서 맞다고 한다
    await this.assertFocusListed();
  }
}

/** 브라우저 안에서 돈다 */
function accepts(el: Element, text: string): boolean {
  const probe = document.createElement('input');
  probe.type = (el as HTMLInputElement).type;
  probe.value = text;
  return probe.value.toLowerCase() === text.toLowerCase();
}

/** 요소가 없는 액션. 이동이나 탭 바꾸기는 엔진이 직접 한다 */
export function needsElement(req: ActionRequest): boolean {
  return req.kind !== 'goto' && req.kind !== 'tab' && req.ref !== undefined;
}
