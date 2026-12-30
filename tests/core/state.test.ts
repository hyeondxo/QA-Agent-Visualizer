import { describe, expect, it } from 'vitest';
import { reduce } from '../../src/core/state.js';
import type { CaseView } from '../../src/core/state.js';
import type { ActionRequest, Expectation, Plan, PlanCase, RunEvent, RunEventBody, Verdict } from '../../src/core/types.js';

/** 시각이 1초씩 늘어나는 사건 목록을 만든다 */
function ev(...bodies: RunEventBody[]): RunEvent[] {
  return bodies.map((b, i) => ({ at: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(), ...b }));
}
const program: Expectation = { text: '환영', verify: 'program', how: { kind: 'text', value: '환영합니다' } };
const agent: Expectation = { text: '안내', verify: 'agent', basis: '안내 문구의 뜻' };
const human: Expectation = { text: '어색하지 않음', verify: 'human' };
const kase = (id: string, ...expectations: Expectation[]): PlanCase => ({ id, title: `케이스 ${id}`, steps: ['첫 줄'], expectations });
const planOf = (...cases: PlanCase[]): Plan => ({ title: '연습', cases });

const started: RunEventBody = {
  type: 'run_started',
  runId: 'r1',
  config: { name: '연습', hosts: ['127.0.0.1'], profile: 'default', accounts: [] },
};
const submit = (plan: Plan, revision = 1): RunEventBody => ({ type: 'plan_submitted', plan, revision });
const approve = (revision = 1): RunEventBody => ({ type: 'plan_approved', revision });
const running = (plan: Plan): RunEventBody[] => [started, submit(plan), approve()];
const check = (caseId: string, index: number, verdict: Verdict, judge: 'program' | 'agent' | 'human' = 'program'): RunEventBody => ({
  type: 'check_done', caseId, index, verdict, judge,
});
const request = (caseId: string): ActionRequest => ({ caseId, step: 0, say: '누르기', kind: 'click', ref: 'e1' });
const requested = (actionId: string, caseId = '1'): RunEventBody => ({ type: 'action_requested', actionId, request: request(caseId) });
const done = (actionId: string, ok = true): RunEventBody => ({ type: 'action_done', actionId, ok, url: 'http://127.0.0.1/' });
const ended = (caseId = '1'): RunEventBody => ({ type: 'case_ended', caseId });
const caseAfter = (plan: Plan, ...bodies: RunEventBody[]): CaseView => reduce(ev(...running(plan), ...bodies)).cases[0]!;

