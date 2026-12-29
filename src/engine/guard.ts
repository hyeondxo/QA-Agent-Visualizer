import type { BrowserContext, CDPSession, Page, Route } from 'playwright';
import { hostAllowed, usesPort } from '../core/hosts.js';

interface GuardOptions {
  hosts: string[];
  denyPorts: readonly number[];
  onBlocked(url: string): void;
  /** 쓸 수 있는 새 탭이 열림 */
  onTab(page: Page): void;
}

interface Tab {
  /** 리다이렉트까지 볼 준비가 됐으면 true */
  ready: boolean;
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
const BLANK = { status: 200, contentType: 'text/html', body: '' };

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const withoutHash = (url: string): string => url.split('#')[0]!;

/**
 * 창이 대상 주소 목록 밖으로 나가는 것과, 어디에서든 도구 자신의 포트로 가는 것을 막는다.
 * 첫 요청은 Playwright의 route가, 리다이렉트로 이어지는 요청은 탭마다 붙인 CDP 세션이 본다.
 * 새 탭은 CDP 세션이 붙기 전에 첫 요청이 나가므로, 빈 화면으로 세워 두었다가 붙은 뒤에 다시 읽게 한다.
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
    if (!top) {
      if (!usesPort(url, this.o.denyPorts)) return route.continue();
      this.o.onBlocked(url);
      return route.abort('aborted');
    }
    const blocked = !this.windowAllowed(url);
    if (blocked) this.o.onBlocked(url);
    if (!page) {
      const posted = !blocked && request.method() !== 'GET';
      this.asked.clear();
      this.waiting.push({ url: withoutHash(url), blocked, posted, at: Date.now() });
      return posted ? route.continue() : route.fulfill(BLANK); // 보낸 것은 다시 읽게 할 수 없다. 탭이 나타나면 도착한 주소를 본다
    }
    if (blocked) return route.abort('aborted');
    const tab = this.watch(page);
    if (tab.ready || request.method() !== 'GET') return route.continue();
    await tab.attached;
    tab.first = 'blank';
    return route.fulfill(BLANK);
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
    await page.evaluate(() => location.reload()).catch(() => {});
    await Promise.race([moved, new Promise<void>((r) => page.once('close', () => r()))]);
  }

  private watch(page: Page): Tab {
    const known = this.tabs.get(page);
    if (known) return known;
    const tab: Tab = { ready: false, attached: Promise.resolve() };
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
    tab.attached = this.attach(page, tab).then(() => void (tab.ready = true), () => {});
    return tab;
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
    session.on('Fetch.requestPaused', ({ requestId, frameId, resourceType, request: { url } }) => {
      const top = resourceType === 'Document' && frameId === mainFrame;
      const blocked = top ? !this.windowAllowed(url) : usesPort(url, this.o.denyPorts);
      if (!blocked) return void session.send('Fetch.continueRequest', { requestId }).catch(() => {});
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
