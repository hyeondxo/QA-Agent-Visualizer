import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runDir } from '../../src/core/paths.js';
import type { CoverageList, Expectation, Plan, PlanCase, RunConfig, RunEventBody, Verdict } from '../../src/core/types.js';

/** 지어낸 주행의 기록. 규칙마다 필요한 사건만 적는다 */
export const PROGRAM: Expectation = { text: '환영', verify: 'program', how: { kind: 'text', value: '환영합니다' } };
export const HUMAN: Expectation = { text: '보기 좋음', verify: 'human' };
export const kase = (id: string, over: Partial<PlanCase> = {}): PlanCase => ({ id, title: `케이스 ${id}`, steps: ['누르기'], expectations: [PROGRAM], ...over });
export const planOf = (...cases: PlanCase[]): Plan => ({ title: '연습', cases });
export const listOf = (name: string, ids: string[], over: Partial<CoverageList> = {}): CoverageList => ({
  name, title: `목록 ${name}`, areas: [{ title: '영역', cases: ids.map((id) => ({ id, title: `케이스 ${id}` })) }], ...over,
});

export const approve = (plan: Plan, revision = 1): RunEventBody[] => [{ type: 'plan_submitted', plan, revision }, { type: 'plan_approved', revision }];
export const check = (caseId: string, verdict: Verdict, index = 0): RunEventBody => ({ type: 'check_done', caseId, index, verdict, judge: 'program' });
let actions = 0;
export const act = (caseId: string): RunEventBody[] => {
  const actionId = `a${++actions}`;
  return [
    { type: 'action_requested', actionId, request: { caseId, step: 0, say: '누르기', kind: 'click', ref: 'e1' } },
    { type: 'action_done', actionId, ok: true, url: 'http://127.0.0.1/secret-page' },
  ];
};
/** 액션 하나를 하고 판정까지 한 케이스 */
export const did = (caseId: string, verdict: Verdict): RunEventBody[] => [...act(caseId), check(caseId, verdict)];
export const DONE: RunEventBody[] = [{ type: 'agent_done' }, { type: 'finalized' }];

/** at에 연 주행의 기록을 쓴다. 번호를 돌려준다 */
export function writeRun(at: string, bodies: RunEventBody[], config: Partial<RunConfig> = {}): string {
  const start = Date.parse(at);
  const runId = `${new Date(start).toISOString().replace(/[-:Z]/g, '').replace(/[T.]/g, '-')}-abcdef`;
  const first: RunEventBody = { type: 'run_started', runId, config: { name: `주행 ${at.slice(0, 10)}`, hosts: ['127.0.0.1'], profile: 'default', accounts: [], ...config } };
  mkdirSync(runDir(runId), { recursive: true });
  writeFileSync(join(runDir(runId), 'events.jsonl'), [first, ...bodies].map((b, i) => `${JSON.stringify({ at: new Date(start + i * 1000).toISOString(), ...b })}\n`).join(''));
  return runId;
}
