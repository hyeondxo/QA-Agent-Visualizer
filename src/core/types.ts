/** 프로그램이 직접 확인하는 방법 */
export type ProgramCheck =
  | { kind: 'text'; value: string } // 화면에 이 글자가 보임
  | { kind: 'url'; pattern: string } // 주소가 이 모양(* 허용)
  | { kind: 'state'; role: string; name: string; state: string }; // visible, hidden, checked, unchecked, enabled, disabled, value=…

export type Expectation =
  | { text: string; verify: 'program'; how: ProgramCheck }
  | { text: string; verify: 'agent'; basis: string }
  | { text: string; verify: 'human' };

export interface PlanCase {
  id: string;
  title: string;
  source?: string;
  steps: string[];
  expectations: Expectation[];
}

export interface Plan {
  title: string;
  cases: PlanCase[];
}

/** 시험해야 할 케이스 전체를 적은 목록. name과 케이스의 id로 여러 주행의 같은 케이스를 알아본다 */
export interface CoverageList {
  name: string;
  title: string;
  /** 목록이 온 곳 */
  source?: string;
  areas: { title: string; cases: { id: string; title: string }[] }[];
}

export interface RunConfig {
  name: string;
  hosts: string[];
  profile: string;
  accounts: string[];
  notionUrl?: string;
  /** 올릴 수 있는 파일이 든 폴더(실제 경로). 없으면 파일을 올릴 수 없다 */
  uploadDir?: string;
  coverage?: CoverageList;
  /** 사람 없이 도는 주행. 도구가 계획서를 승인하고 마무리한다 */
  unattended?: true;
  /** 대상 브라우저를 창 없이 띄우고 패널도 열지 않는다. 무인 주행에서만 쓴다 */
  headless?: true;
}

export type Verdict = 'pass' | 'fail';
export type Judge = 'program' | 'agent' | 'human';
export type ActionKind = 'goto' | 'click' | 'fill' | 'select' | 'press' | 'upload' | 'tab';

export interface ActionRequest {
  caseId: string;
  /** 계획의 몇 번째 줄인지(0부터). 계획 밖의 액션이면 null이고 unplannedReason이 있어야 한다 */
  step: number | null;
  unplannedReason?: string;
  say: string;
  expect?: string;
  kind: ActionKind;
  ref?: string;
  text?: string;
  secretName?: string;
  url?: string;
  key?: string;
  file?: string;
  tabIndex?: number;
  /** 이 액션이 띄운 alert, confirm을 어떻게 할지. 적지 않으면 닫는다(취소) */
  onDialog?: 'accept' | 'dismiss';
}

/** 화면이 띄운 대화 상자 */
export interface DialogNotice {
  type: string; // alert, confirm, prompt, beforeunload
  message: string;
  handled: 'accepted' | 'dismissed';
}

/** 스크린샷을 남겼으면 파일 이름, 남기지 않았으면 그 까닭 */
export interface Shot {
  screenshot?: string;
  screenshotSkipped?: 'secret_visible' | 'failed';
}

/** 사람이 판단할 장면. 되도록 창 밖까지 페이지의 크기만큼 담는다 */
export interface SceneShot extends Shot {
  /** 페이지의 크기(CSS 픽셀) */
  page?: { width: number; height: number };
  /**
   * 그림에 다 들지 않은 것으로 아는 것. 없어도 다 들었다는 뜻은 아니다. page_size는 너무 커서, capture_failed는 전체를 찍지 못해서 보이는 부분만 담은 것이고,
   * inner_scroll과 small_scroll은 안에서 따로 스크롤하는 큰 칸이나 작은 칸이 있는 것이다
   */
  clipped?: 'page_size' | 'capture_failed' | 'inner_scroll' | 'small_scroll';
}

/** 프로그램이 견줄 수 없었던 까닭. frame은 답하지 않는 틀이 있음, loading은 화면을 아직 다 받지 못함, withheld는 비밀번호나 카드 칸의 값임 */
export type Unseen = 'frame' | 'loading' | 'withheld';

/** 액션이 막히거나 끊긴 까닭 */
export type BlockReason = 'stopped' | 'host' | 'not_approved' | 'stale' | 'cancelled' | 'secret_site' | 'no_view' | ActionMistake;

/** 입력이 나가기 전에 드러난 에이전트의 조작 실수. 사이트의 실패가 아니다 */
export type ActionMistake = 'wrong_element' | 'bad_value' | 'no_tab';

/** 사람이 누르지 않았는데 주행이 멈춘 까닭. no_plan은 승인된 계획 없이 에이전트가 무인 주행을 끝낸 것이고, secret_refused는 비밀값이 든 글을 거듭 거절해 도구가 무인 주행을 닫은 것이다 */
export type StopReason = 'browser_closed' | 'restarted' | 'launch_failed' | 'no_plan' | 'secret_refused';

