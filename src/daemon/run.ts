import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parseRunConfig } from '../core/config.js';
import type { EventLog } from '../core/events.js';
import { hostAllowed } from '../core/hosts.js';
import { homeDir, runDir } from '../core/paths.js';
import { CASE_ID, parsePlan, PlanError } from '../core/plan.js';
import { Redactor, SecretUnavailableError } from '../core/redact.js';
import type { SecretStore } from '../core/secrets.js';
import { reduce } from '../core/state.js';
import type { CaseView, ExpectationView, RunView } from '../core/state.js';
import type {
  ActionKind, ActionRequest, BlockReason, Judge, Phase, Plan, RunConfig, RunEvent, RunEventBody, Shot, Verdict,
} from '../core/types.js';
import { cleanUrl, cleanUrlsIn } from '../core/urls.js';
import { StaleRefError, StoppedError } from '../engine/engine.js';
import type { BrowserEngine, Snapshot } from '../engine/engine.js';
import { uploadablePath, uploadDirProblem } from './uploads.js';

export type AgentErrorCode = BlockReason | 'bad_request' | 'busy';

/** 에이전트나 화면의 요청을 받아들일 수 없을 때의 오류 */
export class AgentError extends Error {
  constructor(
    public code: AgentErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'AgentError';
  }
}

export interface RunOptions {
  runId: string;
  config: RunConfig;
  engine: BrowserEngine;
  log: EventLog;
  secrets: SecretStore;
  dwellMs: number;
  /** 도구 자신이 듣는 포트. 전용 브라우저가 언제나 갈 수 없다. 잊으면 막히지 않으므로 반드시 적는다 */
  ownPorts: number[];
  onChange(): void;
}

/** 에이전트의 명령이 끊기면 오는 신호. 아직 나가지 않은 일을 취소한다 */
export interface CallOptions {
  signal?: AbortSignal;
}

/** 앞의 응답 뒤로 막힌 이동의 주소 */
export interface BlockedNotice {
  blockedNavigations?: string[];
}

export type ActResult = { ok: boolean; error?: string; url: string } & BlockedNotice;
export type CheckOutcome = { verdict: Verdict; judge: Judge; actual?: string } | { scene: true };
export type HumanAnswer = { status: 'waiting' } | { status: 'answered'; outcome: 'done' | 'cannot' };

/** 프로그램이 정한 값만 들어가는 속성. 비밀값과 우연히 같아도 바꾸면 기록의 뜻이 망가진다 */
const STRUCTURAL = new Set([
  'type', 'at', 'startedAt', 'endedAt', 'runId', 'actionId', 'caseId', 'id', 'ref', 'kind', 'verify', 'verdict', 'judge',
  'outcome', 'phase', 'status', 'result', 'effect', 'blockedReason', 'secretName', 'screenshot', 'screenshotSkipped',
]);
/** 사람이 보고 승인하는 그대로 남겨야 하는 사건. 주소도 다듬지 않는다 */
const VERBATIM = new Set<RunEvent['type']>(['run_started', 'plan_submitted']);

const MAX_TEXT = 4000;
const MAX_PLAN_BYTES = 1024 * 1024;
const MAX_SUBMISSIONS = 30;
const MAX_BLOCKED = 200;
const MAX_BLOCKED_URL = 500;
const MAX_WAIT_MS = 10 * 60 * 1000;
const REF = /^(f\d+)?e\d+$/;
/** 글자 하나나 Enter, F1 같은 이름. 앞에 Control+ 같은 것이 붙을 수 있다 */
const KEY = /^(?:(?:Shift|Control|Alt|Meta|ControlOrMeta)\+)*(?:.|[A-Z][A-Za-z0-9]{1,19})$/u;

const STOPPED_MESSAGE = '사람이 주행을 멈췄습니다';
const CANCELLED_MESSAGE = '명령이 끊겨 취소했습니다';
const PARTIAL_MESSAGE = '입력이 일부 나갔을 수 있습니다';

const blank = (s: unknown): boolean => typeof s !== 'string' || s.trim() === '';
const bad = (message: string): AgentError => new AgentError('bad_request', message);
const isVerdict = (v: unknown): v is Verdict => v === 'pass' || v === 'fail';

/** 종류마다 있어야 하는 값과 함께 쓸 수 있는 값 */
const ACTION_FIELDS: Record<ActionKind, { required: (keyof ActionRequest)[]; optional?: (keyof ActionRequest)[] }> = {
  goto: { required: ['url'] },
  click: { required: ['ref'] },
  fill: { required: ['ref'], optional: ['text', 'secretName'] },
  select: { required: ['ref'], optional: ['text', 'secretName'] },
  press: { required: ['key'], optional: ['ref'] },
  upload: { required: ['ref', 'file'] },
  tab: { required: ['tabIndex'] },
};
/** 에이전트가 시작한 일이 남기는 사건 */
const AGENT_WORK = new Set<RunEvent['type']>([
  'plan_submitted', 'plan_rejected', 'action_requested', 'check_done', 'scene_captured', 'case_ended', 'human_requested', 'agent_done',
]);
const TARGET_FIELDS = ['ref', 'text', 'secretName', 'url', 'key', 'file', 'tabIndex'] as const;

