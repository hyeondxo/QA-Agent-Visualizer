import type {
  ActionRequest, BlockReason, CaseResult, DialogNotice, Judge, Phase, Plan, PlanCase, ProgramCheck, RunConfig, RunEvent, Shot, StopReason, Verdict,
} from './types.js';
import { caseKey } from '../ui/same.js';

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
  /** 앞서 실패한 적이 있는데 다시 확인해 지금은 통과임. 사람이 판단을 바꾼 것은 아니다 */
  retried?: true;
  /** 지금 장면의 번호. 그림이 없는 장면에도 있고, 주행에서 겹치지 않는다 */
  scene?: number;
  /** 사람이 판단할 장면을 찍은 시각 */
  sceneAt?: string;
  /** 이 장면을 찍은 뒤에 같은 케이스에서 브라우저에 나간 액션의 수 */
  actionsSince?: number;
  /** 이 장면을 찍은 뒤 케이스를 끝내기 전에 있었던, 끝난 사람 차례의 수 */
  turnsSince?: number;
  /** 앞서 찍은 장면. 오래된 것이 앞이다 */
  earlierScenes?: (Shot & { at: string })[];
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
  /** 정해진 시간 안에 끝나지 않아 실패함 */
  timedOut?: true;
  /** 브라우저가 낸 오류의 원문(가린 것) */
  detail?: string;
  /** 넣은 뒤 칸에 든 값이 넣은 글과 다름. 사이트가 모양을 바꿨거나 받지 않은 것이다 */
  valueMatched?: false;
  /** 이 액션 뒤의 화면이 너무 크거나 다 오지 않아 일부만 읽음 */
  truncated?: true;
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
  /** 이 번호의 계획부터 한 것만 결과에 쓰인다. 그 앞의 액션은 앞선 계획의 것이다 */
  sinceRevision: number;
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

/** 지금 따르는 계획과 달라진 케이스. renamed는 제목이나 출처만 바뀌어 결과를 이어받음 */
export interface CaseChange {
  caseId: string;
  title: string;
  /** 바뀌기 전의 제목. 같으면 없다 */
  previousTitle?: string;
  effect: 'added' | 'removed' | 'recheck' | 'renamed';
}

/** 승인을 기다리는 계획과, 승인하면 케이스의 결과에서 빠질 것 */
export type PendingPlan = Plan & {
  revision: number;
  affectedFailures: Affected<Failure>[];
  affectedInterrupted: Affected<Interrupted>[];
  /** 처음 승인하는 계획이면 비어 있다 */
  changes: CaseChange[];
};

export interface HumanTurn {
  ask: string;
  startedAt: string;
  endedAt?: string;
  outcome?: 'done' | 'cannot';
  url?: string;
  /** 청하기 전에 마지막으로 한 액션 */
  actionId?: string;
}

/** 화면 읽기나 확인이 도구나 브라우저의 오류로 끝난 것. 사이트의 실패가 아니다 */
export interface EngineFailure {
  at: string;
  during: 'snapshot' | 'check';
  error: string;
  detail?: string;
  actionId?: string;
  /** 확인이었으면 어느 기대 결과인지 */
  caseId?: string;
  index?: number;
}

/** 승인된 새 계획에서 빠진 케이스와, 거기서 한 액션 */
export interface RemovedCase {
  id: string;
  title: string;
  actions: ActionView[];
}

/** 무슨 일을 하던 때였는지. 둘 다 없으면 첫 액션 전이다 */
export interface Place {
  actionId?: string;
  /** humanTurns의 몇 번째인지 */
  turn?: number;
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
  /** actionId는 그때 돌고 있었거나 마지막으로 한 액션이고, 사람 차례이거나 그 뒤로 아직 액션이 없으면 그 차례의 번호(turn)가 대신 있다 */
  blockedNavigations: ({ at: string; url: string } & Place)[];
  dialogs: ({ at: string } & Place & DialogNotice)[];
  engineFailures: EngineFailure[];
  /** 상한을 넘어 기록하지 않은 대화 상자가 더 있음 */
  dialogsOmitted?: true;
  cases: CaseView[];
  removedCases: RemovedCase[];
  progress: { casesDone: number; casesTotal: number; percent: number; actionsDone: number };
}

