import type {
  ActionRequest, BlockReason, CaseResult, DialogNotice, Expectation, Judge, Phase, Plan, PlanCase, ProgramCheck, RunConfig, RunEvent, Shot, StopReason, Verdict,
} from './types.js';

/** 판정 한 번 */
export interface Attempt extends Shot {
  at: string;
  verdict: Verdict;
  judge: Judge;
  actual?: string;
  reason?: string;
}

export interface ExpectationView extends Shot {
  text: string;
  verify: 'program' | 'agent' | 'human';
  how?: ProgramCheck;
  basis?: string;
  at?: string;
  verdict?: Verdict;
  judge?: Judge;
  actual?: string;
  reason?: string;
  /** 지금까지의 모든 판정. 마지막 것이 위의 결과다 */
  attempts?: Attempt[];
  /** 앞서 실패한 적이 있는데 지금은 통과임 */
  retried?: true;
}

export interface ActionView extends Shot {
  actionId: string;
  at: string;
  /** 어느 계획(승인된 revision)에서 한 액션인지 */
  revision: number;
  request: ActionRequest;
  /** interrupted는 입력이 나갔는지 알 수 없이 끊긴 것이다 */
  status: 'next' | 'done' | 'failed' | 'blocked' | 'interrupted';
  blockedReason?: BlockReason;
  /** 막혔지만 입력은 나갔음(누른 뒤의 이동이 막힘) */
  inputSent?: true;
  error?: string;
  /** 브라우저가 낸 오류의 원문(가린 것) */
  detail?: string;
  /** 넣은 뒤 칸에 든 값이 넣은 글과 다름. 사이트가 모양을 바꿨거나 받지 않은 것이다 */
  valueMatched?: false;
  url?: string;
}

export interface CaseView {
  id: string;
  title: string;
  source?: string;
  steps: string[];
  result: CaseResult;
  /** 액션을 하나도 하지 않고 통과함 */
  noActions?: true;
  expectations: ExpectationView[];
  actions: ActionView[];
}

/** 실패 한 번. 케이스를 바꾸거나 빼도 사라지지 않는다 */
export interface Failure {
  /** 실패할 때 따르던 계획의 번호 */
  revision: number;
  at: string;
  caseId: string;
  caseTitle: string;
  kind: 'action' | 'expectation';
  /** 액션의 할 일이나 기대 결과의 글 */
  text: string;
  /** 기대 결과의 번호 */
  index?: number;
  /** 오류의 원문, 실제 값, 또는 판정의 이유 */
  detail?: string;
  /** 같은 계획에서 다시 확인해 통과로 바뀜 */
  passedLater?: true;
}

/** 입력 도중에 끊겨 결과를 모르는 액션 */
export type Interrupted = Omit<Failure, 'kind' | 'index' | 'passedLater'>;

/** 승인하면 케이스가 어떻게 되는지. removed는 없어짐, recheck는 바뀌어 처음부터 다시 확인함 */
type Affected<T> = T & { effect: 'removed' | 'recheck' };

/** 승인을 기다리는 계획과, 승인하면 케이스의 결과에서 빠질 것 */
export type PendingPlan = Plan & {
  revision: number;
  affectedFailures: Affected<Failure>[];
  affectedInterrupted: Affected<Interrupted>[];
};

export interface HumanTurn {
  ask: string;
  startedAt: string;
  endedAt?: string;
  outcome?: 'done' | 'cannot';
  url?: string;
}

export interface RunView {
  runId: string;
  config: RunConfig;
  startedAt: string;
  phase: Phase;
  /** 사람이 멈춘 것이 아니면 그 까닭 */
  stopReason?: StopReason;
  /** 마지막으로 제출된 계획의 번호 */
  planRevision: number;
  /** 지금 따르는, 승인된 계획의 번호. 없으면 0 */
  approvedRevision: number;
  /** 승인을 기다리는 계획 */
  pendingPlan?: PendingPlan;
  /** 지금의 케이스에 이어지지 않은, 앞선 계획에서의 실패 */
  priorFailures: Failure[];
  returnMemo?: string;
  humanAsk?: string;
  humanTurns: HumanTurn[];
  agentNote?: string;
  blockedNavigations: { at: string; url: string }[];
  dialogs: ({ at: string } & DialogNotice)[];
  /** 상한을 넘어 기록하지 않은 대화 상자가 더 있음 */
  dialogsOmitted?: true;
  cases: CaseView[];
  progress: { casesDone: number; casesTotal: number; percent: number; actionsDone: number };
}

