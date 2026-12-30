import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { EventLog } from '../core/events.js';
import { profileDir, runDir } from '../core/paths.js';
import { Redactor } from '../core/redact.js';
import type { SecretStore } from '../core/secrets.js';
import { unattendedSince } from '../core/unattended.js';
import type { BrokenState, RunSummary, UiState } from '../core/state.js';
import type { RunConfig } from '../core/types.js';
import { EngineError } from '../engine/engine.js';
import type { BrowserEngine } from '../engine/engine.js';
import { AgentError, bad, SecretGiven } from './errors.js';
import { previousList, reviewOf, withoutListOf } from './coverage.js';
import type { CoverageBoard, Previous } from './coverage.js';
import { aloneHeld, listRuns, pastRun, readBoard, readDigests, readEvents, runIds, safeWith } from './past.js';
import { ended } from './report.js';
import { RunController } from './run.js';

export type RecordPage = 'record' | 'coverage';

export interface HostOptions {
  /** 서버가 실제로 듣는 포트. 전용 브라우저가 언제나 갈 수 없다 */
  port: number;
  engineFor(): BrowserEngine;
  secrets: SecretStore;
  dwellMs: number;
  headless?: boolean;
  /** 사람이 볼 패널 창을 연다. 이미 열려 있으면 앞으로 가져온다 */
  openPanel(): Promise<void>;
  /** 전체 기록 창에 전체 기록이나 모아 보기를 연다. 패널과 같은 길로 데몬이 연다 */
  openRecord(page: RecordPage): Promise<void>;
}

/** 비밀값이 들어 있다는 답은 맞혀 보는 데 쓰일 수 있다. 계획서처럼 이만큼만 답한다 */
const MAX_SECRET_REFUSALS = 30;

let lastRunAt = 0;

/** 연 순서대로 늘어서는 주행 번호 */
function newRunId(): string {
  lastRunAt = Math.max(Date.now(), lastRunAt + 1);
  const at = new Date(lastRunAt).toISOString().replace(/[-:Z]/g, '').replace(/[T.]/g, '-');
  return `${at}-${randomBytes(3).toString('hex')}`;
}

/** 주행을 한 번에 하나만 돌린다. 끝난 주행도 다음 주행을 열 때까지 들고 있어 보고서를 볼 수 있다 */
export class RunHost {
  private run: RunController | null = null;
  private engine: BrowserEngine | undefined;
  private starting = false;
  /** 비밀값이 들어 있어 거절한 start의 수. 거절한 것은 기록에 남지 않아 여기서 센다 */
  private refusals = 0;
  private readonly listeners = new Set<() => void>();
  /** 지금 주행의 범위 목록과 견줄, 지난번에 승인한 목록. previous가 없으면 아직 읽는 중이다 */
  private compared: { runId: string; previous?: Previous | 'failed' } | undefined;
  private readonly redactor: Redactor;

  constructor(private readonly o: HostOptions) {
    this.redactor = new Redactor(o.secrets);
    if (!Number.isInteger(o.port) || o.port <= 0) throw new Error('도구가 듣는 포트를 알아야 합니다');
  }

  current(): RunController | null {
    return this.run;
  }

  /** 화면에 보일 지금 주행. 비밀값은 이름과 넣을 사이트만 싣는다 */
  async uiState(): Promise<UiState | BrokenState | null> {
    await this.run?.warm();
    if (!this.run) return null;
    let view: UiState;
    try {
      view = this.withReview(this.run.view());
    } catch {
      // 화면이 끊기면 사람이 멈출 수 없으므로, 멈추는 데 필요한 것만이라도 보낸다
      return { ...this.run.glance, broken: '주행의 상태를 만들지 못했습니다. 에이전트의 새 액션과 확인은 받지 않습니다' };
    }
    if (ended(view.phase)) view = { ...view, reportPath: join(runDir(view.runId), 'report.md') };
    try {
      return { ...view, secrets: this.o.secrets.list().map(({ name, hosts }) => ({ name, hosts })) };
    } catch {
      return view;
    }
  }

  /** 범위 목록은 클 수 있어, 사람이 확인하는 승인 화면에만 싣는다 */
  private withReview(view: UiState): UiState {
    const { coverage, ...config } = view.config;
    if (!view.pendingPlan) return { ...view, config };
    if (this.compared?.runId !== view.runId) this.compare(view.runId, { name: coverage?.name, hosts: config.hosts });
    const previous = this.compared?.previous;
    const safe = safeWith(this.redactor);
    return { ...view, config, ...(coverage ? { coverage: reviewOf(coverage, view.pendingPlan, previous, safe) } : { withoutList: withoutListOf(previous, safe) }) };
  }

  /** 지난 기록을 읽는 동안 승인 화면과 멈춤이 밀리지 않게, 다 읽으면 다시 알린다 */
  private compare(runId: string, scope: { name?: string; hosts: string[] }): void {
    const now: RunHost['compared'] = { runId };
    this.compared = now;
    void readDigests().then((all) => previousList(all, scope, runId)).catch(() => 'failed' as const).then((previous) => {
      now.previous = previous;
      this.changed();
    });
  }

  async past(runId: string): Promise<UiState | undefined> {
    const view = await pastRun(runId, this.o.secrets);
    if (!view) return undefined;
    const { coverage, ...config } = view.config;
    return { ...view, config };
  }

  board(): Promise<CoverageBoard> {
    return readBoard(this.o.secrets, this.run?.glance.runId);
  }