/** 화면에 보내는 상태 */
export type UiState = RunView & {
  /** 등록된 비밀값의 이름과 넣을 수 있는 사이트. 목록을 읽지 못했으면 없다 */
  secrets?: { name: string; hosts: string[] }[];
  /** 보고서 파일의 전체 경로. 끝난 주행에만 있다 */
  reportPath?: string;
};

/** 상태를 만들지 못했을 때 대신 보내는 것. 이것만으로도 멈출 수 있어야 한다 */
export type BrokenState = Pick<RunView, 'runId' | 'phase'> & { broken: string };

/** current는 도구가 지금 들고 있는 주행 */
export type RunSummary = Pick<RunView, 'runId' | 'startedAt' | 'phase'> & { name: string; current?: true };

interface CaseState {
  plan: PlanCase;
  expectations: ExpectationView[];
  ended: boolean;
  endedAt?: string;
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

/** 브라우저에 무엇이든 나갔을 수 있는 액션 */
const reached = (a: ActionView): boolean => a.status === 'done' || a.status === 'failed' || a.status === 'interrupted' || a.inputSent === true;

const FINISHED: CaseResult[] = ['pass', 'fail', 'unchecked', 'needs_human'];

const shotOf = (e: Shot): Shot => ({ screenshot: e.screenshot, screenshotSkipped: e.screenshotSkipped });

/** 계획 줄과 기대 결과가 순서까지 똑같은지. 하나라도 다르면 액션도 판정도 이어받지 않는다 */
const sameCase = (a: PlanCase, b: PlanCase): boolean => caseKey(a) === caseKey(b);

/** 새로 승인된 계획의 케이스를 만든다 */
function buildCase(plan: PlanCase, revision: number, old: CaseState | undefined): CaseState {
  if (old && sameCase(old.plan, plan)) return { ...old, plan };
  return { plan, expectations: plan.expectations.map((e) => ({ ...e })), ended: false, sinceRevision: revision };
}

function caseView(c: CaseState, allActions: ActionView[], turns: HumanTurn[], phase: Phase, agentFinished: boolean): CaseView {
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
  const seen = expectations.map((x) => {
    const { sceneAt } = x;
    if (sceneAt === undefined) return x;
    const actionsSince = actions.filter((a) => a.at > sceneAt && reached(a)).length;
    const turnsSince = turns.filter((t) => t.endedAt !== undefined && t.endedAt > sceneAt && (c.endedAt === undefined || t.startedAt < c.endedAt)).length;
    return { ...x, ...(actionsSince ? { actionsSince } : {}), ...(turnsSince ? { turnsSince } : {}) };
  });
  return { ...c.plan, result, ...(noActions ? { noActions } : {}), sinceRevision: c.sinceRevision, expectations: seen, actions };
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
  const blockedNavigations: RunView['blockedNavigations'] = [];
  const engineFailures: EngineFailure[] = [];
  const dialogs: RunView['dialogs'] = [];
  let dialogsOmitted = false;
  let scenes = 0;
  /** 사람 차례가 시작된 뒤로 아직 액션이 없음. 끝난 뒤에 늦게 온 것도 사람이 한 일의 결과일 수 있다 */
  let afterTurn = false;
  const actions: ActionView[] = [];
  const failedChecks: Failure[] = [];
  /** 계획의 번호와 케이스 번호 → 그때의 제목 */
  const titles = new Map<string, string>();

  const actionOf = (id: string): ActionView | undefined => actions.find((a) => a.actionId === id);
  const expectationOf = (caseId: string, index: number): ExpectationView | undefined =>
    Number.isInteger(index) ? cases.find((c) => c.plan.id === caseId)?.expectations[index] : undefined;
  /** 지금의 케이스에 이어진 실패인지. 아니면 앞선 계획의 실패로 따로 보인다 */
  const isCurrent = (f: Interrupted): boolean => cases.some((c) => c.plan.id === f.caseId && f.revision >= c.sinceRevision);
  const lastAction = (): { actionId?: string } => (actions.length ? { actionId: actions.at(-1)!.actionId } : {});
  const place = (): Place => (afterTurn ? { turn: humanTurns.length - 1 } : lastAction());
  const interruptPending = (): void => {
    for (const a of actions) if (a.status === 'next') a.status = 'interrupted';
  };

  for (const e of events) {
    const allowed = ALLOWED_FROM[e.type];
    if (phase === 'finalized' || (allowed && !allowed.includes(phase))) continue;
    switch (e.type) {
      case 'run_started':
      case 'plan_rejected':
        break;
      case 'engine_failed':
        engineFailures.push({ at: e.at, during: e.during, error: e.error, ...(e.detail === undefined ? {} : { detail: e.detail }), ...(e.caseId === undefined ? {} : { caseId: e.caseId, index: e.index }), ...lastAction() });
        break;
      case 'screen_truncated':
        if (actions.length) actions.at(-1)!.truncated = true;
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
        afterTurn = false;
        actions.push({ actionId: e.actionId, at: e.at, revision: approvedRevision, request: e.request, status: 'next' });
        break;
      case 'action_done': {
        const action = actionOf(e.actionId);
        if (action) Object.assign(action, { status: e.ok ? 'done' : 'failed', error: e.error, detail: e.detail, timedOut: e.timedOut, valueMatched: e.valueMatched, url: e.url, ...shotOf(e) });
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
        x.retried = judge !== 'human' && verdict === 'pass' && x.attempts?.some((a) => a.verdict === 'fail') ? true : undefined;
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
        scenes++;
        const x = expectationOf(e.caseId, e.index);
        if (!x || x.verdict) break;
        if (x.sceneAt !== undefined) x.earlierScenes = [...(x.earlierScenes ?? []), { at: x.sceneAt, ...shotOf(x) }];
        Object.assign(x, { at: e.at, scene: scenes, sceneAt: e.at, ...shotOf(e) });
        break;
      }
      case 'case_ended': {
        const c = cases.find((x) => x.plan.id === e.caseId);
        if (c) Object.assign(c, { ended: true, endedAt: e.at });
        break;
      }
      case 'navigation_blocked':
        blockedNavigations.push({ at: e.at, url: e.url, ...place() });
        break;
      case 'dialog_handled':
        dialogs.push({ at: e.at, ...e.dialog, ...place() });
        break;
      case 'dialogs_omitted':
        dialogsOmitted = true;
        break;
      case 'human_requested':
        afterTurn = true;
        humanTurns.push({ ask: e.ask, startedAt: e.at, ...lastAction() });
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

  const views = cases.map((c) => caseView(c, actions, humanTurns, phase, agentFinished));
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
  const changesIn = (plan: Plan): CaseChange[] => {
    if (approvedRevision === 0) return [];
    const changed = plan.cases.flatMap((next): CaseChange[] => {
      const before = cases.find((c) => c.plan.id === next.id)?.plan;
      if (!before) return [{ caseId: next.id, title: next.title, effect: 'added' }];
      const same = sameCase(before, next);
      if (same && before.title === next.title && before.source === next.source) return [];
      const previousTitle = before.title === next.title ? {} : { previousTitle: before.title };
      return [{ caseId: next.id, title: next.title, ...previousTitle, effect: same ? 'renamed' : 'recheck' }];
    });
    const removed = cases.filter((c) => !plan.cases.some((next) => next.id === c.plan.id));
    return [...changed, ...removed.map((c): CaseChange => ({ caseId: c.plan.id, title: c.plan.title, effect: 'removed' }))];
  };
  const removedCases: RemovedCase[] = [];
  for (const a of actions) {
    const { caseId } = a.request;
    if (cases.some((c) => c.plan.id === caseId)) continue;
    const known = removedCases.find((c) => c.id === caseId);
    const title = titles.get(`${a.revision}/${caseId}`)!;
    if (known) Object.assign(known, { title, actions: [...known.actions, a] });
    else removedCases.push({ id: caseId, title, actions: [a] });
  }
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
      changes: changesIn(pending),
    },
    priorFailures: failures.filter((f) => !isCurrent(f)),
    returnMemo,
    humanAsk: phase === 'human_turn' ? humanTurns.at(-1)?.ask : undefined,
    humanTurns,
    agentNote,
    blockedNavigations,
    dialogs,
    engineFailures,
    ...(dialogsOmitted ? { dialogsOmitted } : {}),
    cases: views,
    removedCases,
    progress: {
      casesDone,
      casesTotal: views.length,
      percent: views.length === 0 ? 0 : Math.floor((casesDone / views.length) * 100),
      actionsDone: actions.filter((a) => a.status === 'done' || a.status === 'failed').length,
    },
  };
}