/** 기록에서, 에이전트가 답을 받고 다음 일로 넘어간 것이 확실한 사람 차례의 수를 센다 */
function countDelivered(events: RunEvent[]): number {
  let answered = 0;
  let delivered = 0;
  for (const e of events) {
    if (e.type === 'human_done') answered++;
    else if (AGENT_WORK.has(e.type) && !(e.type === 'check_done' && e.judge === 'human')) delivered = answered;
  }
  return delivered;
}

function assertRevisions(events: RunEvent[]): void {
  let last = 0;
  for (const e of events) {
    if (e.type !== 'plan_submitted') continue;
    if (!Number.isInteger(e.revision) || e.revision <= last) throw bad('기록에 있는 계획서의 번호가 없거나, 겹치거나, 순서가 틀렸습니다. 어느 계획이 승인됐는지 알 수 없어 열지 않습니다');
    last = e.revision;
  }
}

function validPorts(ports: number[]): readonly number[] {
  if (!Array.isArray(ports) || !ports.every((p) => Number.isInteger(p) && p > 0 && p < 65536)) {
    throw bad('ownPorts: 도구가 듣는 포트의 목록이어야 합니다');
  }
  return Object.freeze([...ports]);
}

function waitMs(ms: number): number {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) throw bad('기다리는 시간은 0 이상의 수여야 합니다');
  return Math.min(ms, MAX_WAIT_MS);
}

function freeText(v: unknown, what: string): string {
  if (typeof v !== 'string') throw bad(`${what}은(는) 글이어야 합니다`);
  if (v.length > MAX_TEXT) throw bad(`${what}은(는) ${MAX_TEXT}자까지입니다`);
  return v;
}

/** 주행 하나의 상태 기계. 모든 브라우저 조작은 여기의 관문을 지난다 */
export class RunController {
  private readonly o: Omit<RunOptions, 'config' | 'ownPorts'>;
  /** 검사를 통과한 설정의 얼린 사본. 호출한 쪽이 나중에 바꿔도 달라지지 않는다 */
  private readonly config: RunConfig;
  private readonly redactor: Redactor;
  private readonly events: RunEvent[];
  private readonly ownPorts: readonly number[];
  private state: RunView;
  private halted = false;
  private busy = false;
  /** 도는 액션을 멈춤과 함께 취소하는 신호 */
  private inFlight: AbortController | undefined;
  private maskRefs = new Set<string>();
  /** 지금까지 막힌 이동의 수와, 아직 에이전트에게 알리지 않은 주소 */
  private blockedCount = 0;
  private unreported: string[] = [];
  /** 에이전트에게 답을 전한 사람 차례의 수 */
  private deliveredTurns = 0;
  private waiters = new Set<() => void>();

  constructor(o: RunOptions) {
    this.o = { ...o };
    this.ownPorts = validPorts(o.ownPorts);
    this.config = parsedConfig(o.config);
    this.redactor = new Redactor(o.secrets);
    this.events = o.log.readAll();
    const first = this.events[0];
    if (!first) {
      this.assertSafeConfig();
      this.record({ type: 'run_started', runId: o.runId, config: this.config });
    } else if (first.type !== 'run_started' || first.runId !== o.runId || !isDeepStrictEqual(first.config, this.config)) {
      // 화면에는 기록의 설정이 보이므로, 실제로 쓰는 설정이 다르면 열지 않는다
      throw bad('주행의 번호나 설정이 기록과 다릅니다');
    }
    assertRevisions(this.events);
    this.state = reduce(this.events);
    this.deliveredTurns = countDelivered(this.events);
    this.halted = this.state.phase === 'stopped';
    this.blockedCount = this.state.blockedNavigations.length;
    if (!first) o.onChange();
  }

  /** 기록에서 되살린다. 브라우저를 잃었으므로, 한 번이라도 시작한 주행은 어느 단계였든 멈춘 것으로 닫는다 */
  static restore(o: RunOptions): RunController {
    const run = new RunController(o);
    if (run.state.approvedRevision > 0 && run.phase !== 'agent_done') run.stop();
    return run;
  }

  launch(o: { profileDir: string; headless?: boolean }): Promise<void> {
    return this.o.engine.launch({
      ...o,
      hosts: this.config.hosts,
      denyPorts: this.ownPorts,
      onBlocked: (url) => this.navigationBlocked(url),
    });
  }

