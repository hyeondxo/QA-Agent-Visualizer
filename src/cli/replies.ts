import type { ReportInfo } from '../daemon/report.js';
import type { ActResult, CheckOutcome, Flagged, HumanAnswer, Notices, RunStatus, SceneSize } from '../daemon/run.js';
import type { Snapshot } from '../engine/engine.js';

/** 답의 속성 하나 */
export interface ReplyField {
  summary: string;
  /** 정해진 값만 오면 그 값과 뜻 */
  values?: Readonly<Record<string, string>>;
  /** 객체이거나 객체의 목록이면 그 안의 속성 */
  fields?: ReplyFields;
}
export type ReplyFields = Readonly<Record<string, ReplyField>>;

// 실제 답의 형에서 적어야 할 것을 뽑는다. 속성이나 값이 하나라도 빠지거나 남으면 빌드가 실패한다
type Keys<T> = T extends unknown ? keyof T & string : never;
type Value<T, K extends string> = T extends unknown ? (K extends keyof T ? NonNullable<T[K]> : never) : never;
type Item<V> = V extends readonly (infer I)[] ? I : V;
type Described<V> = [V] extends [string]
  ? string extends V ? { summary: string } : { summary: string; values: Record<V, string> }
  : [V] extends [object] ? { summary: string; fields: FieldsOf<V> } : { summary: string };
type FieldsOf<T> = { [K in Keys<T>]: Described<Item<Value<T, K>>> };

const NOTICES: FieldsOf<Notices> = {
  blockedNavigations: { summary: '앞의 답 뒤로 목록 밖으로 가려다 막힌 주소' },
  dialogs: {
    summary: '앞의 답 뒤로 화면이 띄운 창',
    fields: {
      type: { summary: 'alert, confirm, prompt, beforeunload' },
      message: { summary: '창의 글' },
      handled: { summary: '처리한 방법', values: { accepted: '수락함', dismissed: '닫음(취소)' } },
    },
  },
  dialogsOmitted: { summary: '너무 많아 dialogs에 싣지 못한 수' },
};

const PHASE = {
  summary: '주행의 단계',
  values: {
    awaiting_plan: '계획서를 기다림',
    awaiting_approval: '사람의 승인을 기다림',
    running: '주행 중',
    paused: '사람이 일시중지함',
    human_turn: '사람 차례',
    agent_done: '에이전트가 다 돌았고 사람의 마무리를 기다림',
    finalized: '마무리됨',
    stopped: '멈춤. 이어 갈 수 없음',
  },
} satisfies ReplyField;

const STOP_REASON = {
  summary: '사람이 누르지 않았는데 멈춘 까닭',
  values: { browser_closed: '전용 브라우저의 창이 닫힘', restarted: '도구가 다시 시작됨', launch_failed: '전용 브라우저를 띄우지 못함', no_plan: '승인된 계획 없이 qav done으로 끝낸 무인 주행', secret_refused: '비밀값이 든 글을 거듭 거절해 도구가 닫은 무인 주행' },
} satisfies ReplyField;

const UNATTENDED = { summary: '있으면 사람 없이 도는 주행. 사람이 아니라 도구가 계획서를 승인함' } satisfies ReplyField;

const REPORT: FieldsOf<ReportInfo> = {
  runId: { summary: '주행의 번호' },
  name: { summary: '주행의 이름' },
  phase: PHASE,
  stopReason: STOP_REASON,
  unattended: UNATTENDED,
  ended: { summary: '마무리했거나 멈춰서 더 바뀌지 않음' },
  runDir: { summary: '기록과 그림이 든 폴더' },
  report: { summary: '보고서 파일의 전체 경로. 끝나지 않은 주행이면 null' },
  images: { summary: '실패한 것과 사람이 판단하는 것의 그림', fields: { file: { summary: '전체 경로' }, caption: { summary: '설명' } } },
  notionUrl: { summary: '주행을 열 때 받은 노션 주소. 없으면 null' },
};

