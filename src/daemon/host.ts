import { randomBytes } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { EventLog } from '../core/events.js';
import { homeDir, profileDir, runDir } from '../core/paths.js';
import type { SecretStore } from '../core/secrets.js';
import type { RunConfig } from '../core/types.js';
import { EngineError } from '../engine/engine.js';
import type { BrowserEngine } from '../engine/engine.js';
import { AgentError } from './errors.js';
import { ended } from './report.js';
import { RunController } from './run.js';

export interface HostOptions {
  /** 서버가 실제로 듣는 포트. 전용 브라우저가 언제나 갈 수 없다 */
  port: number;
  engineFor(): BrowserEngine;
  secrets: SecretStore;
  dwellMs: number;
  headless?: boolean;
  /** 사람이 볼 패널 창을 연다. 이미 열려 있으면 앞으로 가져온다 */
  openPanel(): Promise<void>;
}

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
  private readonly listeners = new Set<() => void>();

  constructor(private readonly o: HostOptions) {
    if (!Number.isInteger(o.port) || o.port <= 0) throw new Error('도구가 듣는 포트를 알아야 합니다');
  }

  current(): RunController | null {
    return this.run;
  }

  /** 상태가 바뀔 때마다 부른다. 돌려주는 함수로 그만 듣는다 */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  /** 마지막 주행을 되살린다. 기록이 깨져 있으면 넘어간다 */
  async restoreLast(): Promise<void> {
    const runs = join(homeDir(), 'runs');
    const last = existsSync(runs) ? readdirSync(runs).filter((id) => existsSync(join(runs, id, 'events.jsonl'))).sort().at(-1) : undefined;
    if (last === undefined) return;
    const engine = this.o.engineFor();
    try {
      const log = new EventLog(join(runDir(last), 'events.jsonl'));
      const first = log.readAll()[0];
      if (first?.type !== 'run_started') return;
      this.run = RunController.restore(this.options(last, first.config, engine, log));
    } catch {
      return; // 이 기록은 파일로 남아 있고, 새 주행은 열 수 있다
    }
    const { phase } = this.run.view();
    if (phase === 'awaiting_plan' || phase === 'awaiting_approval') await this.launch(this.run, engine).catch(() => {});
  }

  async start(config: RunConfig): Promise<RunController> {
    if (this.starting) throw new AgentError('busy', '다른 주행을 여는 중입니다');
    if (this.run && !ended(this.run.view().phase)) {
      throw new AgentError('unfinished_run', '끝나지 않은 주행이 있습니다. qav status로 상태를 보고 이어서 하거나, 사람이 패널에서 마무리하거나 멈춘 뒤에 새로 열어 주세요');
    }
    this.starting = true;
    try {
      const engine = this.o.engineFor();
      const runId = newRunId();
      const run = new RunController(this.options(runId, config, engine, new EventLog(join(runDir(runId), 'events.jsonl'))));
      await this.engine?.close(); // 같은 프로필을 두 브라우저가 쓸 수 없다
      this.run = run;
      await this.launch(run, engine);
      return run;
    } finally {
      this.starting = false;
    }
  }

  openPanel(): Promise<void> {
    return this.o.openPanel();
  }

  async close(): Promise<void> {
    await this.engine?.close();
  }

  private options(runId: string, config: RunConfig, engine: BrowserEngine, log: EventLog) {
    const { port, secrets, dwellMs } = this.o;
    return { runId, config, engine, log, secrets, dwellMs, ownPorts: [port], onChange: () => this.changed() };
  }

  private async launch(run: RunController, engine: BrowserEngine): Promise<void> {
    this.engine = engine;
    try {
      await run.launch({ profileDir: profileDir(run.view().config.profile), headless: this.o.headless });
      if (run.view().phase !== 'stopped') await this.o.openPanel();
    } catch (e) {
      run.stop('launch_failed');
      await engine.close();
      throw new AgentError('engine', e instanceof EngineError && e.kind === 'no_browser' ? e.message : '전용 브라우저를 띄우지 못했습니다');
    }
    if (run.view().phase !== 'stopped') return;
    await engine.close();
    throw new AgentError('stopped', '브라우저가 뜨는 사이에 주행이 멈췄습니다');
  }

  private changed(): void {
    // 마무리한 뒤에는 브라우저를 쓸 일이 없다. 멈춘 주행은 사람이 화면을 볼 수 있게 둔다
    try {
      if (this.run?.view().phase === 'finalized') void this.engine?.close();
    } catch {
      // 이미 기록한 일이다. 상태를 만들지 못한 것 때문에 부른 쪽을 실패시키지 않는다
    }
    for (const listener of [...this.listeners]) listener();
  }
}
