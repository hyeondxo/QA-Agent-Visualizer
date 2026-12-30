import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright';
import type { BrowserContext, Page } from 'playwright';
import { homeDir } from '../core/paths.js';
import { UI_HEADER } from './auth.js';
import type { RecordPage } from './host.js';

const WIDTH = 400;
const PROFILE_PREFIX = 'qav-panel-';

/** 앞의 데몬이 갑자기 죽어 남은 패널의 임시 프로필을 지운다. 데몬 잠금을 쥔 뒤에만 부른다 */
export async function clearPanelProfiles(): Promise<void> {
  await Promise.all(readdirSync(homeDir()).filter((name) => name.startsWith(PROFILE_PREFIX)).map((name) => remove(join(homeDir(), name))));
}

/**
 * 닫히는 브라우저가 아직 파일을 쓰고 있을 수 있다. 다 지운 뒤에 폴더째 다시 만들기도 하므로 잠깐 뒤에 한 번 더 본다.
 * 끝내 지우지 못해도 던지지 않고 종류만 로그에 남긴다. 다음에 데몬이 뜰 때 다시 지운다
 */
async function remove(dir: string): Promise<void> {
  try {
    for (let i = 0; i < 5; i++) {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      await sleep(100);
      if (!existsSync(dir)) return;
    }
    console.error('패널의 임시 프로필을 지우지 못함: 다시 생김');
  } catch (e) {
    const { code, name } = e as NodeJS.ErrnoException;
    console.error(`패널의 임시 프로필을 지우지 못함: ${code ?? name}`);
  }
}

/**
 * 사람이 보는 패널 창. 대상 브라우저와 프로필이 다른 따로 된 브라우저다.
 * 화면용 열쇠값은 프로세스 인자, 주소, 디스크에 남는 쿠키에 싣지 않고, 이 창이 데몬에 보내는 요청에 데몬이 머리말로 붙인다.
 */
export class PanelWindow {
  private context: BrowserContext | undefined;
  private panel: Page | undefined;
  private record: Page | undefined;
  private opening: Promise<void> | undefined;
  /** 닫힌 창의 프로필을 지우는 일 */
  private removing: Promise<void> | undefined;

  constructor(private readonly o: { port: number; uiToken: string; headless?: boolean; channel?: string }) {}

  open(): Promise<void> {
    this.opening ??= this.show().finally(() => (this.opening = undefined));
    return this.opening;
  }

  async close(): Promise<void> {
    await this.context?.close().catch(() => {});
    await this.removing;
  }

  /** 전체 기록 창. 패널과 같은 브라우저에 열어, 데몬이 붙이는 머리말을 함께 쓴다. 지난 주행을 보던 창이면 지금 주행으로 돌린다. 모아 보기도 이 창에 연다 */
  async openRecord(name: RecordPage = 'record'): Promise<void> {
    if (!this.context) return;
    const url = `${this.origin}/${name}.html`;
    const page = this.recordPage() ?? (this.record = await this.context.newPage());
    if (page.url() !== url) await page.goto(url);
    await page.bringToFront();
  }

  /** 시험에서 창 안을 볼 때 쓴다 */
  page(): Page | undefined {
    return this.context && !this.panel?.isClosed() ? this.panel : undefined;
  }

  recordPage(): Page | undefined {
    return this.context && !this.record?.isClosed() ? this.record : undefined;
  }

  private get origin(): string {
    return `http://127.0.0.1:${this.o.port}`;
  }

  private async show(): Promise<void> {
    const shown = this.page();
    if (shown) return shown.bringToFront();
    await this.close(); // macOS에서는 창을 닫아도 브라우저가 남는다
    const { origin } = this;
    const url = `${origin}/panel.html`;
    const profile = mkdtempSync(join(homeDir(), PROFILE_PREFIX));
    const context = await chromium.launchPersistentContext(profile, {
      headless: this.o.headless ?? false,
      channel: this.o.channel,
      viewport: null,
      chromiumSandbox: true,
      args: [`--app=${url}`, `--window-size=${WIDTH},900`],
    }).catch(async (e) => {
      await remove(profile);
      throw e;
    });
    this.context = context;
    context.on('close', () => {
      if (this.context === context) this.context = undefined;
      this.removing = remove(profile);
    });
    // 이 창은 데몬하고만 이야기한다. 스크립트로도 다른 곳에 가거나 요청을 보낼 수 없다
    await context.route('**/*', async (route) => {
      const to = new URL(route.request().url());
      if (to.origin !== origin) return route.abort('aborted').catch(() => {}); // 보던 화면이 그대로 남는다
      const headers = to.pathname.startsWith('/ui/') ? { ...route.request().headers(), [UI_HEADER]: this.o.uiToken } : undefined;
      return route.continue(headers ? { headers } : {}).catch(() => {});
    });
    const page = context.pages()[0] ?? (await context.newPage());
    this.panel = page;
    await page.goto(url);
    await this.placeRight(context, page).catch(() => {}); // 자리를 옮기지 못해도 쓸 수 있다
  }

  /** 화면의 오른쪽 끝에 세로로 길게 둔다 */
  private async placeRight(context: BrowserContext, page: Page): Promise<void> {
    if (this.o.headless) return;
    const area = await page.evaluate(() => ({ width: screen.availWidth, height: screen.availHeight }));
    const session = await context.newCDPSession(page);
    const { windowId } = await session.send('Browser.getWindowForTarget');
    await session.send('Browser.setWindowBounds', { windowId, bounds: { left: area.width - WIDTH, top: 0, width: WIDTH, height: area.height } });
    await session.detach();
  }
}
