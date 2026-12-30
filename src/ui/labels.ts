// 화면과 보고서가 함께 쓰는 낱말. 색만으로 구분하지 않도록 모든 상태에 글이 있다.
import type { ActionView, Attempt, CaseView, EngineFailure, ExpectationView, Failure, RunView } from '../core/state.js';
import type { BlockReason, CaseResult, Judge, Phase, ProgramCheck, Shot, StopReason } from '../core/types.js';

export type Tone = 'pass' | 'fail' | 'run' | 'human' | 'wait' | 'unchecked';
export interface Tag {
  text: string;
  tone: Tone;
}

export const RESULT: Record<CaseResult, Tag & { mark: string }> = {
  waiting: { text: '대기', tone: 'wait', mark: '·' },
  running: { text: '진행 중', tone: 'run', mark: '▶' },
  pass: { text: '통과', tone: 'pass', mark: '✓' },
  fail: { text: '실패', tone: 'fail', mark: '✕' },
  unchecked: { text: '미확인', tone: 'unchecked', mark: '–' },
  needs_human: { text: '판단 대기', tone: 'human', mark: '?' },
};

export const PHASE: Record<Phase, Tag> = {
  awaiting_plan: { text: '계획서 기다림', tone: 'wait' },
  awaiting_approval: { text: '승인 대기', tone: 'human' },
  running: { text: '주행 중', tone: 'run' },
  paused: { text: '일시중지', tone: 'human' },
  human_turn: { text: '사람 차례', tone: 'human' },
  // 끝난 단계의 색이 결과로 읽히지 않게 한다
  agent_done: { text: '에이전트가 다 돎', tone: 'wait' },
  finalized: { text: '마무리됨', tone: 'wait' },
  stopped: { text: '멈춤', tone: 'wait' },
};

export const JUDGE: Record<Judge, string> = { program: '프로그램', agent: '에이전트', human: '사람' };

export const STOPPED: Record<StopReason | 'person', string> = {
  person: '사람이 멈췄습니다',
  browser_closed: '전용 브라우저의 창이 닫혔습니다',
  launch_failed: '전용 브라우저를 띄우지 못했습니다',
  restarted: '도구가 다시 시작됐습니다',
};

const REASON: Record<BlockReason, string> = {
  stopped: '주행을 멈춤',
  cancelled: '명령이 끊김',
  not_approved: '승인되지 않음',
  host: '대상 주소 목록 밖',
  no_view: '사람의 화면에 보일 상태를 만들지 못함',
  secret_site: '비밀값을 넣을 수 없는 사이트',
  stale: '화면이 바뀌어 요소 번호가 낡음',
  wrong_element: '조작 실수: 그 요소에 할 수 없는 액션',
  bad_value: '조작 실수: 그 칸에 넣을 수 없는 값',
  no_tab: '조작 실수: 없는 탭',
};

const DIALOG: Record<string, string> = { alert: '알림 창', confirm: '확인 창', prompt: '글을 묻는 창', beforeunload: '떠나기 확인 창' };
export const dialogText = (d: RunView['dialogs'][number]): string =>
  `${DIALOG[d.type] ?? '그 밖의 창'}을 ${d.handled === 'accepted' ? '수락함' : '닫음'}`;

/** 사람 차례에 일어난 일. 종류와 횟수만 남는다 */
export function duringTurn(view: Pick<RunView, 'dialogs' | 'blockedNavigations'>, turn: number): string[] {
  const kinds = new Map<string, number>();
  for (const d of view.dialogs) if (d.turn === turn) kinds.set(dialogText(d), (kinds.get(dialogText(d)) ?? 0) + 1);
  const blocked = view.blockedNavigations.filter((b) => b.turn === turn);
  return [
    ...[...kinds].map(([kind, n]) => `${kind} ${n}번`),
    ...(blocked.length ? [`막힌 이동 ${blocked.length}번: ${[...new Set(blocked.map((b) => b.url))].join(', ')}`] : []),
  ];
}

export const OMITTED = '대화 상자가 너무 많아 일부는 적지 않았습니다';

export const engineText = (f: EngineFailure): string => `${f.during === 'check' ? '확인을' : '화면 읽기를'} 하지 못함. ${f.error}`;