interface CaseState {
  plan: PlanCase;
  expectations: ExpectationView[];
  ended: boolean;
  /** 이 번호부터의 액션과 판정이 결과에 쓰인다. 케이스가 그대로면 앞 계획의 것을 이어받는다 */
  sinceRevision: number;
}

/** 단계를 바꾸는 사건마다 허용되는 이전 단계 */
const ALLOWED_FROM: Partial<Record<RunEvent['type'], Phase[]>> = {
  plan_submitted: ['awaiting_plan', 'awaiting_approval', 'running', 'paused'],
  plan_returned: ['awaiting_approval'],
  plan_approved: ['awaiting_approval'],
  action_requested: ['running', 'paused'],
  human_requested: ['running'],
  human_done: ['human_turn'],
  paused: ['running'],
  resumed: ['paused'],
  agent_done: ['running', 'paused'],
  finalized: ['agent_done'],
};

const FINISHED: CaseResult[] = ['pass', 'fail', 'unchecked', 'needs_human'];

const expectationKey = (e: Expectation & { how?: ProgramCheck; basis?: string }): string => JSON.stringify([e.text, e.verify, e.how ?? null, e.basis ?? null]);
const caseKey = (c: PlanCase): string => JSON.stringify([c.steps, c.expectations.map(expectationKey)]);
const shotOf = (e: Shot): Shot => ({ screenshot: e.screenshot, screenshotSkipped: e.screenshotSkipped });

/** 계획 줄과 기대 결과가 순서까지 똑같은지. 하나라도 다르면 액션도 판정도 이어받지 않는다 */
const sameCase = (a: PlanCase, b: PlanCase): boolean => caseKey(a) === caseKey(b);

/** 새로 승인된 계획의 케이스를 만든다 */
function buildCase(plan: PlanCase, revision: number, old: CaseState | undefined): CaseState {
  if (old && sameCase(old.plan, plan)) return { ...old, plan };
  return { plan, expectations: plan.expectations.map((e) => ({ ...e })), ended: false, sinceRevision: revision };
}

function caseView(c: CaseState, allActions: ActionView[], phase: Phase, agentFinished: boolean): CaseView {
  const { expectations } = c;
  const actions = allActions.filter((a) => a.request.caseId === c.plan.id);
  const relevant = actions.filter((a) => a.revision >= c.sinceRevision);
  const touched = relevant.length > 0 || expectations.some((e) => e.at);
  const closed = c.ended || agentFinished || phase === 'stopped';

  const result = ((): CaseResult => {
    if (expectations.some((e) => e.verdict === 'fail') || relevant.some((a) => a.status === 'failed')) return 'fail';
    if (!touched) return agentFinished || c.ended ? 'unchecked' : 'waiting';
    const unverified = expectations.some((e) => e.verify !== 'human' && !e.verdict);
    if (unverified || relevant.some((a) => a.status === 'interrupted')) return closed ? 'unchecked' : 'running';
    if (expectations.some((e) => !e.verdict)) return closed ? 'needs_human' : 'running';
    return 'pass';
  })();
  const noActions = result === 'pass' && !relevant.some((a) => a.status === 'done' || a.inputSent);
  return { ...c.plan, result, ...(noActions ? { noActions } : {}), expectations, actions };
}

