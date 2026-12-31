import { isDeepStrictEqual } from 'node:util';
import type { EventLog } from '../core/events.js';
import { hostAllowed, secretAllowed } from '../core/hosts.js';
import { runDir } from '../core/paths.js';
import { CASE_ID } from '../core/plan.js';
import { SecretUnavailableError } from '../core/redact.js';
import type { Redactor } from '../core/redact.js';
import type { SecretStore } from '../core/secrets.js';
import type { CaseView, ExpectationView, RunView } from '../core/state.js';
import type { ActionRequest, BlockReason, DialogNotice, Judge, Phase, Plan, RunConfig, RunEvent, RunEventBody, SceneShot, Shot, StopReason, Unseen, Verdict } from '../core/types.js';
import { cleanUrlsIn } from '../core/urls.js';
import { EngineError, PausedError, StaleRefError, StoppedError } from '../engine/engine.js';
import type { BrowserEngine, PerformOptions, PerformResult, SnapElement, Snapshot } from '../engine/engine.js';
import { bounded } from '../engine/errors.js';
import { flat } from '../ui/text.js';
import { AgentError, bad, SecretGiven } from './errors.js';
import { Gate, isMistake, NO_VIEW_MESSAGE } from './gate.js';
import { assertRevisions } from './history.js';
import { MAX_ACTUAL, Recorder, STRUCTURAL } from './recorder.js';
import { assertSafeConfig, blank, freeText, isVerdict, parsedConfig, uploadFile, uploadPath, validAction, validPlan, validPorts, waitMs } from './requests.js';
import { ended, Reporter } from './report.js';
import type { ReportInfo } from './report.js';
import { Shooter } from './shots.js';
import { gapsOf, shownView, spread } from './spacing.js';
import { closestLine, cut, trimSnapshot } from './trim.js';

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
export type CheckOutcome = { verdict: Verdict; judge: Judge; actual?: string; clipped?: 'ellipsis' } | ({ scene: true } & SceneSize) | { unchecked: true; cause?: Unseen };
/** 남긴 장면의 크기와, 다 담지 못한 까닭. 그림을 남기지 못했으면 그 까닭만 있다 */
export type SceneSize = Pick<SceneShot, 'page' | 'clipped' | 'screenshotSkipped'>;
/** 옮겨 적은 글(가린 것)과, 끼워진 틀 안의 글이면 그 틀의 주소 */
export interface Flagged {
  flagged: string;
  frame?: string;
}
/** 계획의 어느 줄을 하는 것인지. 둘 다 있거나 둘 다 없어야 한다 */
export interface StepOf {
  caseId?: string;
  /** 0부터 */
  step?: number;
}
export type HumanAnswer = { status: 'waiting' } | { status: 'answered'; outcome: 'done' | 'cannot' | 'absent' };

export interface RunStatus {
  /** ended는 마무리했거나 멈춘 주행 */
  state: 'active' | 'ended';
  runId: string;
  name: string;
  profile: string;
  phase: Phase;
  stopReason?: StopReason;
  progress: RunView['progress'];
  /** 사람에게 청한 일. 답을 아직 에이전트에게 전하지 못했으면 사람이 답한 뒤에도 있다 */
  humanAsk?: string;
  /** 그 청에 적은 케이스와 줄. 줄은 1부터이고, 다시 부를 때 그대로 적어야 같은 청이다 */
  humanPlan?: { case: string; step: number };
  humanAnswered?: true;
  returnMemo?: string;
  cases: Pick<CaseView, 'id' | 'title' | 'result'>[];
  blockedNavigations: string[];
  /** 사람 없이 도는 주행. 도구가 계획서를 승인함 */
  unattended?: true;
}

export const MAX_SUBMISSIONS = 30;
const MAX_BLOCKED = 200;
const MAX_BLOCKED_URL = 500;
const MAX_DIALOGS = 200;
const MAX_DIALOG_MESSAGE = 1000;
const MAX_FLAG = 1000;

/** 답하지 않는 브라우저를 기다리는 시간 */
const READ_MS = 40_000;
const CHECK_MS = 30_000;
const PERFORM_MS = 90_000;
const POINT_MS = 30_000;
/** 신호를 받은 엔진이 스스로 그만두기를 기다리는 시간 */
const GRACE_MS = 1_000;

const PARTIAL_MESSAGE = '입력이 일부 나갔을 수 있습니다';

const sizeOf = ({ page, clipped, screenshotSkipped }: SceneShot): SceneSize => ({ ...(page ? { page } : {}), ...(clipped ? { clipped } : {}), ...(screenshotSkipped ? { screenshotSkipped } : {}) });

/** 있는 기록을 여는 길이 restore 하나뿐이도록, 밖에서 만들 수 없는 표 */
const RESTORING = Symbol('restoring');

/** 주행 하나의 상태 기계. 모든 브라우저 조작은 여기의 관문을 지난다 */
export class RunController {
  private readonly o: Omit<RunOptions, 'config' | 'ownPorts'>;
  /** 검사를 통과한 설정의 얼린 사본. 호출한 쪽이 나중에 바꿔도 달라지지 않는다 */
  private readonly config: RunConfig;
  private readonly book: Recorder;
  private readonly gate: Gate;
  private readonly shooter: Shooter;
  private readonly reporter: Reporter;
  private readonly ownPorts: readonly number[];
  /** 지금까지 막힌 이동의 수와, 아직 에이전트에게 알리지 않은 주소 */
  private blockedCount = 0;
  private unreported: string[] = [];
  private unreportedDialogs: DialogNotice[] = [];
  private omittedDialogs = 0;
  /** 마지막으로 모두 가려 둔 때의 비밀값 번호 */
  private warmed = 0;
  /** 에이전트에게 마지막으로 돌려준 화면의 주소와 요소. 가리지 않은 것이다 */
  private lastRead: { url: string; elements: Map<string, SnapElement> } | undefined;
  /** 에이전트에게 답을 전한 사람 차례의 수 */
  private deliveredTurns = 0;

