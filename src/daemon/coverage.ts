import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { breather } from '../core/breathe.js';
import { parseCoverage } from '../core/coverage.js';
import { pointsHere } from '../core/hosts.js';
import { CASE_ID, MAX_TEXT } from '../core/plan.js';
import type { RunView } from '../core/state.js';
import type { CoverageList, Plan, PlanCase, RunEvent } from '../core/types.js';
import { BOARD, passNotes } from '../ui/labels.js';
import { caseKey } from '../ui/same.js';

type RunResult = 'pass' | 'fail' | 'unchecked' | 'needs_human';
/** none은 범위 목록에 있지만 돌린 기록이 없는 것 */
export type BoardResult = RunResult | 'none';

const HISTORY = 5;
/** 결과를 세는 단계. 그 밖은 아직 도는 주행이다 */
const COUNTED: readonly string[] = ['finalized', 'stopped', 'agent_done'];

const STOPPED_RUN = '멈춘 주행';
const NOT_JUDGED = '무인 주행이라 판단하지 않음';
const NO_MORE = '이 주행에서는 더 판단할 수 없습니다';
const DROPPED_FAILED = '실패한 뒤 계획에서 빠짐';
const RESET_FAILED = '실패한 뒤 계획이 바뀌고 다시 돌리지 않음';
const FAILED_BEFORE = '앞선 계획의 실패 있음';
const PASSED_LATER = '다시 확인해 통과한 적 있음';
const DROPPED_HALFWAY = '손댄 뒤 계획에서 빠짐';
const RESET_HALFWAY = '손댄 뒤 계획이 바뀌고 다시 돌리지 않음';
const otherPlan = (before: RunResult): string => `앞 주행과 확인 방법이 다름. 앞 결과는 ${BOARD[before].text}`;
const OTHER_THAN_FAILED = '실패했을 때와 확인 방법이 다름';
const OTHER_TITLE = '앞 주행과 제목이 다름';
const UNTOUCHED = '가장 최근 주행의 계획에 있었으나 손대지 않음';
const ALONE_LATER = '그 뒤 무인으로 돎. 판단하지 않아 사람이 판단한 결과를 둠';
const FAILED_BY_PERSON = '사람 주행에서는 실패';
/** 케이스의 이름이 있어도 돌린 것으로 치지 않는 사건 */
const NOT_TOUCHING: readonly string[] = ['case_ended', 'human_absent', 'secret_refused'];

interface CaseDigest {
  id: string;
  title: string;
  result: RunResult;
  /** 결과를 그대로 믿기 전에 알아야 할 것 */
  notes: string[];
  /** 할 일과 기대 결과의 지문. 마지막 계획에 없는 케이스면 없다 */
  plan?: string;
  /** 이 주행에서 실패했고 뒤에 통과하지 못한 계획들의 지문. 주행 안에서 계획을 바꾸거나 빼도 남는다 */
  failedPlans?: string[];
}

/** 주행 하나에서 모아 보기에 쓰는 것. 가리지 않은 글이다 */
export interface RunDigest {
  runId: string;
  name: string;
  startedAt: string;
  phase: RunView['phase'];
  hosts: string[];
  /** 승인된 주행에만 있다 */
  coverage?: CoverageList;
  approved: boolean;
  /** 사람이 승인하지 않고 도구가 승인한 주행 */
  unattended?: true;
  /** 이 주행에서 돌린 케이스. 도는 주행이면 비어 있다 */
  cases: CaseDigest[];
  /** 마지막 계획에 있었으나 액션, 확인, 표시가 하나도 없는 케이스. 돌린 것이 아니므로 앞 주행의 결과를 덮지 않는다 */
  untouched: string[];
}

/** 기록의 모양이 틀리면 던진다. 믿을 수 없는 기록 하나가 화면 전체를 막거나 다른 글로 보이지 않게 한다 */
function sound(ok: boolean): asserts ok {
  if (!ok) throw new Error('기록의 모양이 틀렸습니다');
}

/** 계획서와 설정이 받는 길이의 글. 더 길면 가리다가 화면 전체가 막힌다 */
const given = (v: unknown): boolean => typeof v === 'string' && v.length <= MAX_TEXT;