  async runs(): Promise<RunSummary[]> {
    const known = await listRuns(this.o.secrets);
    const current = this.run?.glance.runId;
    return known.map((r) => (r.runId === current ? { ...r, current: true } : r));
  }

  /** 상태가 바뀔 때마다 부른다. 돌려주는 함수로 그만 듣는다 */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  /** 마지막 주행을 되살린다. 기록이 깨져 있으면 넘어간다 */
  async restoreLast(): Promise<void> {
    const last = runIds()[0];
    if (last === undefined) return;
    const engine = this.o.engineFor();
    try {
      const first = readEvents(last)[0];
      if (first?.type !== 'run_started') return;
      this.run = RunController.restore(this.options(last, first.config, engine, new EventLog(join(runDir(last), 'events.jsonl'))));
    } catch {
      return; // 이 기록은 파일로 남아 있고, 새 주행은 열 수 있다
    }
    const { phase } = this.run.glance;
    if (phase === 'awaiting_plan' || phase === 'awaiting_approval') await this.launch(this.run, engine).catch(() => {});
  }

  async start(config: RunConfig): Promise<RunController> {
    if (this.starting) throw new AgentError('busy', '다른 주행을 여는 중입니다');
    if (this.run && !ended(this.run.glance.phase)) {
      throw new AgentError('unfinished_run', this.run.unattended
        ? '끝나지 않은 무인 주행이 있습니다. qav status로 상태를 보고 이어서 하거나, qav done으로 끝낸 뒤에 새로 열어 주세요'
        : '끝나지 않은 주행이 있습니다. qav status로 상태를 보고 이어서 하거나, 사람이 패널에서 마무리하거나 멈춘 뒤에 새로 열어 주세요');
    }
    const since = unattendedSince();
    if (config.unattended && since === undefined) throw new AgentError('unattended', '무인 주행이 꺼져 있습니다. 사람이 자기 터미널에서 qav unattended on을 실행해야 열 수 있습니다. 사람에게 그 명령을 청하거나, 사람이 승인하는 주행으로 열어 주세요');
    if (this.refusals >= MAX_SECRET_REFUSALS) {
      throw bad(`비밀값이 든 주행 설정을 ${MAX_SECRET_REFUSALS}번 거절해, 더는 주행을 열지 않습니다. 사람에게 알려 주세요. 사람이 확인하고 도구를 다시 띄우면 열 수 있습니다`);
    }
    this.starting = true;
    try {
      if (config.unattended) await this.assertNotHeld(since!);
      const engine = this.o.engineFor();
      const runId = newRunId();
      const run = new RunController(this.options(runId, config, engine, new EventLog(join(runDir(runId), 'events.jsonl'))));
      await this.engine?.close(); // 같은 프로필을 두 브라우저가 쓸 수 없다
      this.run = run;
      this.changed(); // 앞의 신호는 아직 앞 주행이 보일 때 나갔다
      await this.launch(run, engine);
      return run;
    } catch (e) {
      if (e instanceof SecretGiven) this.refusals++;
      throw e;
    } finally {
      this.starting = false;
    }
  }

  /** 사람이 멈춘 뒤에 무인 주행으로 이어 가지 못하게 한다. since는 사람이 무인 주행을 켠 때다 */
  private async assertNotHeld(since: number): Promise<void> {
    const held = this.run?.stoppedUnrecorded ? 'stopped' : await aloneHeld(since);
    if (!held) return;
    const why = { stopped: '사람이 마지막 주행을 멈췄습니다', unread: '마지막 주행의 기록을 읽지 못해 사람이 멈췄는지 알 수 없습니다', refused: '무인 주행에서 비밀값이 든 글을 거듭 거절했습니다' }[held];
    throw new AgentError('unattended', `${why}. 무인 주행으로 이어 갈 수 없습니다. 사람의 말을 기다려 주세요. 사람이 승인하는 주행을 한 번 돌거나, 사람이 자기 터미널에서 qav unattended on을 다시 실행하면 열 수 있습니다`);
  }

  openPanel(): Promise<void> {
    return this.o.openPanel();
  }

  openRecord(page: RecordPage): Promise<void> {
    return this.o.openRecord(page);
  }

  async close(): Promise<void> {
    await Promise.all([this.engine?.close(), this.run?.settled()]);
  }

  private options(runId: string, config: RunConfig, engine: BrowserEngine, log: EventLog) {
    const { port, secrets, dwellMs } = this.o;
    return { runId, config, engine, log, secrets, dwellMs, ownPorts: [port], onChange: () => this.changed() };
  }

  private async launch(run: RunController, engine: BrowserEngine): Promise<void> {
    this.engine = engine;
    try {
      await run.launch({ profileDir: profileDir(run.profile, run.unattended), headless: run.headless || this.o.headless });
      if (!run.headless && run.glance.phase !== 'stopped') await this.o.openPanel();
    } catch (e) {
      run.stop('launch_failed');
      await engine.close();
      throw new AgentError('engine', e instanceof EngineError && e.kind === 'no_browser' ? e.message : '전용 브라우저를 띄우지 못했습니다');
    }
    if (run.glance.phase !== 'stopped') return;
    await engine.close();
    throw new AgentError('stopped', '브라우저가 뜨는 사이에 주행이 멈췄습니다');
  }

  private changed(): void {
    // 마무리한 뒤에는 브라우저를 쓸 일이 없다. 멈춘 주행은 사람이 화면을 볼 수 있게 둔다
    if (this.run?.glance.phase === 'finalized') void this.engine?.close();
    for (const listener of [...this.listeners]) listener();
  }
}