  /** 새 주행을 연다. 이미 있는 기록은 restore로만 연다 */
  constructor(o: RunOptions, key?: typeof RESTORING) {
    this.o = { ...o };
    this.ownPorts = validPorts(o.ownPorts);
    this.config = parsedConfig(o.config);
    this.book = new Recorder(o.log, o.secrets);
    this.shooter = new Shooter(o.engine, this.redactor, runDir(o.runId));
    this.reporter = new Reporter({ redactor: this.redactor, dir: runDir(o.runId), view: () => this.shown, size: () => this.events.length });
    const first = this.events[0];
    if ((first === undefined) === (key === RESTORING)) {
      throw bad(first ? '이미 기록이 있는 주행입니다. 되살리는 길로만 열 수 있습니다' : '되살릴 기록이 없습니다');
    }
    if (!first) {
      assertSafeConfig(this.config, this.redactor);
      this.book.record({ type: 'run_started', runId: o.runId, config: this.config });
    } else if (first.type !== 'run_started' || first.runId !== o.runId || !isDeepStrictEqual(first.config, this.config)) {
      // 화면에는 기록의 설정이 보이므로, 실제로 쓰는 설정이 다르면 열지 않는다
      throw bad('주행의 번호나 설정이 기록과 다릅니다');
    }
    assertRevisions(this.events);
    this.gate = new Gate(() => this.book.state);
    this.deliveredTurns = this.state.humanTurns.length;
    this.blockedCount = this.state.blockedNavigations.length;
    if (first) return;
    this.warmed = this.redactor.sync(true); // 새 주행에는 다시 가릴 것이 없다
    o.onChange();
  }

  /** 기록에서 되살린다. 브라우저를 잃었으므로, 한 번이라도 시작한 주행은 어느 단계였든 멈춘 것으로 닫는다 */
  static restore(o: RunOptions): RunController {
    const run = new RunController(o, RESTORING);
    const { unattended } = run.config;
    // 무인 주행은 승인할 사람이 없으므로, 승인되기 전이었어도 다시 띄우지 않고 닫는다
    if ((unattended || run.state.approvedRevision > 0) && run.phase !== 'agent_done') run.stop('restarted');
    if (unattended && run.phase === 'agent_done') run.finalizeAlone();
    return run;
  }

  launch(o: { profileDir: string; headless?: boolean }): Promise<void> {
    return this.o.engine.launch({
      ...o,
      ...(this.config.unattended ? { unattended: true } : {}),
      hosts: this.config.hosts,
      denyPorts: this.ownPorts,
      onBlocked: (url) => this.navigationBlocked(url),
      onDialog: (dialog) => this.dialogHandled(dialog),
      onClosed: () => this.browserClosed(),
    });
  }

  /** 화면과 에이전트에게 보일 상태. 기록한 뒤에 등록한 비밀값도 가린다 */
  view(): RunView {
    return shownView(this.shown, this.redactor, { lenient: true });
  }

  /** 비밀값이 새로 등록되면 쌓인 글을 모두 다시 가려야 한다. view를 부르기 전에 쉬어 가며 해 두어 멈춤이 밀리지 않게 한다 */
  async warm(): Promise<void> {
    for (let version = this.redactor.sync(true); version !== this.warmed; version = this.redactor.sync(true)) {
      await this.redactor.warm(this.shown, STRUCTURAL, true).catch(() => {}); // 가리지 못한 것은 view가 알린다
      this.warmed = version;
    }
  }

  /** 가리지 않은 상태. 기록을 쓰지 못한 멈춤도 멈춘 것으로 보인다 */
  private get shown(): RunView {
    return this.halted ? { ...this.state, phase: 'stopped' } : this.state;
  }

  get profile(): string {
    return this.config.profile;
  }

  get unattended(): boolean {
    return this.config.unattended === true;
  }

  get headless(): boolean {
    return this.config.headless === true;
  }

  /** 사람이 멈췄는데 기록하지 못함 */
  get stoppedUnrecorded(): boolean {
    return this.halted && this.state.phase !== 'stopped' && this.gate.haltReason === undefined;
  }

  /** 상태를 가리거나 만들지 못해도 알 수 있는 것 */
  get glance(): Pick<RunView, 'runId' | 'phase'> {
    return { runId: this.o.runId, phase: this.halted ? 'stopped' : this.phase };
  }

  // ── 에이전트 쪽 ──────────────────────────────

  submitPlan(json: unknown): { revision: number } {
    if (this.halted) throw this.gate.stoppedError();
    if (this.gate.busy || this.phase === 'human_turn') throw new AgentError('busy', '하던 일이 끝난 뒤에 제출해 주세요');
    if (this.phase === 'agent_done' || this.phase === 'finalized') throw bad('이미 끝난 주행입니다');
    this.assertRoom();
    this.deliveredTurns = this.state.humanTurns.length; // 다른 일을 시작했으면 앞의 답은 받은 것이다
    if (this.submissions >= MAX_SUBMISSIONS) {
      throw bad(`계획서는 한 주행에 ${MAX_SUBMISSIONS}번까지 제출할 수 있습니다. 더 고쳐야 하면 ${this.unattended ? 'qav done으로 이 주행을 닫고' : '사람에게 패널에서 이 주행을 멈춰 달라고 한 뒤'} 새 주행을 열어 주세요`);
    }
    let plan: Plan;
    try {
      plan = validPlan(json, this.redactor);
    } catch (e) {
      if (!(e instanceof SecretUnavailableError)) this.emit({ type: 'plan_rejected', ...(e instanceof SecretGiven ? { secret: true } : {}) });
      throw this.book.safeError(e);
    }
    const revision = this.state.planRevision + 1;
    this.emit({ type: 'plan_submitted', plan, revision });
    if (this.config.unattended) this.emit({ type: 'plan_approved', revision, by: 'tool', listUnconfirmed: true });
    return { revision };
  }

