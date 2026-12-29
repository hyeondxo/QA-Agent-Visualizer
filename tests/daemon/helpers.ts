import { mkdtempSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { EventLog } from '../../src/core/events.js';
import { runDir } from '../../src/core/paths.js';
import { MemorySecretStore } from '../../src/core/secrets.js';
import type { ActionRequest, RunConfig, RunEvent } from '../../src/core/types.js';
import { RunController } from '../../src/daemon/run.js';
import type { AgentErrorCode, RunOptions } from '../../src/daemon/run.js';
import { FakeEngine } from '../../src/engine/fake.js';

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

export const tempDir = (): string => realpathSync.native(mkdtempSync(join(tmpdir(), 'qav-test-')));

/** 시험마다 데이터 폴더를 새 임시 폴더로 바꾼다 */
export function isolateHome(): void {
  beforeEach(() => void vi.stubEnv('QAV_HOME', tempDir()));
  afterEach(() => void vi.unstubAllEnvs());
}

export function options(dwellMs = 0, config: Partial<RunConfig> = {}) {
  const secrets = new MemorySecretStore();
  secrets.set('qa-password', SECRET);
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

export const code = (c: AgentErrorCode) => expect.objectContaining({ code: c });
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const shots = () => readdirSync(runDir('r1')).filter((f) => f.endsWith('.png'));
export const recorded = () => readFileSync(join(runDir('r1'), 'events.jsonl'), 'utf8');