const plan: FieldsOf<{ revision: number }> = { revision: { summary: '몇 번째로 낸 계획서인지' } };

const start: FieldsOf<{ runId: string; runDir: string }> = { runId: REPORT.runId, runDir: REPORT.runDir };

const planWait: FieldsOf<{ status: 'approved' | 'returned' | 'waiting'; memo?: string }> = {
  status: { summary: '사람의 결정', values: { approved: '승인함', returned: '메모와 함께 되돌려 보냄', waiting: '아직 정하지 않음' } },
  memo: { summary: '되돌려 보내며 적은 글' },
};

const snapshot: FieldsOf<Snapshot & Notices> = {
  url: { summary: '지금 주소' },
  title: { summary: '화면의 제목' },
  tabs: { summary: '열린 탭', fields: { index: { summary: 'act tab의 --tab에 적을 번호' }, url: { summary: '주소' }, active: { summary: '지금 보는 탭' } } },
  elements: {
    summary: '화면의 요소. 화면에 놓인 순서',
    fields: {
      ref: { summary: 'act의 --ref에 적을 번호' },
      role: { summary: '역할. 보통 글은 text' },
      name: { summary: '이름' },
      value: { summary: '칸에 든 값. 비밀번호와 카드 칸에는 없다' },
      options: { summary: '고르는 칸의 선택지' },
      states: { summary: 'disabled, checked, focused 같은 상태' },
      frame: { summary: '끼워진 틀에 들었으면 그 틀의 주소' },
    },
  },
  truncated: { summary: '화면이 너무 크거나 아직 받는 중이라 일부가 빠짐' },
  ...NOTICES,
};

const act: FieldsOf<ActResult> = {
  ok: { summary: '액션을 했음' },
  error: { summary: '실패한 까닭' },
  valueMatched: { summary: 'false면 넣은 뒤 칸의 값이 넣은 글과 다름' },
  url: { summary: '하고 난 뒤의 주소' },
  ...NOTICES,
};

const PAGE = {
  summary: '남긴 장면의 페이지 크기(CSS 픽셀). 그림을 남기지 못했으면 없다',
  fields: { width: { summary: '너비' }, height: { summary: '높이' } },
} satisfies ReplyField;
const SCENE_CLIPPED = {
  page_size: '페이지가 너무 커서 장면에 보이는 부분만 담음',
  capture_failed: '전체를 찍지 못해 장면에 보이는 부분만 담음',
  inner_scroll: '안에서 따로 스크롤하는 큰 칸이 있어, 그 칸의 가려진 부분은 장면에 없음',
  small_scroll: '안에서 따로 스크롤하는 작은 칸이 있어, 그 칸의 가려진 부분은 장면에 없음',
};

const SKIPPED = {
  summary: '판단할 장면의 그림을 남기지 못한 까닭. 있으면 사람이 볼 그림이 없다',
  values: { secret_visible: '비밀값이 화면에 글자로 보여 찍지 않음', failed: '찍지 못함' },
} satisfies ReplyField;

const caseEnd: FieldsOf<{ ended: boolean } & SceneSize> = {
  ended: { summary: '케이스를 끝냄' },
  page: PAGE,
  clipped: { summary: '끝내면서 찍은 장면에 다 담지 못한 것', values: SCENE_CLIPPED },
  screenshotSkipped: SKIPPED,
};

const flag: FieldsOf<Flagged> = {
  flagged: { summary: '남긴 글. 비밀값은 가리고 길면 자른다' },
  frame: { summary: '끼워진 틀 안의 글이면 그 틀의 주소' },
};