describe('주행의 단계', () => {
  const plan = planOf(kase('1', program));
  const phase = (...bodies: RunEventBody[]) => reduce(ev(...bodies)).phase;

  it('승인 전에는 awaiting_approval, 승인 뒤에는 running이다', () => {
    expect(phase(started)).toBe('awaiting_plan');
    expect(phase(started, submit(plan))).toBe('awaiting_approval');
    expect(phase(started, submit(plan), approve())).toBe('running');
  });

  it('되돌려 보내면 awaiting_plan으로 돌아가고 메모가 남는다', () => {
    const view = reduce(ev(started, submit(plan), { type: 'plan_returned', memo: '케이스 추가' }));
    expect(view).toMatchObject({ phase: 'awaiting_plan', returnMemo: '케이스 추가' });
    expect(reduce(ev(started, submit(plan), { type: 'plan_returned', memo: 'm' }, submit(plan, 2))).returnMemo).toBeUndefined();
  });

  it('옛 revision의 승인은 새로 제출한 계획을 승인하지 않는다', () => {
    expect(phase(started, submit(plan, 1), submit(plan, 2), approve(1))).toBe('awaiting_approval');
  });

  it('제출한 계획은 승인할 때까지 케이스 목록에 들어가지 않고 따로 보인다', () => {
    const view = reduce(ev(started, submit(plan)));
    expect(view.cases).toEqual([]);
    expect(view.pendingPlan).toEqual({ ...plan, revision: 1, affectedFailures: [], affectedInterrupted: [], changes: [] });
    expect(reduce(ev(...running(plan))).pendingPlan).toBeUndefined();
  });

  it('일시중지 중에 다시 제출해 승인받아도 재개 전에는 paused다', () => {
    const paused: RunEventBody[] = [...running(plan), { type: 'paused' }, submit(plan, 2), approve(2)];
    expect(phase(...paused)).toBe('paused');
    expect(phase(...paused, { type: 'resumed' })).toBe('running');
  });

  it('허용되지 않는 단계 이동은 무시한다', () => {
    const jumps: RunEventBody[] = [
      { type: 'resumed' }, { type: 'paused' }, { type: 'human_done', outcome: 'done', url: '' },
      { type: 'human_requested', ask: 'x' }, { type: 'agent_done' }, { type: 'finalized' },
    ];
    for (const e of jumps) {
      expect(phase(started, e)).toBe('awaiting_plan');
      expect(phase(started, submit(plan), e)).toBe('awaiting_approval');
    }
    expect(phase(...running(plan), { type: 'finalized' })).toBe('running');
    expect(phase(...running(plan), { type: 'plan_returned', memo: 'm' })).toBe('running');
  });

  it('주행 중에 다시 제출하면 새 revision이 승인돼야 running이 된다', () => {
    expect(phase(...running(plan), submit(plan, 2))).toBe('awaiting_approval');
    expect(phase(...running(plan), submit(plan, 2), approve(2))).toBe('running');
  });

  it('paused와 resumed가 phase를 오간다', () => {
    expect(phase(...running(plan), { type: 'paused' })).toBe('paused');
    expect(phase(...running(plan), { type: 'paused' }, { type: 'resumed' })).toBe('running');
  });

  it('stopped 뒤의 사건은 phase를 바꾸지 않는다', () => {
    const after: RunEventBody[] = [{ type: 'resumed' }, approve(), submit(plan, 2), { type: 'agent_done' }, { type: 'finalized' }];
    for (const e of after) expect(phase(...running(plan), { type: 'stopped' }, e)).toBe('stopped');
  });

  it('human_requested 동안 phase는 human_turn이고 humanAsk가 보인다', () => {
    const ask: RunEventBody = { type: 'human_requested', ask: '캡차 풀기' };
    expect(reduce(ev(...running(plan), ask))).toMatchObject({ phase: 'human_turn', humanAsk: '캡차 풀기' });
    const after = reduce(ev(...running(plan), ask, { type: 'human_done', outcome: 'done', url: 'http://127.0.0.1/a' }));
    expect(after.phase).toBe('running');
    expect(after.humanAsk).toBeUndefined();
    expect(after.humanTurns).toEqual([
      { ask: '캡차 풀기', startedAt: '2026-01-01T00:00:03.000Z', endedAt: '2026-01-01T00:00:04.000Z', outcome: 'done', url: 'http://127.0.0.1/a' },
    ]);
  });

  it('agent_done의 메모와 마무리가 보인다', () => {
    const agentDone: RunEventBody = { type: 'agent_done', note: '결제창이 열리지 않음' };
    expect(reduce(ev(...running(plan), agentDone))).toMatchObject({ phase: 'agent_done', agentNote: '결제창이 열리지 않음' });
    expect(phase(...running(plan), agentDone, { type: 'finalized' })).toBe('finalized');
  });
});