const planPrint = (c: Parameters<typeof caseKey>[0]): string => createHash('sha256').update(caseKey(c)).digest('base64');

/** 손댄 적이 있는 케이스. 계획에서 빼거나 바꾸면 상태에는 다 남지 않으므로 기록에서 본다 */
interface Touched {
  /** 마지막으로 손댔을 때의 제목 */
  title: string;
  failedPlans: Set<string>;
}

interface Going {
  plan: PlanCase;
  key: string;
  /** 통과한 기대 결과의 번호 */
  passed: Set<number>;
  /** 액션이 실패함. 다시 확인해도 풀리지 않는다 */
  broken: boolean;
}

function touchedIn(events: RunEvent[]): Map<string, Touched> {
  const touched = new Map<string, Touched>();
  let submitted: Plan | undefined;
  /** 지금 승인된 계획의 케이스. 할 일과 기대 결과가 그대로면 앞 계획의 판정을 이어받는다 */
  let cases = new Map<string, Going>();
  /** 액션을 시작했을 때의 케이스. 끝나기 전에 계획이 바뀌어도 그때의 계획이 실패한 것이다 */
  const actions = new Map<string, Going | undefined>();
  for (const e of events) {
    if (e.type === 'plan_submitted') submitted = e.plan;
    if (e.type === 'plan_approved') {
      const before = cases;
      cases = new Map(submitted?.cases.map((plan) => {
        const [key, old] = [caseKey(plan), before.get(plan.id)];
        return [plan.id, old?.key === key ? Object.assign(old, { plan }) : { plan, key, passed: new Set(), broken: false }];
      }));
    }
    if (e.type === 'action_requested') actions.set(e.actionId, cases.get(e.request.caseId));
    const c = e.type === 'action_requested' || e.type === 'action_done' ? actions.get(e.actionId) : 'caseId' in e && e.caseId !== undefined ? cases.get(e.caseId) : undefined;
    if (!c || NOT_TOUCHING.includes(e.type)) continue;
    const t: Touched = { title: c.plan.title, failedPlans: touched.get(c.plan.id)?.failedPlans ?? new Set() };
    touched.set(c.plan.id, t);
    const actionFailed = e.type === 'action_done' && !e.ok;
    if (actionFailed) c.broken = true;
    if (e.type === 'check_done') c.passed[e.verdict === 'pass' ? 'add' : 'delete'](e.index);
    if (actionFailed || (e.type === 'check_done' && e.verdict === 'fail')) t.failedPlans.add(planPrint(c.plan));
    else if (e.type === 'check_done' && !c.broken && c.plan.expectations.every((_, i) => c.passed.has(i))) t.failedPlans.delete(planPrint(c.plan));
  }
  return touched;
}

