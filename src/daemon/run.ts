import { isDeepStrictEqual } from 'node:util';
import type { EventLog } from '../core/events.js';
import { hostAllowed, secretAllowed } from '../core/hosts.js';
import { runDir } from '../core/paths.js';
import { CASE_ID } from '../core/plan.js';
import { Redactor, SecretUnavailableError } from '../core/redact.js';
import type { SecretStore } from '../core/secrets.js';
import { reduce } from '../core/state.js';
import type { CaseView, ExpectationView, RunView } from '../core/state.js';
import type { ActionMistake, ActionRequest, BlockReason, DialogNotice, Judge, Phase, Plan, RunConfig, RunEvent, RunEventBody, StopReason, Verdict } from '../core/types.js';
import { cleanUrl, cleanUrlsIn } from '../core/urls.js';
import { EngineError, PausedError, StaleRefError, StoppedError } from '../engine/engine.js';
import type { BrowserEngine, PerformOptions, PerformResult, Snapshot } from '../engine/engine.js';
import { bounded } from '../engine/errors.js';
import { AgentError, bad } from './errors.js';
import { assertRevisions } from './history.js';
import { assertSafeConfig, blank, freeText, isVerdict, parsedConfig, uploadFile, uploadPath, validAction, validPlan, validPorts, waitMs } from './requests.js';
import { ended, reportInfo } from './report.js';
import type { ReportInfo } from './report.js';
import { Shooter } from './shots.js';
import { cut, trimSnapshot } from './trim.js';

export { AgentError } from './errors.js';
export type { AgentErrorCode } from './errors.js';