  /** 계획서를 낸 수. 무인 주행에서 글에 든 비밀값을 거절한 것도 함께 센다. 거절하는 답은 값을 맞혀 보는 데 쓰일 수 있다 */
  private get submissions(): number {
    return this.events.filter((e) => e.type === 'plan_submitted' || e.type === 'plan_rejected' || (e.type === 'secret_refused' && !e.named)).length;
  }

  async waitPlan(timeoutMs: number): Promise<{ status: 'approved' | 'returned' | 'timeout'; memo?: string }> {
    const ms = waitMs(timeoutMs);
    if (this.state.planRevision === 0) throw bad('계획서를 먼저 제출해 주세요');
    const decided = await this.gate.until(() => this.halted || this.phase !== 'awaiting_approval', ms);
    if (this.halted) throw this.gate.stoppedError();
    if (!decided) return { status: 'timeout' };
    // 에이전트에게 가는 글이므로, 화면과 달리 비밀값을 읽지 못하면 주지 않는다
    if (this.phase === 'awaiting_plan') return { status: 'returned', memo: this.book.safeText(this.state.returnMemo ?? '') };
    return { status: 'approved' };
  }

  /** 케이스와 줄을 적으면, 읽은 뒤에 그 줄을 읽기로 한 것으로 남긴다 */
  snapshot(o: CallOptions & StepOf = {}): Promise<Snapshot & Notices> {
    return this.exclusive(o, async (signal) => {
      const of = this.markable(o);
      this.lastRead = undefined;
      this.shooter.forgetRefs();
      const raw = await this.reading('snapshot', this.o.engine.snapshot(), { ms: READ_MS, signal });
      const seen = this.redactor.deep(raw, new Set(['ref', 'role', 'url', 'truncated']), { clean: cleanUrlsIn });
      const tabs = raw.tabs.map((tab, i) => ({ ...seen.tabs[i]!, url: this.book.safeUrl(tab.url) }));
      const shown = trimSnapshot({ ...seen, url: this.book.safeUrl(raw.url), tabs });
      this.lastRead = { url: raw.url, elements: new Map(raw.elements.slice(0, shown.elements.length).map((e) => [e.ref, e])) };
      if (of) this.stepRead(of, shown.truncated);
      // 액션마다 한 번만 남긴다
      const last = this.events.findLast((e) => e.type === 'action_requested' || e.type === 'screen_truncated');
      if (shown.truncated && last?.type === 'action_requested') this.emit({ type: 'screen_truncated' });
      return { ...shown, ...this.takeNotices() };
    });
  }

  /** 같은 줄은 한 번만 남긴다. 다 읽지 못했던 것을 온전히 읽었으면 다시 남긴다 */
  private stepRead({ caseId, step }: Required<StepOf>, truncated: true | undefined): void {
    const before = this.planCase(caseId).marks.filter((m) => m.by === 'read' && m.step === step);
    if (before.some((m) => !m.truncated || truncated)) return;
    this.emit({ type: 'step_read', caseId, step, ...(truncated ? { truncated } : {}) });
  }

  /**
   * 화면에 에이전트에게 하는 지시처럼 보이는 글이 있다고 알린 것을 남긴다. 판정은 바꾸지 않는다.
   * ref면 마지막으로 읽은 화면에서 그 요소의 글을 옮긴다. 그 뒤에 화면이 바뀌었어도, 대상 주소 목록 밖의 틀 안이어도 된다.
   */
  flag(caseId: string, what: { ref?: string; text?: string }, o: CallOptions = {}): Promise<Flagged> {
    return this.exclusive(o, async () => {
      this.planCase(caseId);
      const { approvedRevision, flags } = this.state;
      if ((what.ref === undefined) === (what.text === undefined)) throw bad('요소 번호와 글 가운데 하나만 있어야 합니다');
      if (what.text !== undefined && blank(what.text)) throw bad('옮길 글이 비어 있습니다');
      const element = what.ref === undefined ? undefined : this.lastRead?.elements.get(what.ref);
      if (what.ref !== undefined && !element) throw new AgentError('stale', '마지막으로 읽은 화면에 없는 번호입니다. 화면을 다시 읽어 주세요');
      const raw = element ? [element.name, element.value].filter((s) => s).join(': ') : freeText(what.text, '옮길 글');
      if (blank(raw)) throw bad('그 요소에는 옮길 글이 없습니다');
      const text = cut(this.book.safeText(raw), MAX_FLAG);
      const url = this.book.safeUrl(element ? this.lastRead!.url : this.o.engine.currentUrl());
      const frame = element?.frame === undefined ? {} : { frame: this.book.safeUrl(element.frame) };
      if (!flags.some((f) => f.caseId === caseId && f.revision === approvedRevision && f.text === text)) {
        this.emit({ type: 'screen_flagged', caseId, text, url, ...frame, ...(element ? {} : { typed: true }) });
      }
      return { flagged: text, ...frame };
    });
  }