/** 사건을 처음부터 접어 화면에 보일 상태를 만든다. 같은 기록이면 언제나 같은 상태가 나온다 */
export function reduce(events: RunEvent[]): RunView {
  const first = events[0];
  if (first?.type !== 'run_started') throw new Error('기록이 run_started로 시작하지 않습니다');

  let phase = 'awaiting_plan' as Phase;
  let paused = false;
  let agentFinished = false;
  let planRevision = 0;
  let approvedRevision = 0;
  let pending: (Plan & { revision: number }) | undefined;
  let returnMemo: string | undefined;
  let agentNote: string | undefined;
  let stopReason: StopReason | undefined;
  let cases: CaseState[] = [];
  const humanTurns: HumanTurn[] = [];
  const blockedNavigations: { at: string; url: string }[] = [];
  const dialogs: RunView['dialogs'] = [];
  let dialogsOmitted = false;
  const actions: ActionView[] = [];
  const failedChecks: Failure[] = [];
  /** 계획의 번호와 케이스 번호 → 그때의 제목 */
  const titles = new Map<string, string>();

  const actionOf = (id: string): ActionView | undefined => actions.find((a) => a.actionId === id);
  const expectationOf = (caseId: string, index: number): ExpectationView | undefined =>
    Number.isInteger(index) ? cases.find((c) => c.plan.id === caseId)?.expectations[index] : undefined;
  /** 지금의 케이스에 이어진 실패인지. 아니면 앞선 계획의 실패로 따로 보인다 */
  const isCurrent = (f: Interrupted): boolean => cases.some((c) => c.plan.id === f.caseId && f.revision >= c.sinceRevision);
  const interruptPending = (): void => {
    for (const a of actions) if (a.status === 'next') a.status = 'interrupted';
  };

  for (const e of events) {
    const allowed = ALLOWED_FROM[e.type];
    if (phase === 'finalized' || (allowed && !allowed.includes(phase))) continue;
    switch (e.type) {
      case 'run_started':
      case 'plan_rejected':
      case 'engine_failed':
        break;
      case 'plan_submitted':
        planRevision = e.revision;
        pending = { ...e.plan, revision: e.revision };
        returnMemo = undefined;
        phase = 'awaiting_approval';
        break;
      case 'plan_returned':
        pending = undefined;
        returnMemo = e.memo;
        phase = 'awaiting_plan';
        break;
      case 'plan_approved': {
        if (!pending || e.revision !== pending.revision) break;
        const previous = cases;
        cases = pending.cases.map((p) => buildCase(p, e.revision, previous.find((c) => c.plan.id === p.id)));
        for (const c of cases) titles.set(`${e.revision}/${c.plan.id}`, c.plan.title);
        approvedRevision = e.revision;
        pending = undefined;
        phase = paused ? 'paused' : 'running';
        break;
      }
      case 'action_requested':
        interruptPending();
        actions.push({ actionId: e.actionId, at: e.at, revision: approvedRevision, request: e.request, status: 'next' });
        break;
      case 'action_done': {
        const action = actionOf(e.actionId);
        if (action) Object.assign(action, { status: e.ok ? 'done' : 'failed', error: e.error, detail: e.detail, valueMatched: e.valueMatched, url: e.url, ...shotOf(e) });
        break;
      }
      case 'action_blocked': {
        const action = actionOf(e.actionId);
        if (action) Object.assign(action, { status: 'blocked', blockedReason: e.reason, inputSent: e.inputSent, detail: e.detail });
        break;
      }
      case 'action_interrupted': {
        const action = actionOf(e.actionId);
        if (action) Object.assign(action, { status: 'interrupted', blockedReason: e.reason, detail: e.detail });
        break;
      }
      case 'check_done': {
        const x = expectationOf(e.caseId, e.index);
        if (!x) break;
        const { at, verdict, judge, actual, reason } = e;
        // 사람의 판정에는 스크린샷이 없으므로 앞서 남긴 장면을 지우지 않는다
        Object.assign(x, { at, verdict, judge, actual, reason, ...(judge === 'human' ? {} : shotOf(e)) });
        x.retried = verdict === 'pass' && x.attempts?.some((a) => a.verdict === 'fail') ? true : undefined;
        x.attempts = [...(x.attempts ?? []), { at, verdict, judge, actual, reason, ...shotOf(e) }];
        if (verdict === 'fail') {
          const { caseId, index } = e;
          const caseTitle = titles.get(`${approvedRevision}/${caseId}`)!;
          failedChecks.push({ revision: approvedRevision, at, caseId, caseTitle, kind: 'expectation', text: x.text, index, detail: actual ?? reason });
        } else {
          for (const f of failedChecks) if (f.caseId === e.caseId && f.index === e.index && isCurrent(f)) f.passedLater = true;
        }
        break;
      }
      case 'scene_captured': {
        const x = expectationOf(e.caseId, e.index);
        if (x && !x.verdict) Object.assign(x, { at: e.at, ...shotOf(e) });
        break;
      }
      case 'case_ended': {
        const c = cases.find((x) => x.plan.id === e.caseId);
        if (c) c.ended = true;
        break;
      }
      case 'navigation_blocked':
        blockedNavigations.push({ at: e.at, url: e.url });
        break;
      case 'dialog_handled':
        dialogs.push({ at: e.at, ...e.dialog });
        break;
      case 'dialogs_omitted':
        dialogsOmitted = true;
        break;
      case 'human_requested':
        humanTurns.push({ ask: e.ask, startedAt: e.at });
        phase = 'human_turn';
        break;
      case 'human_done':
        Object.assign(humanTurns.at(-1)!, { endedAt: e.at, outcome: e.outcome, url: e.url });
        phase = 'running';
        break;
      case 'paused':
        paused = true;
        phase = 'paused';
        break;
      case 'resumed':
        paused = false;
        phase = 'running';
        break;
      case 'stopped':
        interruptPending();
        stopReason = e.reason;
        phase = 'stopped';
        break;
      case 'agent_done':
        interruptPending();
        agentFinished = true;
        agentNote = e.note;
        phase = 'agent_done';
        break;
      case 'finalized':
        phase = 'finalized';
        break;
    }
  }

  const views = cases.map((c) => caseView(c, actions, phase, agentFinished));
  const actionsThat = (status: ActionView['status']): Interrupted[] =>
    actions.filter((a) => a.status === status).map((a) => ({
      revision: a.revision,
      at: a.at,
      caseId: a.request.caseId,
      caseTitle: titles.get(`${a.revision}/${a.request.caseId}`)!,
      text: a.request.say,
      detail: a.detail ?? a.error,
    }));
  const failures = [
    ...actionsThat('failed').map((a): Failure => ({ ...a, kind: 'action' })),
    ...failedChecks,
  ].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const affectedBy = <T extends Interrupted>(plan: Plan, items: T[]): Affected<T>[] =>
    items.filter(isCurrent).flatMap((x): Affected<T>[] => {
      const next = plan.cases.find((c) => c.id === x.caseId);
      if (!next) return [{ ...x, effect: 'removed' }];
      return sameCase(cases.find((c) => c.plan.id === x.caseId)!.plan, next) ? [] : [{ ...x, effect: 'recheck' }];
    });
  const casesDone = views.filter((c) => FINISHED.includes(c.result)).length;
  return {
    runId: first.runId,
    config: first.config,
    startedAt: first.at,
    phase,
    ...(stopReason ? { stopReason } : {}),
    planRevision,
    approvedRevision,
    pendingPlan: pending && {
      ...pending,
      affectedFailures: affectedBy(pending, failures),
      affectedInterrupted: affectedBy(pending, actionsThat('interrupted')),
    },
    priorFailures: failures.filter((f) => !isCurrent(f)),
    returnMemo,
    humanAsk: phase === 'human_turn' ? humanTurns.at(-1)?.ask : undefined,
    humanTurns,
    agentNote,
    blockedNavigations,
    dialogs,
    ...(dialogsOmitted ? { dialogsOmitted } : {}),
    cases: views,
    progress: {
      casesDone,
      casesTotal: views.length,
      percent: views.length === 0 ? 0 : Math.floor((casesDone / views.length) * 100),
      actionsDone: actions.filter((a) => a.status === 'done' || a.status === 'failed').length,
    },
  };
}