  /** 화면과 에이전트에게 보일 상태. 기록한 뒤에 등록한 비밀값도 가린다 */
  view(): RunView {
    // 기록을 쓰지 못한 멈춤도 멈춘 것으로 보인다
    const state = this.halted ? { ...this.state, phase: 'stopped' as const } : this.state;
    return this.redactor.deep(state, STRUCTURAL, { lenient: true });
  }

  // ── 에이전트 쪽 ──────────────────────────────

  submitPlan(json: unknown): { revision: number } {
    if (this.halted) throw new AgentError('stopped', STOPPED_MESSAGE);
    if (this.busy || this.phase === 'human_turn') throw new AgentError('busy', '하던 일이 끝난 뒤에 제출해 주세요');
    if (this.phase === 'agent_done' || this.phase === 'finalized') throw bad('이미 끝난 주행입니다');
    const submissions = this.events.filter((e) => e.type === 'plan_submitted' || e.type === 'plan_rejected').length;
    this.deliveredTurns = this.state.humanTurns.length; // 다른 일을 시작했으면 앞의 답은 받은 것이다
    if (submissions >= MAX_SUBMISSIONS) throw bad(`계획서는 한 주행에 ${MAX_SUBMISSIONS}번까지 제출할 수 있습니다`);
    let plan: Plan;
    try {
      plan = this.validPlan(json);
    } catch (e) {
      if (e instanceof AgentError) this.emit({ type: 'plan_rejected' });
      throw this.safeError(e);
    }
    const revision = this.state.planRevision + 1;
    this.emit({ type: 'plan_submitted', plan, revision });
    return { revision };
  }

  async waitPlan(timeoutMs: number): Promise<{ status: 'approved' | 'returned' | 'timeout'; memo?: string }> {
    const ms = waitMs(timeoutMs);
    if (this.state.planRevision === 0) throw bad('계획서를 먼저 제출해 주세요');
    const decided = await this.waitUntil(() => this.halted || this.phase !== 'awaiting_approval', ms);
    if (this.halted) throw new AgentError('stopped', STOPPED_MESSAGE);
    if (!decided) return { status: 'timeout' };
    // 에이전트에게 가는 글이므로, 화면과 달리 비밀값을 읽지 못하면 주지 않는다
    if (this.phase === 'awaiting_plan') return { status: 'returned', memo: this.safeText(this.state.returnMemo ?? '') };
    return { status: 'approved' };
  }

  snapshot(): Promise<Snapshot & BlockedNotice> {
    return this.exclusive(async () => {
      this.maskRefs.clear(); // 번호가 새로 매겨진다. 앞서 채운 칸은 엔진이 기억해 가린다
      const raw = await this.o.engine.snapshot();
      const seen = this.redactor.deep(raw, new Set(['ref', 'role', 'url']), { clean: cleanUrlsIn });
      const tabs = raw.tabs.map((tab, i) => ({ ...seen.tabs[i]!, url: this.safeUrl(tab.url) }));
      return { ...seen, url: this.safeUrl(raw.url), tabs, ...this.takeBlocked() };
    });
  }