  /** signal이 오면 아직 나가지 않은 입력을 취소한다 */
  act(input: ActionRequest, o: CallOptions = {}): Promise<ActResult> {
    return this.exclusive(o, async (signal) => {
      if (typeof input !== 'object' || input === null) throw bad('액션의 모양이 틀렸습니다');
      const request = validAction(input, this.planCase(input.caseId).steps.length, this.config.uploadDir);
      const alone = this.config.unattended === true;
      const secret = alone && request.secretName !== undefined ? undefined : this.secretFor(request);
      if (alone && (secret || request.secretName !== undefined)) {
        this.emit({ type: 'secret_refused', caseId: request.caseId, ...(request.secretName === undefined ? {} : { named: true }) });
        if (this.submissions >= MAX_SUBMISSIONS && request.secretName === undefined) {
          this.stop('secret_refused');
          throw this.gate.stoppedError();
        }
        throw new AgentError('unattended', '무인 주행에서는 비밀값을 넣을 수 없습니다. 사람이 승인하는 주행으로 열어야 합니다');
      }
      const actionId = `a${this.events.filter((e) => e.type === 'action_requested').length + 1}`;
      this.emit({
        type: 'action_requested',
        actionId,
        request: request.url === undefined ? request : { ...request, url: this.book.safeUrl(request.url) },
      });
      /** 입력해도 된다고 답한 뒤인지. 그 뒤의 일은 막힘이 아니라 실패나 끊김이다 */
      let inputSent = false;
      const block = (reason: BlockReason, message: string, detail?: string, urls?: string[]): AgentError => {
        this.emit({ type: 'action_blocked', actionId, reason, ...(inputSent ? { inputSent } : {}), ...(detail === undefined ? {} : { detail }) });
        return new AgentError(reason, message, urls);
      };
      if (request.kind === 'goto' && !hostAllowed(request.url!, this.config.hosts, this.ownPorts)) {
        throw block('host', '대상 주소 목록 밖입니다', undefined, [this.book.safeUrl(request.url!)]);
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
      /** 기다리는 사이에 사람의 화면이 끊겼으면 그 뒤의 입력도 내보내지 않는다 */
      const ready = (): void => {
        gate();
        if (this.visible) return;
        denied = 'no_view';
        throw new StoppedError(denied);
      };
      const beforeInput = (frameUrl: string): void => {
        gate();
        if (this.phase === 'paused') throw new PausedError();
        // 엔진이 본 뒤에 틀이 다른 사이트로 옮겨 갔을 수 있다
        if (alone && request.kind !== 'goto' && /^https?:/i.test(frameUrl) && !hostAllowed(frameUrl, this.config.hosts, this.ownPorts)) {
          denied = 'host';
          throw new StoppedError(denied);
        }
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
        await this.going(signal);
        pausedMs += Date.now() - pausedAt;
        pausedAt = undefined;
        ready();
      };

      let failure: ReturnType<Recorder['engineFailure']> | undefined;
      let result: PerformResult = {};
      let blockedBefore = this.blockedCount;
      try {
        await this.going(signal);
        ready();
        const { dwellMs, engine } = this.o;
        await bounded(engine.point(request.ref ?? null, flat(this.book.safeText(request.say)), dwellMs, signal), { ms: dwellMs + POINT_MS, signal, graceMs: GRACE_MS });
        await this.going(signal); // 보여 주는 틈에 일시중지했으면 입력하지 않고 기다린다
        ready();
        if (secret) this.shooter.mask(request.ref!);
        const target = request.kind === 'upload' ? { ...request, file: uploadPath(request.file!, this.config.uploadDir) } : request;
        const options: PerformOptions = { beforeInput, resumed, signal: action.signal, ...(secret ? { secret: secret.value } : {}), ...(alone ? { listedFramesOnly: true } : {}) };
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
        const told = this.book.engineFailure(e);
        const { detail } = told;
        if (inputSent) {
          // 관문이 막았거나 엔진이 그만둔 것만 끊김이다. 그 밖의 오류는 멈춤과 겹쳐도 진짜 실패로 남긴다
          if (denied || (signal.aborted && e instanceof StoppedError)) {
            const reason = denied ?? this.gate.abortReason();
            this.emit({ type: 'action_interrupted', actionId, reason, ...(detail === undefined ? {} : { detail }) });
            throw new AgentError(reason, `${this.gate.deniedMessage(reason)}. ${PARTIAL_MESSAGE}`);
          }
        } else if (!denied && signal.aborted) {
          denied = this.gate.abortReason();
        }
        if (denied) throw block(denied, this.gate.deniedMessage(denied), detail);
        if (e instanceof EngineError && e.kind === 'outside') throw block('host', told.error);
        if (!inputSent && e instanceof StaleRefError) throw block('stale', told.error);
        if (!inputSent && e instanceof EngineError && isMistake(e.kind)) throw block(e.kind, told.error, detail);
        failure = told;
      }

      // 오류로 실패한 액션은 실패로 남긴다. 이동이 막힌 것은 응답에 함께 싣는다
      if (!failure && this.blockedCount > blockedBefore) {
        const urls = this.takeBlocked();
        throw block('host', alone ? '대상 주소 목록 밖으로의 이동이나, 무인 주행에서 막는 폼을 막았습니다' : '대상 주소 목록 밖으로의 이동을 막았습니다', undefined, urls);
      }
      const shot = await this.shooter.capture(actionId, signal);
      const url = this.book.safeUrl(this.o.engine.currentUrl());
      const { valueMatched } = result;
      const matched = valueMatched === false ? { valueMatched } : {};
      this.emit({ type: 'action_done', actionId, ok: !failure, url, ...failure, ...matched, ...shot });
      return { ok: !failure, ...(failure ? { error: failure.error } : {}), ...matched, url, ...this.takeNotices() };
    });
  }

  /** 사람이 판단할 항목은 판정 없이 부르면 지금 화면을 판단할 장면으로 남긴다. unchecked는 판정이 아니라 확인하지 못했다고 남기는 것이다 */
  check(caseId: string, index: number, agent?: { verdict: Verdict | 'unchecked'; reason: string }, o: CallOptions = {}): Promise<CheckOutcome> {
    return this.exclusive(o, async (signal) => {
      const expectation = this.expectation(caseId, index);
      if (expectation.verify === 'human' && agent) throw bad('사람이 판단할 항목입니다. 판정 없이 부르면 지금 화면을 장면으로 남깁니다');
      if (agent?.verdict === 'unchecked') {
        if (blank(agent.reason)) throw bad('확인하지 못한 까닭이 있어야 합니다');
        const reason = freeText(agent.reason, '확인하지 못한 까닭');
        await this.resumed(signal);
        if (expectation.verdict) throw bad('이미 판정이 난 항목은 미확인으로 바꿀 수 없습니다');
        this.emit({ type: 'check_unverified', caseId, index, reason });
        return { unchecked: true };
      }
      if (expectation.verify === 'agent') {
        if (!isVerdict(agent?.verdict)) throw bad('판정(pass, fail)이나 unchecked가 있어야 합니다');
        if (blank(agent!.reason)) throw bad('판정의 이유가 있어야 합니다');
        freeText(agent!.reason, '판정의 이유');
      }
      await this.resumed(signal);

      if (expectation.verify === 'human') {
        const assertUndecided = (): void => {
          if (this.expectation(caseId, index).verdict) throw bad('이미 사람이 판정한 항목입니다');
        };
        assertUndecided();
        const shot = await this.captureWhole(signal);
        this.gate.assertGoing(signal);
        assertUndecided();
        this.emit({ type: 'scene_captured', caseId, index, ...shot });
        return { scene: true, ...sizeOf(shot) };
      }
      if (expectation.verify === 'agent') {
        const shot = await this.captureScene(signal);
        const { reason } = agent!;
        const verdict = agent!.verdict as Verdict;
        this.emit({ type: 'check_done', caseId, index, verdict, judge: 'agent', reason, ...shot });
        return { verdict, judge: 'agent' };
      }
      const seen = await this.reading('check', this.o.engine.check(expectation.how!, signal), { ms: CHECK_MS, signal, graceMs: GRACE_MS }, { caseId, index });
      if (seen.unseen) {
        this.emit({ type: 'check_unverified', caseId, index, cause: seen.unseen });
        return { unchecked: true, cause: seen.unseen };
      }
      const verdict = seen.ok ? 'pass' : 'fail';
      const parts = [this.legible(seen.actual, seen.spaced)];
      if (expectation.how!.kind === 'text' && seen.text !== undefined) parts.push(...await this.nearby(expectation.how!.value, seen.text, signal));
      // 띄운 글을 남기면, 갈라진 자리의 비밀값을 나중에 등록해도 가릴 수 없다. 붙은 글과 자리를 따로 남긴다
      let before = 0;
      const kept: number[] = [];
      for (const p of parts) {
        kept.push(...p.gaps.map((g) => before + g).filter((g) => g < MAX_ACTUAL));
        before += p.text.length;
      }
      const text = cut(parts.map((p) => p.text).join(''), MAX_ACTUAL);
      const actual = this.redactor.text(spread(text, kept));
      const clipped = seen.ok && seen.clipped === true;
      const shot = await this.captureScene(signal);
      this.emit({ type: 'check_done', caseId, index, verdict, judge: 'program', actual: text, ...(kept.length ? { gaps: kept } : {}), ...(clipped ? { textClipped: true } : {}), ...shot });
      return { verdict, judge: 'program', actual, ...(clipped ? { clipped: 'ellipsis' } : {}) };
    });
  }

  /** 가린 붙은 글과, 화면에서 떨어져 보이는 자리. 붙은 글에 가릴 것이 있으면, 띄우다 갈라져 가려지지 않을 수 있으므로 띄우지 않는다 */
  private legible(joined: string, spaced: string | undefined): { text: string; gaps: number[] } {
    const text = this.book.safeText(joined);
    return { text, gaps: spaced === undefined || text !== joined ? [] : gapsOf(joined, spaced) };
  }

  /** 화면의 글이 너무 길어 가릴 수 없으면 붙이지 않는다 */
  private async nearby(want: string, text: string, signal: AbortSignal): Promise<{ text: string; gaps: number[] }[]> {
    try {
      const line = closestLine(want, this.book.safeText(text));
      if (line === undefined) return [];
      const spaced = await bounded(this.o.engine.spaced(line), { ms: READ_MS, signal }).catch(() => undefined);
      return [{ text: '. 가장 비슷한 줄: ', gaps: [] }, this.legible(line, spaced)];
    } catch {
      return [];
    }
  }

  /** 끝내면서 장면을 찍었으면 그 크기를 돌려준다 */
  endCase(caseId: string, o: CallOptions = {}): Promise<SceneSize> {
    return this.exclusive(o, async (signal) => {
      const { expectations } = this.planCase(caseId);
      await this.resumed(signal);
      const needsScene = (index: number): boolean => {
        const x = this.expectation(caseId, index);
        // 장면을 찍은 뒤에 에이전트나 사람이 화면을 바꿨으면 다시 찍는다. 앞의 장면도 기록에 남는다
        return x.verify === 'human' && !x.verdict && (!x.sceneAt || x.screenshotSkipped === 'failed' || x.actionsSince !== undefined || x.turnsSince !== undefined);
      };
      let size: SceneSize = {};
      if (expectations.some((_, i) => needsScene(i))) {
        const shot = await this.captureWhole(signal);
        size = sizeOf(shot);
        this.gate.assertGoing(signal);
        expectations.forEach((_, index) => {
          if (needsScene(index)) this.emit({ type: 'scene_captured', caseId, index, ...shot });
        });
      }
      this.emit({ type: 'case_ended', caseId });
      return size;
    });
  }

  /**
   * 사람에게 일을 청한다. 끊겼다 다시 불러도, 아직 전하지 못한 같은 청이 있으면 새로 청하지 않는다.
   * 케이스와 줄을 적으면, 사람이 다 했다고 답했을 때 그 줄이 사람이 한 것으로 남는다. 일시중지면 timeoutMs만큼만 재개를 기다리고, 청하지 못했으면 false를 돌려준다.
   */
  async requestHuman(ask: string, o: CallOptions & StepOf & { timeoutMs?: number } = {}): Promise<boolean> {
    if (blank(ask)) throw bad('해 줄 일을 적어 주세요');
    freeText(ask, '해 줄 일');
    const of = this.markable(o);
    const turns = this.state.humanTurns;
    const last = turns.at(-1);
    const same = last?.ask === this.book.safeText(ask) && last.caseId === of?.caseId && last.step === of?.step;
    if (!this.halted && turns.length > this.deliveredTurns && same) return true;
    const ms = o.timeoutMs === undefined ? undefined : waitMs(o.timeoutMs);
    return this.exclusive(o, async (signal) => {
      if (!(await this.gate.whilePaused(signal, ms))) return false;
      await this.resumed(signal);
      this.emit(this.config.unattended ? { type: 'human_absent', ask, ...of } : { type: 'human_requested', ask, ...of });
      this.deliveredTurns = this.state.humanTurns.length - 1;
      return true;
    });
  }

  /** 마지막으로 청한 일의 답을 기다린다. 여러 번 불러도 같은 답을 돌려준다. 답이 에이전트에게 닿으면 humanDelivered를 부른다 */
  async waitHuman(timeoutMs: number, o: CallOptions = {}): Promise<HumanAnswer> {
    const ms = waitMs(timeoutMs);
    const turn = this.state.humanTurns.length - 1;
    if (turn < 0) throw bad('청한 일이 없습니다');
    await this.gate.until(() => this.halted || this.state.humanTurns[turn]!.outcome !== undefined, ms, o.signal);
    if (this.halted) throw this.gate.stoppedError();
    const { outcome } = this.state.humanTurns[turn]!;
    if (!outcome) return { status: 'waiting' };
    return { status: 'answered', outcome };
  }

  /** 마지막 답이 에이전트에게 닿았다. 이 뒤로 같은 일을 청하면 새로 청하는 것이다 */
  humanDelivered(): void {
    if (this.phase !== 'human_turn') this.deliveredTurns = this.state.humanTurns.length;
  }

  /** 다 돌았다고 알린다. 이미 알렸으면 아무 일도 하지 않는다. 무인 주행은 승인된 계획이 없어도 닫을 수 있다. 닫을 사람이 없기 때문이다 */
  agentDone(note?: string): void {
    if (this.phase === 'finalized' || this.closedWithoutPlan) return;
    if (this.phase === 'agent_done' && !this.halted) return this.finalizeAlone();
    const noPlan = this.unattended && !this.halted && (this.phase === 'awaiting_plan' || this.phase === 'awaiting_approval');
    if (!noPlan) this.gate.assertDrivable();
    if (this.gate.busy) throw new AgentError('busy', '하던 일이 끝난 뒤에 알려 주세요');
    if (note !== undefined && typeof note !== 'string') throw bad('메모는 글이어야 합니다');
    // 자른 자리에 비밀값의 앞부분이 남지 않도록, 가린 뒤에 길이를 보고 넘치면 받지 않는다
    const safe = blank(note) ? undefined : freeText(this.book.safeText(note!), '메모');
    if (noPlan) return this.stop('no_plan', safe);
    this.emit({ type: 'agent_done', ...(safe === undefined ? {} : { note: safe }) });
    this.finalizeAlone();
  }

  /** 무인 주행이면 도구가 마무리한다. 사람이 판단할 것은 판단 대기로 남는다 */
  private finalizeAlone(): void {
    if (this.config.unattended) this.emit({ type: 'finalized', by: 'tool' });
  }

  private get closedWithoutPlan(): boolean {
    return this.halted && this.state.stopReason === 'no_plan';
  }

  /** closed는 승인된 계획 없이 닫은 무인 주행 */
  async waitFinalized(timeoutMs: number): Promise<{ finalized: boolean; closed?: true }> {
    const ms = waitMs(timeoutMs);
    if (this.closedWithoutPlan) return { finalized: false, closed: true };
    await this.gate.until(() => this.halted || this.phase === 'finalized', ms);
    if (this.halted) throw this.gate.stoppedError();
    return { finalized: this.phase === 'finalized' };
  }

  /** 에이전트에게 돌려줄 요약. 화면과 달리 비밀값을 읽지 못하면 주지 않는다 */
  status(): RunStatus {
    const { config, stopReason, humanTurns, returnMemo, progress, cases, blockedNavigations } = this.shown;
    const { runId, phase } = this.glance;
    // 답한 뒤라도 에이전트가 그 답을 받지 못했으면 알린다. 모르고 다시 청하면 사람이 같은 일을 두 번 받는다
    const turn = phase === 'human_turn' || (!ended(phase) && humanTurns.length > this.deliveredTurns) ? humanTurns.at(-1) : undefined;
    const human = turn && { ...(turn.caseId === undefined ? {} : { humanPlan: { case: turn.caseId, step: turn.step! + 1 } }), ...(turn.outcome === undefined ? {} : { humanAnswered: true as const }) };
    // 답할 것만 가린다. 전체를 가리면 큰 주행에서 다른 요청이 밀린다
    const safe = this.redactor.deep({
      name: config.name, profile: config.profile,
      ...(turn === undefined ? {} : { humanAsk: turn.ask }),
      ...(returnMemo === undefined ? {} : { returnMemo }),
      cases: cases.map(({ id, title, result }) => ({ id, title, result })),
      blockedNavigations: blockedNavigations.map((b) => b.url),
    }, STRUCTURAL, { remember: true });
    return { state: ended(phase) ? 'ended' : 'active', runId, phase, progress, ...(stopReason ? { stopReason } : {}), ...this.alone, ...human, ...safe };
  }

  /** 보고서와 그림의 자리. 끝나지 않은 주행이면 보고서를 만들지 않고 자리와 단계만 답한다 */
  async report(): Promise<ReportInfo> {
    const { runId, phase } = this.glance;
    const done = ended(phase);
    const images = done ? (await this.reporter.current()).images : [];
    const { stopReason, config } = this.shown;
    const { name, notionUrl } = this.redactor.deep({ name: config.name, notionUrl: config.notionUrl ?? null });
    return { runId, name, phase, ...(stopReason ? { stopReason } : {}), ...this.alone, ended: done, runDir: runDir(runId), report: done ? this.reporter.file : null, images, notionUrl };
  }

  /** 에이전트에게 주는 답에 싣는 무인 주행의 표시 */
  private get alone(): { unattended?: true } {
    return this.config.unattended ? { unattended: true } : {};
  }

  /** 미뤄 둔 보고서를 다 쓸 때까지 기다린다 */
  settled(): Promise<void> {
    return this.reporter.settled();
  }

  // ── 화면 쪽 ──────────────────────────────────

  approve(revision: number): void {
    this.gate.expectPhase('awaiting_approval');
    if (revision !== this.state.planRevision) throw bad('그 사이에 새 계획서가 제출됐습니다. 다시 확인해 주세요');
    this.emit({ type: 'plan_approved', revision });
  }

  returnPlan(memo: string): void {
    this.gate.expectPhase('awaiting_approval');
    this.emit({ type: 'plan_returned', memo: freeText(this.book.safeText(freeText(memo, '메모')), '메모') });
  }

  pause(): void {
    this.gate.expectPhase('running');
    this.emit({ type: 'paused' });
  }

  resume(): void {
    this.gate.expectPhase('paused');
    this.emit({ type: 'resumed' });
  }

  /** reason은 사람이 누른 것이 아닐 때의 까닭 */
  stop(reason?: StopReason, note?: string): void {
    if (this.phase === 'stopped' || this.phase === 'finalized') return;
    this.gate.halt(reason);
    const { haltReason } = this.gate;
    try {
      this.emit({ type: 'stopped', ...(haltReason ? { reason: haltReason } : {}), ...(note === undefined ? {} : { note }) });
    } finally {
      this.gate.wake();
    }
  }

  humanAnswer(outcome: 'done' | 'cannot'): void {
    this.gate.expectPhase('human_turn');
    if (outcome !== 'done' && outcome !== 'cannot') throw bad('답은 done이나 cannot이어야 합니다');
    this.emit({ type: 'human_done', outcome, url: this.book.safeUrl(this.o.engine.currentUrl()) });
  }

  /** scene은 사람이 보고 판단한 장면의 번호다. 장면이 없는 항목이면 없다 */
  judge(caseId: string, index: number, verdict: Verdict, memo: string, scene?: number): void {
    if (this.phase === 'finalized') throw bad('이미 마무리한 주행입니다');
    const x = this.expectation(caseId, index);
    if (x.verify !== 'human') throw bad('사람이 판단할 항목이 아닙니다');
    if (scene !== x.scene) throw bad('그 사이에 장면이 바뀌었습니다. 새 장면을 보고 다시 눌러 주세요');
    if (!isVerdict(verdict)) throw bad('판정은 pass나 fail이어야 합니다');
    const reason = freeText(memo, '메모');
    this.emit({ type: 'check_done', caseId, index, verdict, judge: 'human', ...(blank(reason) ? {} : { reason }) });
  }

  finalize(): void {
    this.gate.expectPhase('agent_done');
    this.emit({ type: 'finalized' });
  }

  // ── 기록과 관문 ───────────────────────────────

  private get redactor(): Redactor {
    return this.book.redactor;
  }

  private get events(): readonly RunEvent[] {
    return this.book.events;
  }

  private get state(): RunView {
    return this.book.state;
  }

  private get phase(): Phase {
    return this.gate.phase;
  }

  private get halted(): boolean {
    return this.gate.halted;
  }

  private emit(body: RunEventBody): void {
    this.book.record(body);
    this.gate.wake();
    if (ended(this.phase)) this.reporter.later(); // 끝난 뒤에 더해지는 것까지 보고서에 남긴다
    this.o.onChange();
  }

  /** 여기서 나가는 모든 오류는 가려진다 */
  private exclusive<T>(o: CallOptions, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    return this.gate.exclusive(o.signal, async (signal) => {
      this.deliveredTurns = this.state.humanTurns.length; // 다른 일을 시작했으면 앞의 답은 받은 것이다
      this.assertRoom();
      if (this.redactor.sync(true) !== this.warmed) {
        await this.warm();
        this.gate.assertGoing(signal);
      }
      this.assertVisible();
      try {
        return await work(signal);
      } catch (e) {
        throw this.book.safeError(e);
      }
    });
  }

  /** 화면은 상태가 바뀔 때마다 전체를 다시 만든다. 그 양이 끝없이 늘어 멈춤이 늦어지기 전에 거절한다 */
  private assertRoom(): void {
    if (this.book.full) throw new AgentError('run_full', '이 주행에 남길 수 있는 기록이 다 찼습니다. qav done으로 끝내고 새 주행에서 이어 가 주세요');
  }

  /** 사람이 볼 수 없는 동안에는 아무것도 하지 않는다 */
  private assertVisible(): void {
    if (!this.visible) throw new AgentError('no_view', NO_VIEW_MESSAGE);
  }

  private get visible(): boolean {
    try {
      this.view();
      return true;
    } catch {
      return false;
    }
  }

  /** 일시중지가 풀리기를 기다린다. 기다리는 사이에 비밀값이 새로 등록됐으면, 상태를 보기 전에 쉬어 가며 다시 가려 멈춤이 밀리지 않게 한다 */
  private async going(signal: AbortSignal): Promise<void> {
    do {
      await this.gate.whilePaused(signal);
      await this.warm();
    } while (!this.halted && !signal.aborted && this.phase === 'paused'); // 다시 가리는 사이에 또 일시중지했다
  }

  /** 일시중지가 풀리기를 기다린다. 그 사이에 사람의 화면이 끊겼으면 이어 가지 않는다 */
  private async resumed(signal: AbortSignal): Promise<void> {
    await this.going(signal);
    await this.gate.resumed(signal);
    this.assertVisible();
  }

  /** 입력이 아닌 엔진 호출. 실패하면 원문은 기록에만 남기고 정해진 문구로 답한다 */
  private async reading<T>(during: 'snapshot' | 'check', work: Promise<T>, o: { ms: number; signal: AbortSignal; graceMs?: number }, of: { caseId?: string; index?: number } = {}): Promise<T> {
    try {
      return await bounded(work, o);
    } catch (e) {
      this.gate.assertGoing(o.signal);
      const failure = this.book.engineFailure(e);
      const { error, detail } = failure;
      this.emit({ type: 'engine_failed', during, error, ...(detail === undefined ? {} : { detail }), ...of });
      throw new AgentError(e instanceof StaleRefError ? 'stale' : 'engine', failure.error);
    }
  }

  // ── 요청 검사 ────────────────────────────────

  /** 승인된 계획의 케이스. 화면에 보이는 상태에서 꺼내므로 사람이 본 것과 언제나 같다 */
  private planCase(caseId: string): CaseView {
    if (typeof caseId !== 'string' || !CASE_ID.test(caseId)) throw bad('케이스 번호의 모양이 틀렸습니다');
    const found = this.state.cases.find((c) => c.id === caseId);
    if (!found) throw bad('승인된 계획서에 없는 케이스입니다');
    return found;
  }

  /** 케이스와 줄을 함께 적었으면 승인된 계획에 있는 것인지 본다 */
  private planStep({ caseId, step }: StepOf): Required<StepOf> | undefined {
    if (caseId === undefined && step === undefined) return undefined;
    if (caseId === undefined || step === undefined) throw bad('케이스와 계획 줄의 번호는 함께 적어야 합니다');
    if (!Number.isInteger(step) || step < 0 || step >= this.planCase(caseId).steps.length) throw bad('그 케이스에 없는 계획 줄의 번호입니다');
    return { caseId, step };
  }

  /** 읽거나 사람이 했다고 남길 줄. 끝낸 케이스에 뒤늦게 남기면 빈 줄이 채워진 것처럼 보이므로 받지 않는다 */
  private markable(o: StepOf): Required<StepOf> | undefined {
    const of = this.planStep(o);
    if (of && this.planCase(of.caseId).ended) throw bad('이미 끝낸 케이스에는 계획 줄의 표시를 남길 수 없습니다. 케이스와 줄을 빼고 불러 주세요');
    return of;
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

  /** 사람 차례이거나, 그 뒤로 아직 액션이 없음. 이때의 일은 사람이 한 조작의 결과일 수 있어 자세한 것을 남기지 않는다 */
  private get personal(): boolean {
    return this.events.findLast((e) => e.type === 'human_requested' || e.type === 'action_requested')?.type === 'human_requested';
  }

  /** 엔진의 콜백에서 불리므로 던지지 않는다 */
  private navigationBlocked(url: string): void {
    if (this.phase === 'finalized') return;
    // 남기는 수에는 상한이 있어도, 막혔다는 것은 언제나 액션의 결과로 알린다
    this.blockedCount++;
    if (this.state.blockedNavigations.length >= MAX_BLOCKED) return;
    try {
      const full = this.book.safeUrl(url).slice(0, MAX_BLOCKED_URL);
      const safe = this.personal ? (/^[^/]*:\/\/[^/?\\]*/.exec(full)?.[0] ?? '') : full;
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
      const safe = { ...dialog, message: this.personal ? '' : cut(this.book.safeText(dialog.message), MAX_DIALOG_MESSAGE) };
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

  /** 확인의 장면. 이 도구의 말풍선이 화면의 글을 가리면 판단을 그르치므로 숨기고 찍는다 */
  private captureScene(signal: AbortSignal): Promise<Shot> {
    return this.shooter.capture(`s${this.events.length + 1}`, signal, { hideMarks: true });
  }

  /** 사람이 판단할 장면. 되도록 창 밖까지 담는다 */
  private captureWhole(signal: AbortSignal): Promise<SceneShot> {
    return this.shooter.captureScene(`s${this.events.length + 1}`, signal);
  }
}
