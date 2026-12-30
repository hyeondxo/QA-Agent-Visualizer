import type { RunView } from '../core/state.js';
import type { ActionMistake, BlockReason, Phase, StopReason } from '../core/types.js';
import { EngineError } from '../engine/engine.js';
import { AgentError, bad } from './errors.js';
import { CANCELLED_MESSAGE } from './recorder.js';

const MISTAKES: readonly string[] = ['wrong_element', 'bad_value', 'no_tab'] satisfies ActionMistake[];
export const isMistake = (kind: string): kind is ActionMistake => MISTAKES.includes(kind);

const STOP_MESSAGES: Record<StopReason | 'person', string> = {
  person: '사람이 주행을 멈췄습니다',
  browser_closed: '전용 브라우저의 창이 닫혀 주행을 멈췄습니다',
  launch_failed: '전용 브라우저를 띄우지 못해 주행을 멈췄습니다',
  restarted: '도구가 다시 시작되면서 주행이 멈췄습니다',
  no_plan: '승인된 계획 없이 qav done으로 끝낸 무인 주행입니다',
  secret_refused: '비밀값이 든 글을 거듭 거절해 무인 주행을 닫았습니다. 사람에게 알려 주세요',
};

export const NO_VIEW_MESSAGE = '사람의 화면에 보일 상태를 만들지 못해 새 일을 받지 않습니다';

/** 지금 해도 되는지 보는 관문과, 사람을 기다리는 일 */
export class Gate {
  halted: boolean;
  haltReason: StopReason | undefined;
  busy = false;
  /** 도는 일을 멈춤과 함께 취소하는 신호 */
  private inFlight: AbortController | undefined;
  private readonly waiters = new Set<() => void>();

  constructor(private readonly state: () => RunView) {
    this.halted = state().phase === 'stopped';
  }

  get phase(): Phase {
    return this.state().phase;
  }

  /** 기록을 쓰지 못해도 다음 입력은 막는다 */
  halt(reason?: StopReason): void {
    // 사람이 먼저 멈췄으면 뒤에 온 까닭으로 덮지 않는다
    if (!this.halted) this.haltReason = reason;
    this.halted = true;
    this.inFlight?.abort();
  }

  // ── 기다림 ───────────────────────────────────

  wake(): void {
    for (const waiter of [...this.waiters]) waiter();
  }

  /** 조건이 참이 되면 true, 시간이 다 되거나 신호가 오면 false */
  until(ready: () => boolean, timeoutMs?: number, signal?: AbortSignal): Promise<boolean> {
    if (ready()) return Promise.resolve(true);
    if (signal?.aborted) return Promise.resolve(false);
    return new Promise((resolve) => {
      const finish = (result: boolean): void => {
        this.waiters.delete(waiter);
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        resolve(result);
      };
      const cancel = (): void => finish(false);
      const waiter = (): void => {
        if (ready()) finish(true);
      };
      const timer = timeoutMs === undefined ? undefined : setTimeout(() => finish(false), timeoutMs);
      this.waiters.add(waiter);
      signal?.addEventListener('abort', cancel, { once: true });
    });
  }

  /** 일시중지가 풀리거나, 멈추거나, 끊길 때까지 기다린다. 깨어나기 전에 다시 일시중지됐으면 계속 기다린다. 시간이 다 되면 false */
  async whilePaused(signal?: AbortSignal, timeoutMs?: number): Promise<boolean> {
    const until = timeoutMs === undefined ? undefined : Date.now() + timeoutMs;
    const waiting = (): boolean => !this.halted && !signal?.aborted && this.phase === 'paused';
    while (waiting()) {
      const left = until === undefined ? undefined : until - Date.now();
      if (left !== undefined && left <= 0) return false;
      await this.until(() => !waiting(), left, signal);
    }
    return true;
  }

  /** 일시중지면 재개를 기다리고, 그 사이에 멈추거나 끊겼으면 거절한다 */
  async resumed(signal?: AbortSignal): Promise<void> {
    await this.whilePaused(signal);
    this.assertDrivable();
    if (signal?.aborted) throw new AgentError('cancelled', CANCELLED_MESSAGE);
  }

  /** 브라우저를 쓰는 일은 한 번에 하나만 한다. 멈추거나 부른 쪽이 끊기면 signal이 온다 */
  async exclusive<T>(caller: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    this.assertDrivable();
    if (this.busy) throw new AgentError('busy', '앞의 명령이 아직 끝나지 않았습니다');
    this.busy = true;
    const abort = new AbortController();
    const cancel = (): void => abort.abort();
    this.inFlight = abort;
    caller?.addEventListener('abort', cancel, { once: true });
    if (caller?.aborted) cancel();
    try {
      return await work(abort.signal);
    } finally {
      caller?.removeEventListener('abort', cancel);
      this.inFlight = undefined;
      this.busy = false;
    }
  }

  // ── 관문 ─────────────────────────────────────

  assertGoing(signal: AbortSignal): void {
    if (this.halted) throw this.stoppedError();
    if (signal.aborted) throw new AgentError('cancelled', CANCELLED_MESSAGE);
  }

  assertDrivable(): void {
    if (this.halted) throw this.stoppedError();
    if (this.phase === 'human_turn') throw new AgentError('busy', '사람 차례입니다');
    if (this.phase === 'awaiting_plan' || this.phase === 'awaiting_approval') {
      throw new AgentError('not_approved', this.state().config.unattended
        ? '계획서를 먼저 내야 합니다. 내면 도구가 바로 승인합니다. 더 낼 수 없으면 qav done으로 이 주행을 닫을 수 있습니다'
        : '사람이 계획서를 승인해야 합니다');
    }
    if (this.phase === 'agent_done' || this.phase === 'finalized') throw bad('이미 끝난 주행입니다');
  }

  expectPhase(phase: Phase): void {
    if (this.phase !== phase || this.halted) throw bad('지금은 할 수 없습니다');
  }

  abortReason(): 'stopped' | 'cancelled' {
    return this.halted ? 'stopped' : 'cancelled';
  }

  stoppedError(): AgentError {
    return new AgentError('stopped', this.deniedMessage('stopped'));
  }

  deniedMessage(reason: BlockReason): string {
    if (reason === 'stopped') return STOP_MESSAGES[this.haltReason ?? this.state().stopReason ?? 'person'];
    if (isMistake(reason)) return new EngineError(reason).message;
    if (reason === 'secret_site') return '이 비밀값을 넣어도 되는 사이트로 등록되지 않은 곳입니다';
    if (reason === 'host') return '대상 주소 목록 밖의 틀에는 무인 주행에서 입력하지 않습니다';
    if (reason === 'no_view') return NO_VIEW_MESSAGE;
    return reason === 'cancelled' ? CANCELLED_MESSAGE : '승인된 계획이 없습니다';
  }
}