/** 결과는 상태 계산이 낸 것을 그대로 옮긴다. 새로 판정하지 않는다 */
export function digestOf(view: RunView, events: RunEvent[]): RunDigest {
  const { runId, startedAt, phase, config } = view;
  sound(given(config.name) && Array.isArray(config.hosts) && config.hosts.every(given));
  const at = new Date(startedAt).toISOString();
  const failed = new Map(view.priorFailures.map((f) => [f.caseId, f.caseTitle]));
  const touched = touchedIn(events);
  const failNotes = (id: string, why: string): string[] => [why, ...(view.priorFailures.every((f) => f.caseId !== id || f.passedLater) ? [PASSED_LATER] : [])];
  const cases: CaseDigest[] = [];
  const untouched: string[] = [];
  if (COUNTED.includes(phase)) {
    for (const c of view.cases) {
      const { id, title } = c;
      const before = failed.has(id);
      const plan = planPrint(c);
      if (!before && !touched.has(id)) {
        // 다 돌았다고 했어도 손대지 않았으면 돌리지 않은 것이다
        untouched.push(id);
      } else if (c.result === 'waiting' || c.result === 'running') {
        // 다만 앞선 계획에서 손댔으면 앞 주행의 결과로 돌아가지 않는다
        if (before) cases.push({ id, title, result: 'fail', notes: failNotes(id, RESET_FAILED), plan });
        else cases.push({ id, title, result: 'unchecked', notes: [RESET_HALFWAY], plan });
      } else {
        cases.push({ id, title, result: c.result, notes: [...passNotes(c), ...(before ? [FAILED_BEFORE] : [])], plan });
      }
    }
    for (const [id, title] of new Map([...[...touched].map(([k, t]) => [k, t.title] as const), ...failed])) {
      if (view.cases.some((c) => c.id === id)) continue;
      cases.push(failed.has(id) ? { id, title, result: 'fail', notes: failNotes(id, DROPPED_FAILED) } : { id, title, result: 'unchecked', notes: [DROPPED_HALFWAY] });
    }
    for (const c of cases) {
      const failedPlans = touched.get(c.id)?.failedPlans;
      if (failedPlans?.size) c.failedPlans = [...failedPlans];
    }
  }
  for (const c of [...view.cases, ...cases]) sound(CASE_ID.test(c.id) && given(c.title));
  const approved = view.approvedRevision > 0;
  const coverage = config.coverage === undefined ? undefined : parseCoverage(config.coverage);
  return {
    runId, name: config.name, startedAt: at, phase, hosts: [...new Set(config.hosts)].sort(), approved, cases, untouched,
    ...(config.unattended ? { unattended: true as const } : {}),
    ...(coverage && approved ? { coverage } : {}), // 승인되지 않은 목록은 쓰지 않는다. 요약은 메모리에 남으므로 싣지 않는다
  };
}

// ── 모아 보기 ─────────────────────────────────

/** 주행으로 가는 자리. current면 도구가 지금 들고 있는 주행이다 */
export interface RunRef {
  runId: string;
  startedAt: string;
  current?: true;
  unattended?: true;
}

export interface BoardRow {
  id: string;
  title: string;
  /** 마지막 주행의 계획서에서 제목이 달랐으면 그 제목 */
  runTitle?: string;
  result: BoardResult;
  notes: string[];
  /** 결과의 점에 테두리를 두를지 */
  flagged: boolean;
  /** 앞서 승인한 목록에는 있었음 */
  dropped?: true;
  /** 사람이 승인한 마지막 주행에서는 실패했고, 그 뒤의 결과는 무인 주행의 것임 */
  failedByPerson?: true;
  last?: RunRef & { name: string };
  /** 오래된 것부터. changed는 바로 앞에 돌린 것과 할 일이나 기대 결과가 다름, failedWithin은 그 주행의 앞선 계획에서 실패했음 */
  history: (RunRef & { result: RunResult; changed?: true; failedWithin?: true })[];
}

export interface Scope {
  /** 이름 없이 돌린 주행의 묶음이면 name과 approved가 없다 */
  name?: string;
  title?: string;
  source?: string;
  /** 이 목록을 승인한 주행 */
  approved?: RunRef;
  hosts?: string[];
  /** 사람이 승인한 목록이 없어, 무인 주행이 낸 목록을 쓴 것 */
  unconfirmed?: true;
  /** 사람이 승인한 목록 뒤에 무인 주행이 다른 목록을 냈고, 그것은 쓰지 않음 */
  ignoredList?: true;
  /** 마지막 결과가 무인 주행에서 나온 케이스의 수. 목록에 없는 케이스도 센다 */
  unattended: number;
  /** 결과를 센 주행의 수 */
  runs: number;
  /** 범위의 케이스 수. counts의 합과 같다 */
  total: number;
  counts: Record<BoardResult, number>;
  areas: { title: string; rows: BoardRow[] }[];
  /** 범위 목록에 없는 케이스. total에 들지 않는다 */
  extra: BoardRow[];
}

export interface CoverageBoard {
  scopes: Scope[];
  /** 기록이 깨졌거나 믿을 수 없어 읽지 못한 주행 */
  unread: number;
  /** 상한 때문에 보지 않은, 더 오래된 주행 */
  older: number;
  /** 지금 도는 주행이 있음 */
  running: boolean;
  /** 지금 주행이 아닌데 끝나지 않은 채 남은 주행 */
  unfinished: number;
}