/** 사건의 내용. 기록할 때 시각(at)이 붙는다 */
export type RunEventBody =
  | { type: 'run_started'; runId: string; config: RunConfig }
  | { type: 'plan_submitted'; plan: Plan; revision: number }
  | { type: 'plan_rejected'; secret?: true } // 받지 않은 제출. 횟수를 세는 데 쓴다. secret이면 등록된 비밀값이 들어 있던 것이다
  | { type: 'plan_returned'; memo: string }
  | { type: 'plan_approved'; revision: number; by?: 'tool'; listUnconfirmed?: true } // by가 tool이면 무인 주행이라 도구가 승인한 것이고, listUnconfirmed는 범위 목록의 확인을 묻지 않고 지나간 것이다
  | { type: 'action_requested'; actionId: string; request: ActionRequest }
  | ({ type: 'action_done'; actionId: string; ok: boolean; error?: string; detail?: string; timedOut?: true; valueMatched?: false; url: string } & Shot) // error는 에이전트도 보는 정해진 문구, detail은 가린 원문, valueMatched는 칸에 든 값이 넣은 글과 다름
  | { type: 'action_blocked'; actionId: string; reason: BlockReason; inputSent?: true; detail?: string } // inputSent는 입력의 결과로 생긴 이동이 막힌 것
  | { type: 'action_interrupted'; actionId: string; reason: BlockReason; detail?: string } // 입력이 나가던 도중에 끊김
  | ({ type: 'check_done'; caseId: string; index: number; verdict: Verdict; judge: Judge; actual?: string; gaps?: number[]; reason?: string; textClipped?: true } & Shot) // gaps는 붙은 글 actual에서 화면에 떨어져 보이는 자리, textClipped는 맞은 글이 화면에서 줄임표로 잘려 보인 것
  | { type: 'check_unverified'; caseId: string; index: number; reason?: string; cause?: Unseen } // 판정이 아니다. reason이면 에이전트가 미확인으로 남긴 것이고, cause면 프로그램이 견줄 수 없었던 것이다
  | ({ type: 'scene_captured'; caseId: string; index: number } & SceneShot)
  | { type: 'secret_refused'; caseId: string; named?: true } // 무인 주행에서 비밀값을 넣으려 해 거절함. 값은 남기지 않는다. named면 이름으로 시킨 것이고, 없으면 글에 등록된 값이 들어 있던 것이다
  | { type: 'step_read'; caseId: string; step: number; truncated?: true } // 에이전트가 이 줄을 화면을 읽는 것으로 했다고 남김
  | { type: 'screen_flagged'; caseId: string; text: string; url: string; frame?: string; typed?: true } // 화면에 에이전트에게 하는 지시처럼 보이는 글이 있다고 에이전트가 알림. 따랐는지는 알 수 없다. typed는 도구가 옮긴 것이 아니라 에이전트가 적은 글
  | { type: 'navigation_blocked'; url: string }
  | { type: 'dialog_handled'; dialog: DialogNotice }
  | { type: 'dialogs_omitted' } // 상한을 넘어, 이 뒤의 대화 상자는 기록하지 않음
  | { type: 'engine_failed'; during: 'snapshot' | 'check'; error: string; detail?: string; caseId?: string; index?: number } // 확인이었으면 어느 기대 결과인지
  | { type: 'screen_truncated' } // 앞의 액션 뒤의 화면을 다 읽지 못함
  | { type: 'case_ended'; caseId: string }
  | { type: 'human_requested'; ask: string; caseId?: string; step?: number } // 계획 줄을 사람이 하는 것이면 그 줄
  | { type: 'human_done'; outcome: 'done' | 'cannot'; url: string }
  | { type: 'human_absent'; ask: string; caseId?: string; step?: number } // 무인 주행에서 사람에게 청한 것. 사람이 없다고 바로 답했다
  | { type: 'paused' }
  | { type: 'resumed' }
  | { type: 'stopped'; reason?: StopReason; note?: string } // note는 no_plan일 때 에이전트가 적은 메모(가린 것)
  | { type: 'agent_done'; note?: string }
  | { type: 'finalized'; by?: 'tool' }; // by가 tool이면 무인 주행이라 도구가 마무리한 것

export type RunEvent = { at: string } & RunEventBody;

export type Phase =
  | 'awaiting_plan'
  | 'awaiting_approval'
  | 'running'
  | 'paused'
  | 'human_turn'
  | 'agent_done'
  | 'finalized'
  | 'stopped';

export type CaseResult = 'waiting' | 'running' | 'pass' | 'fail' | 'unchecked' | 'needs_human';
