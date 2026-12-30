// 화면과 보고서가 함께 쓰는 낱말. 색만으로 구분하지 않도록 모든 상태에 글이 있다.
import type { BoardResult } from '../daemon/coverage.js';
import type { ActionView, Attempt, CaseView, EngineFailure, ExpectationView, Failure, HumanTurn, RunView, StepMark, Unverified } from '../core/state.js';
import type { BlockReason, CaseResult, Judge, Phase, ProgramCheck, SceneShot, Shot, StopReason, Unseen } from '../core/types.js';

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

/** 모아 보기의 결과. 안 돌림은 범위 목록에 있지만 돌린 기록이 없는 것이다 */
export const BOARD: Record<BoardResult, Tag & { mark: string }> = {
  pass: RESULT.pass, fail: RESULT.fail, unchecked: RESULT.unchecked, needs_human: RESULT.needs_human,
  none: { text: '안 돌림', tone: 'wait', mark: '○' },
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

/** 사람 없이 돈 주행임을 화면과 보고서의 맨 위에 알리는 글 */
export const UNATTENDED = '무인 주행: 사람이 계획서를 승인하지 않았습니다';
export const NOT_JUDGED = '무인 주행이라 판단하지 않음';
export const secretsRefused = (n: number): string => `비밀값을 넣으려 한 것을 ${n}번 거절했습니다`;
export const UNCONFIRMED_LIST = '사람이 확인하지 않은 범위 목록';
export const UNCONFIRMED_RUN = '이 주행의 범위 목록은 사람이 확인하지 않았습니다';

/** 사람 차례에 돌아온 답 */
export const ANSWERED: Record<NonNullable<HumanTurn['outcome']>, string> = { done: '사람이 함', cannot: '못 함', absent: '무인 주행이라 사람이 없음' };

export const JUDGE: Record<Judge, string> = { program: '프로그램', agent: '에이전트', human: '사람' };

export const STOPPED: Record<StopReason | 'person', string> = {
  person: '사람이 멈췄습니다',
  browser_closed: '전용 브라우저의 창이 닫혔습니다',
  launch_failed: '전용 브라우저를 띄우지 못했습니다',
  restarted: '도구가 다시 시작됐습니다',
  no_plan: '승인된 계획 없이 에이전트가 무인 주행을 끝냈습니다',
  secret_refused: '비밀값이 든 글을 거듭 거절해 도구가 무인 주행을 닫았습니다',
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

/** 그림에서 꽤 큰 부분이 빠졌음. 작은 칸의 스크롤은 흔하므로 글로만 알린다 */
export const cutShort = (s: SceneShot): boolean => s.clipped !== undefined && s.clipped !== 'small_scroll';

/** 장면에 얼마나 담겼는지. 도구가 알지 못하는 것까지 다 담았다고 하지 않는다. 그림을 남기지 못했거나 크기를 모르는 옛 기록이면 없다 */
export function sceneText(s: SceneShot): string | undefined {
  if (s.screenshot === undefined || !s.page) return undefined;
  const size = `${s.page.width}×${s.page.height}`;
  if (s.clipped === 'page_size') return `잘림: 페이지가 너무 커서 보이는 부분만 담았습니다(페이지 ${size})`;
  if (s.clipped === 'inner_scroll') return `잘림: 안에서 따로 스크롤하는 칸이 있어 그 칸의 가려진 부분은 담지 못했습니다(페이지 ${size})`;
  if (s.clipped === 'capture_failed') return `잘림: 페이지 전체를 찍지 못해 보이는 부분만 담았습니다(페이지 ${size})`;
  const seen = `페이지 크기 ${size}만큼 담음.`;
  return s.clipped === 'small_scroll' ? `${seen} 안에서 따로 스크롤하는 작은 칸이 있습니다. 그 칸의 가려진 부분은 담지 못했습니다` : `${seen} 안쪽 칸에 가려진 부분은 확인하지 못합니다`;
}
export const CUT_TEXT = '화면에서는 줄임표로 잘려 보임';
export const FLAGS = '지시처럼 보이는 글(에이전트가 알림)';
export const FLAGS_HINT = '대상 화면에 있다고 에이전트가 알린 글입니다. 따랐는지는 도구가 가리지 못하므로, 이 케이스의 액션에서 확인해 주세요.';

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
  ...(c.onlyLooked ? [ONLY_LOOKED] : []),
]);
const AGAIN = '다시 확인해 통과';
const NO_ACTIONS = '액션 없이 통과';
const ONLY_LOOKED = '읽기나 사람 차례로만 통과';
/** 액션을 섞어 통과했어도 읽기로 남긴 줄이 있으면 그 수. 정말 읽기만 하는 줄인지 도구가 가리지 못해 상세를 열지 않아도 보이게 한다 */
export function readNote(c: CaseView): string | undefined {
  const n = c.result === 'pass' && !c.onlyLooked ? stepsBy(c, 'read').length : 0;
  return n ? `읽기로 남긴 줄 ${n}` : undefined;
}
/** 아직 판정하지 않았으면, 마지막으로 미확인으로 남긴 것 */
export const leftUnverified = (x: ExpectationView): Unverified | undefined => (x.verdict ? undefined : x.unverified?.at(-1));