export interface RunOptions {
  runId: string;
  config: RunConfig;
  engine: BrowserEngine;
  log: EventLog;
  secrets: SecretStore;
  dwellMs: number;
  /** 도구 자신이 듣는 포트. 전용 브라우저가 언제나 갈 수 없다. 잊으면 막히지 않으므로 반드시 적는다 */
  ownPorts: number[];
  /** 액션 하나를 기다리는 시간. 일시중지한 동안은 세지 않는다 */
  performMs?: number;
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
/** 앞의 응답 뒤로 화면이 띄운 대화 상자까지 */
export interface Notices extends BlockedNotice {
  dialogs?: DialogNotice[];
  /** 상한을 넘어 dialogs에 싣지 못한 수 */
  dialogsOmitted?: number;
}

export type ActResult = { ok: boolean; error?: string; valueMatched?: false; url: string } & Notices;
export type CheckOutcome = { verdict: Verdict; judge: Judge; actual?: string } | { scene: true };
export type HumanAnswer = { status: 'waiting' } | { status: 'answered'; outcome: 'done' | 'cannot' };

export interface RunStatus {
  /** ended는 마무리했거나 멈춘 주행 */
  state: 'active' | 'ended';
  runId: string;
  name: string;
  profile: string;
  phase: Phase;
  stopReason?: StopReason;
  progress: RunView['progress'];
  humanAsk?: string;
  returnMemo?: string;
  cases: Pick<CaseView, 'id' | 'title' | 'result'>[];
  blockedNavigations: string[];
}

/** 프로그램이 정한 값만 들어가는 속성. 비밀값과 우연히 같아도 바꾸면 기록의 뜻이 망가진다 */
const STRUCTURAL = new Set([
  'type', 'at', 'startedAt', 'endedAt', 'runId', 'actionId', 'caseId', 'id', 'ref', 'kind', 'verify', 'verdict', 'judge',
  'outcome', 'phase', 'stopReason', 'status', 'result', 'effect', 'blockedReason', 'secretName', 'screenshot', 'screenshotSkipped',
  'handled', 'onDialog',
]);
/** 사람이 보고 승인하는 그대로 남겨야 하는 사건. 주소도 다듬지 않는다 */
const VERBATIM = new Set<RunEvent['type']>(['run_started', 'plan_submitted']);

const MAX_SUBMISSIONS = 30;
const MAX_BLOCKED = 200;
const MAX_BLOCKED_URL = 500;
const MAX_DIALOGS = 200;
const MAX_DIALOG_MESSAGE = 1000;

const CANCELLED_MESSAGE = '명령이 끊겨 취소했습니다';
/** 기록으로 남기는 실제 값의 길이 */
const MAX_ACTUAL = 4_000;
/** 답하지 않는 브라우저를 기다리는 시간 */
const READ_MS = 40_000;
const CHECK_MS = 30_000;
const PERFORM_MS = 90_000;
const POINT_MS = 30_000;
/** 신호를 받은 엔진이 스스로 그만두기를 기다리는 시간 */
const GRACE_MS = 1_000;

const PARTIAL_MESSAGE = '입력이 일부 나갔을 수 있습니다';

const MISTAKES: readonly string[] = ['wrong_element', 'bad_value', 'no_tab'] satisfies ActionMistake[];
const isMistake = (kind: string): kind is ActionMistake => MISTAKES.includes(kind);

const STOP_MESSAGES: Record<StopReason | 'person', string> = {
  person: '사람이 주행을 멈췄습니다',
  browser_closed: '전용 브라우저의 창이 닫혀 주행을 멈췄습니다',
  launch_failed: '전용 브라우저를 띄우지 못해 주행을 멈췄습니다',
  restarted: '도구가 다시 시작되면서 주행이 멈췄습니다',
};

/** 있는 기록을 여는 길이 restore 하나뿐이도록, 밖에서 만들 수 없는 표 */
const RESTORING = Symbol('restoring');

/** 주행 하나의 상태 기계. 모든 브라우저 조작은 여기의 관문을 지난다 */
export class RunController {
  private readonly o: Omit<RunOptions, 'config' | 'ownPorts'>;
  /** 검사를 통과한 설정의 얼린 사본. 호출한 쪽이 나중에 바꿔도 달라지지 않는다 */
  private readonly config: RunConfig;
  private readonly redactor: Redactor;
  private readonly shooter: Shooter;
  private readonly events: RunEvent[];
  private readonly ownPorts: readonly number[];
  private state: RunView;
  private halted = false;
  private haltReason: StopReason | undefined;
  private busy = false;
  /** 도는 일을 멈춤과 함께 취소하는 신호 */
  private inFlight: AbortController | undefined;
  /** 지금까지 막힌 이동의 수와, 아직 에이전트에게 알리지 않은 주소 */
  private blockedCount = 0;
  private unreported: string[] = [];
  private unreportedDialogs: DialogNotice[] = [];
  private omittedDialogs = 0;
  /** 에이전트에게 답을 전한 사람 차례의 수 */
  private deliveredTurns = 0;
  private waiters = new Set<() => void>();

  /** 새 주행을 연다. 이미 있는 기록은 restore로만 연다 */
  constructor(o: RunOptions, key?: typeof RESTORING) {
    this.o = { ...o };
    this.ownPorts = validPorts(o.ownPorts);
    this.config = parsedConfig(o.config);
    this.redactor = new Redactor(o.secrets);
    this.shooter = new Shooter(o.engine, this.redactor, runDir(o.runId));
    this.events = o.log.readAll();
    const first = this.events[0];
    if ((first === undefined) === (key === RESTORING)) {
      throw bad(first ? '이미 기록이 있는 주행입니다. 되살리는 길로만 열 수 있습니다' : '되살릴 기록이 없습니다');
    }
    if (!first) {
      assertSafeConfig(this.config, this.redactor);
      this.record({ type: 'run_started', runId: o.runId, config: this.config });
    } else if (first.type !== 'run_started' || first.runId !== o.runId || !isDeepStrictEqual(first.config, this.config)) {
      // 화면에는 기록의 설정이 보이므로, 실제로 쓰는 설정이 다르면 열지 않는다
      throw bad('주행의 번호나 설정이 기록과 다릅니다');
    }
    assertRevisions(this.events);
    this.state = reduce(this.events);
    this.deliveredTurns = this.state.humanTurns.length;
    this.halted = this.state.phase === 'stopped';
    this.blockedCount = this.state.blockedNavigations.length;
    if (!first) o.onChange();
  }

