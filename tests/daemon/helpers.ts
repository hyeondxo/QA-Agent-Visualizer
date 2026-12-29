import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { EventLog } from '../../src/core/events.js';
import { runDir } from '../../src/core/paths.js';
import { MemorySecretStore } from '../../src/core/secrets.js';
import type { ActionRequest, RunConfig, RunEvent } from '../../src/core/types.js';
import { RunController } from '../../src/daemon/run.js';
import type { AgentErrorCode, RunOptions } from '../../src/daemon/run.js';
import { FakeEngine } from '../../src/engine/fake.js';
import { tempDir } from '../temp.js';

export const SECRET = 'S3cret!x';
export const plan = {
  title: '연습',
  cases: [
    {
      id: '1',
      title: '로그인',
      steps: ['비밀번호 입력', '로그인 누르기'],
      expectations: [
        { text: '환영', verify: 'program', how: { kind: 'text', value: '환영합니다' } },
        { text: '안내', verify: 'agent', basis: '안내 문구' },
        { text: '어색하지 않음', verify: 'human' },
      ],
    },
    { id: '2', title: '보기', steps: ['보기'], expectations: [{ text: '보기 좋음', verify: 'human' }] },
  ],
};
export const click: ActionRequest = { caseId: '1', step: 1, say: '로그인 누르기', kind: 'click', ref: 'e2' };
export const fillSecret: ActionRequest = {
  caseId: '1', step: 0, say: '비밀번호 입력', kind: 'fill', ref: 'e1', secretName: 'qa-password',
};

export { tempDir };

/** 시험마다 데이터 폴더를 새 임시 폴더로 바꾼다 */
export function isolateHome(): void {
  beforeEach(() => void vi.stubEnv('QAV_HOME', tempDir()));
  afterEach(() => void vi.unstubAllEnvs());
}

export function options(dwellMs = 0, config: Partial<RunConfig> = {}) {
  const secrets = new MemorySecretStore();
  secrets.set('qa-password', SECRET, ['127.0.0.1']);
  return {
    runId: 'r1',
    config: { name: '연습', hosts: ['127.0.0.1'], profile: 'default', accounts: ['demo'], ...config } as RunConfig,
    engine: new FakeEngine(),
    log: new EventLog(join(runDir('r1'), 'events.jsonl')),
    secrets,
    dwellMs,
    ownPorts: [] as number[],
    onChange: () => {},
  } satisfies RunOptions;
}

export function setup(dwellMs = 0, config: Partial<RunConfig> = {}) {
  const o = options(dwellMs, config);
  const run = new RunController(o);
  return { ...o, run, events: (): RunEvent[] => o.log.readAll(), types: () => o.log.readAll().map((e) => e.type) };
}

export function approved(dwellMs = 0, config: Partial<RunConfig> = {}) {
  const s = setup(dwellMs, config);
  s.run.approve(s.run.submitPlan(plan).revision);
  return s;
}

/** 다른 곳에서 값이 바뀌어 보관함을 다시 읽어야 하는데, value밖에 읽히지 않는 상황 */
export function unreadable(secrets: MemorySecretStore, value?: string): void {
  const list = secrets.list.bind(secrets);
  vi.spyOn(secrets, 'get').mockReturnValue(value);
  vi.spyOn(secrets, 'list').mockImplementation(() => list().map((s) => ({ ...s, stamp: '바뀐 값' })));
}

export const code = (c: AgentErrorCode) => expect.objectContaining({ code: c });
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** 엔진이 이 메서드를 부를 때까지 기다린다 */
export const called = (engine: FakeEngine, method: 'point' | 'perform' | 'snapshot' | 'check' | 'screenshot' | 'visibleText' | 'fieldValues') => {
  const spy = vi.spyOn(engine, method);
  return () => vi.waitFor(() => expect(spy).toHaveBeenCalled(), { interval: 1 });
};
export const shots = () => readdirSync(runDir('r1')).filter((f) => f.endsWith('.png'));
export const recorded = (runId = 'r1') => readFileSync(join(runDir(runId), 'events.jsonl'), 'utf8');
/** 케이스 2의 사람 판단 장면 */
export const sceneOf = (run: RunController): number | undefined => run.view().cases[1]!.expectations[0]!.scene;

/** 표의 이름과 값을 읽는다 */
export function cells(markdown: string): Record<string, string> {
  const rows = markdown.split('\n').map((l) => l.split(/(?<!\\)\|/).slice(1, -1).map((s) => s.trim()));
  return Object.fromEntries(rows.flatMap((r, i) => (rows[i + 1]?.[0] === '---' ? r.map((name, n) => [name, rows[i + 2]![n]!]) : [])));
}
