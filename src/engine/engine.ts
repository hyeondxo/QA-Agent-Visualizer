import type { ActionRequest, ProgramCheck } from '../core/types.js';

export interface SnapElement {
  ref: string;
  role: string;
  name: string;
  value?: string;
  states: string[];
  frame?: string;
}

export interface Snapshot {
  url: string;
  title: string;
  tabs: { index: number; url: string; active: boolean }[];
  elements: SnapElement[];
}

/** 요소 번호가 낡아 가리키는 요소를 하나로 정할 수 없음 */
export class StaleRefError extends Error {}

/** 멈춤이나 취소 때문에 입력하지 않고 그만둠 */
export class StoppedError extends Error {}

export interface LaunchOptions {
  profileDir: string;
  hosts: string[];
  /**
   * 도구 자신의 포트. hosts에 있는 호스트여도, 창과 끼워진 틀을 가리지 않고 이 포트로 가는 이동을 언제나 막는다.
   * 에이전트가 이 브라우저로 승인 화면을 여는 길을 막기 위해서다.
   */
  denyPorts: readonly number[];
  headless?: boolean;
  /** 이동을 막을 때마다 부른다. 액션이 끝난 뒤에 막힌 것도 알린다 */
  onBlocked(url: string): void;
}

export interface PerformOptions {
  /** 칸에 넣을 비밀값. 받은 칸은 번호가 새로 매겨진 뒤의 스크린샷에서도 계속 가린다 */
  secret?: string;
  /** 입력해도 되는지 묻는 관문. 던지면 입력하지 않는다 */
  beforeInput(): void;
  /** 멈춤이나 취소를 알리는 신호 */
  signal: AbortSignal;
}

export interface BrowserEngine {
  launch(o: LaunchOptions): Promise<void>;
  /**
   * 활성 탭을 읽는다. 요소 번호는 읽을 때마다 새로 매겨진다.
   * type=password인 칸과 autocomplete가 cc-로 시작하는 칸의 value는 언제나 뺀다.
   */
  snapshot(): Promise<Snapshot>;
  /** 커서와 표시를 옮기고 dwellMs만큼 기다린다. signal이 오면 바로 그만둔다 */
  point(ref: string | null, label: string, dwellMs: number, signal: AbortSignal): Promise<void>;
  /**
   * 액션을 실행한다. 멈춤 뒤에 입력이 나가지 않게 하는 약속은 다음과 같다.
   * - 요소가 준비되기를 기다리는 것은 beforeInput 전에 끝낸다.
   * - beforeInput 뒤로는 기다림 없이 입력한다. 글자 하나, 클릭 하나마다 바로 앞에서 부른다.
   * - 입력이 나가기 전에 signal이 오면 입력하지 않고 StoppedError를 던진다.
   * - 입력이 모두 나간 뒤에는 signal 때문에 던지지 않는다.
   */
  perform(req: ActionRequest, o: PerformOptions): Promise<void>;
  check(c: ProgramCheck): Promise<{ ok: boolean; actual: string }>;
  /** 활성 탭의 모든 틀에서 보이는 글. 입력 칸의 값은 넣지 않는다 */
  visibleText(): Promise<string>;
  /**
   * 활성 탭의 모든 틀에 있는 입력 칸의 지금 값. 비밀번호 칸도 넣는다. 스크린샷에서 가릴 칸을 고르는 데만 쓰고 밖으로 내보내지 않는다.
   * 화면 읽기에서 번호를 받지 않은 칸에는 새 번호를 붙이고, 이미 있는 번호는 바꾸지 않는다.
   */
  fieldValues(): Promise<{ ref: string; value: string }[]>;
  /** 요소가 든 틀의 주소. 비밀값을 넣어도 되는 사이트인지 볼 때 쓴다 */
  frameUrl(ref: string): Promise<string>;
  /** maskRefs의 요소를 가리고 찍는다. 이미 없어진 번호는 건너뛴다 */
  screenshot(o: { maskRefs: string[] }): Promise<Buffer>;
  currentUrl(): string;
  close(): Promise<void>;
}