/** 비밀값을 가리고 주소를 다듬는다. 밖으로 나가는 글은 모두 이것을 지난다 */
export type Safe = (s: string) => string;

export interface Digests {
  /** 새것이 앞이다 */
  runs: RunDigest[];
  /** 읽지 못한 주행의 번호. 번호의 순서가 연 순서다 */
  unread: string[];
  older: number;
}

interface Did {
  run: RunDigest;
  c: CaseDigest;
}

/** 케이스마다 돌린 기록. 새것이 앞이다 */
function didIn(runs: RunDigest[]): Map<string, Did[]> {
  const did = new Map<string, Did[]>();
  for (const run of runs) for (const c of run.cases) did.set(c.id, [...(did.get(c.id) ?? []), { run, c }]);
  return did;
}

/** 최근 결과의 자리. 무인 주행의 판단 대기는 아무도 판단하지 않으므로, 그것들 바로 앞에 같은 계획을 사람이 판단한 결과가 있으면 그것을 둔다 */
function latestAt(all: Did[]): number {
  const at = all.findIndex((d) => !d.run.unattended || d.c.result !== 'needs_human');
  const judged = all[at];
  return judged && !judged.run.unattended && judged.c.plan === all[0]!.c.plan && (judged.c.result === 'pass' || judged.c.result === 'fail') ? at : 0;
}

/** 사람이 승인한 마지막 주행에서 실패했는지. 무인 주행의 통과로는 풀리지 않는다 */
const failedByPerson = (all: Did[]): boolean => all.find((d) => !d.run.unattended)?.c.result === 'fail';

/** 실패로 셀 케이스의 수 */
const failedIn = (runs: RunDigest[]): number => [...didIn(runs).values()].filter((all) => all[latestAt(all)]!.c.result === 'fail' || failedByPerson(all)).length;

/** 그 이름으로 승인한 목록들. 새것이 앞이다. 사람이 승인한 것이 하나라도 있으면 무인 주행의 것은 뺀다 */
function approvedLists(runs: RunDigest[], name: string): { run: RunDigest; list: CoverageList }[] {
  const all = runs.flatMap((run) => (run.coverage?.name === name ? [{ run, list: run.coverage }] : []));
  const confirmed = all.filter(({ run }) => !run.unattended);
  return confirmed.length > 0 ? confirmed : all;
}

