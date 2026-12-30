import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { MAX_CHARS, MAX_EVENTS } from '../../src/daemon/recorder.js';
import { RunController } from '../../src/daemon/run.js';
import { approved, click, code, isolateHome, options, plan, sleep } from './helpers.js';
import { driving } from './server-helpers.js';

isolateHome();

describe('주행 하나의 크기', () => {
  it('가리기 한 번의 상한을 넘을 만큼 글이 쌓여도 상태를 만든다', async () => {
    const { run, secrets } = approved();
    for (let i = 0; i < 30; i++) secrets.set(`more-${i}`, `made-up-value-${i}`, []);
    for (let i = 0; i < 120; i++) await run.check('1', 1, { verdict: 'fail', reason: '%'.repeat(4000 - i) });
    expect(run.view().cases[0]!.expectations[1]!.attempts).toHaveLength(120);
  }, 30_000);

  it('뒤에 등록한 비밀값도 이미 가려 둔 글에서 가린다', async () => {
    const { run, secrets } = approved();
    await run.check('1', 1, { verdict: 'pass', reason: '값은 late-value 임' });
    expect(JSON.stringify(run.view())).toContain('late-value');
    secrets.set('late', 'late-value', []);
    expect(JSON.stringify(run.view())).toContain('값은 ‹late› 임');
    expect(JSON.stringify(run.view())).not.toContain('late-value');
  });

  it.each([['글', 'chars'], ['사건', 'events']])('%s의 상한에 닿으면 에이전트의 일은 거절하고, 끝내기와 사람의 버튼은 된다', async (_name, kind) => {
    const o = options();
    const run = new RunController(o);
    run.approve(run.submitPlan(plan).revision);
    await run.act(click);
    const append = vi.spyOn(o.log, 'append').mockImplementation((b) => ({ at: '2026-01-01T00:00:00.000Z', ...b }));
    if (kind === 'chars') {
      for (let left = MAX_CHARS; left > 0; left -= 4000) await run.check('1', 1, { verdict: 'pass', reason: '가'.repeat(4000) }).catch(() => (left = 0));
    } else {
      while (append.mock.calls.length < MAX_EVENTS) {
        run.pause();
        run.resume();
      }
    }
    for (const work of [() => run.act(click), () => run.check('1', 0), () => run.endCase('1'), () => run.snapshot(), () => run.requestHuman('해 주세요')]) {
      await expect(work()).rejects.toEqual(code('run_full'));
    }
    expect(() => run.submitPlan(plan)).toThrow(expect.objectContaining({ code: 'run_full' }));
    run.agentDone('여기까지');
    run.finalize();
    expect(run.view().phase).toBe('finalized');
  }, 60_000);

  it('글이 많이 쌓인 주행에 비밀값을 새로 등록해도, 다시 가리는 동안 멈춤이 바로 듣는다', async () => {
    const s = await driving(plan);
    for (let i = 0; i < 20; i++) s.secrets.set(`more-${i}`, `made-up-value-${i}`, []);
    for (let i = 0; i < 400; i++) await s.d.host.current()!.check('1', 1, { verdict: 'fail', reason: `${i} ${'ma%6D'.repeat(790)}` });
    s.secrets.set('late', 'late-value', []);
    const from = performance.now();
    const state = s.ui('state');
    const acting = s.agent('act', { request: click });
    await sleep(50);
    await s.ui('stop', {});
    expect(performance.now() - from).toBeLessThan(500);
    expect((await acting).body.code).toBe('stopped');
    expect(s.engine().inputs).toEqual([]);
    expect((await state).status).toBe(200);
  }, 60_000);

  it('상한 가까이 찬 주행에서 보고서를 되풀이해 불러도, 멈춤은 1초 안에 답하고 그 뒤로 입력이 나가지 않는다', async () => {
    const s = await driving(plan, { dwellMs: 400 });
    for (let i = 0; i < 20; i++) s.secrets.set(`more-${i}`, `made-up-value-${i}`, []);
    const run = s.d.host.current()!;
    for (let i = 0; i < 700; i++) await run.check('1', 1, { verdict: 'fail', reason: `${i} https://a.test/?x=${'ma%6D'.repeat(790)}` });
    const inputs = s.engine().inputs;
    let calling = true;
    const calls = Array.from({ length: 20 }, async () => {
      while (calling) expect((await s.agent('report')).status).toBe(200);
    });
    const acting = s.agent('act', { request: click });
    await sleep(100);
    const timed = async (work: () => Promise<unknown>): Promise<number> => {
      const from = performance.now();
      await work();
      return performance.now() - from;
    };
    expect(await timed(() => s.ui('stop', {}))).toBeLessThan(1000);
    // 끝난 주행의 보고서를 만드는 동안에도 다른 요청이 밀리지 않는다
    for (let i = 0; i < 10; i++) expect(await timed(() => s.agent('ping'))).toBeLessThan(1000);
    calling = false;
    await Promise.all(calls);
    expect((await acting).body.code).toBe('stopped');
    expect(inputs).toEqual([]);
    const { body } = await s.agent('report');
    expect(readFileSync(body.report, 'utf8')).toContain('중단됨');
  }, 90_000);
});
