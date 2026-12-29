import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { chromium } from 'playwright';
import type { Page } from 'playwright';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { UiState } from '../../src/core/state.js';
import { RunController } from '../../src/daemon/run.js';
import { isolateHome, sleep } from '../daemon/helpers.js';
import { config } from '../daemon/server-helpers.js';
import { base, open, press, shows } from './helpers.js';

isolateHome();
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

/** 상태를 한 번 보낸 뒤 아무 신호도 보내지 않는 데몬. 멈춤 요청이 왔는지만 센다 */
async function silent(state: UiState) {
  let stops = 0;
  const server = createServer((req, res) => {
    const path = req.url!;
    if (path === '/ui/state') return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(state));
    if (path === '/ui/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      return void res.write(`event: beat\ndata: 100\n\nevent: state\ndata: ${JSON.stringify(state)}\n\n`);
    }
    if (path === '/ui/stop') return void stops++; // 받기만 하고 답하지 않는다
    const type = { html: 'text/html', css: 'text/css', js: 'text/javascript' }[path.split('.')[1]!]!;
    res.writeHead(200, { 'content-type': type }).end(readFileSync(join('dist/ui', path)));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  onTestFinished(() => (server.closeAllConnections(), void server.close()));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/panel.html`, stops: () => stops };
}

describe('멈춤은 언제나 눌린다', () => {
  it('상태를 만들지 못해도 멈춤이 보이고 눌리며, 그동안 새 액션과 확인은 받지 않는다', async () => {
    const { page, approve, act, check, agent, engine, phase } = await open();
    await approve(base);
    await button(page, '일시중지').waitFor();
    const broken = vi.spyOn(RunController.prototype, 'view').mockImplementation(() => {
      throw new Error('글이 너무 복잡합니다');
    });
    onTestFinished(() => broken.mockRestore());
    for (const reply of [await act(), await check(), await agent('case-end', { caseId: '1' })]) {
      expect(reply).toMatchObject({ status: 409, body: { code: 'no_view' } });
    }
    expect(engine().calls).toEqual([]);
    engine().dialog({ type: 'alert', message: '알림', handled: 'accepted' }); // 상태를 다시 보내게 한다
    await shows(page, '주행의 상태를 만들지 못했습니다');
    expect(await button(page, '일시중지').count()).toBe(0);
    await button(page, '멈춤').click();
    broken.mockRestore();
    await expect.poll(phase).toBe('stopped');
  });

  it('상태를 만들지 못하게 된 뒤에는 기다리던 액션이 재개로도 나가지 않는다', async () => {
    const { page, approve, act, ui, engine } = await open();
    await approve(base);
    await ui('pause', {});
    const waiting = act();
    await shows(page, '일시중지했습니다');
    await expect.poll(async () => (await ui('state')).body.cases[0].actions.length).toBe(1);
    const broken = vi.spyOn(RunController.prototype, 'view').mockImplementation(() => {
      throw new Error('글이 너무 복잡합니다');
    });
    onTestFinished(() => broken.mockRestore());
    await ui('resume', {});
    expect(await waiting).toMatchObject({ status: 409, body: { code: 'no_view' } });
    expect(engine().inputs).toEqual([]);
  });

  it('끝나지 않은 모든 단계에 멈춤이 있고, 계획서를 낼 수 있는 만큼 낸 뒤에도 사람이 끝낼 수 있다', async () => {
    const { page, submit, approve, agent, ui, phase } = await open();
    const stops = async (heading: string): Promise<void> => {
      await shows(page, heading);
      expect(await button(page, '멈춤').isEnabled(), heading).toBe(true);
    };
    await stops('에이전트가 계획서를 쓰는 중입니다');
    for (let i = 0; i < 30; i++) await submit(base);
    await stops('승인하는 범위');
    await ui('return', { memo: '다시' });
    await stops('되돌려 보낸 메모');
    expect(await agent('plan', { plan: base })).toMatchObject({ status: 409, body: { message: expect.stringContaining('30번') } });
    await press(page, '멈춤');
    await expect.poll(phase).toBe('stopped');
    expect((await agent('start', { config })).status).toBe(200);
    await approve(base);
    await stops('방금 한 것');
    await agent('human', { ask: '해 주세요', timeoutMs: 0 });
    await stops('사람 차례입니다');
    await ui('human', { outcome: 'done' });
    await agent('done', { timeoutMs: 0 });
    await stops('에이전트가 다 돌았습니다');
    await press(page, '멈춤');
    await expect.poll(phase).toBe('stopped');
  }, 20_000);

  it('이유가 긴 확인을 많이 해도 상태를 계속 보낸다', async () => {
    const { page, approve, check, ui, phase, secrets } = await open();
    await approve(base);
    for (let i = 0; i < 30; i++) secrets.set(`more-${i}`, `made-up-value-${i}`, []);
    for (let i = 0; i < 120; i++) await check('1', 1, { verdict: 'fail', reason: '%'.repeat(4000 - i) });
    expect((await ui('state')).status).toBe(200);
    await shows(page, '방금 한 것');
    await press(page, '멈춤');
    await expect.poll(phase).toBe('stopped');
  }, 20_000);

  it('데몬이 살아 있지만 신호가 없으면 알리고, 멈춤만 켜 둔다', async () => {
    const { ui, approve } = await open();
    await approve(base);
    const { url, stops } = await silent((await ui('state')).body as UiState);
    const browser = await chromium.launch();
    onTestFinished(() => browser.close());
    const page = await browser.newPage();
    await page.goto(url);
    await shows(page, '도구가 응답하지 않습니다');
    expect(await button(page, '일시중지').isDisabled()).toBe(true);
    await button(page, '멈춤').click();
    await expect.poll(stops).toBe(1);
    await shows(page, '전용 브라우저의 창을 닫으면');
  }, 20_000);

  it('신호가 이어지는 동안에는 응답이 없다고 하지 않는다', async () => {
    const { page, approve } = await open({ beatMs: 100 });
    await approve(base);
    await button(page, '일시중지').waitFor();
    await sleep(1500);
    expect(await page.locator('#lost').isVisible()).toBe(false);
  });
});

it('멈춘 뒤 새 주행을 열면 앞 브라우저가 늦게 닫혀도 패널이 새 주행으로 바뀐다', async () => {
  const { page, approve, ui, agent, engine } = await open();
  await approve(base);
  await ui('stop', {});
  await shows(page, '멈췄습니다');
  engine().close = async () => void (await sleep(300));
  await agent('start', { config: { ...config, name: '둘째 주행' } });
  await shows(page, '에이전트가 계획서를 쓰는 중입니다');
  await shows(page, '둘째 주행');
});
