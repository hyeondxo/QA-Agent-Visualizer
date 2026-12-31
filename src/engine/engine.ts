import type { ActionRequest, DialogNotice, ProgramCheck, SceneShot, Unseen } from '../core/types.js';

export { EngineError, PausedError, StaleRefError, StoppedError } from './errors.js';

export interface SnapElement {
  ref: string;
  role: string;
  name: string;
  value?: string;
  /** 고르는 칸의 선택지 */
  options?: string[];
  states: string[];
  /** 끼워진 틀에 들었으면 그 틀의 주소 */
  frame?: string;
}

export interface Snapshot {
  url: string;
  title: string;
  tabs: { index: number; url: string; active: boolean }[];
  elements: SnapElement[];
  /** 화면이 너무 크거나 답하지 않는 틀이 있어 일부를 뺐음 */
  truncated?: true;
}

export interface UploadFile {
  name: string;
  content: Buffer;
}

export interface LaunchOptions {
  profileDir: string;
  hosts: string[];
  /**
   * 도구 자신의 포트. hosts에 있는 호스트여도, 창과 끼워진 틀의 이동과 화면이 부르는 요청이 이 포트로 가는 것을 막는다.
   * 에이전트가 이 브라우저로 승인 화면을 여는 길을 막기 위해서다. WebSocket, SharedWorker, 미리 읽기 요청은 가로채지 못하므로,
   * 그런 길로 온 것은 도구의 서버가 출처와 열쇠값을 보고 거절한다.
   */
  denyPorts: readonly number[];
  headless?: boolean;
  /**
   * 무인 주행. 폼의 내용이 목록 밖으로 나가지 않게, 끼워진 틀이 목록 밖으로 보내는 GET이 아닌 문서 요청도 막는다.
   * 어디로 넘어가는지 볼 수 없는 것(새 창으로 보내는 폼, 감시가 붙기 전의 새 창이 틀로 보내는 폼)은 목록 안으로 가도 막는다.
   */
  unattended?: true;
  /** 이동을 막을 때마다 부른다. 액션이 끝난 뒤에 막힌 것도 알린다 */
  onBlocked(url: string): void;
  /** 화면이 띄운 대화 상자를 닫거나 수락할 때마다 부른다. message는 가리지 않은 원문이다 */
  onDialog(dialog: DialogNotice): void;
  /** 사람이 창을 닫거나 브라우저가 죽어 더 쓸 수 없을 때 한 번 부른다. close()로 닫은 것은 알리지 않는다 */
  onClosed(): void;
}

export interface PerformOptions {
  /** 칸에 넣을 비밀값. 받은 칸은 번호가 새로 매겨진 뒤의 스크린샷에서도 계속 가린다 */
  secret?: string;
  /** upload일 때 올릴 파일. 경로를 다시 열지 않도록 내용을 넘긴다 */
  file?: UploadFile;
  /** 입력해도 되는지 묻는 관문. 던지면 입력하지 않는다. PausedError면 resumed()를 기다린 뒤 준비됐는지부터 다시 본다. frameUrl은 입력을 받을 요소가 든 틀의 지금 주소다 */
  beforeInput(frameUrl: string): void;
  /** true면 대상 주소 목록 밖의 사이트가 그린 틀에는 입력하지 않고 outside로 던진다 */
  listedFramesOnly?: true;
  /** 재개될 때까지 기다린다. 그 사이에 멈추거나 취소되면 던진다 */
  resumed(): Promise<void>;
  /** 멈춤이나 취소를 알리는 신호 */
  signal: AbortSignal;
}

export interface PerformResult {
  /** fill 뒤 칸에 든 값이 넣은 글과 다르면 false. 같거나 볼 수 없으면 없다 */
  valueMatched?: false;
}

export interface CheckResult {
  ok: boolean;
  actual: string;
  /** 찾는 글이 없을 때, 가리지 않은 화면의 글 전체. 부른 쪽이 가린 뒤에 비슷한 줄을 고른다 */
  text?: string;
  /** 읽으면 붙어 있지만 화면에서는 떨어져 보이는 글을 띄운 actual. 다르지 않으면 없다. actual에서는 가려질 것이 여기서는 갈라져 있을 수 있다 */
  spaced?: string;
  /** 맞은 글이 어디에서도 온전히 보이지 않고 줄임표로 잘려 있음 */
  clipped?: true;
  /** 견줄 수 없어 맞는지 틀리는지 말할 수 없음. ok는 false지만 실패가 아니다. 본 것만으로 이미 어긋났으면 붙이지 않는다 */
  unseen?: Unseen;
}

export interface Scene {
  png: Buffer;
  /** 페이지의 크기(CSS 픽셀) */
  page: { width: number; height: number };
  clipped?: SceneShot['clipped'];
}

/** 던지는 오류는 StaleRefError, StoppedError, EngineError 가운데 하나다. 브라우저의 원문은 EngineError.detail에만 담는다 */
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
   * - 새 화면의 글을 다 받기 전에 signal이 오면, 주소로 가던 것이든 눌러서 생긴 것이든 결과를 모르므로 StoppedError를 던진다.
   * - 그 밖에는 입력이 모두 나간 뒤에 signal 때문에 던지지 않는다.
   * 이동이 생기면 새 화면을 다 받을 때까지 정해진 시간 안에서 기다린다. 다 받지 못한 화면의 snapshot에는 truncated가 붙는다.
   * 이동이 막힌 것은 오류로 던지지 않고 onBlocked로만 알린다.
   */
  perform(req: ActionRequest, o: PerformOptions): Promise<PerformResult>;
  /** 참이 되기를 잠깐 기다렸다가 답한다 */
  check(c: ProgramCheck, signal?: AbortSignal): Promise<CheckResult>;
  /** 읽은 글의 한 줄을 화면에서 찾아, 떨어져 보이는 곳을 띄워 돌려준다. 찾지 못했거나 다르지 않으면 없다 */
  spaced(line: string): Promise<string | undefined>;
  /** 활성 탭의 모든 틀에서 보이는 글. 입력 칸의 값과 이 도구의 표시는 넣지 않는다 */
  visibleText(): Promise<string>;
  /**
   * 활성 탭의 모든 틀에 있는 입력 칸의 지금 값. 비밀번호 칸도 넣는다. 스크린샷에서 가릴 칸을 고르는 데만 쓰고 밖으로 내보내지 않는다.
   * 화면 읽기에서 번호를 받지 않은 칸에는 액션에 쓸 수 없는 모양의 번호를 붙이고, 이미 있는 번호는 바꾸지 않는다.
   */
  fieldValues(): Promise<{ ref: string; value: string }[]>;
  /** maskRefs의 요소를 가리고 찍는다. 이미 없어진 번호는 건너뛴다. hideMarks면 이 도구의 커서와 말풍선을 숨기고 찍는다 */
  screenshot(o: { maskRefs: string[]; hideMarks?: boolean }): Promise<Buffer>;
  /**
   * 사람이 판단할 장면을 찍는다. 창 밖까지 페이지의 크기만큼 담고, 너무 크거나 다 찍지 못하면 보이는 부분만 담는다. 가리는 것은 screenshot과 같고,
   * 이 도구의 커서와 말풍선은 언제나 숨긴다. 찍느라 생기는 창 크기 사건은 화면에 알리지 않는다.
   */
  scene(o: { maskRefs: string[] }): Promise<Scene>;
  currentUrl(): string;
  close(): Promise<void>;
}
