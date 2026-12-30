import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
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
import { MAX_SUBMISSIONS } from './run.js';
import { shownView } from './spacing.js';

/** host.ts의 newRunId가 만드는 모양 */
const RUN_ID = /^\d{8}-\d{6}-\d{3}-[0-9a-f]{6}$/;
const MAX_LISTED = 50;
/** 모아 보기가 보는, 계획서가 승인된 주행의 수. 승인되지 않은 주행은 에이전트가 혼자 얼마든지 열 수 있어 세지 않는다 */
export const MAX_SEEN = 200;
/** 무인 주행도 에이전트가 혼자 얼마든지 열 수 있으므로, 사람이 승인한 주행과 따로 이만큼까지만 본다. 넘은 것은 더 오래된 주행으로 센다 */
export const MAX_UNATTENDED = 200;
/** 승인되지 않은 것까지 합쳐 읽는 수. 읽는 비용의 상한이다. 무인 주행이 사람의 주행을 밀어내지 못하게 둘을 따로 센다 */
export const MAX_READ = 2_000;
/** 기록 하나의 정상 상한은 글자 400만 개다. 이보다 크면 qav가 쓴 것이 아니다 */
const MAX_LOG_BYTES = 32 * 1024 * 1024;

/** 첫 줄에는 설정이 있다. 범위 목록이 256KB까지다 */
const MAX_FIRST_LINE = 512 * 1024;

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

interface Standing {
  /** 마지막 사건의 시각(ms) */
  at: number;
  /** 사람이 멈춤 */
  stopped: boolean;
  /** 비밀값이 든 글을 거듭 거절해 도구가 닫음 */
  refused: boolean;
  /** 사람이 계획서를 승인함 */
  approved: boolean;
  /** 무인 주행에서 등록된 비밀값이 든 글을 거절한 수 */
  refusals: number;
}

interface Known {
  stamp: string;
  /** 주행 목록에 쓸 것. 기록이 깨졌으면 없다 */
  summary?: RunSummary;
  /** 모아 보기에 쓸 것. 기록이 깨졌거나, 어느 계획이 승인됐는지 믿을 수 없으면 없다 */
  digest?: RunDigest;
  /** 이 뒤에 무인 주행을 열어도 되는지 볼 것. 기록이 깨졌으면 없다 */
  standing?: Standing;
  /** 상한을 넘은 무인 주행이라 요약을 버림. 범위 목록이 메모리에 쌓이지 않게 한다 */
  skipped?: true;
}

/** 가리지 않은 요약. 기록이 그대로면 다시 읽지 않는다. 주행 하나를 한 번 읽어 목록과 모아 보기가 함께 쓴다 */
const summaries = new Map<string, Known>();

function standingOf(view: RunView, events: RunEvent[]): Standing {
  return {
    at: Date.parse(events.at(-1)!.at),
    stopped: view.phase === 'stopped' && view.stopReason === undefined,
    refused: view.stopReason === 'secret_refused',
    approved: events.some((e) => e.type === 'plan_approved' && e.by !== 'tool'),
    refusals: view.config.unattended ? events.filter((e) => (e.type === 'plan_rejected' && e.secret) || (e.type === 'secret_refused' && !e.named)).length : 0,
  };
}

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
      known.standing = standingOf(view, events);
      assertRevisions(events);
      known.digest = digestOf(view, events);
    } catch {
      // 목록에서는 빼고, 모아 보기에서는 읽지 못한 주행으로 센다
    }
    summaries.set(file, known);
  }
  return known;
}

/**
 * 무인 주행을 열면 안 되는 까닭. 새것부터 보아, 사람이 무인 주행을 켠 때(since)나 사람이 승인한 주행에 닿으면 그 앞은 보지 않는다.
 * 브라우저가 닫히거나 도구가 다시 떠서 멈춘 것은 사람이 멈춘 것이 아니다.
 */