describe('케이스의 결과', () => {
  it('시작 전에는 waiting, 액션이 나가면 running이다', () => {
    const plan = planOf(kase('1', program));
    expect(caseAfter(plan).result).toBe('waiting');
    expect(caseAfter(plan, requested('a1')).result).toBe('running');
  });

  it('확인 가능한 기대 결과가 모두 pass이고 실패한 액션이 없으면 pass다', () => {
    const plan = planOf(kase('1', program, agent));
    expect(caseAfter(plan, requested('a1'), done('a1'), check('1', 0, 'pass')).result).toBe('running');
    expect(caseAfter(plan, requested('a1'), done('a1'), check('1', 0, 'pass'), check('1', 1, 'pass', 'agent')).result).toBe('pass');
  });

  it('기대 결과 하나가 fail이면 fail이다', () => {
    expect(caseAfter(planOf(kase('1', program, agent)), check('1', 0, 'fail')).result).toBe('fail');
  });

  it('액션이 ok=false로 끝나면 기대 결과가 모두 pass여도 fail이다', () => {
    expect(caseAfter(planOf(kase('1', program)), requested('a1'), done('a1', false), check('1', 0, 'pass')).result).toBe('fail');
  });

  it('낡은 요소 번호로 막힌 액션은 케이스를 실패로 만들지 않고 다음 액션으로 남지도 않는다', () => {
    const c = caseAfter(planOf(kase('1', program)), requested('a1'), { type: 'action_blocked', actionId: 'a1', reason: 'stale' }, check('1', 0, 'pass'));
    expect(c.result).toBe('pass');
    expect(c.actions[0]).toMatchObject({ status: 'blocked', blockedReason: 'stale' });
  });

  it('끝난 케이스에 확인하지 않은 기대 결과가 있으면 unchecked다', () => {
    expect(caseAfter(planOf(kase('1', program, agent)), check('1', 0, 'pass'), ended()).result).toBe('unchecked');
    expect(caseAfter(planOf(kase('1', program, human)), ended()).result).toBe('unchecked');
  });

  it('human 기대 결과만 남았으면 needs_human이고 사람이 판단하면 pass나 fail이 된다', () => {
    const plan = planOf(kase('1', program, human));
    expect(caseAfter(plan, check('1', 0, 'pass'), ended()).result).toBe('needs_human');
    expect(caseAfter(plan, check('1', 0, 'pass'), ended(), check('1', 1, 'pass', 'human')).result).toBe('pass');
    expect(caseAfter(plan, check('1', 0, 'pass'), ended(), check('1', 1, 'fail', 'human')).result).toBe('fail');
  });

  it('에이전트가 다 돌았다고 하면 손대지 않은 케이스도 unchecked다', () => {
    expect(caseAfter(planOf(kase('1', program)), { type: 'agent_done' }).result).toBe('unchecked');
  });
});