  /** signal이 오면 아직 나가지 않은 입력을 취소한다 */
  act(input: ActionRequest, o: CallOptions = {}): Promise<ActResult> {
    return this.exclusive(async () => {
      const request = this.validAction(input);
      const secret = this.secretFor(request);
      const actionId = `a${this.events.filter((e) => e.type === 'action_requested').length + 1}`;
      this.emit({
        type: 'action_requested',
        actionId,
        request: request.url === undefined ? request : { ...request, url: this.safeUrl(request.url) },
      });
      const block = (reason: BlockReason, message: string, cause?: string): AgentError => {
        this.emit({ type: 'action_blocked', actionId, reason, ...(inputSent ? { inputSent } : {}), ...(cause === undefined ? {} : { error: cause }) });
        return new AgentError(reason, message);
      };
      /** 입력해도 된다고 답한 뒤인지. 그 뒤의 일은 막힘이 아니라 실패나 끊김이다 */
      let inputSent = false;
      if (request.kind === 'goto' && !hostAllowed(request.url!, this.config.hosts, this.ownPorts)) {
        throw block('host', '대상 주소 목록 밖입니다');
      }

      const abort = new AbortController();
      const cancel = (): void => abort.abort();
      this.inFlight = abort;
      o.signal?.addEventListener('abort', cancel, { once: true });
      if (o.signal?.aborted) cancel();

      let denied: BlockReason | undefined;
      const gate = (): void => {
        if (this.halted) denied = 'stopped';
        else if (abort.signal.aborted) denied = 'cancelled';
        else if (this.phase !== 'running' && this.phase !== 'paused') denied = 'not_approved';
        if (denied) throw new StoppedError(denied);
      };

      let error: string | undefined;
      let blockedBefore = this.blockedCount;
      try {
        await this.whilePaused(abort.signal);
        gate();
        await this.o.engine.point(request.ref ?? null, this.safeText(request.say), this.o.dwellMs, abort.signal);
        gate();
        if (secret !== undefined) this.maskRefs.add(request.ref!);
        // 기다리는 사이에 파일이 바뀌었을 수 있어 다시 본다
        const target = request.kind === 'upload' ? { ...request, file: this.uploadPath(request.file!) } : request;
        blockedBefore = this.blockedCount;
        const beforeInput = (): void => {
          gate();
          inputSent = true;
        };
        await this.o.engine.perform(target, { secret, beforeInput, signal: abort.signal });
      } catch (e) {
        const cause = this.engineError(e);
        if (inputSent) {
          // 관문이 막았거나 엔진이 그만둔 것만 끊김이다. 그 밖의 오류는 멈춤과 겹쳐도 진짜 실패로 남긴다
          if (denied || (abort.signal.aborted && e instanceof StoppedError)) {
            const reason = denied ?? (this.halted ? 'stopped' : 'cancelled');
            this.emit({ type: 'action_interrupted', actionId, reason, ...(cause === undefined ? {} : { error: cause }) });
            throw new AgentError(reason, `${reason === 'cancelled' ? CANCELLED_MESSAGE : STOPPED_MESSAGE}. ${PARTIAL_MESSAGE}`);
          }
        } else if (!denied && abort.signal.aborted) {
          denied = this.halted ? 'stopped' : 'cancelled';
        }
        if (denied === 'not_approved') throw block(denied, '승인된 계획이 없습니다', cause);
        if (denied === 'cancelled') throw block(denied, CANCELLED_MESSAGE, cause);
        if (denied) throw block(denied, STOPPED_MESSAGE, cause);
        if (!inputSent && e instanceof StaleRefError) throw block('stale', '화면이 바뀌었습니다. 화면을 다시 읽어 주세요');
        error = this.safeText(e instanceof Error ? e.message : String(e));
      } finally {
        this.inFlight = undefined;
        o.signal?.removeEventListener('abort', cancel);
      }

      // 오류로 실패한 액션은 실패로 남긴다. 이동이 막힌 것은 응답에 함께 싣는다
      if (error === undefined && this.blockedCount > blockedBefore) {
        const urls = this.takeBlocked().blockedNavigations ?? [];
        throw block('host', `대상 주소 목록 밖으로의 이동을 막았습니다: ${urls.join(', ')}`);
      }
      const shot = await this.capture(actionId);
      const url = this.safeUrl(this.o.engine.currentUrl());
      const ok = error === undefined;
      this.emit({ type: 'action_done', actionId, ok, url, ...(ok ? {} : { error }), ...shot });
      return { ok, ...(ok ? {} : { error }), url, ...this.takeBlocked() };
    });
  }

  /** 사람이 판단할 항목은 판정 없이 부르면 지금 화면을 판단할 장면으로 남긴다 */
  check(caseId: string, index: number, agent?: { verdict: Verdict; reason: string }, o: CallOptions = {}): Promise<CheckOutcome> {
    return this.exclusive(async () => {
      const expectation = this.expectation(caseId, index);
      if (expectation.verify === 'human' && agent) throw bad('사람이 판단할 항목입니다. 판정 없이 부르면 지금 화면을 장면으로 남깁니다');
      if (expectation.verify === 'agent') {
        if (!isVerdict(agent?.verdict)) throw bad('판정(pass, fail)이 있어야 합니다');
        if (blank(agent!.reason)) throw bad('판정의 이유가 있어야 합니다');
        freeText(agent!.reason, '판정의 이유');
      }
      await this.resumed(o.signal);

      if (expectation.verify === 'human') {
        const assertUndecided = (): void => {
          if (this.expectation(caseId, index).verdict) throw bad('이미 사람이 판정한 항목입니다');
        };
        assertUndecided();
        const shot = await this.capture(this.nextShotName());
        assertUndecided();
        this.emit({ type: 'scene_captured', caseId, index, ...shot });
        return { scene: true };
      }
      if (expectation.verify === 'agent') {
        const shot = await this.capture(this.nextShotName());
        const { verdict, reason } = agent!;
        this.emit({ type: 'check_done', caseId, index, verdict, judge: 'agent', reason, ...shot });
        return { verdict, judge: 'agent' };
      }
      const seen = await this.o.engine.check(expectation.how!);
      const verdict = seen.ok ? 'pass' : 'fail';
      const actual = this.safeText(seen.actual);
      const shot = await this.capture(this.nextShotName());
      this.emit({ type: 'check_done', caseId, index, verdict, judge: 'program', actual, ...shot });
      return { verdict, judge: 'program', actual };
    });
  }

