import type { BrowserContext, CDPSession, Page, Route } from 'playwright';
import { hostAllowed, usesPort } from '../core/hosts.js';
import { bounded } from './errors.js';

interface GuardOptions {
  hosts: string[];
  denyPorts: readonly number[];
  /** 폼의 내용이 목록 밖으로 나가는 길을 더 막는다 */
  unattended: boolean;
  onBlocked(url: string): void;
  /** 쓸 수 있는 새 탭이 열림 */
  onTab(page: Page): void;
}

interface Tab {
  /** CDP 세션이 보고 보내 준 맨 위 화면의 이동. 최근 것만 둔다. 세션이 붙기 전에 나간 요청은 여기에 없고, 거기서 리다이렉트로 이어지는 것도 세션이 보지 못한다 */
  readonly passed: Set<string>;
  /** CDP 세션이 보고 보내 준, 끼워진 틀의 GET이 아닌 문서 요청. route가 꺼내 간다. 여기에 없는 것은 어디로 넘어가는지 세션이 보지 못한다 */
  readonly posted: Set<string>;
  attached: Promise<void>;
  session?: CDPSession;
  /** 새 탭의 첫 화면. blank는 빈 화면으로 세워 둔 것이고, loading은 진짜 화면을 받는 중이다. 이때 막히면 탭을 닫는다 */
  first?: 'blank' | 'loading';
}

const SETTLE_MS = 100;
/** 화면이 방금 한 입력을 다 처리했다고 답하기를 기다리는 시간 */
const ANSWER_MS = 3_000;
const MAX_SETTLE_MS = 10_000;
/** 화면이 이동을 청한 뒤, 그 요청이나 새 탭이 나타나기를 기다리는 시간. 화면이 스스로 거둔 이동은 나타나지 않는다 */
const ASKED_EXPIRES_MS = 3_000;
const PARK_EXPIRES_MS = 10_000;
/** 지금 줄 서 있는 일이 끝난 뒤에 답한다. 화면이 시계를 바꿔 놓았을 수 있어 setTimeout은 쓰지 않는다 */
const LATER = 'new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); })';
/** 세워 두는 빈 화면. 뜬 화면이 이것인지 알아볼 표시를 넣는다 */
const BLANK_MARK = 'meta[name="qav-blank"]';
const BLANK = { status: 200, contentType: 'text/html', body: '<meta name="qav-blank">' };
/** 탭마다 기억하는 이동의 수. 버린 것의 알림이 뒤늦게 닿으면 빈 화면을 거쳐 다시 읽을 뿐이다 */
const MAX_PASSED = 20;

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const withoutHash = (url: string): string => url.split('#')[0]!;

/**
 * 창이 대상 주소 목록 밖으로 나가는 것과, 어디에서든 도구 자신의 포트로 가는 것을 막는다.
 * 첫 요청은 Playwright의 route가, 리다이렉트로 이어지는 요청은 탭마다 붙인 CDP 세션이 본다.
 * 새 탭은 CDP 세션이 붙기 전에 첫 요청이 나가므로, 빈 화면으로 세워 두었다가 붙은 뒤에 다시 읽게 한다.
 * 세션이 붙은 뒤에 나간 요청은 세션이 보내 준 다음에야 route에 닿는다. 그래서 요청이 나간 때는 지금 세션이 붙었는지가 아니라 세션이 그것을 보았는지로 안다.
 */
export class NavigationGuard {
  private readonly tabs = new WeakMap<Page, Tab>();
  /** 아직 탭으로 나타나지 않은 새 창의 요청 */
  private waiting: { url: string; blocked: boolean; posted: boolean; at: number }[] = [];
  /** 지금까지 새 화면에 닿거나 새 탭이 열린 횟수 */
  arrivals = 0;
  /** 화면이 청했지만 아직 요청이나 새 탭으로 나타나지 않은 이동. 값은 청한 시각 */
  private readonly asked = new Map<Page, number>();
  /** 창에서 도는 이동 */
  private readonly navigating = new Map<object, Page>();
  /** 막은 탭을 치우는 일. 끝나기 전에 답하면 막은 탭이 에이전트에게 보인다 */
  private readonly removing = new Set<Promise<unknown>>();

