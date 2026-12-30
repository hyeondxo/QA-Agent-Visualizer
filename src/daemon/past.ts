import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { breather } from '../core/breathe.js';
import { EventLog } from '../core/events.js';
import { homeDir, runDir } from '../core/paths.js';
import { Redactor } from '../core/redact.js';
import type { SecretStore } from '../core/secrets.js';
import { reduce } from '../core/state.js';
import type { RunSummary, RunView } from '../core/state.js';
import { bad } from './errors.js';
import { STRUCTURAL } from './recorder.js';
import { shownView } from './spacing.js';

/** host.ts의 newRunId가 만드는 모양 */
const RUN_ID = /^\d{8}-\d{6}-\d{3}-[0-9a-f]{6}$/;
const MAX_LISTED = 50;

const logFile = (runId: string): string => join(runDir(runId), 'events.jsonl');

/** 기록이 있는 주행의 번호. 새것이 앞이다 */
export function runIds(): string[] {
  const runs = join(homeDir(), 'runs');
  if (!existsSync(runs)) return [];
  return readdirSync(runs).filter(hasRun).sort().reverse();
}

function readRun(runId: string): RunView {
  try {
    const view = reduce(new EventLog(logFile(runId)).readAll());
    if (view.runId === runId) return view;
  } catch {
    // 아래에서 답한다. 받은 글이나 파일의 내용은 문구에 넣지 않는다
  }
  throw bad('이 주행의 기록이 깨져 있어 열 수 없습니다');
}

/** 번호의 모양이 맞고 기록이 있는지 */
export const hasRun = (runId: string): boolean => RUN_ID.test(runId) && existsSync(logFile(runId));

/** 지난 주행을 읽기만 한다. 번호의 모양이 틀리거나 없는 주행이면 undefined */
export async function pastRun(runId: string, secrets: SecretStore): Promise<RunView | undefined> {
  if (!hasRun(runId)) return undefined;
  const view = readRun(runId);
  const redactor = new Redactor(secrets);
  await redactor.warm(view, STRUCTURAL, true);
  return shownView(view, redactor, { lenient: true });
}

/** 가리지 않은 요약. 기록이 그대로면 다시 읽지 않는다. 깨진 기록이면 summary가 없다 */
const summaries = new Map<string, { stamp: string; summary?: RunSummary }>();

function summaryOf(runId: string): RunSummary | undefined {
  const file = logFile(runId);
  const { mtimeMs, size } = statSync(file);
  const stamp = `${mtimeMs} ${size}`;
  let known = summaries.get(file);
  if (known?.stamp !== stamp) {
    known = { stamp };
    try {
      const { config, startedAt, phase } = readRun(runId);
      known.summary = { runId, name: config.name, startedAt, phase };
    } catch {
      // 목록에서 뺀다
    }
    summaries.set(file, known);
  }
  return known.summary;
}

/** 지난 주행의 목록. 기록이 깨진 것은 뺀다. 기록이 여럿이면 읽는 사이에 쉬어 간다 */
export async function listRuns(secrets: SecretStore): Promise<RunSummary[]> {
  const breathe = breather();
  const listed: RunSummary[] = [];
  for (const runId of runIds().slice(0, MAX_LISTED)) {
    const summary = summaryOf(runId);
    if (summary) listed.push(summary);
    await breathe();
  }
  return new Redactor(secrets).deep(listed, STRUCTURAL, { lenient: true });
}