  endCase(caseId: string, o: CallOptions = {}): Promise<void> {
    return this.exclusive(async () => {
      const { expectations } = this.planCase(caseId);
      await this.resumed(o.signal);
      const needsScene = (index: number): boolean => {
        const x = this.expectation(caseId, index);
        return x.verify === 'human' && !x.verdict && (!x.at || x.screenshotSkipped === 'failed');
      };
      if (expectations.some((_, i) => needsScene(i))) {
        const shot = await this.capture(this.nextShotName());
        expectations.forEach((_, index) => {
          if (needsScene(index)) this.emit({ type: 'scene_captured', caseId, index, ...shot });
        });
      }
      this.emit({ type: 'case_ended', caseId });
    });
  }

  /** 사람에게 일을 청한다. 끊겼다 다시 불러도, 아직 전하지 못한 같은 청이 있으면 새로 청하지 않는다 */
  async requestHuman(ask: string, o: CallOptions = {}): Promise<void> {
    if (blank(ask)) throw bad('해 줄 일을 적어 주세요');
    freeText(ask, '해 줄 일');
    const turns = this.state.humanTurns;
    if (!this.halted && turns.length > this.deliveredTurns && turns.at(-1)!.ask === this.safeText(ask)) return;
    await this.exclusive(async () => {
      await this.resumed(o.signal);
      this.emit({ type: 'human_requested', ask });
      this.deliveredTurns = this.state.humanTurns.length - 1;
    });
  }

  /** 마지막으로 청한 일의 답을 기다린다. 여러 번 불러도 같은 답을 돌려준다 */
  async waitHuman(timeoutMs: number): Promise<HumanAnswer> {
    const ms = waitMs(timeoutMs);
    const turn = this.state.humanTurns.length - 1;
    if (turn < 0) throw bad('청한 일이 없습니다');
    await this.waitUntil(() => this.halted || this.state.humanTurns[turn]!.outcome !== undefined, ms);
    if (this.halted) throw new AgentError('stopped', STOPPED_MESSAGE);
    const { outcome } = this.state.humanTurns[turn]!;
    if (!outcome) return { status: 'waiting' };
    this.deliveredTurns = Math.max(this.deliveredTurns, turn + 1);
    return { status: 'answered', outcome };
  }

  /** 다 돌았다고 알린다. 이미 알렸으면 아무 일도 하지 않는다 */
  agentDone(note?: string): void {
    if (this.phase === 'finalized' || (this.phase === 'agent_done' && !this.halted)) return;
    this.assertDrivable();
    if (this.busy) throw new AgentError('busy', '하던 일이 끝난 뒤에 알려 주세요');
    if (note !== undefined && typeof note !== 'string') throw bad('메모는 글이어야 합니다');
    // 자른 자리에 비밀값의 앞부분이 남지 않도록, 가린 뒤에 길이를 보고 넘치면 받지 않는다
    const safe = blank(note) ? undefined : freeText(this.safeText(note!), '메모');
    this.emit({ type: 'agent_done', ...(safe === undefined ? {} : { note: safe }) });
  }

  async waitFinalized(timeoutMs: number): Promise<{ finalized: boolean }> {
    const ms = waitMs(timeoutMs);
    await this.waitUntil(() => this.halted || this.phase === 'finalized', ms);
    if (this.halted) throw new AgentError('stopped', STOPPED_MESSAGE);
    return { finalized: this.phase === 'finalized' };
  }

  // ── 화면 쪽 ──────────────────────────────────

  approve(revision: number): void {
    this.expectPhase('awaiting_approval');
    if (revision !== this.state.planRevision) throw bad('그 사이에 새 계획서가 제출됐습니다. 다시 확인해 주세요');
    this.emit({ type: 'plan_approved', revision });
  }

  returnPlan(memo: string): void {
    this.expectPhase('awaiting_approval');
    this.emit({ type: 'plan_returned', memo: freeText(this.safeText(freeText(memo, '메모')), '메모') });
  }

  pause(): void {
    this.expectPhase('running');
    this.emit({ type: 'paused' });
  }

  resume(): void {
    this.expectPhase('paused');
    this.emit({ type: 'resumed' });
  }

  stop(): void {
    if (this.phase === 'stopped' || this.phase === 'finalized') return;
    this.halted = true; // 기록을 쓰지 못해도 다음 입력은 막는다
    this.inFlight?.abort();
    try {
      this.emit({ type: 'stopped' });
    } finally {
      this.wake();
    }
  }

  humanAnswer(outcome: 'done' | 'cannot'): void {
    this.expectPhase('human_turn');
    if (outcome !== 'done' && outcome !== 'cannot') throw bad('답은 done이나 cannot이어야 합니다');
    this.emit({ type: 'human_done', outcome, url: this.safeUrl(this.o.engine.currentUrl()) });
  }

