import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startDemo } from '../../demo/server.js';
import type { Demo } from '../../demo/server.js';
import { EventLog } from '../../src/core/events.js';
import { profileDir, runDir } from '../../src/core/paths.js';
import { MemorySecretStore } from '../../src/core/secrets.js';
import type { ActionRequest, RunConfig } from '../../src/core/types.js';
import { RunController } from '../../src/daemon/run.js';
import { PlaywrightEngine } from '../../src/engine/playwright.js';
import { code, isolateHome, recorded, sleep, tempDir } from '../daemon/helpers.js';
import { startOutside } from './helpers.js';

/** 제어기와 진짜 브라우저를 이어서 본다 */
isolateHome();
const PASSWORD = 'made-up-pass-1';
let demo: Demo;
let engine: PlaywrightEngine;
let run: RunController;
const page = (): Page => (engine as unknown as { active(): Page }).active();

const begin = async (config: Partial<RunConfig> = {}): Promise<void> => {
  await engine?.close();
  engine = new PlaywrightEngine(500);
  const runId = config.uploadDir === undefined ? 'r1' : 'r2';
  const secrets = new MemorySecretStore();
  secrets.set('demo-password', PASSWORD, ['127.0.0.1']);
  run = new RunController({
    runId, engine, secrets, dwellMs: 0, ownPorts: [1], onChange() {},
    config: { name: '연습', hosts: ['127.0.0.1'], profile: 'default', accounts: [], ...config },
    log: new EventLog(join(runDir(runId), 'events.jsonl')),
  });
  await run.launch({ profileDir: profileDir('default'), headless: true });
  const plan = { title: '연습', cases: [{ id: '1', title: '연습', steps: ['해 보기'], expectations: [{ text: '좋음', verify: 'human' }] }] };
  run.approve(run.submitPlan(plan).revision);
};
beforeEach(async () => {
  demo = await startDemo();
  await begin();
});
afterEach(async () => {
  await engine.close();
  await demo.close();
});

const act = (r: Partial<ActionRequest> & Pick<ActionRequest, 'kind'>) => run.act({ caseId: '1', step: 0, say: '해 보기', ...r });
const open = (path: string) => act({ kind: 'goto', url: `${demo.appUrl}/${path}` });
const find = async (role: string, name: string) => (await run.snapshot()).elements.find((e) => e.role === role && e.name === name)!;
const last = () => run.view().cases[0]!.actions.at(-1)!;

describe('멈춤, 일시중지, 재개가 진짜 브라우저에서 듣는다', () => {
  it('글자를 넣는 도중에 멈추면 거기서 끊긴다', async () => {
    await open('settings.html');
    const { ref } = await find('textbox', '카드 이름');
    const acting = expect(act({ kind: 'fill', ref, text: '가나다라마바사아자차'.repeat(20) })).rejects.toEqual(code('stopped'));
    const typed = () => page().frames()[1]!.locator('#name').inputValue();
    await expect.poll(async () => (await typed()).length, { interval: 2 }).toBeGreaterThan(3);
    run.stop();
    await acting;
    const at = await typed();
    expect(at.length).toBeLessThan(200);
    await sleep(100);
    expect(await typed()).toBe(at);
    expect(last()).toMatchObject({ status: 'interrupted', blockedReason: 'stopped' });
  });

  it('늦게 준비되는 버튼을 기다리는 사이에 멈추면 누르지 않는다', async () => {
    await open('slow.html?ms=1500');
    const { ref } = await find('button', '늦은 버튼');
    const performed = vi.spyOn(engine, 'perform');
    const acting = expect(act({ kind: 'click', ref })).rejects.toEqual(code('stopped'));
    await vi.waitFor(() => expect(performed).toHaveBeenCalled(), { interval: 1, timeout: 15_000 });
    run.stop();
    await acting;
    await expect.poll(() => engine.visibleText()).toContain('준비됨');
    await sleep(100);
    expect(await engine.visibleText()).not.toContain('눌림');
    expect(last()).toMatchObject({ status: 'blocked', blockedReason: 'stopped' });
  });

  it('일시중지하면 재개할 때까지 누르지 않는다', async () => {
    await open('settings.html');
    const { ref } = await find('button', '결제');
    run.pause();
    const acting = act({ kind: 'click', ref });
    await sleep(200);
    expect(await engine.visibleText()).not.toContain('결제 금액');
    run.resume();
    expect((await acting).ok).toBe(true);
    expect(await engine.visibleText()).toContain('결제 금액');
  });

  /** 관문 앞, 관문을 지난 바로 뒤, 입력이 나간 뒤에 멈춘다 */
  it.each(['point', 'perform', 'screenshot'] as const)('%s에서 멈춰도 멈춘 뒤에 바뀌는 것이 없다', async (when) => {
    await open('settings.html');
    const { ref } = await find('button', '결제');
    await page().evaluate(() => {
      const w = window as unknown as { clicks: number };
      w.clicks = 0;
      document.getElementById('pay')!.addEventListener('click', () => w.clicks++);
    });
    const clicks = () => page().evaluate(() => (window as unknown as { clicks: number }).clicks);
    const spy = vi.spyOn(engine, when);
    const acting = act({ kind: 'click', ref }).catch(() => undefined);
    await vi.waitFor(() => expect(spy).toHaveBeenCalled(), { interval: 1, timeout: 15_000 });
    run.stop();
    const before = await clicks();
    await acting;
    await expect(act({ kind: 'click', ref })).rejects.toEqual(code('stopped'));
    // 멈춘 순간에 이미 나간 클릭 하나까지만 더 셀 수 있고, 그것은 끊긴 것이나 한 것으로 기록된다
    const after = await clicks();
    expect(after - before).toBeLessThanOrEqual(1);
    if (after > 0) expect(['done', 'interrupted']).toContain(last().status);
  });
});