export async function buildBoard({ runs, unread, older }: Digests, current: string | undefined, safe: Safe): Promise<CoverageBoard> {
  const breathe = breather();
  const counted = (r: RunDigest): boolean => COUNTED.includes(r.phase);
  const ref = (r: RunDigest): RunRef => ({ runId: r.runId, startedAt: r.startedAt, ...(r.runId === current ? { current: true as const } : {}), ...(r.unattended ? { unattended: true as const } : {}) });
  const groups = new Map<string, RunDigest[]>();
  for (const r of runs.filter((x) => x.approved)) {
    const key = JSON.stringify(r.coverage ? r.coverage.name : r.hosts);
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }

  const scopes: Scope[] = [];
  for (const group of groups.values()) {
    const { coverage, hosts } = group[0]!;
    const lists = coverage ? approvedLists(group, coverage.name) : [];
    const latest = lists[0];
    const ran = group.filter(counted);
    const did = didIn(ran);
    if (did.size === 0 && !latest) continue;
    /** 그 케이스가 계획에 있던 가장 최근 주행에서 손대지 않았는지 */
    const idleLast = new Map<string, boolean>();
    for (const r of ran) for (const [ids, idle] of [[r.cases.map((c) => c.id), false], [r.untouched, true]] as const) for (const id of ids) if (!idleLast.has(id)) idleLast.set(id, idle);

    const rowOf = async (id: string, listed?: string): Promise<BoardRow> => {
      await breathe();
      const all = did.get(id) ?? [];
      const at = all.length > 0 ? latestAt(all) : 0;
      const last = all[at];
      const untouched = idleLast.get(id) ? [UNTOUCHED] : [];
      if (!last) return { id: safe(id), title: safe(listed!), result: 'none', notes: untouched, flagged: false, history: [] };
      const { run, c } = last;
      const canJudge = run.runId === current && run.phase !== 'finalized';
      // 계획에서 빠진 결과에는 견줄 계획이 없으므로, 견줄 수 있는 가장 가까운 앞 주행을 본다
      const changedAt = (i: number): boolean => {
        const now = all[i]!.c.plan;
        const before = all.slice(i + 1).find((h) => h.c.plan !== undefined)?.c.plan;
        return now !== undefined && before !== undefined && now !== before;
      };
      const shown = all.slice(at, at + HISTORY).map((h) => h.c);
      // 이 주행 안의 실패는 결과의 글에 이미 있으므로 앞 주행의 것만 본다
      const failure = shown.some((h, i) => i > 0 && h.failedPlans?.some((plan) => !shown.slice(0, i).some((x) => x.result === 'pass' && x.plan === plan)));
      const before = changedAt(at) ? all[at + 1]!.c.result : undefined;
      const personFailed = c.result !== 'fail' && failedByPerson(all);
      const doubts = [
        ...c.notes,
        ...(before ? [otherPlan(before)] : []),
        ...(c.result === 'pass' && failure && before !== 'fail' ? [OTHER_THAN_FAILED] : []),
        ...(listed === undefined && all[at + 1] && all[at + 1]!.c.title !== c.title ? [OTHER_TITLE] : []),
        ...(personFailed ? [FAILED_BY_PERSON] : []),
      ];
      const renamed = listed !== undefined && listed !== c.title;
      return {
        id: safe(id), title: safe(listed ?? c.title), result: c.result, flagged: doubts.length > 0 || renamed || (c.result === 'pass' && untouched.length > 0),
        ...(renamed ? { runTitle: safe(c.title) } : {}),
        notes: [...doubts, ...(c.result === 'needs_human' && !canJudge ? [run.unattended ? NOT_JUDGED : NO_MORE] : []), ...(run.phase === 'stopped' ? [STOPPED_RUN] : []), ...(at > 0 ? [ALONE_LATER] : []), ...untouched],
        ...(personFailed ? { failedByPerson: true as const } : {}),
        last: { ...ref(run), name: safe(run.name) },
        history: all.slice(0, HISTORY).map((h, i) => ({ ...ref(h.run), result: h.c.result, ...(changedAt(i) ? { changed: true as const } : {}), ...(h.c.notes.includes(FAILED_BEFORE) ? { failedWithin: true as const } : {}) })).reverse(),
      };
    };
    const rowsOf = async (cases: { id: string; title?: string }[]): Promise<BoardRow[]> => {
      const rows: BoardRow[] = [];
      for (const c of cases) rows.push(await rowOf(c.id, c.title));
      return rows;
    };

    const areas: Scope['areas'] = [];
    for (const a of latest?.list.areas ?? []) areas.push({ title: safe(a.title), rows: await rowsOf(a.cases) });
    const listed = new Set(latest?.list.areas.flatMap((a) => a.cases.map((c) => c.id)));
    const once = new Set(lists.flatMap(({ list }) => list.areas.flatMap((a) => a.cases.map((c) => c.id))));
    const rest = [...did.keys()].filter((id) => !listed.has(id)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    const others = await rowsOf(rest.map((id) => ({ id })));
    // 목록이 없으면 지금까지 돌린 케이스가 범위다
    if (!latest) areas.push({ title: '돌린 케이스', rows: others });
    const counts: Scope['counts'] = { pass: 0, fail: 0, unchecked: 0, needs_human: 0, none: 0 };
    const rows = areas.flatMap((a) => a.rows);
    for (const r of rows) counts[r.result]++;
    const extra = latest ? others.map((r, i) => (once.has(rest[i]!) ? { ...r, dropped: true as const } : r)) : [];
    const newest = group.find((r) => r.coverage);
    scopes.push({
      ...(latest ? {
        name: safe(latest.list.name), title: safe(latest.list.title), approved: ref(latest.run),
        ...(latest.list.source === undefined ? {} : { source: safe(latest.list.source) }),
        ...(latest.run.unattended ? { unconfirmed: true as const } : {}),
        ...(newest!.unattended && !isDeepStrictEqual(newest!.coverage, latest.list) ? { ignoredList: true as const } : {}),
      } : { hosts: hosts.map(safe) }),
      runs: ran.length, total: rows.length, counts, areas, extra,
      unattended: [...rows, ...extra].filter((r) => r.last?.unattended).length,
    });
  }
  const going = runs.filter((r) => !counted(r));
  return { scopes, unread: unread.length, older, running: going.some((r) => r.runId === current), unfinished: going.filter((r) => r.runId !== current).length };
}

// ── 승인 화면 ─────────────────────────────────

type Named = { id: string; title: string };

/** 같은 이름으로 지난번에 승인한 목록과 견준 것 */
export interface CoverageChange {
  /** 지난번에 승인한 주행을 연 시각. 처음 쓰는 이름이면 없다 */
  since?: string;
  added: Named[];
  removed: Named[];
  renamed: (Named & { before: string })[];
  /** 대상 주소가 겹치는, 다른 이름으로 승인한 목록 */
  others: OtherList[];
  /** 같은 이름의 목록을, 견준 주행 뒤에 무인 주행이 쓴 적이 있음. 사람이 승인한 것이 아니라 견주지 않는다 */
  unattended?: true;
  unread: number;
  older: number;
  /** 읽지 못한 주행 가운데 견준 주행보다 새로운 것. 견줄 것이 없으면 모두다 */
  newer: number;
  /** 사람이 확인했다고 눌러야 승인할 수 있음 */
  confirm: boolean;
}

export interface OtherList {
  name: string;
  title: string;
  total: number;
  /** 가장 최근 결과가 실패인 케이스의 수. 목록에서 뺀 케이스도 세므로 모아 보기의 범위 버튼에 적힌 수와 같다 */
  failed: number;
  /** 견준 주행을 승인할 때에는 없던 목록. 이런 것이 있을 때만 확인을 요구한다 */
  fresh: boolean;
  /** 무인 주행에서만 쓴 목록 */
  unattended?: true;
}

/** 범위 목록 없이 연 주행의 승인 화면에 보일 것 */
export interface WithoutList {
  change?: CoverageChange | 'failed';
}

/** 승인 화면에 보일 범위 목록. change가 없으면 아직 견주는 중이고, failed면 견주지 못했다 */
export interface CoverageReview extends CoverageList {
  total: number;
  /** 이 계획서가 도는, 목록의 케이스 수 */
  planned: number;
  /** 계획서에는 있는데 목록에 없는 케이스 */
  unlisted: Named[];
  /** 계획서의 제목이 목록과 다른 케이스. before가 목록의 제목 */
  retitled: (Named & { before: string })[];
  change?: CoverageChange | 'failed';
}

const cleaned = (l: CoverageList, safe: Safe): CoverageList => ({
  name: safe(l.name), title: safe(l.title), ...(l.source === undefined ? {} : { source: safe(l.source) }),
  areas: l.areas.map((a) => ({ title: safe(a.title), cases: a.cases.map((c) => ({ id: safe(c.id), title: safe(c.title) })) })),
});

const renamedIn = (before: Named[], now: Named[]): (Named & { before: string })[] => {
  const titles = new Map(before.map((c) => [c.id, c.title]));
  return now.flatMap((c) => (titles.has(c.id) && titles.get(c.id) !== c.title ? [{ ...c, before: titles.get(c.id)! }] : []));
};
const missingFrom = (other: Named[], cases: Named[]): Named[] => {
  const ids = new Set(other.map((c) => c.id));
  return cases.filter((c) => !ids.has(c.id)).map(({ id, title }) => ({ id, title }));
};

export type Previous = Pick<CoverageChange, 'unread' | 'older' | 'newer' | 'others' | 'unattended'> & {
  /** 견줄 주행. 목록 없이 연 주행이면 list가 없다 */
  last?: { list?: CoverageList; at: string };
};

/** 같은 사이트로 갈 수 있는 대상 주소인지. 이 컴퓨터를 가리키는 이름은 모두 같은 것으로 본다 */
function meet(a: string[], b: string[]): boolean {
  const plain = (hosts: string[]): string[] => hosts.map((h) => (pointsHere(h) ? 'localhost' : h.toLowerCase()));
  const covers = (p: string, h: string): boolean => p === h || (p.startsWith('*.') && h.endsWith(p.slice(1)));
  return plain(a).some((x) => plain(b).some((y) => covers(x, y) || covers(y, x)));
}

/** 이 주행 말고, 같은 이름의 목록을 마지막으로 승인한 주행. 이름이 없으면 같은 대상 주소에서 목록 없이 승인한 주행이다 */
export function previousList({ runs, unread, older }: Digests, { name, hosts }: { name?: string; hosts: string[] }, except: string): Previous {
  const approved = runs.filter((r) => r.approved && r.runId !== except);
  const near = approved.filter((r) => meet(r.hosts, hosts));
  // 무인 주행의 목록은 사람이 본 적이 없으므로 기준으로 삼지 않는다. 무인 주행으로 범위를 줄여 두고 확인을 피할 수 있다
  const last = (name === undefined ? near : approved).find((r) => !r.unattended && r.coverage?.name === name);
  const alone = name !== undefined && approved.some((r) => r.unattended && r.coverage?.name === name && (!last || r.runId > last.runId));
  const names = new Set(near.flatMap((r) => (r.coverage && r.coverage.name !== name ? [r.coverage.name] : [])));
  const missed = unread.filter((id) => id !== except);
  // 견준 주행을 승인할 때 이미 있었고 주소도 겹쳤으면, 사람이 그때 본 것이다
  const shown = new Set(last ? approved.filter((r) => r.runId < last.runId && meet(r.hosts, last.hosts)).map((r) => r.coverage?.name) : []);
  return {
    unread: missed.length, older, newer: missed.filter((id) => !last || id > last.runId).length,
    others: [...names].map((other) => {
      const { list, run } = approvedLists(approved, other)[0]!;
      return { name: list.name, title: list.title, total: list.areas.reduce((n, a) => n + a.cases.length, 0), failed: failedIn(approved.filter((r) => r.coverage?.name === other)), fresh: !shown.has(other), ...(run.unattended ? { unattended: true as const } : {}) };
    }),
    ...(alone ? { unattended: true as const } : {}),
    ...(last ? { last: { at: last.startedAt, ...(last.coverage ? { list: last.coverage } : {}) } } : {}),
  };
}

/** cases는 이번 목록의 케이스. 목록 없이 열었으면 없다 */
function changeOf({ last, unread, older, newer, others, unattended }: Previous, cases: Named[] | undefined, safe: Safe): CoverageChange {
  const before = cases && last?.list ? cleaned(last.list, safe).areas.flatMap((a) => a.cases) : undefined;
  const [added, removed, renamed] = cases && before ? [missingFrom(before, cases), missingFrom(cases, before), renamedIn(before, cases)] : [[], [], []];
  return {
    ...(last ? { since: last.at } : {}), added, removed, renamed, unread, older, newer, ...(unattended ? { unattended } : {}),
    others: others.map((o) => ({ ...o, name: safe(o.name), title: safe(o.title) })),
    confirm: removed.length + renamed.length + newer > 0 || others.some((o) => o.fresh) || (!last && (older > 0 || unattended === true)),
  };
}

export const withoutListOf = (previous: Previous | 'failed' | undefined, safe: Safe): WithoutList =>
  (previous === undefined ? {} : { change: previous === 'failed' ? previous : changeOf(previous, undefined, safe) });

export function reviewOf(list: CoverageList, plan: Plan, previous: Previous | 'failed' | undefined, safe: Safe): CoverageReview {
  const now = cleaned(list, safe);
  const cases = now.areas.flatMap((a) => a.cases);
  const planned = plan.cases.map((c) => ({ id: safe(c.id), title: safe(c.title) }));
  const unlisted = missingFrom(cases, planned);
  const change = typeof previous === 'object' ? changeOf(previous, cases, safe) : previous;
  return { ...now, total: cases.length, planned: planned.length - unlisted.length, unlisted, retitled: renamedIn(cases, planned), ...(change === undefined ? {} : { change }) };
}
