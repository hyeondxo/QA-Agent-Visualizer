import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EventLog } from '../../src/core/events.js';
import { runDir } from '../../src/core/paths.js';
import type { Plan } from '../../src/core/types.js';
import { RunController } from '../../src/daemon/run.js';
import { StoppedError } from '../../src/engine/engine.js';
import { approved, click, code, isolateHome, options, plan, recorded, SECRET, setup, sleep, unreadable } from './helpers.js';

isolateHome();

/** 케이스 하나에 기대 결과 둘 */
const base: Plan = {
  title: '연습',
  cases: [{
    id: '1', title: '로그인', steps: ['누르기'],
    expectations: [
      { text: '환영', verify: 'program', how: { kind: 'text', value: 'a' } },
      { text: '이름', verify: 'program', how: { kind: 'text', value: 'b' } },
    ],
  }],
};
const act = { ...click, step: 0 };
const changed = (edit: (p: Plan) => void): Plan => {
  const p = structuredClone(base);
  edit(p);
  return p;
};
function start(first: Plan = base) {
  const s = setup();
  const again = (p: Plan): void => s.run.approve(s.run.submitPlan(p).revision);
  again(first);
  return { ...s, again };
}

describe('계획서를 바꿔 다시 승인받아도 실패가 남는다', () => {
  const other = { ...base.cases[0]!, id: '2' };
  const edits: [string, Plan, 'recheck' | 'removed'][] = [
    ['기대 결과의 순서', changed((p) => void p.cases[0]!.expectations.reverse()), 'recheck'],
    ['계획 줄의 점 하나', changed((p) => void (p.cases[0]!.steps = ['누르기.'])), 'recheck'],
    ['기대 결과의 한 글자', changed((p) => void (p.cases[0]!.expectations[0]!.text = '환영.')), 'recheck'],
    ['케이스를 뺌', { title: '연습', cases: [other] }, 'removed'],
  ];

  it.each(edits)('%s', async (_name, next, effect) => {
    const { run, engine, again } = start();
    engine.performError = new Error('눌리지 않음');
    await run.act(act);
    engine.performError = undefined;
    engine.checkResult = { ok: false, actual: '없음' };
    await run.check('1', 0);
    engine.checkResult = { ok: true, actual: 'b' };
    await run.check('1', 1);
    const failures = [
      { revision: 1, caseId: '1', caseTitle: '로그인', kind: 'action', text: act.say, detail: '눌리지 않음' },
      { revision: 1, caseId: '1', caseTitle: '로그인', kind: 'expectation', text: '환영', index: 0, detail: '없음' },
    ];
    expect(run.view().priorFailures).toEqual([]);

    run.submitPlan(next);
    expect(run.view().pendingPlan!.affectedFailures).toMatchObject(failures.map((f) => ({ ...f, effect })));
    run.approve(2);
    expect(run.view().priorFailures).toMatchObject(failures);
    // 통과도 이어받지 않으므로 다시 확인해야 한다
    expect(run.view().cases[0]).toMatchObject({ result: 'waiting' });
    expect(run.view().cases[0]!.expectations.map((e) => e.verdict)).toEqual([undefined, undefined]);

    again(base); // 원래대로 되돌려도 지워지지 않는다
    expect(run.view().priorFailures).toMatchObject(failures);
    expect(run.view().cases[0]!.result).toBe('waiting');
  });

  it('통과로 뒤집힌 실패도 남고, 뒤집혔다는 것이 보인다', async () => {
    const { run, engine, again } = start();
    engine.checkResult = { ok: false, actual: '없음' };
    await run.check('1', 0);
    engine.checkResult = { ok: true, actual: 'a' };
    await run.check('1', 0);
    again(edits[1]![1]);
    expect(run.view().priorFailures).toMatchObject([{ kind: 'expectation', index: 0, passedLater: true }]);
  });

  it.each([['removed', edits[3]![1]], ['recheck', edits[1]![1]]] as const)('도중에 끊긴 액션이 있던 케이스가 바뀌면(%s) 승인 전에 알린다', async (effect, next) => {
    const { run, engine } = start();
    const agent = new AbortController();
    engine.onInput = () => {
      agent.abort();
      throw new StoppedError('그만둠');
    };
    await expect(run.act(act, { signal: agent.signal })).rejects.toEqual(code('cancelled'));
    run.submitPlan(next);
    expect(run.view().pendingPlan).toMatchObject({
      affectedFailures: [],
      affectedInterrupted: [{ revision: 1, caseId: '1', caseTitle: '로그인', text: act.say, effect }],
    });
    run.submitPlan(base);
    expect(run.view().pendingPlan!.affectedInterrupted).toEqual([]);
  });

  it('똑같은 계획서를 다시 승인받으면 판정도 실패도 그대로 이어진다', async () => {
    const { run, engine, again } = start();
    engine.checkResult = { ok: false, actual: '없음' };
    await run.check('1', 0);
    run.submitPlan(base);
    expect(run.view().pendingPlan!.affectedFailures).toEqual([]);
    run.approve(2);
    again(base);
    expect(run.view()).toMatchObject({ priorFailures: [], cases: [{ result: 'fail' }] });
  });
});

