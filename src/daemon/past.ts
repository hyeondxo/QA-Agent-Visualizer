import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { breather } from '../core/breathe.js';
import { EventLog } from '../core/events.js';
import { homeDir, runDir } from '../core/paths.js';
import { Redactor } from '../core/redact.js';
import type { SecretStore } from '../core/secrets.js';
import { reduce } from '../core/state.js';
import type { RunSummary, RunView } from '../core/state.js';
import type { RunEvent } from '../core/types.js';
import { cleanUrlsIn } from '../core/urls.js';
import { buildBoard, digestOf } from './coverage.js';
import type { CoverageBoard, Digests, RunDigest, Safe } from './coverage.js';
import { bad } from './errors.js';
import { assertRevisions } from './history.js';
import { STRUCTURAL } from './recorder.js';
import { shownView } from './spacing.js';

/** host.ts의 newRunId가 만드는 모양 */
const RUN_ID = /^\d{8}-\d{6}-\d{3}-[0-9a-f]{6}$/;
const MAX_LISTED = 50;
/** 모아 보기가 보는, 계획서가 승인된 주행의 수. 승인되지 않은 주행은 에이전트가 혼자 얼마든지 열 수 있어 세지 않는다 */
export const MAX_SEEN = 200;
/** 무인 주행도 에이전트가 혼자 얼마든지 열 수 있으므로, 사람이 승인한 주행과 따로 이만큼까지만 본다. 넘은 것은 더 오래된 주행으로 센다 */
export const MAX_UNATTENDED = 200;
/** 승인되지 않은 것까지 모두 합쳐 읽는 수. 읽는 비용의 상한이다 */
export const MAX_READ = 2_000;
/** 기록 하나의 정상 상한은 글자 400만 개다. 이보다 크면 qav가 쓴 것이 아니다 */
const MAX_LOG_BYTES = 32 * 1024 * 1024;

const logFile = (runId: string): string => join(runDir(runId), 'events.jsonl');

/** 기록이 있는 주행의 번호. 새것이 앞이다 */
export function runIds(): string[] {
  const runs = join(homeDir(), 'runs');
  if (!existsSync(runs)) return [];
  return readdirSync(runs).filter(hasRun).sort().reverse();
}

function viewOf(runId: string, events: RunEvent[]): RunView {
  const view = reduce(events);
  if (view.runId !== runId) throw new Error('다른 주행의 기록입니다');
  return view;
}

/** 파이프를 열면 도구가 멎고, 끝없이 큰 파일은 메모리를 다 쓴다 */
export function readEvents(runId: string): RunEvent[] {
  const stat = statSync(logFile(runId));
  if (!stat.isFile() || stat.size > MAX_LOG_BYTES) throw new Error('읽을 수 있는 기록이 아닙니다');
  return new EventLog(logFile(runId)).readAll();
}

function readRun(runId: string): RunView {
  try {
    return viewOf(runId, readEvents(runId));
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

interface Known {
  stamp: string;
  /** 주행 목록에 쓸 것. 기록이 깨졌으면 없다 */
  summary?: RunSummary;
  /** 모아 보기에 쓸 것. 기록이 깨졌거나, 어느 계획이 승인됐는지 믿을 수 없으면 없다 */
  digest?: RunDigest;
  /** 상한을 넘은 무인 주행이라 요약을 버림. 범위 목록이 메모리에 쌓이지 않게 한다 */
  skipped?: true;
}

/** 가리지 않은 요약. 기록이 그대로면 다시 읽지 않는다. 주행 하나를 한 번 읽어 목록과 모아 보기가 함께 쓴다 */
const summaries = new Map<string, Known>();

function knownRun(runId: string): Known {
  const file = logFile(runId);
  const stat = statSync(file, { throwIfNoEntry: false });
  const stamp = `${stat?.mtimeMs} ${stat?.size}`;
  let known = summaries.get(file);
  if (known?.stamp !== stamp) {
    known = { stamp };
    try {
      const events = readEvents(runId);
      const view = viewOf(runId, events);
      known.summary = { runId, name: view.config.name, startedAt: view.startedAt, phase: view.phase, ...(view.config.unattended ? { unattended: true } : {}) };
      assertRevisions(events);
      known.digest = digestOf(view, events);
    } catch {
      // 목록에서는 빼고, 모아 보기에서는 읽지 못한 주행으로 센다
    }
    summaries.set(file, known);
  }
  return known;
}

/** 지난 주행의 목록. 기록이 깨진 것은 뺀다. 기록이 여럿이면 읽는 사이에 쉬어 간다 */
export async function listRuns(secrets: SecretStore): Promise<RunSummary[]> {
  const breathe = breather();
  const listed: RunSummary[] = [];
  for (const runId of runIds().slice(0, MAX_LISTED)) {
    const summary = knownRun(runId).summary;
    if (summary) listed.push(summary);
    await breathe();
  }
  return new Redactor(secrets).deep(listed, STRUCTURAL, { lenient: true });
}

/** 최근 주행들의 요약. 읽는 사이에 쉬어 간다 */
export async function readDigests(): Promise<Digests> {
  const breathe = breather();
  const ids = runIds();
  const runs: RunDigest[] = [];
  const unread: string[] = [];
  let read = 0;
  let seen = 0;
  let alone = 0;
  let skipped = 0;
  for (const runId of ids.slice(0, MAX_READ)) {
    if (seen === MAX_SEEN) break;
    const known = knownRun(runId);
    const { digest } = known;
    const byTool = digest?.approved && digest.unattended;
    if (known.skipped || (byTool && alone === MAX_UNATTENDED)) {
      known.skipped = true;
      delete known.digest;
      skipped++;
    } else {
      if (digest) runs.push(digest);
      else unread.push(runId);
      if (byTool) alone++;
      else if (!digest || digest.approved) seen++;
    }
    read++;
    await breathe();
  }
  return { runs, unread, older: ids.length - read + skipped };
}

/** 가린 뒤에 주소를 다듬고, 그 뒤에 드러난 것을 다시 가린다. 계획서와 범위 목록의 글은 기록할 때 주소를 다듬지 않는다 */
export function safeWith(redactor: Redactor): Safe {
  redactor.sync(true);
  return (s) => redactor.again(cleanUrlsIn(redactor.again(s)));
}

/** 여러 주행을 케이스별로 모은 것. current는 도구가 지금 들고 있는 주행의 번호 */
export async function readBoard(secrets: SecretStore, current?: string): Promise<CoverageBoard> {
  const digests = await readDigests();
  return buildBoard(digests, current, safeWith(new Redactor(secrets)));
}