describe('비밀값', () => {
  it('등록한 사이트의 칸에는 들어가고, 화면에 드러나면 스크린샷을 남기지 않는다', async () => {
    await open('login.html');
    expect((await act({ kind: 'fill', ref: (await find('textbox', '비밀번호')).ref, secretName: 'demo-password' })).ok).toBe(true);
    expect(last().screenshot).toBeDefined();
    expect(await page().locator('#password').inputValue()).toBe(PASSWORD);
    // 글자로 보이는 칸은 가리고 찍는다
    await act({ kind: 'click', ref: (await find('button', '비밀번호 보기')).ref });
    expect(last().screenshot).toBeDefined();
    expect(JSON.stringify(await run.snapshot())).not.toContain(PASSWORD);
    // 화면의 글로 나타나면 찍지 않는다
    await page().evaluate(() => { document.getElementById('error')!.textContent = (document.getElementById('password') as HTMLInputElement).value; });
    await run.check('1', 0);
    expect(run.view().cases[0]!.expectations[0]!.screenshotSkipped).toBe('secret_visible');
    expect(recorded()).not.toContain(PASSWORD);
  });

  it('다른 사이트에서 온 끼워진 틀의 칸에는 들어가지 않는다', async () => {
    await open('settings.html');
    const { ref } = await find('textbox', '카드 이름');
    await expect(act({ kind: 'fill', ref, secretName: 'demo-password' })).rejects.toEqual(code('secret_site'));
    expect(await page().frames()[1]!.locator('#name').inputValue()).toBe('');
    await expect(act({ kind: 'fill', ref, text: PASSWORD })).rejects.toEqual(code('secret_site'));
    expect(recorded()).not.toContain(PASSWORD);
  });
});

it('눌러서 목록 밖으로 나가려다 막힌 것은 실패가 아니라 막힘으로 남는다', async () => {
  const outside = await startOutside();
  await open('docs.html');
  await expect(act({ kind: 'goto', url: `${demo.appUrl}/redirect?to=${outside.url}/x` })).rejects.toEqual(code('host'));
  expect(last()).toMatchObject({ status: 'blocked', blockedReason: 'host', inputSent: true });
  expect(run.view().blockedNavigations).toMatchObject([{ url: `${outside.url}/x` }]);
  expect(run.view().cases[0]!.result).not.toBe('fail');
  expect(outside.hits).toEqual([]);
  outside.close();
});

it('파일을 고르는 창을 기다리는 사이에 사람이 멈추면, 액션의 실패가 아니라 끊김으로 남는다', async () => {
  const files = tempDir();
  writeFileSync(join(files, 'a.txt'), '올릴 것');
  await begin({ uploadDir: files });
  await open('settings.html');
  await page().evaluate(() => { document.getElementById('pay')!.onclick = () => void (document.title = '눌림'); });
  const acting = expect(act({ kind: 'upload', ref: (await find('button', '결제')).ref, file: join(files, 'a.txt') })).rejects.toEqual(code('stopped'));
  await expect.poll(() => page().title(), { interval: 10 }).toBe('눌림');
  run.stop();
  await acting;
  expect(last()).toMatchObject({ status: 'interrupted', blockedReason: 'stopped' });
});

it('목록 밖의 틀에 있는 파일 칸에는 올리지 않고, 막힘으로 남긴다', async () => {
  const files = tempDir();
  writeFileSync(join(files, 'a.txt'), '올릴 것');
  await begin({ uploadDir: files });
  const outside = await startOutside();
  await open('settings.html');
  await page().evaluate((url) => { document.body.innerHTML = `<iframe src="${url}/x"></iframe>`; }, outside.url);
  await expect.poll(() => engine.visibleText()).toContain('바깥 화면');
  await page().frames()[1]!.evaluate(() => { document.body.innerHTML = '<input type="file" aria-label="바깥 칸">'; });
  const { elements } = await run.snapshot();
  await expect(act({ kind: 'upload', ref: elements.find((e) => e.name === '바깥 칸')!.ref, file: join(files, 'a.txt') })).rejects.toEqual(code('host'));
  expect(last()).toMatchObject({ status: 'blocked', blockedReason: 'host' });
  expect(await page().frames()[1]!.locator('input').inputValue()).toBe('');
  outside.close();
});

describe('사람이 닫음', () => {
  it('탭 하나를 닫아도 남은 탭으로 이어 간다', async () => {
    await open('settings.html');
    await act({ kind: 'click', ref: (await find('link', '도움말')).ref });
    await page().close();
    expect((await run.snapshot()).url).toMatch(/settings\.html/);
    expect(run.view().phase).toBe('running');
  });

  it('마지막 창을 닫으면 도는 일이 풀리고 주행이 멈춘 것으로 닫힌다', async () => {
    await open('slow.html?ms=60000');
    const { ref } = await find('button', '늦은 버튼');
    const performed = vi.spyOn(engine, 'perform');
    const acting = expect(act({ kind: 'click', ref })).rejects.toEqual(code('stopped'));
    await vi.waitFor(() => expect(performed).toHaveBeenCalled(), { interval: 1, timeout: 15_000 });
    await page().close();
    await acting;
    expect(run.view()).toMatchObject({ phase: 'stopped', stopReason: 'browser_closed' });
    await expect(run.snapshot()).rejects.toThrow(/창이 닫혀/);
  });
});