describe('입력이 나간 뒤의 일은 막힘으로 적지 않는다', () => {
  it.each(['취소', '멈춤'])('입력 뒤의 엔진 오류를 %s이 덮지 않는다', async (how) => {
    const { run, engine, types } = approved();
    const agent = new AbortController();
    engine.onInput = () => {
      if (how === '취소') agent.abort();
      else run.stop();
      throw new Error('진짜 실패');
    };
    expect(await run.act(click, { signal: agent.signal })).toMatchObject({ ok: false, error: '브라우저에서 오류가 났습니다' });
    expect(run.view().cases[0]).toMatchObject({ result: 'fail', actions: [{ status: 'failed', detail: '진짜 실패' }] });
    expect(types()).not.toContain('action_blocked');
  });

  it.each([['취소', 'cancelled'], ['멈춤', 'stopped']] as const)('글자를 넣던 도중의 %s은 끊긴 액션으로 남는다', async (how, reason) => {
    const { run, engine } = approved();
    await run.check('1', 0);
    const agent = new AbortController();
    let typed = 0;
    engine.perform = async (_req, o) => {
      for (let i = 0; i < 5; i++) {
        o.beforeInput('');
        if (++typed < 3) continue;
        if (how === '취소') agent.abort();
        else run.stop();
      }
      return {};
    };
    await expect(run.act(click, { signal: agent.signal })).rejects.toEqual(code(reason));
    expect(typed).toBe(3);
    expect(run.view().cases[0]!.actions[0]).toMatchObject({ status: 'interrupted', blockedReason: reason });
    expect(run.view().cases[0]!.actions[0]!.detail).toBeUndefined();
  });

  it('도중에 끊긴 액션에 엔진의 오류가 있으면 가려서 남긴다', async () => {
    const { run, engine } = approved();
    engine.perform = async (_req, o) => {
      o.beforeInput('');
      run.stop();
      try {
        o.beforeInput('');
      } catch {
        throw new Error(`글자 넣기 실패 ${SECRET}`);
      }
      return {};
    };
    await expect(run.act(click)).rejects.toEqual(code('stopped'));
    expect(run.view().cases[0]!.actions[0]).toMatchObject({ status: 'interrupted', detail: '글자 넣기 실패 ‹qa-password›' });
    expect(recorded()).not.toContain(SECRET);
  });

  it.each([['취소', 'cancelled'], ['멈춤', 'stopped']] as const)('입력 전의 엔진 오류가 %s과 겹쳐도 오류 글이 남는다', async (how, reason) => {
    const { run, engine } = approved();
    const agent = new AbortController();
    engine.onPerform = () => {
      if (how === '취소') agent.abort();
      else run.stop();
      throw new Error(`요소를 찾지 못함 ${SECRET}`);
    };
    await expect(run.act(click, { signal: agent.signal })).rejects.toEqual(code(reason));
    expect(run.view().cases[0]!.actions[0]).toMatchObject({ status: 'blocked', blockedReason: reason, detail: '요소를 찾지 못함 ‹qa-password›' });
    expect(recorded()).not.toContain(SECRET);
  });

  it('비밀값을 읽지 못해도 끊긴 것은 오류 글 없이 기록된다', async () => {
    const { run, engine, secrets } = approved();
    engine.onPerform = () => {
      unreadable(secrets);
      run.stop();
      throw new Error(`요소를 찾지 못함 ${SECRET}`);
    };
    await expect(run.act(click)).rejects.toThrow();
    expect(run.view().cases[0]!.actions[0]).toMatchObject({ status: 'blocked', blockedReason: 'stopped' });
    expect(recorded()).not.toContain('요소를 찾지 못함');
  });

  it('입력이 나간 뒤의 낡은 번호 오류는 실패로 남는다', async () => {
    const { StaleRefError } = await import('../../src/engine/engine.js');
    const { run, engine } = approved();
    engine.onInput = () => { throw new StaleRefError('낡음'); };
    expect((await run.act(click)).ok).toBe(false);
  });

  it('누른 뒤 이동이 막힌 액션이 있으면 액션 없이 통과한 케이스로 세지 않는다', async () => {
    const { run, engine } = start();
    await run.launch({ profileDir: '/tmp/none' });
    engine.onInput = () => engine.block('https://example.org/');
    await expect(run.act(act)).rejects.toEqual(code('host'));
    await run.check('1', 0);
    await run.check('1', 1);
    const c = run.view().cases[0]!;
    expect(c).toMatchObject({ result: 'pass', actions: [{ status: 'blocked', inputSent: true }] });
    expect(c.noActions).toBeUndefined();
  });

  it('입력 전에 막힌 액션만 있으면 액션 없이 통과한 케이스다', async () => {
    const { run } = start();
    await expect(run.act({ caseId: '1', step: 0, say: '이동', kind: 'goto', url: 'https://example.org/' })).rejects.toEqual(code('host'));
    await run.check('1', 0);
    await run.check('1', 1);
    expect(run.view().cases[0]).toMatchObject({ result: 'pass', noActions: true });
  });
});

