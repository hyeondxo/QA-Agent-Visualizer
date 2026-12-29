import { readFileSync } from 'node:fs';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { Redactor } from '../../src/core/redact.js';
import { MAX_CHARS, MAX_EVENTS } from '../../src/daemon/recorder.js';
import { RunController } from '../../src/daemon/run.js';
import { cpuTimer } from '../core/cpu.js';
import { approved, called, click, code, isolateHome, options, plan, sleep } from './helpers.js';
import { driving } from './server-helpers.js';

isolateHome();

describe('주행 하나의 크기', () => {
  it('가리기 한 번의 상한을 넘을 만큼 글이 쌓여도 상태를 만든다', async () => {
    const { run, secrets } = approved();
    for (let i = 0; i < 30; i++) secrets.set(`more-${i}`, `made-up-value-${i}`, []);
    for (let i = 0; i < 120; i++) await run.check('1', 1, { verdict: 'fail', reason: '%'.repeat(4000 - i) });
    expect(run.view().cases[0]!.expectations[1]!.attempts).toHaveLength(120);
  });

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
  });

  /** 다시 가릴 글이 많이 쌓인 주행. 비밀값을 하나 더 등록하면 이것을 모두 다시 가린다 */
  const heavy = async (count: number, dwellMs = 0) => {
    const s = await driving(plan, { dwellMs });
    for (let i = 0; i < 20; i++) s.secrets.set(`more-${i}`, `made-up-value-${i}`, []);
    for (let i = 0; i < count; i++) await s.d.host.current()!.check('1', 1, { verdict: 'fail', reason: `${i} ${'ma%6D'.repeat(790)}` });
    return { ...s, late: () => s.secrets.set('late', 'late-value', []) };
  };

  it('글이 많이 쌓인 주행에 비밀값을 새로 등록해도, 다시 가리는 동안 멈춤이 바로 듣는다', async () => {
    const s = await heavy(400);
    s.late();
    // 다시 가리는 일을 붙잡고 했으면 그것을 기다리는 state가 먼저 답한다
    const answered: string[] = [];
    const state = s.ui('state').then((r) => (answered.push('state'), r));
    const acting = s.agent('act', { request: click });
    for (let i = 0; i < 3; i++) await s.agent('ping').then(() => answered.push('ping'));
    await s.ui('stop', {}).then(() => answered.push('stop'));
    expect((await acting).body.code).toBe('stopped');
    expect(s.engine().inputs).toEqual([]);
    expect((await state).status).toBe(200);
    expect(answered).toEqual(['ping', 'ping', 'ping', 'stop', 'state']);
  });

  describe('액션이나 확인이 기다리는 사이에 비밀값을 새로 등록해도, 멈춤이 바로 듣고 입력이 나가지 않는다', () => {
    /** 다시 가리기 시작하거나 입력이 나가 버리면 멈춤을 보낸다 */
    const stopWhenWarming = async (s: Awaited<ReturnType<typeof heavy>>, begin: () => void): Promise<void> => {
      const engine = s.engine();
      const warming = new Promise<void>((resolve) => {
        const warm = Redactor.prototype.warm;
        vi.spyOn(Redactor.prototype, 'warm').mockImplementation(function (this: Redactor, ...args) {
          resolve();
          return warm.apply(this, args);
        });
        engine.onInput = resolve;
        const check = engine.check.bind(engine);
        engine.check = (c) => (resolve(), check(c));
      });
      onTestFinished(() => void vi.restoreAllMocks());
      s.late();
      begin();
      await warming;
      await s.ui('stop', {});
    };

    it('일시중지한 채 액션을 부른 뒤', async () => {
      const s = await heavy(250);
      await s.ui('pause', {});
      const acting = s.agent('act', { request: click });
      await sleep(100);
      await stopWhenWarming(s, () => void s.ui('resume', {}));
      expect((await acting).body.code).toBe('stopped');
      expect(s.engine().inputs).toEqual([]);
    });

    it('말풍선을 보여 주는 틈에', async () => {
      const s = await heavy(250, 300);
      const pointed = called(s.engine(), 'point');
      const acting = s.agent('act', { request: click });
      await pointed();
      await stopWhenWarming(s, () => {});
      expect((await acting).body.code).toBe('stopped');
      expect(s.engine().inputs).toEqual([]);
    });

    it('관문 앞에서 일시중지에 붙잡힌 사이에', async () => {
      const s = await heavy(250);
      const held = new Promise<void>((resolve) => {
        s.engine().beforeGate = () => {
          s.d.host.current()!.pause();
          setTimeout(resolve, 100);
        };
      });
      const acting = s.agent('act', { request: click });
      await held;
      await stopWhenWarming(s, () => void s.ui('resume', {}));
      expect((await acting).body.code).toBe('stopped');
      expect(s.engine().inputs).toEqual([]);
    });

    it('일시중지한 채 확인을 부른 뒤', async () => {
      const s = await heavy(250);
      await s.ui('pause', {});
      const checking = s.agent('check', { caseId: '1', index: 0 });
      await sleep(100);
      await stopWhenWarming(s, () => void s.ui('resume', {}));
      expect((await checking).body.code).toBe('stopped');
      expect(s.engine().checks).toEqual([]);
    });
  });

  it('다시 가리는 사이에 다시 일시중지하면, 재개할 때까지 입력하지 않는다', async () => {
    const s = await heavy(250);
    await s.ui('pause', {});
    const acting = s.agent('act', { request: click });
    await sleep(100);
    s.late();
    await s.ui('resume', {});
    await s.ui('pause', {});
    await s.ui('state');
    await sleep(100);
    expect(s.engine().inputs).toEqual([]);
    await s.ui('resume', {});
    expect((await acting).body.ok).toBe(true);
  });

  it('상한 가까이 찬 주행에서 보고서를 되풀이해 불러도, 멈춤이 밀리지 않고 그 뒤로 입력이 나가지 않는다', async () => {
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
    /** 답이 올 때까지 이 프로세스가 쓴 계산 시간. 데몬도 이 프로세스에서 돌아, 앞에서 붙잡은 일이 모두 들어간다 */
    const cost = async (work: () => Promise<unknown>): Promise<number> => {
      const spent = cpuTimer();
      await work();
      return spent();
    };
    expect(await cost(() => s.ui('stop', {}))).toBeLessThan(1000);
    // 끝난 주행의 보고서를 만드는 동안에도 다른 요청이 밀리지 않는다
    for (let i = 0; i < 10; i++) expect(await cost(() => s.agent('ping'))).toBeLessThan(1000);
    calling = false;
    await Promise.all(calls);
    expect((await acting).body.code).toBe('stopped');
    expect(inputs).toEqual([]);
    const { body } = await s.agent('report');
    expect(readFileSync(body.report, 'utf8')).toContain('중단됨');
  }, 90_000);
});
