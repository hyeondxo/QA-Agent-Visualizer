import type { EventLog } from '../core/events.js';
import { Redactor, SecretUnavailableError } from '../core/redact.js';
import type { SecretStore } from '../core/secrets.js';
import { reduce } from '../core/state.js';
import type { RunView } from '../core/state.js';
import type { RunEvent, RunEventBody } from '../core/types.js';
import { cleanUrl, cleanUrlsIn } from '../core/urls.js';
import { EngineError, StaleRefError, StoppedError } from '../engine/engine.js';
import { AgentError } from './errors.js';
import { cut } from './trim.js';

/** 프로그램이 정한 값만 들어가는 속성. 비밀값과 우연히 같아도 바꾸면 기록의 뜻이 망가진다 */
export const STRUCTURAL: ReadonlySet<string> = new Set([
  'type', 'at', 'startedAt', 'endedAt', 'runId', 'actionId', 'caseId', 'id', 'ref', 'kind', 'verify', 'verdict', 'judge',
  'outcome', 'phase', 'stopReason', 'status', 'result', 'effect', 'blockedReason', 'secretName', 'screenshot', 'screenshotSkipped',
  'handled', 'onDialog', 'sceneAt', 'clipped', 'by', 'cause',
]);
/** 사람이 보고 승인하는 그대로 남겨야 하는 사건. 주소도 다듬지 않는다 */
const VERBATIM = new Set<RunEvent['type']>(['run_started', 'plan_submitted']);

export const CANCELLED_MESSAGE = '명령이 끊겨 취소했습니다';
/** 기록으로 남기는 실제 값의 길이 */
export const MAX_ACTUAL = 4_000;
/** 주행 하나의 사건 수와 글의 양의 상한. 화면은 상태가 바뀔 때마다 전체를 다시 만들므로, 넘으면 에이전트의 일을 더 받지 않는다 */
export const MAX_EVENTS = 5_000;
export const MAX_CHARS = 4_000_000;

/** 주행 하나의 사건 기록과, 거기서 계산한 상태. 밖으로 나가는 글은 모두 여기서 가린다 */
export class Recorder {
  readonly redactor: Redactor;
  readonly events: RunEvent[];
  private reduced: RunView | undefined;
  /** 지금까지 기록한 글의 양 */
  private chars: number;

  constructor(
    private readonly log: EventLog,
    secrets: SecretStore,
  ) {
    this.redactor = new Redactor(secrets);
    this.events = log.readAll();
    this.chars = this.events.reduce((n, e) => n + JSON.stringify(e).length, 0);
  }

  /** 주행 하나에 남길 수 있는 만큼 남겼는지 */
  get full(): boolean {
    return this.events.length >= MAX_EVENTS || this.chars >= MAX_CHARS;
  }

  /** 가리지 않은 지금 상태 */
  get state(): RunView {
    return (this.reduced ??= reduce(this.events));
  }

  record(body: RunEventBody): void {
    // 이것들에는 정해진 낱말과 이미 가린 원문만 있어, 보관함을 읽지 못해도 남길 수 있다. reason은 다른 사건에서는 에이전트의 글이라 따로 다룬다
    const fixed = body.type === 'action_blocked' || body.type === 'action_interrupted' || body.type === 'stopped';
    const clean = VERBATIM.has(body.type) ? undefined : cleanUrlsIn;
    const safe = fixed ? body : this.redactor.deep(body, STRUCTURAL, { clean });
    const event = this.log.append(safe);
    this.events.push(event);
    this.chars += JSON.stringify(event).length;
    this.reduced = undefined;
  }

  /** 먼저 가려야 주소를 다듬다 비밀값이 잘려 남지 않고, 다듬은 뒤에 드러난 것도 다시 가린다 */
  safeText(s: string): string {
    return this.redactor.text(cleanUrlsIn(this.redactor.text(s)));
  }

  safeUrl(url: string): string {
    return this.redactor.text(cleanUrl(this.redactor.text(url)));
  }

  /** 밖으로 내보낼 오류. 문구에 섞인 비밀값을 가린다 */
  safeError(e: unknown): Error {
    if (e instanceof SecretUnavailableError) return e;
    const message = e instanceof Error ? e.message : String(e);
    try {
      if (!(e instanceof AgentError)) return new Error(this.safeText(message));
      return new AgentError(e.code, this.safeText(message), e.blockedNavigations?.map((url) => this.safeText(url)));
    } catch {
      return new SecretUnavailableError();
    }
  }

  /** 엔진이 던진 것을, 에이전트에게 돌려줄 정해진 문구와 기록에만 남길 가린 원문으로 나눈다 */
  engineFailure(e: unknown): { error: string; detail?: string; timedOut?: true } {
    if (e instanceof AgentError) return { error: e.message };
    if (e instanceof StoppedError) return { error: CANCELLED_MESSAGE };
    if (e instanceof StaleRefError) return { error: '화면이 바뀌었습니다. 화면을 다시 읽어 주세요' };
    const known = e instanceof EngineError ? e : new EngineError('unknown', e instanceof Error ? e.message : String(e));
    const told = { error: known.message, ...(known.kind === 'timeout' ? { timedOut: true as const } : {}) };
    if (known.detail === undefined) return told;
    try {
      return { ...told, detail: cut(this.safeText(known.detail), MAX_ACTUAL) };
    } catch {
      return told; // 가릴 수 없는 원문은 버린다
    }
  }
}
