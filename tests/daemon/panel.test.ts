import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { homeDir } from '../../src/core/paths.js';
import { isolateHome, sleep } from './helpers.js';
import { descendants } from './processes.js';
import { config, daemon } from './server-helpers.js';

/** 진짜 패널 창을 보이지 않게 띄워 본다 */
isolateHome();

describe('패널 창', () => {
  it('패널은 스크립트로도 다른 주소에 갈 수 없고 요청도 보내지 못한다', async () => {
    const { d, agent } = await daemon({ panel: true });
    await agent('panel', {});
    const heads: IncomingHttpHeaders[] = [];
    const other = createServer((req, res) => (heads.push(req.headers), res.end())).listen(0, '127.0.0.1');
    await once(other, 'listening');
    const { port } = other.address() as AddressInfo;
    const page = d.panel!.page()!;
    const before = page.url();
    // 보호 머리말이 없는 화면에서 보내 본다
    const popup = await page.context().newPage();
    for (const host of ['127.0.0.1', 'localhost']) {
      const url = `http://${host}:${port}/ui/state`;
      await popup.evaluate((u) => fetch(u, { mode: 'no-cors' }).catch(() => {}), url);
      await popup.goto(url).catch(() => {});
      await page.evaluate((u) => void (location.href = u), url);
      await page.evaluate((u) => void window.open(u), url);
    }
    await sleep(200);
    other.close();
    expect(heads).toEqual([]);
    expect(page.url()).toBe(before);
    expect(await page.evaluate(async () => (await fetch('/ui/state')).status)).toBe(200);
  });

  it('창을 닫으면 임시 프로필이 남지 않는다', async () => {
    const s = await daemon({ panel: true });
    await s.agent('panel', {});
    const left = () => readdirSync(homeDir()).filter((n) => n.startsWith('qav-panel-'));
    expect(left()).toHaveLength(1);
    await s.close();
    expect(left()).toEqual([]);
  });

  it('닫히던 브라우저가 지운 프로필을 다시 만들어도 남지 않는다', async () => {
    const s = await daemon({ panel: true });
    await s.agent('panel', {});
    const profile = join(homeDir(), readdirSync(homeDir()).find((n) => n.startsWith('qav-panel-'))!);
    const again = (async () => {
      while (existsSync(profile)) await sleep(1);
      mkdirSync(join(profile, 'Default'), { recursive: true });
    })();
    await Promise.all([s.close(), again]);
    expect(existsSync(profile)).toBe(false);
  });

  it('임시 프로필을 지우지 못해도 창을 닫을 수 있고, 다음에 데몬이 뜰 때 다시 지운다', async () => {
    const s = await daemon({ panel: true });
    await s.agent('panel', {});
    const left = () => readdirSync(homeDir()).filter((n) => n.startsWith('qav-panel-'));
    const stuck = join(homeDir(), left()[0]!, 'stuck');
    mkdirSync(stuck);
    writeFileSync(join(stuck, 'file'), '');
    chmodSync(stuck, 0o500);
    // 지우다 난 오류가 밖으로 나가면 데몬이 죽어 돌던 주행까지 멈춘다
    const thrown: unknown[] = [];
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const caught = (e: unknown): void => void thrown.push(e);
    process.prependListener('uncaughtException', caught);
    try {
      await s.close();
      await sleep(100);
    } finally {
      process.off('uncaughtException', caught);
      chmodSync(stuck, 0o700);
    }
    expect(thrown).toEqual([]);
    // 경로를 남기지 않도록 종류만 적는다
    expect(logged.mock.calls).toEqual([[expect.stringMatching(/^패널의 임시 프로필을 지우지 못함: E[A-Z]+$/)]]);
    logged.mockRestore();
    expect(left()).toHaveLength(1);
    await daemon({ panel: false });
    expect(left()).toEqual([]);
  });

  // 정식 Chromium은 30초쯤 뒤에 쿠키를 디스크에 적는다. 40초가 걸려 QAV_TEST_SLOW=1일 때만 돈다
  it.runIf(process.env.QAV_TEST_SLOW === '1')('정식 Chromium으로 오래 띄워 둬도 프로필에 열쇠값이 저장되지 않는다', async () => {
    const { d } = await daemon({ panel: true, panelChannel: 'chromium' });
    await d.panel!.open();
    expect(await d.panel!.page()!.evaluate(async () => (await fetch('/ui/state')).status)).toBe(200);
    // 화면처럼 사건 흐름을 연 채로 둔다
    await d.panel!.page()!.evaluate(() => new Promise((r) => new EventSource('/ui/events').addEventListener('state', r, { once: true })));
    await sleep(38_000);
    const files = readdirSync(homeDir(), { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && f.parentPath.includes('qav-panel-'));
    const stores = files.filter((f) => f.name === 'Cookies').map((f) => join(f.parentPath, f.name));
    expect(stores.length).toBeGreaterThan(0);
    for (const store of stores) expect(execFileSync('sqlite3', ['-readonly', store, 'select count(*) from cookies'], { encoding: 'utf8' }).trim()).toBe('0');
    for (const f of files) expect(readFileSync(join(f.parentPath, f.name)).includes(d.uiToken)).toBe(false);
  });

  it('데몬이 붙여 주는 머리말로만 상태를 읽고, 열쇠값이 창의 주소와 스크립트, 쿠키, 프로세스 인자, 파일에 없다', async () => {
    const { d, agent } = await daemon({ panel: true });
    await agent('start', { config });
    const page = d.panel!.page()!;
    const seen = await page.evaluate(async () => {
      const r = await fetch('/ui/state');
      return { status: r.status, phase: (await r.json()).phase, cookie: document.cookie, url: location.href, storage: JSON.stringify([{ ...localStorage }, { ...sessionStorage }]) };
    });
    expect(seen).toEqual({ status: 200, phase: 'awaiting_plan', cookie: '', url: `http://127.0.0.1:${d.port}/panel.html`, storage: '[{},{}]' });

    expect(await page.context().cookies()).toEqual([]);

    const children = descendants(process.pid).filter((p) => p.command.includes('qav-panel-'));
    expect(children.length).toBeGreaterThan(0);
    for (const p of children) {
      expect(p.command).not.toContain(d.uiToken);
      expect(p.command).not.toContain('--remote-debugging-port');
    }
    expect(readFileSync(join(homeDir(), 'daemon.json'), 'utf8')).not.toContain(d.uiToken);
  });

  it('화면의 사건 흐름도 주소에 열쇠값 없이 이어진다', async () => {
    const { d, agent } = await daemon({ panel: true });
    await agent('start', { config });
    const phase = await d.panel!.page()!.evaluate(
      () => new Promise((resolve) => {
        new EventSource('/ui/events').addEventListener('state', (e) => resolve(JSON.parse((e as MessageEvent<string>).data).phase));
      }),
    );
    expect(phase).toBe('awaiting_plan');
  });

  it('닫은 창을 다시 열 수 있고, 겹쳐 불러도 창은 하나다', async () => {
    const { d, agent } = await daemon({ panel: true });
    expect((await Promise.all([agent('panel', {}), agent('panel', {})])).map((r) => r.body)).toEqual([{ opened: true }, { opened: true }]);
    const profiles = descendants(process.pid).flatMap((p) => /qav-panel-\w+/.exec(p.command) ?? []);
    expect(new Set(profiles).size).toBe(1);
    const first = d.panel!.page()!;
    await agent('panel', {});
    expect(d.panel!.page()).toBe(first);
    await first.close();
    expect((await agent('panel', {})).body).toEqual({ opened: true });
    const again = d.panel!.page()!;
    expect(again).not.toBe(first);
    expect(await again.evaluate(async () => (await fetch('/ui/state')).status)).toBe(200);
  });

  it('데몬이 띄운 창이 아니면 상태를 읽지 못한다', async () => {
    const { d } = await daemon();
    const status = await new Promise((resolve) => request({ host: '127.0.0.1', port: d.port, path: '/ui/state' }, (r) => resolve((r.resume(), r.statusCode))).end());
    expect(status).toBe(401);
  });
});