const check: FieldsOf<CheckOutcome> = {
  verdict: { summary: '판정', values: { pass: '통과', fail: '실패' } },
  judge: { summary: '판정한 쪽', values: { program: '프로그램', agent: '에이전트', human: '사람' } },
  actual: { summary: '프로그램이 본 실제 값. 화면에서 떨어져 보이는 글은 띄워 적는다' },
  scene: { summary: '사람이 판단할 장면을 남김' },
  page: PAGE,
  clipped: { summary: '다 보이지 않은 것', values: { ellipsis: '맞은 글이 화면에서는 줄임표로 잘려 보임. 판정은 그대로다', ...SCENE_CLIPPED } },
  screenshotSkipped: SKIPPED,
  unchecked: { summary: '판정하지 않고 미확인으로 남김. cause가 있으면 도구가 남긴 것이다. 앞서 난 판정이 있으면 그 판정이 그대로다' },
  cause: {
    summary: '프로그램이 견줄 수 없었던 까닭',
    values: { frame: '답하지 않는 끼워진 틀이 있음', loading: '화면을 아직 다 받지 못해 없다고 할 수 없음', withheld: '비밀번호나 카드 칸의 값은 확인하지 않음' },
  },
};

const human: FieldsOf<HumanAnswer> = {
  status: { summary: '사람이 답했는지', values: { answered: '답함', waiting: '아직 답하지 않음' } },
  outcome: { summary: '사람의 답', values: { done: '다 함', cannot: '못 함', absent: '무인 주행이라 사람이 없음. 청한 일은 되지 않았다' } },
};

const done: FieldsOf<{ status: 'finalized' | 'closed' | 'waiting' } & Partial<ReportInfo>> = {
  status: { summary: '사람이 마무리했는지', values: { finalized: '마무리함. 보고서의 자리가 함께 온다', closed: '승인된 계획이 없어 마무리하지 않고 닫은 무인 주행. 새 주행을 열 수 있다', waiting: '아직 마무리하지 않음' } },
  ...REPORT,
};

const status: FieldsOf<Omit<RunStatus, 'state'> & { state: RunStatus['state'] | 'no_daemon' | 'no_run' }> = {
  state: { summary: '주행이 있는지', values: { no_daemon: '도구가 돌지 않음', no_run: '열린 주행이 없음', active: '도는 주행이 있음', ended: '끝난 주행' } },
  runId: REPORT.runId,
  name: REPORT.name,
  profile: { summary: '브라우저 프로필의 이름' },
  phase: PHASE,
  stopReason: STOP_REASON,
  unattended: UNATTENDED,
  progress: {
    summary: '진행',
    fields: { casesDone: { summary: '끝난 케이스' }, casesTotal: { summary: '전체 케이스' }, percent: { summary: '백분율' }, actionsDone: { summary: '한 액션' } },
  },
  humanAsk: { summary: '사람에게 청한 일. 답을 아직 받아 가지 않았으면 사람이 답한 뒤에도 있다' },
  humanPlan: { summary: '그 청에 적은 계획 줄. 다시 부를 때 그대로 적는다', fields: { case: { summary: '--case에 적을 번호' }, step: { summary: '--step에 적을 번호' } } },
  humanAnswered: { summary: '사람이 이미 답함. 같은 청을 다시 부르면 그 답이 온다' },
  returnMemo: { summary: '계획서를 되돌려 보내며 적은 글' },
  cases: {
    summary: '케이스마다의 결과',
    fields: {
      id: { summary: '계획서의 id' },
      title: { summary: '제목' },
      result: { summary: '결과', values: { waiting: '대기', running: '진행 중', pass: '통과', fail: '실패', unchecked: '미확인', needs_human: '사람의 판단을 기다림' } },
    },
  },
  blockedNavigations: { summary: '지금까지 막힌 주소' },
};

/** 에이전트용 명령이 성공했을 때의 답 */
export const REPLIES = {
  start, 'plan submit': plan, 'plan wait': planWait, snapshot, act, check, flag, 'case end': caseEnd, human, done, status, report: REPORT,
} satisfies Record<string, ReplyFields>;
