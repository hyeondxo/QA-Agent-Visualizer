import { request } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import { resolve } from 'node:path';
import { afterEach } from 'vitest';
import { MemorySecretStore } from '../../src/core/secrets.js';
import { startDaemon } from '../../src/daemon/main.js';
import type { Daemon, DaemonOptions } from '../../src/daemon/main.js';
import { FakeEngine } from '../../src/engine/fake.js';
import { SECRET } from './helpers.js';

export const config = { name: '연습', hosts: ['127.0.0.1'], profile: 'default', accounts: ['demo'] };

export interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  body: any;
  text: string;
}

/** fetch는 Host를 바꾸거나 주소의 ..을 그대로 보낼 수 없어 직접 보낸다 */
export function send(port: number, method: string, path: string, o: { headers?: Record<string, string>; body?: unknown; raw?: string; signal?: AbortSignal } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const data = o.raw ?? (o.body === undefined ? undefined : JSON.stringify(o.body));
    const headers = { ...(data === undefined ? {} : { 'content-type': 'application/json' }), ...o.headers };
    // 쉬던 연결을 다시 쓰면 서버가 닫은 것을 만날 수 있어 매번 새로 잇는다
    const req = request({ agent: false, host: '127.0.0.1', port, method, path, headers, signal: o.signal }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        const json = /json/.test(res.headers['content-type'] ?? '');
        resolve({ status: res.statusCode!, headers: res.headers, text, body: json ? JSON.parse(text) : undefined });
      });
    });
    req.on('error', reject);
    req.end(data);
  });
}

const running = new Set<Daemon>();
afterEach(async () => {
  for (const d of running) await d.close();
  running.clear();
});

/** 가짜 엔진으로 프로세스 안에서 데몬을 띄운다 */
export async function daemon(o: DaemonOptions = {}) {
  const engines: FakeEngine[] = [];
  const secrets = new MemorySecretStore();
  secrets.set('qa-password', SECRET, ['127.0.0.1']);
  const d = await startDaemon({
    engineFor: () => {
      engines.push(new FakeEngine());
      return engines.at(-1)!;
    },
    secrets, dwellMs: 0, panel: false, headless: true, holdMs: 60, staticDir: resolve('dist/ui'), ...o,
  });
  running.add(d);
  const close = async (): Promise<void> => {
    running.delete(d);
    await d.close();
  };
  const agent = (path: string, body?: unknown, signal?: AbortSignal): Promise<Reply> =>
    send(d.port, body === undefined ? 'GET' : 'POST', `/agent/${path}`, { headers: { 'x-qav-agent': d.agentToken }, body, signal });
  const ui = (path: string, body?: unknown): Promise<Reply> =>
    send(d.port, body === undefined ? 'GET' : 'POST', `/ui/${path}`, { headers: { 'x-qav-ui': d.uiToken }, body });
  return { d, close, agent, ui, secrets, engines, engine: () => engines.at(-1)! };
}

/** 계획서를 승인받은 주행까지 연다 */
export async function driving(plan: unknown, o: DaemonOptions = {}) {
  const s = await daemon(o);
  await s.agent('start', { config });
  await s.agent('plan', { plan });
  await s.ui('approve', { revision: 1 });
  return s;
}