  constructor(
    private readonly context: BrowserContext,
    private readonly o: GuardOptions,
  ) {}

  async install(): Promise<void> {
    await this.context.route('**/*', (route) => this.onRequest(route).catch(() => route.abort().catch(() => {})));
    this.context.on('page', (page) => void this.onPage(page));
    await Promise.all(this.context.pages().map((page) => this.watch(page).attached));
  }

  /**
   * page에 방금 한 입력으로 생긴 이동이 새 화면에 닿거나 막히기를 기다린다. 그 전에 signal이 와서 끝을 모르면 false.
   * 컴퓨터가 바쁘면 이동이 늦게 나타난다. 화면은 이동을 청한 것을 알린 뒤에 물음에 답하므로, 답을 받으면 청한 이동이 있는지 안다.
   */
  async settle(signal: AbortSignal, page: Page): Promise<boolean> {
    const at = Date.now();
    const until = at + MAX_SETTLE_MS;
    let answered = false;
    void this.answer(page).finally(() => (answered = true));
    await sleep(SETTLE_MS);
    while (!answered && !this.moving() && !signal.aborted && Date.now() - at < ANSWER_MS) await sleep(10);
    while (this.moving() && !signal.aborted && Date.now() < until) await sleep(20);
    return !(signal.aborted && this.moving());
  }

  /** 화면이 앞의 입력과, 그 입력이 뒤로 미룬 일까지 마치고 답하기를 기다린다 */
  private async answer(page: Page): Promise<void> {
    await this.tabs.get(page)?.session?.send('Runtime.evaluate', { expression: LATER, awaitPromise: true }).catch(() => {});
  }

  /** 그만둔 이동과 받다 만 화면이 남아 다음 명령을 붙잡거나 뒤늦게 닿지 않게 한다 */
  async halt(shown?: Page): Promise<void> {
    await Promise.all([...new Set([...this.navigating.values(), ...(shown ? [shown] : [])])].map((page) => this.tabs.get(page)?.session?.send('Page.stopLoading').catch(() => {})));
  }

  private moving(): boolean {
    this.waiting = this.waiting.filter((w) => Date.now() - w.at < PARK_EXPIRES_MS);
    for (const [key, page] of this.navigating) if (page.isClosed()) this.navigating.delete(key);
    for (const [page, at] of this.asked) if (page.isClosed() || Date.now() - at > ASKED_EXPIRES_MS) this.asked.delete(page);
    return this.asked.size > 0 || this.waiting.length > 0 || this.navigating.size > 0 || this.removing.size > 0;
  }

  /** 창이 열어도 되는 주소인지. 브라우저가 스스로 띄우는 빈 화면과 오류 화면은 된다 */
  windowAllowed(url: string): boolean {
    if (/^(about|chrome-error):/.test(url)) return true;
    return hostAllowed(url.replace(/^blob:/, ''), this.o.hosts, this.o.denyPorts);
  }