export function howText(how: ProgramCheck): string {
  if (how.kind === 'text') return `화면에 이 글이 보이는지: ${how.value}`;
  if (how.kind === 'url') return `주소가 이 모양인지: ${how.pattern}`;
  const states: Record<string, string> = { visible: '보임', hidden: '보이지 않음', checked: '선택됨', unchecked: '선택 안 됨', enabled: '쓸 수 있음', disabled: '쓸 수 없음' };
  const state = how.state.startsWith('value=') ? `값이 ${how.state.slice(6)}` : (states[how.state] ?? how.state);
  return `${how.role} "${how.name}"의 상태: ${state}`;
}

/** 승인 화면과 기록에서 이 기대 결과를 누가 어떻게 보는지 */
export function verifyText(x: Pick<ExpectationView, 'verify' | 'how' | 'basis'>): string {
  if (x.verify === 'human') return '사람이 판단';
  return x.verify === 'agent' ? `에이전트가 판정. 근거: ${x.basis ?? ''}` : `프로그램이 확인. ${x.how ? howText(x.how) : ''}`;
}

const skipped = { secret_visible: '화면에 비밀값이 글자로 보여 스크린샷을 찍지 않았습니다', failed: '스크린샷을 찍지 못했습니다' };
export const noShotText = (s: Shot): string => (s.screenshotSkipped ? skipped[s.screenshotSkipped] : '스크린샷이 없습니다');

/** 사이트의 실패와, 도구나 조작 때문에 생긴 일을 글로 구분한다 */
export function actionTags(a: ActionView, view: Pick<RunView, 'dialogs' | 'blockedNavigations'>): Tag[] {
  const tags: Tag[] = [];
  const add = (text: string, tone: Tone): void => void tags.push({ text, tone });
  if (a.status === 'next') add('진행 중', 'run');
  if (a.status === 'done') add('완료', 'wait');
  if (a.status === 'failed') add(a.timedOut ? '시간 초과' : '실패', 'fail');
  if (a.status === 'interrupted') {
    add('끊김', 'unchecked');
    if (a.blockedReason) add(REASON[a.blockedReason], 'unchecked');
    add('어디까지 들어갔는지 모름', 'unchecked');
  }
  if (a.status === 'blocked') {
    add('막힘', 'unchecked');
    if (a.request.kind === 'upload' && a.blockedReason === 'host') add(view.blockedNavigations.some((b) => b.actionId === a.actionId) ? '올리던 도중에 이동이 막힘' : '올리기가 막힘', 'unchecked');
    else if (a.inputSent && a.blockedReason === 'host') add(a.request.kind === 'goto' ? '열던 화면의 이동이 막힘' : `${a.request.kind === 'click' ? '눌렀지만' : '입력했지만'} 이동은 막힘`, 'unchecked');
    if (a.blockedReason) add(REASON[a.blockedReason], 'unchecked');
  }
  if (a.request.step === null) add('계획 밖', 'human');
  if (a.valueMatched === false) add('넣은 값과 칸의 값이 다름', 'human');
  if (a.truncated) add('화면을 다 받지 못함', 'human');
  for (const text of new Set(view.dialogs.filter((d) => d.actionId === a.actionId).map(dialogText))) add(text, 'human');
  return tags;
}

export const verdictTag = (v: Attempt['verdict']): Tag => RESULT[v];

/** 앞서 실패했다가 다시 확인해 통과한 횟수까지 보인다. 사람의 판단은 바꾼 것만 알린다 */
export function retriedTag(x: ExpectationView): Tag | undefined {
  if (x.judge === 'human') {
    return x.attempts?.some((a) => a.verdict !== x.verdict) ? { text: '판단을 바꿈', tone: 'human' } : undefined;
  }
  if (!x.retried) return undefined;
  const failed = x.attempts?.filter((a) => a.verdict === 'fail').length ?? 0;
  return { text: `다시 확인해 통과(앞서 실패 ${failed}번)`, tone: 'human' };
}

