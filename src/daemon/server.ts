import { lstat, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { runDir } from '../core/paths.js';
import { SecretUnavailableError } from '../core/redact.js';
import type { ActionRequest, RunConfig, Verdict } from '../core/types.js';
import { version } from '../core/version.js';
import { agentAllowed, newToken, trustedOrigin, uiAllowed } from './auth.js';
import { AgentError, bad } from './errors.js';
import type { RunHost } from './host.js';
import { hasRun } from './past.js';
import type { HumanAnswer, RunController, StepOf } from './run.js';

/** 오래 기다리는 호출은 이만큼마다 "아직"이라고 답하고, 부른 쪽이 다시 부른다 */
const HOLD_MS = 25_000;
const MAX_BODY = 64 * 1024;
/** 테스트 범위 목록(256KB까지)이 함께 온다 */
const MAX_START_BODY = 300 * 1024;
const MAX_PLAN_BODY = 1024 * 1024 + 1024;
/** 넘친 본문도 여기까지는 받아서 버린다. 받지 않고 끊으면 부른 쪽이 까닭을 읽지 못한다 */
const MAX_DISCARD = 16 * 1024 * 1024;
const MAX_LISTENERS = 20;
/** 화면에 살아 있다고 알리는 간격 */
const BEAT_MS = 4_000;
const TYPES: Record<string, string> = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8' };

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

type Body = Record<string, unknown>;
type FieldType = 'string' | 'number' | 'object' | 'any';
/** 이름 뒤에 ?가 붙으면 없어도 된다 */
type Shape = Record<string, FieldType>;
/** 계획의 어느 줄을 하는 것인지 */
const STEP: Shape = { 'caseId?': 'string', 'step?': 'number' };
const stepOf = (b: Body): StepOf => ({ caseId: b.caseId as string | undefined, step: b.step as number | undefined });
type Handler = (body: Body, signal: AbortSignal) => unknown;
interface Route {
  shape?: Shape;
  maxBody?: number;
  run: Handler;
  /** 응답이 부른 쪽으로 다 나간 뒤에 부른다 */
  sent?(reply: unknown): void;
}

export interface ServerOptions {
  /** 포트를 얻은 뒤에 부른다. 그 포트를 알아야 전용 브라우저가 이 서버로 오는 것을 막을 수 있다 */
  hostFor(o: { port: number; uiToken: string }): RunHost;
  staticDir: string;
  holdMs?: number;
  beatMs?: number;
}

export interface Server {
  port: number;
  agentToken: string;
  uiToken: string;
  host: RunHost;
  close(): Promise<void>;
}

/** 받은 것이 정한 모양인지 본다. 받은 글은 문구에 넣지 않는다 */
function checked(body: unknown, shape: Shape): Body {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw bad('요청의 모양이 틀렸습니다');
  const names = new Map(Object.entries(shape).map(([k, type]) => [k.replace('?', ''), { type, optional: k.endsWith('?') }]));
  if (Object.keys(body).some((k) => !names.has(k))) throw bad(`모르는 값이 있습니다. 쓸 수 있는 것: ${[...names.keys()].join(', ')}`);
  for (const [name, { type, optional }] of names) {
    const value = (body as Body)[name];
    if (value === undefined) {
      if (!optional) throw bad(`${name}이(가) 있어야 합니다`);
    } else if (type === 'object' ? typeof value !== 'object' || value === null || Array.isArray(value) : type !== 'any' && typeof value !== type) {
      throw bad(`${name}의 모양이 틀렸습니다`);
    }
  }
  return body as Body;
}

async function readBody(req: IncomingMessage, max: number): Promise<unknown> {
  if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) throw new HttpError(400, 'bad_request', '본문은 JSON이어야 합니다');
  const tooLarge = new HttpError(413, 'too_large', '본문이 너무 큽니다');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_DISCARD) throw tooLarge;
    if (size <= max) chunks.push(chunk);
  }
  if (size > max) throw tooLarge;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new HttpError(400, 'bad_request', '본문은 JSON이어야 합니다');
  }
}