  private async onRequest(route: Route): Promise<void> {
    const request = route.request();
    const url = request.url();
    let page: Page | undefined;
    let top = request.isNavigationRequest();
    try {
      const frame = request.frame();
      page = frame.page();
      if (frame.parentFrame()) top = false;
    } catch {
      // 아직 탭으로 나타나지 않은 새 창이거나 탭에 속하지 않은 요청
    }
    const sends = this.o.unattended && request.isNavigationRequest() && request.method() !== 'GET';
    if (!top) {
      const seen = sends && page !== undefined && this.watch(page).posted.delete(withoutHash(url));
      if (!usesPort(url, this.o.denyPorts) && !(sends && !(seen && this.windowAllowed(url)))) return route.continue();
      this.o.onBlocked(url);
      return route.abort('aborted');
    }
    // 감시가 붙기 전에 나간 요청은 어디로 넘어가는지 볼 수 없다. 새 창으로 보내는 폼이 그렇다
    const unwatched = sends && !(page && this.watch(page).passed.has(withoutHash(url)));
    const blocked = !this.windowAllowed(url) || unwatched;
    if (blocked) this.o.onBlocked(url);
    if (unwatched && page && /^(about:|$)/.test(page.url())) this.remove(page.close());
    if (!page) {
      const posted = !blocked && request.method() !== 'GET';
      this.asked.clear();
      this.waiting.push({ url: withoutHash(url), blocked, posted, at: Date.now() });
      return posted ? route.continue() : route.fulfill(BLANK); // 보낸 것은 다시 읽게 할 수 없다. 탭이 나타나면 도착한 주소를 본다
    }
    if (blocked) return route.abort('aborted');
    const tab = this.watch(page);
    // 붙기 전에 나간 것과 같은 주소의 이동을 세션이 뒤에 보았다면, 그 이동이 시작될 때 브라우저가 앞의 것을 거두었다
    if (tab.passed.has(withoutHash(url)) || request.method() !== 'GET') return route.continue();
    await tab.attached;
    tab.first = 'blank';
    return route.fulfill(BLANK);
  }

  /** 화면을 그린 쪽의 출처. 화면의 스크립트가 속일 수 없게 브라우저에 묻는다. 알 수 없으면 빈 글 */
  async originOf(page: Page): Promise<string> {
    const session = this.tabs.get(page)?.session;
    if (!session) return '';
    const { frameTree } = await bounded(session.send('Page.getFrameTree'), { ms: ANSWER_MS });
    return frameTree.frame.securityOrigin;
  }

  private async onPage(page: Page): Promise<void> {
    this.asked.clear(); // 어느 탭이 연 것인지는 가리지 않는다. 여기서부터는 새 탭을 본다
    const url = withoutHash(page.url());
    // 보낸 것은 리다이렉트로 이미 다른 주소에 닿아 있을 수 있다
    const first = this.waiting.find((w) => w.url === url) ?? this.waiting.find((w) => w.posted);
    const done = (): void => void (this.waiting = this.waiting.filter((w) => w !== first));
    if (first?.blocked) {
      await page.close().catch(() => {});
      return done();
    }
    const tab = this.watch(page);
    if (first?.posted) tab.first = 'loading';
    if (this.escaped(page, tab)) return done();
    this.arrivals++;
    this.o.onTab(page);
    await tab.attached;
    if (first?.posted) {
      await page.waitForLoadState('domcontentloaded', { timeout: PARK_EXPIRES_MS }).catch(() => {});
      this.escaped(page, tab); // 지켜보기를 붙이는 사이에 나갔을 수 있다
    } else if (first) {
      await this.reload(page, tab);
    }
    done();
  }

  /** 미리 막지 못한 길로 목록 밖에 나가 있으면 알리고, 새 탭이면 닫고 쓰던 탭이면 빈 화면으로 돌린다 */
  private escaped(page: Page, tab: Tab): boolean {
    if (page.isClosed() || this.windowAllowed(page.url() || 'about:blank')) return false;
    this.o.onBlocked(page.url());
    this.remove(tab.first === 'loading' ? page.close() : page.goto('about:blank'));
    return true;
  }

  private remove(work: Promise<unknown>): void {
    const removing = work.catch(() => {}).finally(() => this.removing.delete(removing));
    this.removing.add(removing);
  }

  private async reload(page: Page, tab: Tab): Promise<void> {
    tab.first = 'loading';
    const moved = page.waitForEvent('framenavigated', { timeout: PARK_EXPIRES_MS, predicate: (f) => f === page.mainFrame() }).catch(() => {});
    // 빈 화면을 받을 이동을 다른 이동이 거두었으면 지금 뜬 것은 진짜 화면이다. 다시 읽으면 보낸 폼이 또 나간다
    const parked = await page.evaluate((mark) => !!document.querySelector(mark) && (location.reload(), true), BLANK_MARK).catch(() => true);
    if (!parked) {
      if (tab.first === 'loading') delete tab.first;
      return;
    }
    await Promise.race([moved, new Promise<void>((r) => page.once('close', () => r()))]);
  }