/** 깨끗한 통과와 구분할 까닭 */
export const passNotes = (c: CaseView): string[] => (c.result !== 'pass' ? [] : [
  ...(c.expectations.some((x) => x.retried) ? [AGAIN] : []),
  ...(c.noActions ? [NO_ACTIONS] : []),
]);
const AGAIN = '다시 확인해 통과';
const NO_ACTIONS = '액션 없이 통과';

/** 끝난 케이스에서, 브라우저에 나간 액션이 하나도 없는 계획 줄의 번호(0부터) */
export function undoneSteps(c: CaseView): number[] {
  if (c.result === 'waiting' || c.result === 'running') return [];
  const did = new Set(c.actions.filter((a) => a.revision >= c.sinceRevision && (a.status !== 'blocked' || a.inputSent)).map((a) => a.request.step));
  return c.steps.flatMap((_, i) => (did.has(i) ? [] : [i]));
}

/** 장면을 찍은 뒤에 화면을 바꿨을 수 있는 일 */
export function sinceScene(x: ExpectationView): string | undefined {
  const since = [x.actionsSince && `액션 ${x.actionsSince}개`, x.turnsSince && `사람 차례 ${x.turnsSince}번`].filter(Boolean);
  return since.length ? `이 장면 뒤의 ${since.join(', ')}` : undefined;
}

export function caseTags(c: CaseView): Tag[] {
  return [
    RESULT[c.result],
    ...(c.noActions ? [{ text: NO_ACTIONS, tone: 'human' as const }] : []),
    ...(c.expectations.some((x) => x.retried) ? [{ text: '다시 확인해 통과로 바뀜', tone: 'human' as const }] : []),
  ];
}

export const failureText = (f: Failure): string => `계획 ${f.revision}의 [${f.caseId}] ${f.caseTitle}: ${f.text}`;

export interface Counts {
  total: number;
  results: Record<CaseResult, number>;
  interrupted: number;
  blocked: number;
  prior: number;
  /** 통과 가운데 앞서 실패했던 것과, 액션이 없던 것 */
  retried: number;
  noActions: number;
}

/** 화면과 보고서의 요약에 쓰는 수. 끊김과 막힘은 앞선 계획에서 한 것까지 센다 */
export function counts(view: RunView): Counts {
  const results = Object.fromEntries(Object.keys(RESULT).map((r) => [r, 0])) as Record<CaseResult, number>;
  for (const c of view.cases) results[c.result]++;
  const actions = [...view.cases, ...view.removedCases].flatMap((c) => c.actions);
  const having = (status: ActionView['status']): number => actions.filter((a) => a.status === status).length;
  const noted = (note: string): number => view.cases.filter((c) => passNotes(c).includes(note)).length;
  return {
    total: view.cases.length, results, interrupted: having('interrupted'), blocked: having('blocked'), prior: view.priorFailures.length,
    retried: noted(AGAIN), noActions: noted(NO_ACTIONS),
  };
}

export type Cell = [name: string, value: number];

/** 패널, 기록 화면, 보고서가 함께 쓰는 요약. results의 합은 언제나 전체와 같다. 기대 결과의 수(undecided)와 헷갈리지 않게 무엇을 센 것인지 적는다 */
export function tally(view: RunView): { results: Cell[]; apart: Cell[] } {
  const n = counts(view);
  const always: CaseResult[] = ['pass', 'fail', 'unchecked', 'needs_human'];
  const passing = (['waiting', 'running'] as const).filter((r) => n.results[r] > 0);
  return {
    results: [['전체 케이스', n.total], ...[...always, ...passing].map((r): Cell => [r === 'needs_human' ? '판단 대기 케이스' : RESULT[r].text, n.results[r]])],
    apart: [[AGAIN, n.retried], [NO_ACTIONS, n.noActions], ['끊긴 액션', n.interrupted], ['막힌 액션', n.blocked], ['앞선 계획의 실패', n.prior]],
  };
}

/** 사람이 아직 판단하지 않은 기대 결과의 수. 케이스의 수가 아니다 */
export const undecided = (view: RunView): number =>
  view.cases.flatMap((c) => c.expectations).filter((x) => x.verify === 'human' && !x.verdict).length;

const two = (n: number): string => String(n).padStart(2, '0');
export function clock(at: string): string {
  const d = new Date(at);
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}
export function when(at: string): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}