  judge(caseId: string, index: number, verdict: Verdict, memo: string): void {
    if (this.phase === 'finalized') throw bad('이미 마무리한 주행입니다');
    if (this.expectation(caseId, index).verify !== 'human') throw bad('사람이 판단할 항목이 아닙니다');
    if (!isVerdict(verdict)) throw bad('판정은 pass나 fail이어야 합니다');
    const reason = freeText(memo, '메모');
    this.emit({ type: 'check_done', caseId, index, verdict, judge: 'human', ...(blank(reason) ? {} : { reason }) });
  }

  finalize(): void {
    this.expectPhase('agent_done');
    this.emit({ type: 'finalized' });
  }

  // ── 기록과 가리기 ─────────────────────────────

  private get phase(): Phase {
    return this.state.phase;
  }

  private record(body: RunEventBody): void {
    // 이 둘에는 정해진 낱말과 이미 가린 오류만 있어, 보관함을 읽지 못해도 남길 수 있다. reason은 다른 사건에서는 에이전트의 글이라 따로 다룬다
    const fixed = body.type === 'action_blocked' || body.type === 'action_interrupted';
    const clean = VERBATIM.has(body.type) ? undefined : cleanUrlsIn;
    const safe = fixed ? body : this.redactor.deep(body, STRUCTURAL, { clean });
    this.events.push(this.o.log.append(safe));
  }

  private emit(body: RunEventBody): void {
    this.record(body);
    this.state = reduce(this.events);
    this.wake();
    this.o.onChange();
  }

  /** 먼저 가려야 주소를 다듬다 비밀값이 잘려 남지 않고, 다듬은 뒤에 드러난 것도 다시 가린다 */
  private safeText(s: string): string {
    return this.redactor.text(cleanUrlsIn(this.redactor.text(s)));
  }

  private safeUrl(url: string): string {
    return this.redactor.text(cleanUrl(this.redactor.text(url)));
  }

  private hasSecret(s: string): boolean {
    return this.redactor.spans(s).length > 0;
  }

  /** 밖으로 내보낼 오류. 문구에 섞인 비밀값을 가린다 */
  private safeError(e: unknown): Error {
    if (e instanceof SecretUnavailableError) return e;
    const message = e instanceof Error ? e.message : String(e);
    try {
      return e instanceof AgentError ? new AgentError(e.code, this.safeText(message)) : new Error(this.safeText(message));
    } catch {
      return new SecretUnavailableError();
    }
  }

  /** 멈춤이나 취소와 겹친 엔진의 오류 글. 그만둔 것뿐이거나 가릴 수 없으면 undefined */
  private engineError(e: unknown): string | undefined {
    if (e instanceof StoppedError) return undefined;
    try {
      return this.safeText(e instanceof Error ? e.message : String(e));
    } catch {
      return undefined;
    }
  }

  // ── 기다림과 관문 ─────────────────────────────

  private wake(): void {
    for (const waiter of [...this.waiters]) waiter();
  }