  private watch(page: Page): Tab {
    const known = this.tabs.get(page);
    if (known) return known;
    const tab: Tab = { passed: new Set(), posted: new Set(), attached: Promise.resolve() };
    this.tabs.set(page, tab);
    page.on('request', (r) => {
      if (!r.isNavigationRequest() || r.frame() !== page.mainFrame()) return;
      this.asked.delete(page);
      this.navigating.set(r, page);
    });
    page.on('requestfailed', (r) => void this.navigating.delete(r));
    page.on('requestfinished', (r) => void this.navigating.delete(r));
    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame()) return;
      this.arrivals++;
      this.asked.delete(page);
      for (const [key, owner] of this.navigating) if (owner === page) this.navigating.delete(key);
      if (this.escaped(page, tab)) return;
      if (tab.first === 'blank') {
        void this.reload(page, tab);
      } else {
        delete tab.first;
      }
    });
    tab.attached = this.attach(page, tab).catch(() => {});
    return tab;
  }

  private pass(tab: Tab, url: string): void {
    tab.passed.delete(url); // 다시 본 것은 맨 뒤로 보낸다
    tab.passed.add(url);
    if (tab.passed.size > MAX_PASSED) tab.passed.delete(tab.passed.values().next().value!);
  }

  /** 리다이렉트로 이어지는 요청까지 보는 CDP 세션을 붙인다 */
  private async attach(page: Page, tab: Tab): Promise<void> {
    const session = await this.context.newCDPSession(page);
    tab.session = session;
    // 창의 번호가 곧 맨 위 틀의 번호다. 화면 쪽에 묻는 명령은 이동하는 도중에 답이 오지 않아, 이동을 붙잡은 채 기다리면 서로 멈춘다
    const { targetInfo: { targetId: mainFrame } } = await session.send('Target.getTargetInfo');
    session.on('Page.frameRequestedNavigation', ({ frameId, url }) => {
      if (frameId === mainFrame && /^https?:/i.test(url)) this.asked.set(page, Date.now());
    });
    session.on('Page.windowOpen', () => void this.asked.set(page, Date.now()));
    session.on('Fetch.requestPaused', ({ requestId, frameId, resourceType, networkId, redirectedRequestId, request: { url, method } }) => {
      const top = resourceType === 'Document' && frameId === mainFrame;
      const sends = this.o.unattended && !top && resourceType === 'Document' && method !== 'GET';
      const blocked = top || sends ? !this.windowAllowed(url) : usesPort(url, this.o.denyPorts);
      if (!blocked) {
        // 다운로드도 맨 위 화면의 문서로 오지만 앞의 이동을 거두지 않는다. networkId가 없는 것으로 가린다. Playwright도 그런 요청은 route에 넘기지 않는다
        if (top && networkId) this.pass(tab, withoutHash(url));
        if (sends && !redirectedRequestId) tab.posted.add(withoutHash(url)); // 넘어간 것은 route에 닿지 않는다
        return void session.send('Fetch.continueRequest', { requestId }).catch(() => {});
      }
      this.o.onBlocked(url);
      session.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' }).catch(() => {});
      if (top && tab.first === 'loading') this.remove(page.close()); // 새 탭이 한 번도 화면을 띄우지 못했다
    });
    session.send('Page.enable').catch(() => {}); // 화면 쪽의 명령이라 답을 기다리지 않는다
    await session.send('Fetch.enable', {
      patterns: [{ urlPattern: '*', resourceType: 'Document' }, ...this.o.denyPorts.map((port) => ({ urlPattern: `*:${port}/*` }))],
    });
  }
}
