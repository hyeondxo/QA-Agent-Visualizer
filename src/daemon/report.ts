import { existsSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Redactor } from '../core/redact.js';
import type { RunView } from '../core/state.js';
import type { Phase, StopReason } from '../core/types.js';
import { buildReport } from '../report/build.js';
import type { Report } from '../report/build.js';
import { STRUCTURAL } from './recorder.js';
import { shownView } from './spacing.js';

export interface ReportInfo {
  runId: string;
  name: string;
  phase: Phase;
  stopReason?: StopReason;
  /** 사람 없이 돈 주행 */
  unattended?: true;
  /** 마무리했거나 멈춰서 더 바뀌지 않음 */
  ended: boolean;
  /** 주행의 기록과 그림이 든 폴더 */
  runDir: string;
  /** 보고서 파일의 전체 경로. 끝나지 않은 주행이면 null */
  report: string | null;
  images: Report['images'];
  notionUrl: string | null;
}

export const ended = (phase: Phase): boolean => phase === 'finalized' || phase === 'stopped';

export interface ReporterOptions {
  redactor: Redactor;
  /** 주행의 폴더 */
  dir: string;
  /** 가리지 않은 지금 상태 */
  view(): RunView;
  /** 지금까지의 사건 수 */
  size(): number;
}

/**
 * 끝난 주행의 보고서를 한 번에 하나만 만든다. 뒤에 더해진 판단과 뒤에 등록한 비밀값을 반영하고, 그대로면 만들어 둔 것을 준다.
 * 큰 주행이면 몇 초가 걸리므로, 만드는 동안에도 다른 요청을 받을 수 있게 쉬어 간다.
 */
export class Reporter {
  readonly file: string;
  private kept: { key: string; report: Report } | undefined;
  private making: Promise<void> | undefined;
  private queued: Promise<void> | undefined;

  constructor(private readonly o: ReporterOptions) {
    this.file = join(o.dir, 'report.md');
  }

  async current(): Promise<Report> {
    for (;;) {
      const key = this.key();
      if (this.kept?.key === key && existsSync(this.file)) return this.kept.report;
      this.making ??= this.make(key).finally(() => (this.making = undefined));
      await this.making;
    }
  }

  /** 지금 하던 답을 먼저 보내고 나서 만든다. 쓰지 못해도 report를 부를 때 다시 만든다 */
  later(): void {
    this.queued ??= new Promise((r) => setImmediate(r))
      .then(() => this.current())
      .then(() => {}, () => {})
      .finally(() => (this.queued = undefined));
  }

  /** 미뤄 둔 것이 끝날 때까지 기다린다 */
  async settled(): Promise<void> {
    await this.queued;
  }

  /** 이것이 같으면 보고서도 같다 */
  private key(): string {
    return `${this.o.size()} ${this.o.redactor.sync()}`;
  }

  private async make(key: string): Promise<void> {
    const { redactor, dir } = this.o;
    const view = this.o.view();
    await redactor.warm(view, STRUCTURAL);
    const report = await buildReport(shownView(view, redactor), redactor, dir);
    if (this.key() !== key) return; // 만드는 사이에 바뀌었으므로 다시 만든다
    writeFileSync(`${this.file}.new`, report.markdown, { mode: 0o600 });
    renameSync(`${this.file}.new`, this.file);
    this.kept = { key, report };
  }
}
