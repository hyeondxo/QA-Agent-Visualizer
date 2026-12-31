import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { startDemo } from '../../demo/server.js';
import type { Demo } from '../../demo/server.js';
import type { ActionRequest } from '../../src/core/types.js';
import { StoppedError } from '../../src/engine/engine.js';
import type { LaunchOptions, PerformOptions, PerformResult, SnapElement } from '../../src/engine/engine.js';
import { PlaywrightEngine } from '../../src/engine/playwright.js';
import { tempDir } from '../daemon/helpers.js';

export interface Outside {
  url: string;
  port: number;
  hits: string[];
  close(): void;
}

/** 대상 주소 목록 밖의 서버. 요청이 하나라도 닿으면 hits에 남는다 */
export async function startOutside(): Promise<Outside> {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(req.url!);
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end('<p>바깥 화면</p>');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return { url: `http://localhost:${port}`, port, hits, close: () => (server.close(), server.closeAllConnections()) };
}

/** 파일마다 보이지 않는 브라우저 하나를 띄워 함께 쓴다 */
export function useEngine(denyPorts: () => number[] = () => [], over: Partial<LaunchOptions> = {}) {
  const s = { engine: undefined as unknown as PlaywrightEngine, demo: undefined as unknown as Demo, blocked: [] as string[], closed: 0 };
  beforeAll(async () => {
    s.demo = await startDemo();
    s.engine = await launchEngine(s, denyPorts(), over);
  });
  beforeEach(() => void (s.blocked.length = 0));
  afterAll(async () => {
    await s.engine?.close();
    await s.demo?.close();
  });
  const signal = new AbortController().signal;
  const perform = (req: Partial<ActionRequest> & Pick<ActionRequest, 'kind'>, o: Partial<PerformOptions> = {}): Promise<PerformResult> =>
    s.engine.perform({ caseId: '1', step: 0, say: '시험', ...req }, { beforeInput() {}, resumed: async () => {}, signal, ...o });
  const open = (path: string): Promise<PerformResult> => perform({ kind: 'goto', url: path.startsWith('http') ? path : `${s.demo.appUrl}/${path}` });
  const find = async (role: string, name: string | RegExp): Promise<SnapElement> => {
    const { elements } = await s.engine.snapshot();
    const found = elements.find((e) => e.role === role && (typeof name === 'string' ? e.name === name : name.test(e.name)));
    if (!found) throw new Error(`없는 요소: ${role} ${String(name)} / ${JSON.stringify(elements)}`);
    return found;
  };
  return { s, signal, perform, open, find };
}

export async function launchEngine(s: { blocked: string[]; closed: number }, denyPorts: number[] = [], over: Partial<LaunchOptions> = {}): Promise<PlaywrightEngine> {
  const engine = new PlaywrightEngine(1000);
  await engine.launch({
    profileDir: tempDir(), hosts: ['127.0.0.1'], denyPorts, headless: true,
    onBlocked: (url) => s.blocked.push(url),
    onClosed: () => s.closed++,
    onDialog() {}, ...over,
  });
  return engine;
}

/** 관문이 n번째에 멈춘 것을 흉내 낸다 */
export function stopAt(n: number): { beforeInput(): void; count(): number } {
  let count = 0;
  return {
    beforeInput: () => {
      if (++count >= n) throw new StoppedError('멈춤');
    },
    count: () => count,
  };
}