  /** 기록에서 되살린다. 브라우저를 잃었으므로, 한 번이라도 시작한 주행은 어느 단계였든 멈춘 것으로 닫는다 */
  static restore(o: RunOptions): RunController {
    const run = new RunController(o, RESTORING);
    if (run.state.approvedRevision > 0 && run.phase !== 'agent_done') run.stop('restarted');
    return run;
  }

  launch(o: { profileDir: string; headless?: boolean }): Promise<void> {
    return this.o.engine.launch({
      ...o,
      hosts: this.config.hosts,
      denyPorts: this.ownPorts,
      onBlocked: (url) => this.navigationBlocked(url),
      onDialog: (dialog) => this.dialogHandled(dialog),
      onClosed: () => this.browserClosed(),
    });
  }

  /** 화면과 에이전트에게 보일 상태. 기록한 뒤에 등록한 비밀값도 가린다 */
  view(): RunView {
    // 기록을 쓰지 못한 멈춤도 멈춘 것으로 보인다
    const state = this.halted ? { ...this.state, phase: 'stopped' as const } : this.state;
    return this.redactor.deep(state, STRUCTURAL, { lenient: true });
  }

  private agentView(): RunView {
    return this.redactor.deep(this.halted ? { ...this.state, phase: 'stopped' as const } : this.state, STRUCTURAL);
  }

  // ── 에이전트 쪽 ──────────────────────────────