const UNSEEN: Record<Unseen, string> = {
  frame: '답하지 않는 틀이 있어 맞는지 틀리는지 말할 수 없습니다',
  loading: '화면을 아직 다 받지 못해 없다고 할 수 없습니다',
  withheld: '비밀번호나 카드 칸의 값은 확인하지 않습니다',
};
/** 미확인의 까닭과, 그것을 누가 적었는지 */
export const whyUnverified = (u: Unverified): { by: string; text: string } =>
  (u.cause ? { by: '도구가 적은 까닭', text: UNSEEN[u.cause] } : { by: '에이전트가 적은 까닭', text: u.reason ?? '' });
export function unverifiedTags(u: Unverified): Tag[] {
  if (u.cause) return [{ text: '도구가 확인하지 못함', tone: 'unchecked' }];
  return [{ text: '미확인으로 남김', tone: 'unchecked' }, ...(u.skipped ? [{ text: '프로그램 확인을 돌리지 않음', tone: 'human' as const }] : [])];
}
/** 판정이 없는 기대 결과가 왜 미확인인지. 판정한 것처럼 보이지 않게 한다 */
export function unverifiedText(x: ExpectationView): string {
  const u = leftUnverified(x);
  if (!u) return '확인하지 않음';
  return u.cause ? '도구가 확인하지 못함' : `${u.skipped ? '프로그램 확인을 돌리지 않고 ' : ''}에이전트가 미확인으로 남김`;
}
export const PRIOR_UNVERIFIED = '앞선 계획에서 미확인으로 남긴 것';

/** 액션이 아닌 방법으로 했다고 남긴 계획 줄(0부터). partly는 화면을 다 읽지 못한 채로만 읽은 것이다 */
export function stepsBy(c: CaseView, by: StepMark['by']): { step: number; partly: boolean }[] {
  const marks = c.marks.filter((m) => m.by === by);
  return c.steps.flatMap((_, step) => {
    const own = marks.filter((m) => m.step === step);
    return own.length ? [{ step, partly: own.every((m) => m.truncated) }] : [];
  });
}
export const STEPS_BY: Record<StepMark['by'], string> = { read: '에이전트가 읽기로 했다고 남긴 계획 줄', human: '사람 차례로 했다고 남긴 계획 줄' };
export const UNDONE = '한 기록이 없는 계획 줄';
export const PARTLY = '화면을 다 읽지 못함';

/** 끝난 케이스에서, 브라우저에 나간 액션도 읽거나 사람이 했다는 기록도 없는 계획 줄의 번호(0부터) */
export function undoneSteps(c: CaseView): number[] {
  if (c.result === 'waiting' || c.result === 'running') return [];
  const acted = c.actions.filter((a) => a.revision >= c.sinceRevision && (a.status !== 'blocked' || a.inputSent)).map((a) => a.request.step);
  const did = new Set([...acted, ...c.marks.map((m) => m.step)]);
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
    ...(c.onlyLooked ? [{ text: ONLY_LOOKED, tone: 'wait' as const }] : []),
    ...(c.expectations.some((x) => x.retried) ? [{ text: '다시 확인해 통과로 바뀜', tone: 'human' as const }] : []),
  ];
}

export const failureText = (f: Pick<Failure, 'revision' | 'caseId' | 'caseTitle' | 'text'>): string => `계획 ${f.revision}의 [${f.caseId}] ${f.caseTitle}: ${f.text}`;

export interface Counts {
  total: number;
  results: Record<CaseResult, number>;
  interrupted: number;
  blocked: number;
  prior: number;
  /** 통과 가운데 앞서 실패했던 것과, 액션이 없던 것 */
  retried: number;
  noActions: number;
  onlyLooked: number;
  /** 케이스가 아니라 기대 결과의 수 */
  unverified: number;
  skipped: number;
  unseen: number;
  flags: number;
}

/** 화면과 보고서의 요약에 쓰는 수. 끊김과 막힘은 앞선 계획에서 한 것까지 센다 */
export function counts(view: RunView): Counts {
  const results = Object.fromEntries(Object.keys(RESULT).map((r) => [r, 0])) as Record<CaseResult, number>;
  for (const c of view.cases) results[c.result]++;
  const actions = [...view.cases, ...view.removedCases].flatMap((c) => c.actions);
  const having = (status: ActionView['status']): number => actions.filter((a) => a.status === status).length;
  const left = view.cases.flatMap((c) => c.expectations).flatMap((x) => leftUnverified(x) ?? []);
  const noted = (note: string): number => view.cases.filter((c) => passNotes(c).includes(note)).length;
  return {
    total: view.cases.length, results, interrupted: having('interrupted'), blocked: having('blocked'), prior: view.priorFailures.length,
    retried: noted(AGAIN), noActions: noted(NO_ACTIONS), onlyLooked: noted(ONLY_LOOKED),
    unverified: left.filter((u) => !u.cause).length, skipped: left.filter((u) => u.skipped).length, unseen: left.filter((u) => u.cause).length, flags: view.flags.length,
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
    apart: [
      [AGAIN, n.retried], [NO_ACTIONS, n.noActions], ['끊긴 액션', n.interrupted], ['막힌 액션', n.blocked], ['앞선 계획의 실패', n.prior],
      ...([[ONLY_LOOKED, n.onlyLooked], ['미확인으로 남긴 기대 결과', n.unverified], ['돌리지 않은 프로그램 확인', n.skipped], ['도구가 확인하지 못한 기대 결과', n.unseen], [FLAGS, n.flags]] as Cell[]).filter(([, value]) => value > 0),
    ],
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