  /** 조건이 참이 되면 true, 시간이 다 되거나 신호가 오면 false */
  private waitUntil(ready: () => boolean, timeoutMs?: number, signal?: AbortSignal): Promise<boolean> {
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

  /** 일시중지가 풀리거나, 멈추거나, 끊길 때까지 기다린다. 깨어나기 전에 다시 일시중지됐으면 계속 기다린다 */
  private async whilePaused(signal?: AbortSignal): Promise<void> {
    const waiting = (): boolean => !this.halted && !signal?.aborted && this.phase === 'paused';
    while (waiting()) await this.waitUntil(() => !waiting(), undefined, signal);
  }

  /** 일시중지면 재개를 기다리고, 그 사이에 멈추거나 끊겼으면 거절한다 */
  private async resumed(signal?: AbortSignal): Promise<void> {
    await this.whilePaused(signal);
    this.assertDrivable();
    if (signal?.aborted) throw new AgentError('cancelled', CANCELLED_MESSAGE);
  }

  private assertDrivable(): void {
    if (this.halted) throw new AgentError('stopped', STOPPED_MESSAGE);
    if (this.phase === 'human_turn') throw new AgentError('busy', '사람 차례입니다');
    if (this.phase === 'awaiting_plan' || this.phase === 'awaiting_approval') {
      throw new AgentError('not_approved', '사람이 계획서를 승인해야 합니다');
    }
    if (this.phase === 'agent_done' || this.phase === 'finalized') throw bad('이미 끝난 주행입니다');
  }

  /** 브라우저를 쓰는 일은 한 번에 하나만 한다. 여기서 나가는 모든 오류는 가려진다 */
  private async exclusive<T>(work: () => Promise<T>): Promise<T> {
    this.assertDrivable();
    if (this.busy) throw new AgentError('busy', '앞의 명령이 아직 끝나지 않았습니다');
    this.busy = true;
    this.deliveredTurns = this.state.humanTurns.length; // 다른 일을 시작했으면 앞의 답은 받은 것이다
    try {
      return await work();
    } catch (e) {
      throw this.safeError(e);
    } finally {
      this.busy = false;
    }
  }

  private expectPhase(phase: Phase): void {
    if (this.phase !== phase || this.halted) throw bad('지금은 할 수 없습니다');
  }

  // ── 요청 검사 ────────────────────────────────

  /** 새 주행을 열 때만 본다. 끝난 주행은 폴더가 없어진 뒤에도 다시 볼 수 있어야 한다 */
  private assertSafeConfig(): void {
    this.assertNoSecret(this.config, '주행 설정');
    const { uploadDir } = this.config;
    const problem = uploadDir === undefined ? undefined : uploadDirProblem(uploadDir, homeDir());
    if (problem) throw bad(`uploadDir: ${problem}`);
  }

  private validPlan(json: unknown): Plan {
    if (Buffer.byteLength(JSON.stringify(json) ?? '') > MAX_PLAN_BYTES) throw bad('계획서가 1MB를 넘습니다');
    let plan: Plan;
    try {
      plan = parsePlan(json);
    } catch (e) {
      throw e instanceof PlanError ? bad(`계획서가 틀렸습니다. ${e.message}`) : e;
    }
    this.assertNoSecret(plan, '계획서');
    return plan;
  }

  /** 승인할 때 본 것과 실제로 쓰는 것이 같도록, 가려질 값이 든 것은 받지 않는다 */
  private assertNoSecret(v: unknown, what: string): void {
    if (!isDeepStrictEqual(this.redactor.deep(v), v)) throw bad(`${what}에 비밀값이 들어 있습니다. 비밀값은 이름으로만 적어 주세요`);
  }

  // 거절하는 문구에는 받은 글을 넣지 않는다. 가려진 자리로 비밀값을 알아낼 수 있다

  /** 승인된 계획의 케이스. 화면에 보이는 상태에서 꺼내므로 사람이 본 것과 언제나 같다 */
  private planCase(caseId: string): CaseView {
    if (typeof caseId !== 'string' || !CASE_ID.test(caseId)) throw bad('케이스 번호의 모양이 틀렸습니다');
    const found = this.state.cases.find((c) => c.id === caseId);
    if (!found) throw bad('승인된 계획서에 없는 케이스입니다');
    return found;
  }

  private expectation(caseId: string, index: number): ExpectationView {
    const { expectations } = this.planCase(caseId);
    if (!Number.isInteger(index) || index < 0 || index >= expectations.length) throw bad('그 케이스에 없는 기대 결과의 번호입니다');
    return expectations[index]!;
  }

  /** 요청을 검사하고 아는 값만 골라 돌려준다 */
  private validAction(r: ActionRequest): ActionRequest {
    if (typeof r !== 'object' || r === null) throw bad('액션의 모양이 틀렸습니다');
    const { steps } = this.planCase(r.caseId);
    if (r.step === null) {
      if (blank(r.unplannedReason)) throw bad('계획 밖의 액션에는 이유가 있어야 합니다');
    } else if (!Number.isInteger(r.step) || r.step < 0 || r.step >= steps.length) {
      throw bad('그 케이스에 없는 계획 줄의 번호입니다');
    }
    if (blank(r.say)) throw bad('할 일을 한 문장으로 적어야 합니다');
    for (const key of ['say', 'expect', 'unplannedReason'] as const) {
      if (r[key] !== undefined) freeText(r[key], key);
    }
    if (typeof r.kind !== 'string' || !Object.hasOwn(ACTION_FIELDS, r.kind)) throw bad(`모르는 액션입니다. 쓸 수 있는 것: ${Object.keys(ACTION_FIELDS).join(', ')}`);
    const { required, optional = [] } = ACTION_FIELDS[r.kind];
    const target: Partial<ActionRequest> = {};
    for (const key of TARGET_FIELDS) {
      const value = r[key];
      if (value === undefined) {
        if (required.includes(key)) throw bad(`${r.kind}에는 ${key}가 있어야 합니다`);
        continue;
      }
      if (!required.includes(key) && !optional.includes(key)) throw bad(`${r.kind}에는 ${key}를 쓸 수 없습니다`);
      if (key === 'tabIndex') {
        if (!Number.isInteger(value) || (value as number) < 0) throw bad('탭의 번호는 0 이상의 정수여야 합니다');
      } else {
        freeText(value, key);
      }
      Object.assign(target, { [key]: value });
    }
    if (target.ref !== undefined && !REF.test(target.ref)) throw bad('요소 번호는 화면 읽기에서 받은 것(예: e12, f1e3)이어야 합니다');
    if (target.key !== undefined && !KEY.test(target.key)) throw bad('키는 글자 하나나 키의 이름(예: Enter, Control+A)이어야 합니다');
    if ((r.kind === 'fill' || r.kind === 'select') && (r.text === undefined) === (r.secretName === undefined)) {
      throw bad(`${r.kind}에는 글과 비밀값의 이름 가운데 하나만 있어야 합니다`);
    }
    if (target.file !== undefined) this.uploadPath(target.file);
    return {
      caseId: r.caseId, step: r.step, say: r.say, kind: r.kind, ...target,
      ...(r.step === null ? { unplannedReason: r.unplannedReason } : {}),
      ...(r.expect === undefined ? {} : { expect: r.expect }),
    };
  }

  private uploadPath(file: string): string {
    const { uploadDir } = this.config;
    if (uploadDir === undefined) throw bad('이 주행에는 올릴 파일의 폴더가 정해져 있지 않습니다');
    const real = uploadablePath(file, uploadDir, homeDir());
    if (!real) throw bad('올릴 파일의 폴더 안에 있는 파일이 아닙니다');
    return real;
  }

  /** 이 액션이 칸에 넣을 비밀값. 글로 직접 적었어도 등록된 값이면 비밀값으로 다룬다 */
  private secretFor(r: ActionRequest): string | undefined {
    if (r.secretName !== undefined) {
      const value = this.o.secrets.get(r.secretName);
      if (value === undefined) throw bad('등록되지 않은 비밀값의 이름입니다');
      this.redactor.remember(r.secretName, value);
      return value;
    }
    return r.text !== undefined && this.hasSecret(r.text) ? r.text : undefined;
  }

  // ── 막힌 이동과 스크린샷 ────────────────────────

  /** 엔진의 콜백에서 불리므로 던지지 않는다 */
  private navigationBlocked(url: string): void {
    if (this.phase === 'finalized') return;
    // 남기는 수에는 상한이 있어도, 막혔다는 것은 언제나 액션의 결과로 알린다
    this.blockedCount++;
    if (this.state.blockedNavigations.length >= MAX_BLOCKED) return;
    try {
      const safe = this.safeUrl(url).slice(0, MAX_BLOCKED_URL);
      this.unreported.push(safe);
      this.emit({ type: 'navigation_blocked', url: safe });
    } catch {
      // 이동은 이미 막혔다. 기록하지 못한 것 때문에 엔진을 멈추지 않는다
    }
  }

  private takeBlocked(): BlockedNotice {
    if (this.unreported.length === 0) return {};
    const blockedNavigations = this.unreported;
    this.unreported = [];
    return { blockedNavigations };
  }

  private nextShotName(): string {
    return `s${this.events.length + 1}`;
  }

  /** 스크린샷을 남긴다. 찍지 못하면 까닭을 남기고, 이미 끝난 액션이나 확인의 결과는 바꾸지 않는다 */
  private async capture(name: string): Promise<Shot> {
    try {
      const before = await this.findSecrets();
      if (before.visible) return { screenshotSkipped: 'secret_visible' };
      const maskRefs = [...new Set([...this.maskRefs, ...before.refs])];
      const png = await this.o.engine.screenshot({ maskRefs });
      // 찍는 사이에 나타난 비밀값이 그림에 남았을 수 있으면 버린다
      const after = await this.findSecrets();
      if (after.visible || after.refs.some((ref) => !maskRefs.includes(ref))) return { screenshotSkipped: 'secret_visible' };
      const dir = runDir(this.o.runId);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(join(dir, `${name}.png`), png, { mode: 0o600 });
      return { screenshot: `${name}.png` };
    } catch {
      return { screenshotSkipped: 'failed' };
    }
  }

  /** 비밀값이 화면의 글자로 보이는지, 어느 칸에 들어 있는지 본다 */
  private async findSecrets(): Promise<{ visible: boolean; refs: string[] }> {
    const visible = this.hasSecret(await this.o.engine.visibleText());
    // 카드 번호처럼 여러 칸에 나눠 든 값도 찾도록 이어 붙여 본다
    const fields = await this.o.engine.fieldValues();
    const spans = this.redactor.spans(fields.map((f) => f.value).join('\n'));
    const refs: string[] = [];
    let start = 0;
    for (const { ref, value } of fields) {
      const end = start + value.length;
      if (spans.some((s) => s.start < end && s.end > start)) refs.push(ref);
      start = end + 1;
    }
    return { visible, refs };
  }
}

/** 설정의 모양을 검사하고 얼린 사본을 돌려준다 */
function parsedConfig(json: RunConfig): RunConfig {
  try {
    const config = parseRunConfig(json);
    Object.freeze(config.hosts);
    Object.freeze(config.accounts);
    return Object.freeze(config);
  } catch (e) {
    throw e instanceof PlanError ? bad(`주행 설정이 틀렸습니다. ${e.message}`) : e;
  }
}