  submitPlan(json: unknown): { revision: number } {
    if (this.halted) throw this.stoppedError();
    if (this.busy || this.phase === 'human_turn') throw new AgentError('busy', '하던 일이 끝난 뒤에 제출해 주세요');
    if (this.phase === 'agent_done' || this.phase === 'finalized') throw bad('이미 끝난 주행입니다');
    const submissions = this.events.filter((e) => e.type === 'plan_submitted' || e.type === 'plan_rejected').length;
    this.deliveredTurns = this.state.humanTurns.length; // 다른 일을 시작했으면 앞의 답은 받은 것이다
    if (submissions >= MAX_SUBMISSIONS) throw bad(`계획서는 한 주행에 ${MAX_SUBMISSIONS}번까지 제출할 수 있습니다`);
    let plan: Plan;
    try {
      plan = validPlan(json, this.redactor);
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
    if (this.halted) throw this.stoppedError();
    if (!decided) return { status: 'timeout' };
    // 에이전트에게 가는 글이므로, 화면과 달리 비밀값을 읽지 못하면 주지 않는다
    if (this.phase === 'awaiting_plan') return { status: 'returned', memo: this.safeText(this.state.returnMemo ?? '') };
    return { status: 'approved' };
  }

  snapshot(o: CallOptions = {}): Promise<Snapshot & Notices> {
    return this.exclusive(o, async (signal) => {
      this.shooter.forgetRefs();
      const raw = await this.reading('snapshot', this.o.engine.snapshot(), { ms: READ_MS, signal });
      const seen = this.redactor.deep(raw, new Set(['ref', 'role', 'url', 'truncated']), { clean: cleanUrlsIn });
      const tabs = raw.tabs.map((tab, i) => ({ ...seen.tabs[i]!, url: this.safeUrl(tab.url) }));
      return { ...trimSnapshot({ ...seen, url: this.safeUrl(raw.url), tabs }), ...this.takeNotices() };
    });
  }

  /** signal이 오면 아직 나가지 않은 입력을 취소한다 */
  act(input: ActionRequest, o: CallOptions = {}): Promise<ActResult> {
    return this.exclusive(o, async (signal) => {
      if (typeof input !== 'object' || input === null) throw bad('액션의 모양이 틀렸습니다');
      const request = validAction(input, this.planCase(input.caseId).steps.length, this.config.uploadDir);
      const secret = this.secretFor(request);
      const actionId = `a${this.events.filter((e) => e.type === 'action_requested').length + 1}`;
      this.emit({
        type: 'action_requested',
        actionId,
        request: request.url === undefined ? request : { ...request, url: this.safeUrl(request.url) },
      });
      /** 입력해도 된다고 답한 뒤인지. 그 뒤의 일은 막힘이 아니라 실패나 끊김이다 */
      let inputSent = false;
      const block = (reason: BlockReason, message: string, detail?: string, urls?: string[]): AgentError => {
        this.emit({ type: 'action_blocked', actionId, reason, ...(inputSent ? { inputSent } : {}), ...(detail === undefined ? {} : { detail }) });
        return new AgentError(reason, message, urls);
      };
      if (request.kind === 'goto' && !hostAllowed(request.url!, this.config.hosts, this.ownPorts)) {
        throw block('host', '대상 주소 목록 밖입니다', undefined, [this.safeUrl(request.url!)]);
      }

      let denied: BlockReason | undefined;
      /** 결과를 정한 뒤에는 남은 입력이 나가지 못하게 관문을 닫고 엔진을 멈춘다 */
      const action = new AbortController();
      const cancel = (): void => action.abort();
      signal.addEventListener('abort', cancel, { once: true });
      const gate = (): void => {
        if (!signal.aborted && action.signal.aborted) throw new StoppedError('이미 끝난 액션');
        if (this.halted) denied = 'stopped';
        else if (signal.aborted) denied = 'cancelled';
        else if (this.phase !== 'running' && this.phase !== 'paused') denied = 'not_approved';
        if (denied) throw new StoppedError(denied);
      };
      const beforeInput = (frameUrl: string): void => {
        gate();
        if (this.phase === 'paused') throw new PausedError();
        if (secret && !secret.sites.every((hosts) => secretAllowed(frameUrl, hosts, this.ownPorts))) {
          denied = 'secret_site';
          throw new StoppedError(denied);
        }
        inputSent = true;
      };

      let pausedMs = 0;
      let pausedAt: number | undefined;
      const resumed = async (): Promise<void> => {
        pausedAt = Date.now();
        await this.whilePaused(signal);
        pausedMs += Date.now() - pausedAt;
        pausedAt = undefined;
        gate();
      };

      let failure: { error: string; detail?: string } | undefined;
      let result: PerformResult = {};
      let blockedBefore = this.blockedCount;
      try {
        await this.whilePaused(signal);
        gate();
        const { dwellMs, engine } = this.o;
        await bounded(engine.point(request.ref ?? null, this.safeText(request.say), dwellMs, signal), { ms: dwellMs + POINT_MS, signal, graceMs: GRACE_MS });
        await this.whilePaused(signal); // 보여 주는 틈에 일시중지했으면 입력하지 않고 기다린다
        gate();
        if (secret) this.shooter.mask(request.ref!);
        const target = request.kind === 'upload' ? { ...request, file: uploadPath(request.file!, this.config.uploadDir) } : request;
        const options: PerformOptions = { beforeInput, resumed, signal: action.signal, ...(secret ? { secret: secret.value } : {}) };
        // 기다리는 사이에 파일이 바뀌었을 수 있어, 다시 보고 그 자리에서 읽은 내용을 넘긴다
        if (request.kind === 'upload') options.file = uploadFile(request.file!, this.config.uploadDir);
        blockedBefore = this.blockedCount;
        const ms = this.o.performMs ?? PERFORM_MS;
        const extend = (): number => (pausedAt === undefined ? performAt + ms + pausedMs - Date.now() : 1000);
        const performAt = Date.now();
        const performing = engine.perform(target, options);
        try {
          result = await bounded(performing, { ms, signal, graceMs: GRACE_MS, extend });
        } finally {
          action.abort();
          signal.removeEventListener('abort', cancel);
          // 시간이 다 됐으면 엔진이 그만두는 것까지 보고 다음 명령을 받는다. 멈춤과 취소는 위에서 이미 기다렸다
          if (!signal.aborted) await bounded(performing, { ms: GRACE_MS }).catch(() => {});
        }
      } catch (e) {
        const told = this.engineFailure(e);
        const { detail } = told;
        if (inputSent) {
          // 관문이 막았거나 엔진이 그만둔 것만 끊김이다. 그 밖의 오류는 멈춤과 겹쳐도 진짜 실패로 남긴다
          if (denied || (signal.aborted && e instanceof StoppedError)) {
            const reason = denied ?? this.abortReason();
            this.emit({ type: 'action_interrupted', actionId, reason, ...(detail === undefined ? {} : { detail }) });
            throw new AgentError(reason, `${this.deniedMessage(reason)}. ${PARTIAL_MESSAGE}`);
          }
        } else if (!denied && signal.aborted) {
          denied = this.abortReason();
        }
        if (denied) throw block(denied, this.deniedMessage(denied), detail);
        if (!inputSent && e instanceof StaleRefError) throw block('stale', told.error);
        if (!inputSent && e instanceof EngineError && isMistake(e.kind)) throw block(e.kind, told.error, detail);
        failure = told;
      }

      // 오류로 실패한 액션은 실패로 남긴다. 이동이 막힌 것은 응답에 함께 싣는다
      if (!failure && this.blockedCount > blockedBefore) {
        const urls = this.takeBlocked();
        throw block('host', '대상 주소 목록 밖으로의 이동을 막았습니다', undefined, urls);
      }
      const shot = await this.shooter.capture(actionId, signal);
      const url = this.safeUrl(this.o.engine.currentUrl());
      const { valueMatched } = result;
      const matched = valueMatched === false ? { valueMatched } : {};
      this.emit({ type: 'action_done', actionId, ok: !failure, url, ...failure, ...matched, ...shot });
      return { ok: !failure, ...(failure ? { error: failure.error } : {}), ...matched, url, ...this.takeNotices() };
    });
  }

  /** 사람이 판단할 항목은 판정 없이 부르면 지금 화면을 판단할 장면으로 남긴다 */
  check(caseId: string, index: number, agent?: { verdict: Verdict; reason: string }, o: CallOptions = {}): Promise<CheckOutcome> {
    return this.exclusive(o, async (signal) => {
      const expectation = this.expectation(caseId, index);
      if (expectation.verify === 'human' && agent) throw bad('사람이 판단할 항목입니다. 판정 없이 부르면 지금 화면을 장면으로 남깁니다');
      if (expectation.verify === 'agent') {
        if (!isVerdict(agent?.verdict)) throw bad('판정(pass, fail)이 있어야 합니다');
        if (blank(agent!.reason)) throw bad('판정의 이유가 있어야 합니다');
        freeText(agent!.reason, '판정의 이유');
      }
      await this.resumed(signal);

      if (expectation.verify === 'human') {
        const assertUndecided = (): void => {
          if (this.expectation(caseId, index).verdict) throw bad('이미 사람이 판정한 항목입니다');
        };
        assertUndecided();
        const shot = await this.shooter.capture(this.nextShotName(), signal);
        this.assertGoing(signal);
        assertUndecided();
        this.emit({ type: 'scene_captured', caseId, index, ...shot });
        return { scene: true };
      }
      if (expectation.verify === 'agent') {
        const shot = await this.shooter.capture(this.nextShotName(), signal);
        const { verdict, reason } = agent!;
        this.emit({ type: 'check_done', caseId, index, verdict, judge: 'agent', reason, ...shot });
        return { verdict, judge: 'agent' };
      }
      const seen = await this.reading('check', this.o.engine.check(expectation.how!, signal), { ms: CHECK_MS, signal, graceMs: GRACE_MS });
      const verdict = seen.ok ? 'pass' : 'fail';
      const actual = cut(this.safeText(seen.actual), MAX_ACTUAL);
      const shot = await this.shooter.capture(this.nextShotName(), signal);
      this.emit({ type: 'check_done', caseId, index, verdict, judge: 'program', actual, ...shot });
      return { verdict, judge: 'program', actual };
    });
  }

  endCase(caseId: string, o: CallOptions = {}): Promise<void> {
    return this.exclusive(o, async (signal) => {
      const { expectations } = this.planCase(caseId);
      await this.resumed(signal);
      const needsScene = (index: number): boolean => {
        const x = this.expectation(caseId, index);
        return x.verify === 'human' && !x.verdict && (!x.at || x.screenshotSkipped === 'failed');
      };
      if (expectations.some((_, i) => needsScene(i))) {
        const shot = await this.shooter.capture(this.nextShotName(), signal);
        this.assertGoing(signal);
        expectations.forEach((_, index) => {
          if (needsScene(index)) this.emit({ type: 'scene_captured', caseId, index, ...shot });
        });
      }
      this.emit({ type: 'case_ended', caseId });
    });
  }

  /**
   * 사람에게 일을 청한다. 끊겼다 다시 불러도, 아직 전하지 못한 같은 청이 있으면 새로 청하지 않는다.
   * 일시중지면 timeoutMs만큼만 재개를 기다리고, 청하지 못했으면 false를 돌려준다.
   */
  async requestHuman(ask: string, o: CallOptions & { timeoutMs?: number } = {}): Promise<boolean> {
    if (blank(ask)) throw bad('해 줄 일을 적어 주세요');
    freeText(ask, '해 줄 일');
    const turns = this.state.humanTurns;
    if (!this.halted && turns.length > this.deliveredTurns && turns.at(-1)!.ask === this.safeText(ask)) return true;
    const ms = o.timeoutMs === undefined ? undefined : waitMs(o.timeoutMs);
    return this.exclusive(o, async (signal) => {
      if (!(await this.whilePaused(signal, ms))) return false;
      await this.resumed(signal);
      this.emit({ type: 'human_requested', ask });
      this.deliveredTurns = this.state.humanTurns.length - 1;
      return true;
    });
  }

  /** 마지막으로 청한 일의 답을 기다린다. 여러 번 불러도 같은 답을 돌려준다. 답이 에이전트에게 닿으면 humanDelivered를 부른다 */
  async waitHuman(timeoutMs: number, o: CallOptions = {}): Promise<HumanAnswer> {
    const ms = waitMs(timeoutMs);
    const turn = this.state.humanTurns.length - 1;
    if (turn < 0) throw bad('청한 일이 없습니다');
    await this.waitUntil(() => this.halted || this.state.humanTurns[turn]!.outcome !== undefined, ms, o.signal);
    if (this.halted) throw this.stoppedError();
    const { outcome } = this.state.humanTurns[turn]!;
    if (!outcome) return { status: 'waiting' };
    return { status: 'answered', outcome };
  }

  /** 마지막 답이 에이전트에게 닿았다. 이 뒤로 같은 일을 청하면 새로 청하는 것이다 */
  humanDelivered(): void {
    if (this.phase !== 'human_turn') this.deliveredTurns = this.state.humanTurns.length;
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
    if (this.halted) throw this.stoppedError();
    return { finalized: this.phase === 'finalized' };
  }

  /** 에이전트에게 돌려줄 요약. 화면과 달리 비밀값을 읽지 못하면 주지 않는다 */
  status(): RunStatus {
    const { runId, config, phase, stopReason, humanAsk, returnMemo, progress, cases, blockedNavigations } = this.agentView();
    return {
      state: ended(phase) ? 'ended' : 'active',
      runId, name: config.name, profile: config.profile, phase, progress,
      ...(stopReason ? { stopReason } : {}),
      ...(humanAsk === undefined ? {} : { humanAsk }),
      ...(returnMemo === undefined ? {} : { returnMemo }),
      cases: cases.map(({ id, title, result }) => ({ id, title, result })),
      blockedNavigations: blockedNavigations.map((b) => b.url),
    };
  }

  /** 보고서와 그림의 자리. 멈췄거나 마무리한 뒤에도 된다 */
  report(): ReportInfo {
    return reportInfo(this.agentView(), runDir(this.o.runId));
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

  /** reason은 사람이 누른 것이 아닐 때의 까닭 */
  stop(reason?: StopReason): void {
    if (this.phase === 'stopped' || this.phase === 'finalized') return;
    this.halted = true; // 기록을 쓰지 못해도 다음 입력은 막는다
    this.haltReason ??= reason;
    this.inFlight?.abort();
    try {
      this.emit({ type: 'stopped', ...(this.haltReason ? { reason: this.haltReason } : {}) });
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
    // 이것들에는 정해진 낱말과 이미 가린 원문만 있어, 보관함을 읽지 못해도 남길 수 있다. reason은 다른 사건에서는 에이전트의 글이라 따로 다룬다
    const fixed = body.type === 'action_blocked' || body.type === 'action_interrupted' || body.type === 'stopped';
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

  /** 밖으로 내보낼 오류. 문구에 섞인 비밀값을 가린다 */
  private safeError(e: unknown): Error {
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
  private engineFailure(e: unknown): { error: string; detail?: string } {
    if (e instanceof AgentError) return { error: e.message };
    if (e instanceof StoppedError) return { error: CANCELLED_MESSAGE };
    if (e instanceof StaleRefError) return { error: '화면이 바뀌었습니다. 화면을 다시 읽어 주세요' };
    const known = e instanceof EngineError ? e : new EngineError('unknown', e instanceof Error ? e.message : String(e));
    if (known.detail === undefined) return { error: known.message };
    try {
      return { error: known.message, detail: cut(this.safeText(known.detail), MAX_ACTUAL) };
    } catch {
      return { error: known.message }; // 가릴 수 없는 원문은 버린다
    }
  }

  /** 입력이 아닌 엔진 호출. 실패하면 원문은 기록에만 남기고 정해진 문구로 답한다 */
  private async reading<T>(during: 'snapshot' | 'check', work: Promise<T>, o: { ms: number; signal: AbortSignal; graceMs?: number }): Promise<T> {
    try {
      return await bounded(work, o);
    } catch (e) {
      this.assertGoing(o.signal);
      const failure = this.engineFailure(e);
      this.emit({ type: 'engine_failed', during, ...failure });
      throw new AgentError(e instanceof StaleRefError ? 'stale' : 'engine', failure.error);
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

  /** 일시중지가 풀리거나, 멈추거나, 끊길 때까지 기다린다. 깨어나기 전에 다시 일시중지됐으면 계속 기다린다. 시간이 다 되면 false */
  private async whilePaused(signal?: AbortSignal, timeoutMs?: number): Promise<boolean> {
    const until = timeoutMs === undefined ? undefined : Date.now() + timeoutMs;
    const waiting = (): boolean => !this.halted && !signal?.aborted && this.phase === 'paused';
    while (waiting()) {
      const left = until === undefined ? undefined : until - Date.now();
      if (left !== undefined && left <= 0) return false;
      await this.waitUntil(() => !waiting(), left, signal);
    }
    return true;
  }

  /** 일시중지면 재개를 기다리고, 그 사이에 멈추거나 끊겼으면 거절한다 */
  private async resumed(signal?: AbortSignal): Promise<void> {
    await this.whilePaused(signal);
    this.assertDrivable();
    if (signal?.aborted) throw new AgentError('cancelled', CANCELLED_MESSAGE);
  }

  private assertGoing(signal: AbortSignal): void {
    if (this.halted) throw this.stoppedError();
    if (signal.aborted) throw new AgentError('cancelled', CANCELLED_MESSAGE);
  }

  private abortReason(): 'stopped' | 'cancelled' {
    return this.halted ? 'stopped' : 'cancelled';
  }

  private stoppedError(): AgentError {
    return new AgentError('stopped', this.deniedMessage('stopped'));
  }

  private deniedMessage(reason: BlockReason): string {
    if (reason === 'stopped') return STOP_MESSAGES[this.haltReason ?? this.state.stopReason ?? 'person'];
    if (isMistake(reason)) return new EngineError(reason).message;
    if (reason === 'secret_site') return '이 비밀값을 넣어도 되는 사이트로 등록되지 않은 곳입니다';
    return reason === 'cancelled' ? CANCELLED_MESSAGE : '승인된 계획이 없습니다';
  }

  private assertDrivable(): void {
    if (this.halted) throw this.stoppedError();
    if (this.phase === 'human_turn') throw new AgentError('busy', '사람 차례입니다');
    if (this.phase === 'awaiting_plan' || this.phase === 'awaiting_approval') {
      throw new AgentError('not_approved', '사람이 계획서를 승인해야 합니다');
    }
    if (this.phase === 'agent_done' || this.phase === 'finalized') throw bad('이미 끝난 주행입니다');
  }

  /** 브라우저를 쓰는 일은 한 번에 하나만 한다. 멈추거나 에이전트가 끊기면 signal이 온다. 여기서 나가는 모든 오류는 가려진다 */
  private async exclusive<T>(o: CallOptions, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    this.assertDrivable();
    if (this.busy) throw new AgentError('busy', '앞의 명령이 아직 끝나지 않았습니다');
    this.busy = true;
    this.deliveredTurns = this.state.humanTurns.length; // 다른 일을 시작했으면 앞의 답은 받은 것이다
    const abort = new AbortController();
    const cancel = (): void => abort.abort();
    this.inFlight = abort;
    o.signal?.addEventListener('abort', cancel, { once: true });
    if (o.signal?.aborted) cancel();
    try {
      return await work(abort.signal);
    } catch (e) {
      throw this.safeError(e);
    } finally {
      o.signal?.removeEventListener('abort', cancel);
      this.inFlight = undefined;
      this.busy = false;
    }
  }

  private expectPhase(phase: Phase): void {
    if (this.phase !== phase || this.halted) throw bad('지금은 할 수 없습니다');
  }

  // ── 요청 검사 ────────────────────────────────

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

  /**
   * 이 액션이 칸에 넣을 비밀값과, 넣어도 되는 사이트. 글로 직접 적었어도 등록된 값이 들어 있으면 비밀값으로 다룬다.
   * 여러 값이 들어 있으면 모두가 허락하는 사이트여야 한다.
   */
  private secretFor(r: ActionRequest): { value: string; sites: string[][] } | undefined {
    if (r.secretName !== undefined) {
      const found = this.redactor.secret(r.secretName);
      if (!found) throw bad('등록되지 않은 비밀값의 이름입니다');
      return { value: found.value, sites: [found.hosts] };
    }
    const names = r.text === undefined ? [] : this.redactor.spans(r.text).flatMap((s) => s.names);
    return names.length === 0 ? undefined : { value: r.text!, sites: names.map((n) => this.redactor.secret(n)?.hosts ?? []) };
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

  /** 엔진의 콜백에서 불리므로 던지지 않는다 */
  private dialogHandled(dialog: DialogNotice): void {
    if (this.phase === 'finalized') return;
    try {
      if (this.state.dialogs.length >= MAX_DIALOGS) {
        this.omittedDialogs++;
        if (!this.state.dialogsOmitted) this.emit({ type: 'dialogs_omitted' });
        return;
      }
      const safe = { ...dialog, message: cut(this.safeText(dialog.message), MAX_DIALOG_MESSAGE) };
      this.unreportedDialogs.push(safe);
      this.emit({ type: 'dialog_handled', dialog: safe });
    } catch {
      // 대화 상자에는 이미 답했다. 기록하지 못한 것 때문에 엔진을 멈추지 않는다
    }
  }

  /** 사람이 창을 닫았거나 브라우저가 죽음. 다 돈 뒤라면 브라우저가 없어도 마무리할 수 있다 */
  private browserClosed(): void {
    if (this.phase === 'agent_done' || this.phase === 'finalized') return;
    try {
      this.stop('browser_closed');
    } catch {
      // 기록하지 못해도 halted로 이미 막혔다
    }
  }

  private takeBlocked(): string[] {
    return this.unreported.splice(0);
  }

  private takeNotices(): Notices {
    const blockedNavigations = this.takeBlocked();
    const dialogs = this.unreportedDialogs.splice(0);
    const dialogsOmitted = this.omittedDialogs;
    this.omittedDialogs = 0;
    return {
      ...(blockedNavigations.length ? { blockedNavigations } : {}),
      ...(dialogs.length ? { dialogs } : {}),
      ...(dialogsOmitted ? { dialogsOmitted } : {}),
    };
  }

  private nextShotName(): string {
    return `s${this.events.length + 1}`;
  }
}