/** 127.0.0.1에서만 듣는다 */
export async function startServer(o: ServerOptions): Promise<Server> {
  const holdMs = o.holdMs ?? HOLD_MS;
  const beatMs = o.beatMs ?? BEAT_MS;
  const agentToken = newToken();
  const uiToken = newToken();
  let host: RunHost | undefined;
  let port = 0;
  let listeners = 0;

  const run = (): RunController => {
    const current = host!.current();
    if (!current) throw new AgentError('no_run', '열린 주행이 없습니다. qav start로 먼저 열어 주세요');
    return current;
  };
  const hold = (body: Body): number => Math.min((body.timeoutMs as number | undefined) ?? holdMs, holdMs);

  const agent: Record<string, Route> = {
    'GET ping': { run: () => ({ pid: process.pid, version: version() }) },
    'GET status': { run: () => host!.current()?.status() ?? null },
    'GET report': { run: () => run().report() },
    'POST panel': { shape: {}, run: async () => (await host!.openPanel(), { opened: true }) },
    'POST start': {
      shape: { config: 'object' },
      maxBody: MAX_START_BODY,
      run: async (b) => {
        const { runId } = (await host!.start(b.config as unknown as RunConfig)).glance;
        return { runId, runDir: runDir(runId) };
      },
    },
    'POST plan': { shape: { plan: 'any' }, maxBody: MAX_PLAN_BODY, run: (b) => run().submitPlan(b.plan) },
    'POST plan/wait': {
      shape: { 'timeoutMs?': 'number' },
      run: async (b) => {
        const answer = await run().waitPlan(hold(b));
        return answer.status === 'timeout' ? { status: 'waiting' } : answer;
      },
    },
    'POST snapshot': { shape: STEP, run: (b, signal) => run().snapshot({ ...stepOf(b), signal }) },
    'POST act': { shape: { request: 'object' }, run: (b, signal) => run().act(b.request as ActionRequest, { signal }) },
    'POST check': {
      shape: { caseId: 'string', index: 'number', 'verdict?': 'string', 'reason?': 'string' },
      run: (b, signal) => {
        const given = b.verdict !== undefined || b.reason !== undefined;
        return run().check(b.caseId as string, b.index as number, given ? { verdict: b.verdict as Verdict | 'unchecked', reason: b.reason as string } : undefined, { signal });
      },
    },
    'POST case-end': { shape: { caseId: 'string' }, run: async (b, signal) => ({ ended: true, ...(await run().endCase(b.caseId as string, { signal })) }) },
    'POST flag': {
      shape: { caseId: 'string', 'ref?': 'string', 'text?': 'string' },
      run: (b, signal) => run().flag(b.caseId as string, { ref: b.ref as string | undefined, text: b.text as string | undefined }, { signal }),
    },
    'POST human': {
      shape: { ask: 'string', 'timeoutMs?': 'number', ...STEP },
      run: async (b, signal) => {
        const current = run();
        const until = Date.now() + hold(b);
        if (!(await current.requestHuman(b.ask as string, { ...stepOf(b), signal, timeoutMs: hold(b) }))) return { status: 'waiting' };
        return current.waitHuman(Math.max(0, until - Date.now()), { signal });
      },
      // 끊긴 명령에 준 답을 전한 것으로 치면 사람의 답이 사라진다
      sent: (reply) => void ((reply as HumanAnswer).status === 'answered' && host!.current()?.humanDelivered()),
    },
    'POST done': {
      shape: { 'note?': 'string', 'timeoutMs?': 'number' },
      run: async (b) => {
        const current = run();
        current.agentDone(b.note as string | undefined);
        const { finalized, closed } = await current.waitFinalized(hold(b));
        return finalized || closed ? { status: finalized ? 'finalized' : 'closed', ...(await current.report()) } : { status: 'waiting' };
      },
    },
  };

  /** 버튼 하나. 누른 뒤의 상태는 사건 흐름으로 간다 */
  const button = (shape: Shape, press: (run: RunController, b: Body) => void): Route => ({ shape, run: (b) => (press(run(), b), { ok: true }) });
  const ui: Record<string, Route> = {
    'GET state': { run: () => host!.uiState() },
    'GET runs': { run: () => host!.runs() },
    'GET coverage': { run: () => host!.board() },
    'POST record': { shape: {}, run: async () => (await host!.openRecord('record'), { ok: true }) },
    'POST coverage': { shape: {}, run: async () => (await host!.openRecord('coverage'), { ok: true }) },
    'POST approve': button({ revision: 'number' }, (r, b) => r.approve(b.revision as number)),
    'POST return': button({ memo: 'string' }, (r, b) => r.returnPlan(b.memo as string)),
    'POST pause': button({}, (r) => r.pause()),
    'POST resume': button({}, (r) => r.resume()),
    'POST stop': button({}, (r) => r.stop()),
    'POST human': button({ outcome: 'string' }, (r, b) => r.humanAnswer(b.outcome as 'done')),
    'POST judge': button({ caseId: 'string', index: 'number', verdict: 'string', memo: 'string', 'scene?': 'number' }, (r, b) =>
      r.judge(b.caseId as string, b.index as number, b.verdict as Verdict, b.memo as string, b.scene as number | undefined)),
    'POST finalize': button({}, (r) => r.finalize()),
  };

  const send = (res: ServerResponse, status: number, body: unknown): void => {
    if (res.headersSent || res.destroyed) return;
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
  };

  const answer = async (route: Route | undefined, req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!route) throw new HttpError(404, 'not_found', '없는 경로입니다');
    const body = route.shape ? checked(await readBody(req, route.maxBody ?? MAX_BODY), route.shape) : {};
    // 부른 쪽이 끊기면 기다리던 일을 취소한다
    const abort = new AbortController();
    res.on('close', () => abort.abort());
    if (res.destroyed) abort.abort();
    const reply = await route.run(body, abort.signal);
    if (route.sent) res.on('finish', () => route.sent!(reply));
    send(res, 200, reply);
  };

  /** 상태가 바뀔 때마다 전체를 보내고, 그 사이에도 살아 있다는 신호를 보낸다 */
  const stream = (res: ServerResponse): void => {
    if (listeners >= MAX_LISTENERS) throw new HttpError(429, 'busy', '열린 화면이 너무 많습니다');
    listeners++;
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' });
    let queued = false;
    const push = (): void => {
      if (queued) return;
      queued = true;
      setImmediate(async () => {
        await host!.current()?.warm();
        queued = false;
        const state = await host!.uiState();
        if (!res.destroyed) res.write(`event: state\ndata: ${JSON.stringify(state)}\n\n`);
      });
    };
    const off = host!.onChange(push);
    // 다음 신호가 언제 올지 함께 알려, 화면이 얼마나 조용하면 이상한지 안다
    const beat = (): void => void res.write(`event: beat\ndata: ${beatMs}\n\n`);
    beat();
    const ping = setInterval(beat, beatMs);
    res.on('close', () => {
      listeners--;
      clearInterval(ping);
      off();
    });
    push();
  };

  const serveFile = async (res: ServerResponse, path: string, type: string): Promise<void> => {
    const content = await readFile(path).catch(() => undefined);
    if (!content) throw new HttpError(404, 'not_found', '없는 파일입니다');
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }).end(content);
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    res.setHeader('content-security-policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'");
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    if (!trustedOrigin(req, port)) throw new HttpError(403, 'forbidden', '이 도구가 보낸 요청이 아닙니다');
    // 주소를 풀어 읽지 않는다. 풀면 ..이 사라져 다른 경로가 된다
    const [path = '/', query] = (req.url ?? '/').split('?');
    const [, area, ...rest] = path.split('/');
    const name = `${req.method} ${rest.join('/')}`;
    if (area === 'agent') {
      if (!agentAllowed(req, agentToken)) throw new HttpError(401, 'unauthorized', '열쇠값이 없거나 틀렸습니다');
      if (!host) throw new HttpError(503, 'busy', '아직 준비하는 중입니다');
      return answer(Object.hasOwn(agent, name) ? agent[name] : undefined, req, res);
    }
    if (area === 'ui') {
      if (!uiAllowed(req, uiToken)) throw new HttpError(401, 'unauthorized', '이 창은 qav start나 qav panel로 열어야 합니다');
      if (!host) throw new HttpError(503, 'busy', '아직 준비하는 중입니다');
      if (name === 'GET events') return stream(res);
      // 지난 주행은 읽기만 한다. 다른 경로에서는 run을 보지 않는다
      const past = new URLSearchParams(query).get('run');
      if (past !== null && (name === 'GET state' || rest[0] === 'shot')) {
        if (!hasRun(past)) throw new HttpError(404, 'not_found', '없는 주행입니다');
        if (name === 'GET state') return send(res, 200, await host.past(past));
      }
      if (req.method === 'GET' && rest[0] === 'shot') {
        const file = rest.slice(1).join('/');
        if (!/^[as]\d+\.png$/.test(file)) throw new HttpError(400, 'bad_request', '스크린샷의 이름이 아닙니다');
        const path = join(runDir(past ?? run().glance.runId), file);
        if (!(await lstat(path).catch(() => undefined))?.isFile()) throw new HttpError(404, 'not_found', '없는 파일입니다');
        return serveFile(res, path, 'image/png');
      }
      return answer(Object.hasOwn(ui, name) ? ui[name] : undefined, req, res);
    }
    const file = /^\/([a-z][a-z-]*\.(html|css|js))$/.exec(path);
    if (req.method !== 'GET' || !file) throw new HttpError(404, 'not_found', '없는 경로입니다');
    return serveFile(res, join(o.staticDir, file[1]!), TYPES[file[2]!]!);
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      if (e instanceof HttpError) {
        if (e.status === 413) res.setHeader('connection', 'close');
        send(res, e.status, { code: e.code, message: e.message });
      } else if (e instanceof AgentError) {
        const { code, message, blockedNavigations } = e; // 제어기에서 이미 가린 글이다
        send(res, 409, { code, message, ...(blockedNavigations ? { blockedNavigations } : {}) });
      } else if (e instanceof SecretUnavailableError) {
        send(res, 409, { code: e.code, message: e.message });
      } else {
        send(res, 500, { code: 'internal', message: '도구 안에서 오류가 났습니다' });
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  port = (server.address() as AddressInfo).port;
  host = o.hostFor({ port, uiToken });
  return {
    port,
    agentToken,
    uiToken,
    host,
    close: () => new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}