describe('죽었다 살아난 주행', () => {
  it.each(['승인 대기', '되돌려 보냄'])('시작한 뒤 계획서를 다시 내고 죽었으면(%s) 멈춘 것으로 닫는다', (where) => {
    const { run } = approved();
    run.submitPlan(plan);
    if (where === '되돌려 보냄') run.returnPlan('다시');
    expect(RunController.restore(options()).view().phase).toBe('stopped');
  });

  it('시작하기 전에 되돌려 보낸 주행은 이어서 할 수 있다', () => {
    const { run } = setup();
    run.submitPlan(plan);
    run.returnPlan('다시');
    expect(RunController.restore(options()).view().phase).toBe('awaiting_plan');
  });

  it('있는 기록은 restore로만 열린다', () => {
    setup();
    expect(() => new RunController(options())).toThrow(/되살리는 길/);
    expect(() => RunController.restore({ ...options(), log: new EventLog(join(runDir('r2'), 'events.jsonl')) })).toThrow(/되살릴 기록이 없습니다/);
    expect(RunController.restore(options()).view().phase).toBe('awaiting_plan');
  });

  it('다시 시작돼 멈춘 것임을 사람과 에이전트가 알 수 있다', async () => {
    approved();
    const again = RunController.restore(options());
    expect(again.view()).toMatchObject({ phase: 'stopped', stopReason: 'restarted' });
    await expect(again.act(click)).rejects.toThrow(/다시 시작/);
    await expect(RunController.restore(options()).act(click)).rejects.toThrow(/다시 시작/);
  });

  it('살아 있는 주행에서도 계획서를 다시 내면 앞의 답은 끝난 것이다', async () => {
    const { run, again } = start();
    await run.requestHuman('로그인');
    run.humanAnswer('done');
    again(base);
    await run.requestHuman('로그인');
    expect(await run.waitHuman(0)).toEqual({ status: 'waiting' });
  });
});

describe('사람이 본 계획과 도는 계획이 같다', () => {
  const at = '2026-01-01T00:00:00Z';
  const showing = (value: string): Plan => changed((p) => void (p.cases[0]!.expectations[0] = { text: '환영', verify: 'program', how: { kind: 'text', value } }));
  const append = (...events: object[]): void =>
    events.forEach((e) => appendFileSync(join(runDir('r1'), 'events.jsonl'), `${JSON.stringify({ at, ...e })}\n`));

  it.each([[1, 1], [2, 1], [1, undefined], [undefined, 1], [1, 1.5], ['1', 2]])('번호가 겹치거나 거꾸로이거나 정수가 아닌 기록(%s, %s)은 되살리지 않는다', (a, b) => {
    setup();
    append({ type: 'plan_submitted', plan: showing('A'), revision: a }, { type: 'plan_submitted', plan: showing('B'), revision: b });
    expect(() => RunController.restore(options())).toThrow(/번호/);
  });

  it('무시된 제출이 기록에 있어도 승인된 계획으로만 확인한다', async () => {
    const { run, engine, events } = start(showing('본 것'));
    // 제어기의 기억 속 기록에 같은 번호의 제출이 끼어들어도 화면과 실행이 갈라지지 않아야 한다
    const inner = (run as unknown as { events: object[] }).events;
    inner.splice(1, 0, { at, type: 'plan_submitted', plan: showing('보지 못한 것'), revision: 1 });
    await run.check('1', 0);
    expect(run.view().cases[0]!.expectations[0]!.how).toEqual({ kind: 'text', value: '본 것' });
    expect(engine.checks).toEqual([{ kind: 'text', value: '본 것' }]);
    expect(events()).toHaveLength(4);
  });
});

describe('같은 틱에 겹친 재개와 일시중지', () => {
  it.each(['act', 'check'] as const)('재개 바로 뒤에 일시중지하면 기다리던 %s가 나가지 않는다', async (what) => {
    const { run, engine } = approved();
    run.pause();
    const working = what === 'act' ? run.act(click) : run.check('1', 0);
    await sleep(5);
    run.resume();
    run.pause();
    await sleep(10);
    expect(engine.calls).toEqual([]);
    run.resume();
    await working;
    expect(engine.calls).toContain(what === 'act' ? 'input' : 'check');
  });

  it('일시중지 바로 뒤에 재개하면 액션이 나간다', async () => {
    const { run, engine } = approved();
    run.pause();
    run.resume();
    expect((await run.act(click)).ok).toBe(true);
    expect(engine.inputs).toHaveLength(1);
    expect(recorded()).toContain('"type":"paused"');
  });
});