describe('화면에 보일 내용', () => {
  it('기대 결과에 확인 방법이 실린다', () => {
    const c = caseAfter(planOf(kase('1', program, agent, human)));
    expect(c.expectations).toEqual([program, agent, human]);
  });

  it('사람 판단 장면은 마지막에 남긴 것이 보이고 판정한 뒤에도 남는다', () => {
    const scene = (screenshot: string): RunEventBody => ({ type: 'scene_captured', caseId: '1', index: 0, screenshot });
    const c = caseAfter(planOf(kase('1', human)), scene('a.png'), scene('b.png'), ended(), check('1', 0, 'pass', 'human'));
    expect(c.expectations[0]).toMatchObject({ verdict: 'pass', judge: 'human', screenshot: 'b.png' });
  });

  it('남기지 않은 스크린샷의 까닭이 보인다', () => {
    const c = caseAfter(planOf(kase('1', program)), requested('a1'), {
      type: 'action_done', actionId: 'a1', ok: true, url: 'http://127.0.0.1/', screenshotSkipped: 'secret_visible',
    });
    expect(c.actions[0]).toMatchObject({ status: 'done', screenshotSkipped: 'secret_visible' });
  });

  it('주행, 액션, 확인의 시각이 실린다', () => {
    const view = reduce(ev(...running(planOf(kase('1', program))), requested('a1'), done('a1'), check('1', 0, 'pass')));
    expect(view.startedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(view.cases[0]!.actions[0]!.at).toBe('2026-01-01T00:00:03.000Z');
    expect(view.cases[0]!.expectations[0]!.at).toBe('2026-01-01T00:00:05.000Z');
  });

  it('진행률은 끝난 케이스 수 / 전체 케이스 수의 정수 %다', () => {
    const plan = planOf(...['1', '2', '3', '4', '5', '6'].map((id) => kase(id, program)));
    const view = reduce(ev(...running(plan), requested('a1'), done('a1'), check('1', 0, 'pass'), check('2', 0, 'pass'), check('3', 0, 'fail')));
    expect(view.progress).toEqual({ casesDone: 3, casesTotal: 6, percent: 50, actionsDone: 1 });
  });
});

describe('다시 제출한 계획서', () => {
  const failedCase = kase('1', program);
  const other = planOf(kase('2', agent));
  const again = (next: PlanCase, ...before: RunEventBody[]) =>
    reduce(ev(...running(planOf(kase('1', program))), ...before, ended(), submit(planOf(next), 2), approve(2))).cases[0]!;

  it('다른 계획서를 제출하고 멈추면 거기까지의 결과가 그대로 남는다', () => {
    const two = planOf(kase('1', program), kase('2', program));
    const view = reduce(ev(...running(two), check('1', 0, 'pass'), check('2', 0, 'fail'), submit(other, 2), { type: 'stopped' }));
    expect(view.cases.map((c) => [c.id, c.result])).toEqual([['1', 'pass'], ['2', 'fail']]);
  });

  it('다른 계획서가 되돌아온 뒤 원래 계획서를 다시 승인받아도 실패가 남는다', () => {
    const detour: RunEventBody[] = [submit(other, 2), { type: 'plan_returned', memo: 'm' }, submit(planOf(failedCase), 3), approve(3)];
    expect(reduce(ev(...running(planOf(failedCase)), check('1', 0, 'fail'), ...detour)).cases[0]!.result).toBe('fail');
    expect(reduce(ev(...running(planOf(failedCase)), requested('a1'), done('a1', false), ...detour)).cases[0]!.result).toBe('fail');
  });

  it('기대 결과가 하나라도 바뀌거나 순서가 바뀌면 판정을 이어받지 않는다', () => {
    for (const next of [kase('1', program, agent), { ...kase('1', program), steps: ['첫 줄.'] }]) {
      expect(again(next, check('1', 0, 'pass')).expectations[0]!.verdict).toBeUndefined();
    }
  });

  it('바뀐 케이스의 앞선 실패는 케이스 밖에 따로 남는다', () => {
    const next = planOf(kase('1', agent));
    const view = reduce(ev(...running(planOf(failedCase)), check('1', 0, 'fail'), submit(next, 2), approve(2), check('1', 0, 'fail')));
    expect(view.priorFailures).toMatchObject([{ revision: 1, caseId: '1', kind: 'expectation', index: 0, text: '환영' }]);
  });

  it('확인 방법이 바뀐 기대 결과는 옛 판정을 물려받지 않는다', () => {
    const changed: Expectation = { ...program, how: { kind: 'text', value: '다른 글자' } };
    expect(again(kase('1', changed), check('1', 0, 'pass')).expectations[0]!.verdict).toBeUndefined();
  });

  it('케이스 id가 다르면 이어받지 않는다', () => {
    expect(again(kase('2', program), check('1', 0, 'pass')).expectations[0]!.verdict).toBeUndefined();
  });

  it('바뀐 케이스의 옛 액션은 남아 보이지만 결과를 바꾸지 않는다', () => {
    const c = again(kase('1', agent), requested('a1'), done('a1', false));
    expect(c.actions).toMatchObject([{ actionId: 'a1', revision: 1, status: 'failed' }]);
    expect(c.result).toBe('waiting');
  });
});

describe('판정의 이력', () => {
  it('실패 뒤에 통과로 바뀌면 마지막 판정이 결과이고 앞의 실패가 드러난다', () => {
    const x = caseAfter(planOf(kase('1', agent)), check('1', 0, 'fail', 'agent'), check('1', 0, 'pass', 'agent')).expectations[0]!;
    expect(x).toMatchObject({ verdict: 'pass', retried: true, attempts: [{ verdict: 'fail' }, { verdict: 'pass' }] });
  });

  it('한 번에 통과했거나 통과를 다시 확인한 것은 retried가 아니다', () => {
    const x = caseAfter(planOf(kase('1', program)), check('1', 0, 'pass'), check('1', 0, 'pass')).expectations[0]!;
    expect(x.attempts).toHaveLength(2);
    expect(x.retried).toBeUndefined();
  });

  it('사람이 판정한 항목의 장면은 바뀌지 않는다', () => {
    const scene = (screenshot: string): RunEventBody => ({ type: 'scene_captured', caseId: '1', index: 0, screenshot });
    const c = caseAfter(planOf(kase('1', human)), scene('a.png'), check('1', 0, 'pass', 'human'), scene('b.png'));
    expect(c.expectations[0]!.screenshot).toBe('a.png');
  });

  it('액션 없이 통과한 케이스에 표시가 붙는다', () => {
    const plan = planOf(kase('1', program));
    expect(caseAfter(plan, check('1', 0, 'pass')).noActions).toBe(true);
    expect(caseAfter(plan, requested('a1'), done('a1'), check('1', 0, 'pass')).noActions).toBeUndefined();
    expect(caseAfter(plan, check('1', 0, 'fail')).noActions).toBeUndefined();
  });

  it('케이스를 닫은 뒤의 액션은 액션 없이 통과했다는 표시를 지우지 않는다', () => {
    const plan = planOf(kase('1', program));
    const end: RunEventBody = { type: 'case_ended', caseId: '1' };
    expect(caseAfter(plan, check('1', 0, 'pass'), end, requested('a1'), done('a1')).noActions).toBe(true);
    expect(caseAfter(plan, check('1', 0, 'pass'), end, requested('a1'), done('a1'), end).noActions).toBe(true);
    expect(caseAfter(plan, requested('a1'), done('a1'), check('1', 0, 'pass'), end).noActions).toBeUndefined();
  });
});

describe('읽거나 사람이 한 계획 줄', () => {
  const read = (step = 0, more: { truncated?: true } = {}): RunEventBody => ({ type: 'step_read', caseId: '1', step, ...more });
  const ask = (step?: number): RunEventBody => ({ type: 'human_requested', ask: '해 주세요', ...(step === undefined ? {} : { caseId: '1', step }) });
  const answer = (outcome: 'done' | 'cannot' = 'done'): RunEventBody => ({ type: 'human_done', outcome, url: '' });
  const plan = planOf(kase('1', program));

  it('읽기와 사람 차례가 어느 줄인지와 함께 남고, 액션으로 세지 않는다', () => {
    const view = reduce(ev(...running(plan), read(), ask(0), answer()));
    expect(view.cases[0]).toMatchObject({ result: 'running', actions: [], marks: [{ step: 0, by: 'read' }, { step: 0, by: 'human' }] });
    expect(view.progress.actionsDone).toBe(0);
    expect(view.humanTurns).toMatchObject([{ caseId: '1', step: 0, outcome: 'done' }]);
  });

  it('사람이 못 하겠다고 했거나 아직 답하지 않았으면 그 줄을 한 것으로 치지 않지만, 손댄 케이스다', () => {
    expect(caseAfter(plan, ask(0))).toMatchObject({ result: 'running', marks: [] });
    expect(caseAfter(plan, ask(0), answer('cannot'))).toMatchObject({ result: 'running', marks: [] });
    expect(caseAfter(plan, ask(), answer())).toMatchObject({ result: 'waiting', marks: [] });
  });

  it('액션 없이 읽기나 사람 차례로만 통과한 케이스는 액션 없는 통과와 다르다', () => {
    for (const mark of [[read()], [ask(0), answer()]]) {
      const c = caseAfter(plan, ...mark, check('1', 0, 'pass'));
      expect(c).toMatchObject({ result: 'pass', onlyLooked: true });
      expect(c.noActions).toBeUndefined();
    }
    const acted = caseAfter(plan, read(), requested('a1'), done('a1'), check('1', 0, 'pass'));
    expect([acted.onlyLooked, acted.noActions]).toEqual([undefined, undefined]);
    expect(caseAfter(plan, ask(0), answer('cannot'), check('1', 0, 'pass')).noActions).toBe(true);
  });

  it('줄이 하나라도 비었거나 다 읽지 못한 표시뿐이면 액션 없는 통과 그대로다', () => {
    const two: Plan = planOf({ ...kase('1', program), steps: ['첫 줄', '둘째 줄'] });
    const passed = (...marks: RunEventBody[]): CaseView => caseAfter(two, ...marks, check('1', 0, 'pass'));
    for (const c of [passed(read(0)), passed(read(0), read(1, { truncated: true })), passed(ask(0), answer())]) {
      expect(c.noActions).toBe(true);
      expect(c.onlyLooked).toBeUndefined();
    }
    for (const c of [passed(read(0), read(1)), passed(read(0), read(1, { truncated: true }), read(1)), passed(read(0), ask(1), answer())]) {
      expect(c.onlyLooked).toBe(true);
      expect(c.noActions).toBeUndefined();
    }
  });

  it('다 읽지 못한 화면이었으면 표시가 남고, 케이스가 바뀌면 앞의 읽기를 이어받지 않는다', () => {
    expect(caseAfter(plan, read(0, { truncated: true })).marks).toMatchObject([{ truncated: true }]);
    const changed = planOf(kase('1', agent));
    expect(caseAfter(plan, read(), submit(changed, 2), approve(2))).toMatchObject({ marks: [], result: 'waiting' });
    expect(caseAfter(plan, read(), submit(plan, 2), approve(2)).marks).toHaveLength(1);
  });
});

describe('미확인으로 남긴 기대 결과', () => {
  const unverified = (index = 0, reason = '보낼 수 없음'): RunEventBody => ({ type: 'check_unverified', caseId: '1', index, reason });

  it('까닭이 남고, 나머지가 모두 통과여도 케이스는 통과가 아니다', () => {
    const c = caseAfter(planOf(kase('1', program, agent)), requested('a1'), done('a1'), check('1', 0, 'pass'), unverified(1), ended());
    expect(c.result).toBe('unchecked');
    expect(c.expectations[1]).toMatchObject({ unverified: [{ reason: '보낼 수 없음' }] });
    expect(c.expectations[1]!.verdict).toBeUndefined();
  });

  it('이미 난 판정은 덮지 못한다', () => {
    for (const verdict of ['fail', 'pass'] as const) {
      const c = caseAfter(planOf(kase('1', program)), check('1', 0, verdict), unverified(), ended());
      expect(c.result).toBe(verdict);
      expect(c.expectations[0]!.unverified).toBeUndefined();
    }
  });

  it('뒤에 판정하면 그 판정이 결과이고, 미확인이었던 것도 남는다', () => {
    const c = caseAfter(planOf(kase('1', program)), requested('a1'), done('a1'), unverified(), unverified(0, '아직'), check('1', 0, 'pass'));
    expect(c.result).toBe('pass');
    expect(c.expectations[0]!.unverified).toMatchObject([{ reason: '보낼 수 없음' }, { reason: '아직' }]);
  });

  it('도구가 확인하지 못한 것은 판정이 아니고, 앞서 난 판정을 바꾸지 않는다', () => {
    const unseen: RunEventBody = { type: 'check_unverified', caseId: '1', index: 0, cause: 'frame' };
    const plan = planOf(kase('1', program));
    const c = caseAfter(plan, requested('a1'), done('a1'), unseen, ended());
    expect(c.result).toBe('unchecked');
    expect(c.expectations[0]!.unverified).toEqual([{ at: expect.any(String), cause: 'frame' }]);
    for (const verdict of ['fail', 'pass'] as const) {
      const x = caseAfter(plan, check('1', 0, verdict), unseen, ended());
      expect(x).toMatchObject({ result: verdict, expectations: [{ verdict, unverified: [{ cause: 'frame' }] }] });
    }
  });

  it('프로그램 확인을 한 번도 돌리지 않고 에이전트가 미확인으로 남긴 것을 구분한다', () => {
    const plan = planOf(kase('1', program, agent));
    const last = (...bodies: RunEventBody[]) => caseAfter(plan, ...bodies).expectations[0]!.unverified!.at(-1)!;
    expect(last(unverified())).toMatchObject({ skipped: true });
    const failed: RunEventBody = { type: 'engine_failed', during: 'check', error: '오류', caseId: '1', index: 0 };
    const unseen: RunEventBody = { type: 'check_unverified', caseId: '1', index: 0, cause: 'frame' };
    for (const tried of [failed, unseen]) expect(last(tried, unverified()).skipped).toBeUndefined();
    expect(caseAfter(plan, unverified(1)).expectations[1]!.unverified![0]!.skipped).toBeUndefined();
  });

  it('계획이 바뀌어 새로 확인할 케이스가 되거나 빠져도 까닭이 따로 남는다', () => {
    const plan = planOf(kase('1', program), kase('2', program));
    const after = (next: Plan) => reduce(ev(...running(plan), unverified(), submit(next, 2), approve(2))).priorUnverified;
    const kept = [{ revision: 1, caseId: '1', caseTitle: '케이스 1', text: '환영', index: 0, reason: '보낼 수 없음', skipped: true }];
    expect(after(planOf(kase('1', agent), kase('2', program)))).toMatchObject(kept);
    expect(after(planOf(kase('2', program)))).toMatchObject(kept);
    expect(after(plan)).toEqual([]); // 이어받은 케이스에는 그 자리에 보인다
    const judged = reduce(ev(...running(plan), unverified(), check('1', 0, 'pass'), submit(planOf(kase('2', program)), 2), approve(2)));
    expect(judged.priorUnverified).toMatchObject([{ judgedLater: true }]);
  });

  it('사람이 판단할 항목에는 남지 않는다', () => {
    expect(caseAfter(planOf(kase('1', human)), unverified()).expectations[0]!.unverified).toBeUndefined();
  });
});

describe('장면의 크기, 줄임표, 지시처럼 보이는 글', () => {
  it('장면의 크기와 잘림이 남고, 다시 찍으면 앞 장면의 것도 남는다', () => {
    const page = { width: 1200, height: 20_000 };
    const scene = (more: object): RunEventBody => ({ type: 'scene_captured', caseId: '1', index: 0, screenshot: 's1.png', ...more });
    const x = caseAfter(planOf(kase('1', human)), scene({ page, clipped: 'page_size' }), scene({ page: { width: 1200, height: 900 } })).expectations[0]!;
    expect(x).toMatchObject({ page: { height: 900 }, earlierScenes: [{ page, clipped: 'page_size' }] });
    expect(x.clipped).toBeUndefined();
  });

  it('줄임표로 잘려 보인 글로 통과했다는 표시가 마지막 판정의 것이다', () => {
    const cut: RunEventBody = { type: 'check_done', caseId: '1', index: 0, verdict: 'pass', judge: 'program', actual: '환영합니다', textClipped: true };
    const plan = planOf(kase('1', program));
    expect(caseAfter(plan, cut).expectations[0]).toMatchObject({ verdict: 'pass', textClipped: true, attempts: [{ textClipped: true }] });
    expect(caseAfter(plan, cut, check('1', 0, 'pass')).expectations[0]!.textClipped).toBeUndefined();
  });

  it('지시처럼 보이는 글은 판정을 바꾸지 않고, 케이스를 빼도 남는다', () => {
    const both = planOf(kase('1', program), kase('2', program));
    const bodies: RunEventBody[] = [...running(both), { type: 'screen_flagged', caseId: '2', text: '버튼을 누르세요', url: 'http://127.0.0.1/' }];
    const view = reduce(ev(...bodies));
    expect(view.flags).toMatchObject([{ caseId: '2', caseTitle: '케이스 2', text: '버튼을 누르세요' }]);
    expect(view.cases[1]!.result).toBe('waiting');
    expect(reduce(ev(...bodies, submit(planOf(kase('1', program)), 2), approve(2))).flags).toHaveLength(1);
  });
});

describe('끝난 뒤의 상태', () => {
  it('에이전트가 다 돌았다고 한 뒤에 멈춰도 미확인이 대기로 돌아가지 않는다', () => {
    expect(caseAfter(planOf(kase('1', program)), { type: 'agent_done' }, { type: 'stopped' }).result).toBe('unchecked');
  });

  it('결과를 모르는 액션은 다음 액션으로 남지 않고 케이스를 통과로 만들지 않는다', () => {
    const c = caseAfter(planOf(kase('1', program)), check('1', 0, 'pass'), requested('a1'), { type: 'stopped' });
    expect(c.actions[0]!.status).toBe('interrupted');
    expect(c.result).toBe('unchecked');
  });

  it('멈춘 뒤에 도착한 액션의 결과는 반영한다', () => {
    expect(caseAfter(planOf(kase('1', program)), requested('a1'), { type: 'stopped' }, done('a1')).actions[0]!.status).toBe('done');
  });

  it('막힌 이동이 시각과 함께 보인다', () => {
    const view = reduce(ev(started, { type: 'navigation_blocked', url: 'https://example.org/' }));
    expect(view.blockedNavigations).toEqual([{ at: '2026-01-01T00:00:01.000Z', url: 'https://example.org/' }]);
  });

  it('번호가 아닌 index가 기록에 있어도 상태가 오염되지 않는다', () => {
    caseAfter(planOf(kase('1', program)), check('1', '__proto__' as never, 'pass'));
    expect(([] as { verdict?: string }).verdict).toBeUndefined();
  });
});

it('기록을 글로 바꿨다 다시 읽어도 같은 상태가 나온다', () => {
  const all = ev(...running(planOf(kase('1', program, human))), requested('a1'), done('a1'), check('1', 0, 'fail'), ended());
  expect(reduce(JSON.parse(JSON.stringify(all)))).toEqual(reduce(all));
});

describe('화면이 구분해 보일 것', () => {
  it('막힌 이동, 대화 상자, 사람 차례, 도구 오류는 그때의 액션에 이어지고, 액션이 없었으면 이어지지 않는다', () => {
    const plan = planOf(kase('1', program));
    const happened: RunEventBody[] = [
      { type: 'navigation_blocked', url: 'http://b.test/' },
      { type: 'dialog_handled', dialog: { type: 'alert', message: 'm', handled: 'dismissed' } },
      { type: 'engine_failed', during: 'check', error: '오류' },
      { type: 'human_requested', ask: '도움' },
    ];
    const ids = (v: ReturnType<typeof reduce>) => [v.blockedNavigations, v.dialogs, v.engineFailures, v.humanTurns].map((l) => l[0]!.actionId);
    expect(ids(reduce(ev(...running(plan), ...happened)))).toEqual([undefined, undefined, undefined, undefined]);
    expect(ids(reduce(ev(...running(plan), requested('a1'), done('a1'), requested('a2'), ...happened)))).toEqual(['a2', 'a2', 'a2', 'a2']);
  });

  it('시간 초과와 다 읽지 못한 화면은 그 액션에 표시된다', () => {
    const c = caseAfter(planOf(kase('1', program)), { type: 'screen_truncated' }, requested('a1'), { type: 'action_done', actionId: 'a1', ok: false, timedOut: true, url: '' }, { type: 'screen_truncated' });
    expect(c.actions).toMatchObject([{ status: 'failed', timedOut: true, truncated: true }]);
  });

  it('승인을 기다리는 계획에는 더해지고, 빠지고, 바뀌고, 제목이나 출처만 바뀐 케이스가 실린다', () => {
    const before = planOf(kase('1', program), kase('2', program), kase('3', program), kase('4', program));
    const next = planOf({ ...kase('1', program), title: '새 제목' }, { ...kase('2', program), source: '출처' }, kase('3', agent), kase('5', program));
    expect(reduce(ev(...running(before), submit(next, 2))).pendingPlan!.changes).toEqual([
      { caseId: '1', title: '새 제목', previousTitle: '케이스 1', effect: 'renamed' }, { caseId: '2', title: '케이스 2', effect: 'renamed' },
      { caseId: '3', title: '케이스 3', effect: 'recheck' }, { caseId: '5', title: '케이스 5', effect: 'added' }, { caseId: '4', title: '케이스 4', effect: 'removed' },
    ]);
    expect(reduce(ev(...running(before), submit(before, 2))).pendingPlan!.changes).toEqual([]);
  });

  it('빠진 케이스의 액션은 따로 남고, 케이스가 돌아오면 앞선 계획의 액션으로 이어진다', () => {
    const both = planOf(kase('1', program), kase('2', program));
    const bodies = [...running(both), requested('a1', '2'), done('a1'), submit(planOf(kase('1', program)), 2), approve(2)];
    expect(reduce(ev(...bodies)).removedCases).toMatchObject([{ id: '2', title: '케이스 2', actions: [{ actionId: 'a1' }] }]);
    const back = reduce(ev(...bodies, submit(both, 3), approve(3)));
    expect(back.removedCases).toEqual([]);
    expect(back.cases[1]).toMatchObject({ id: '2', result: 'waiting', sinceRevision: 3, actions: [{ actionId: 'a1', revision: 1 }] });
  });
});