export async function aloneHeld(since: number): Promise<'stopped' | 'unread' | 'refused' | undefined> {
  const breathe = breather();
  let refusals = 0;
  for (const runId of runIds()) {
    const { standing } = knownRun(runId);
    if ((standing?.at ?? statSync(logFile(runId), { throwIfNoEntry: false })?.mtimeMs ?? 0) < since) return undefined;
    if (!standing) return 'unread';
    if (standing.stopped) return 'stopped';
    if (standing.refused) return 'refused';
    if (standing.approved) return undefined;
    refusals += standing.refusals;
    if (refusals >= MAX_SUBMISSIONS) return 'refused';
    await breathe();
  }
  return undefined;
}

/** 무인 주행인지. 설정은 바뀌지 않으므로 한 번만 본다 */
const alones = new Map<string, boolean>();

/** 기록을 다 읽지 않고 첫 줄만 본다. 알 수 없으면 사람의 주행으로 센다 */
function startedAlone(runId: string): boolean {
  const file = logFile(runId);
  let alone = alones.get(file);
  if (alone === undefined) {
    alone = false;
    try {
      const fd = openSync(file, 'r');
      try {
        const head = Buffer.allocUnsafe(MAX_FIRST_LINE);
        const line = head.toString('utf8', 0, readSync(fd, head, 0, MAX_FIRST_LINE, 0)).split('\n', 1)[0]!;
        const first = JSON.parse(line) as RunEvent;
        alone = first.type === 'run_started' && first.config.unattended === true;
        alones.set(file, alone);
      } finally {
        closeSync(fd);
      }
    } catch {
      // 읽지 못하는 기록은 부른 쪽이 센다
    }
  }
  return alone;
}

/** 새것부터 읽는다. 무인 주행이 상한을 넘으면 그 뒤의 무인 주행은 읽지 않고 known 없이 준다. 사람의 주행이 상한에 닿으면 그만둔다 */
async function* newest(): AsyncGenerator<{ runId: string; alone: boolean; known?: Known }> {
  const breathe = breather();
  const read = { alone: 0, own: 0 };
  for (const runId of runIds()) {
    const stat = statSync(logFile(runId), { throwIfNoEntry: false });
    const alone = stat?.isFile() === true && startedAlone(runId); // 파이프를 열면 도구가 멎는다
    const kind = alone ? 'alone' : 'own';
    if (read[kind] === MAX_READ) {
      if (!alone) return;
      yield { runId, alone };
    } else {
      read[kind]++;
      yield { runId, alone, known: knownRun(runId) };
    }
    await breathe();
  }
}

/** 지난 주행의 목록. 기록이 깨진 것은 뺀다. 무인 주행과 사람의 주행을 따로 최근 것까지 싣는다. 기록이 여럿이면 읽는 사이에 쉬어 간다 */
export async function listRuns(secrets: SecretStore): Promise<RunSummary[]> {
  const listed: RunSummary[] = [];
  const seen = { alone: 0, own: 0 };
  for await (const { alone, known } of newest()) {
    const kind = alone ? 'alone' : 'own';
    if (seen[kind]++ < MAX_LISTED && known?.summary) listed.push(known.summary);
    if (seen.own >= MAX_LISTED && seen.alone >= MAX_LISTED) break;
  }
  return new Redactor(secrets).deep(listed, STRUCTURAL, { lenient: true });
}

/** 최근 주행들의 요약. 읽는 사이에 쉬어 간다 */
export async function readDigests(): Promise<Digests> {
  const runs: RunDigest[] = [];
  const unread: string[] = [];
  let looked = 0;
  let seen = 0;
  let alones = 0;
  let skipped = 0;
  for await (const { runId, alone, known } of newest()) {
    if (seen === MAX_SEEN) break;
    looked++;
    const digest = known?.digest;
    const counts = !digest || digest.approved;
    if (!known || known.skipped || (counts && alone && alones === MAX_UNATTENDED)) {
      if (known) {
        known.skipped = true;
        delete known.digest;
      }
      skipped++;
      continue;
    }
    if (digest) runs.push(digest);
    else unread.push(runId);
    if (counts && alone) alones++;
    else if (counts) seen++;
  }
  return { runs, unread, older: runIds().length - looked + skipped };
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
