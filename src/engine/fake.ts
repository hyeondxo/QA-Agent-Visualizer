import type { ActionRequest, DialogNotice, ProgramCheck } from '../core/types.js';
import { PausedError, StoppedError } from './engine.js';
import type { BrowserEngine, CheckResult, LaunchOptions, PerformOptions, PerformResult, Scene, SnapElement, Snapshot, UploadFile } from './engine.js';

/** 한 점짜리 그림 */
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

/** 신호가 오면 바로 끝나는 기다림 */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = (): void => {
      clearTimeout(timer);
      reject(new StoppedError('취소됨'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
}

/** 시험용 가짜 엔진. 받은 것을 쌓고, 정해 둔 답을 돌려준다 */
export class FakeEngine implements BrowserEngine {
  calls: string[] = [];
  inputs: ActionRequest[] = [];
  secrets: string[] = [];
  files: UploadFile[] = [];
  masks: string[][] = [];
  checks: ProgramCheck[] = [];

  url = 'http://127.0.0.1/';
  text = '';
  fields: { ref: string; value: string }[] = [];
  denyPorts: readonly number[] = [];
  hosts: string[] = [];
  elements: SnapElement[] = [];
  checkResult: CheckResult = { ok: true, actual: '환영합니다' };
  snapshotError?: Error;
  performError?: Error;
  checkError?: Error;
  screenshotError?: Error;
  /** 장면의 크기와, 다 담지 못한 까닭 */
  sceneInfo: Omit<Scene, 'png'> = { page: { width: 1200, height: 900 } };
  /** 붙은 줄과 띄운 줄 */
  spacedLines: Record<string, string> = {};
  /** 스크린샷마다 표시를 숨기고 찍었는지 */
  readonly hidden: boolean[] = [];
  /** 관문과 입력 사이에 넣는 지연. 계약을 어긴 엔진을 흉내 낸다 */
  delayAfterGateMs?: number;
  onPoint?: () => void;
  beforeGate?: () => void;
  onPerform?: () => void;
  onInput?: () => void;
  onScreenshot?: () => void;
  /** 끼워진 틀 안의 요소를 흉내 낼 때, 그 틀의 주소 */
  frameUrl?: string;
  private onClosed?: () => void;
  private onBlocked?: (url: string) => void;
  private onDialog?: (dialog: DialogNotice) => void;

  async launch(o: LaunchOptions): Promise<void> {
    this.denyPorts = o.denyPorts;
    this.hosts = o.hosts;
    this.onBlocked = o.onBlocked;
    this.onClosed = o.onClosed;
    this.onDialog = o.onDialog;
  }

  /** 목록 밖으로의 이동이 막힌 상황을 흉내 낸다 */
  block(url: string): void {
    this.onBlocked?.(url);
  }

  /** 화면이 대화 상자를 띄운 상황을 흉내 낸다 */
  dialog(dialog: DialogNotice): void {
    this.onDialog?.(dialog);
  }

  /** 사람이 창을 닫은 상황을 흉내 낸다 */
  closeWindow(): void {
    this.onClosed?.();
  }

  async snapshot(): Promise<Snapshot> {
    this.calls.push('snapshot');
    if (this.snapshotError) throw this.snapshotError;
    return { url: this.url, title: '가짜', tabs: [{ index: 0, url: this.url, active: true }], elements: this.elements };
  }

  async point(_ref: string | null, _label: string, dwellMs: number, signal: AbortSignal): Promise<void> {
    this.calls.push('point');
    this.onPoint?.();
    await sleep(dwellMs, signal);
  }

  async perform(req: ActionRequest, o: PerformOptions): Promise<PerformResult> {
    // 진짜 엔진처럼 요소를 찾는 동안 다른 일이 끼어들 틈을 둔다
    await new Promise((r) => setImmediate(r));
    this.onPerform?.();
    if (this.performError) throw this.performError;
    this.beforeGate?.();
    for (;;) {
      try {
        o.beforeInput(this.frameUrl ?? this.url);
        break;
      } catch (e) {
        if (!(e instanceof PausedError)) throw e;
        await o.resumed();
      }
    }
    if (o.file) this.files.push(o.file);
    if (this.delayAfterGateMs !== undefined) await sleep(this.delayAfterGateMs, o.signal);
    this.calls.push('input');
    this.inputs.push(req);
    if (o.secret !== undefined) this.secrets.push(o.secret);
    this.onInput?.();
    return {};
  }

  async check(c: ProgramCheck): Promise<CheckResult> {
    this.calls.push('check');
    this.checks.push(c);
    if (this.checkError) throw this.checkError;
    return this.checkResult;
  }

  async visibleText(): Promise<string> {
    return this.text;
  }

  async fieldValues(): Promise<{ ref: string; value: string }[]> {
    return this.fields;
  }

  async screenshot(o: { maskRefs: string[]; hideMarks?: boolean }): Promise<Buffer> {
    this.calls.push('screenshot');
    if (this.screenshotError) throw this.screenshotError;
    this.masks.push(o.maskRefs);
    this.hidden.push(o.hideMarks ?? false);
    this.onScreenshot?.();
    return PIXEL;
  }

  async scene(o: { maskRefs: string[] }): Promise<Scene> {
    return { png: await this.screenshot({ ...o, hideMarks: true }), ...this.sceneInfo };
  }

  async spaced(line: string): Promise<string | undefined> {
    return this.spacedLines[line];
  }

  currentUrl(): string {
    return this.url;
  }

  async close(): Promise<void> {}
}
