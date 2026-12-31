import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homeDir } from '../core/paths.js';
import { version } from '../core/version.js';
import { AGENT_HEADER } from '../daemon/auth.js';
import { daemonEnv } from '../daemon/env.js';
import { alive, daemonFile, lockFile } from '../daemon/info.js';
import type { DaemonInfo } from '../daemon/info.js';
import { CliError } from './args.js';

const START_MS = 30_000;
const MAX_LOG = 1024 * 1024;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 도는 데몬과 이야기한다. 오래 걸리는 액션이 있어 응답을 기다리는 시간에 상한을 두지 않는다 */
export class Client {
  /** 도는 데몬이 이 명령과 다른 판임 */
  private otherVersion = false;

  private constructor(readonly info: DaemonInfo) {}

  /** 도는 데몬이 없으면 undefined */
  static async find(): Promise<Client | undefined> {
    let info: DaemonInfo | null;
    try {
      info = JSON.parse(readFileSync(daemonFile(), 'utf8')) as DaemonInfo | null;
    } catch {
      return undefined;
    }
    if (typeof info !== 'object' || info === null || !Number.isInteger(info.port) || typeof info.agentToken !== 'string') return undefined;
    if (!Number.isInteger(info.pid) || info.pid <= 0 || !alive(info.pid)) return undefined;
    const client = new Client(info);
    // 번호가 다른 프로세스에 다시 쓰였을 수 있어, 답하는 것이 그 데몬인지 본다
    const seen = await client.call('GET', 'ping').catch(() => undefined);
    client.otherVersion = seen?.version !== version();
    return seen?.pid === info.pid ? client : undefined;
  }

  call(method: 'GET' | 'POST', path: string, body?: object): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const lost = (): void => reject(new CliError('no_daemon', '도구와의 연결이 끊겼습니다. qav status로 상태를 확인해 주세요'));
      const data = method === 'POST' ? JSON.stringify(body ?? {}) : undefined;
      const req = request(
        {
          host: '127.0.0.1', port: this.info.port, method, path: `/agent/${path}`, agent: false,
          headers: { [AGENT_HEADER]: this.info.agentToken, ...(data === undefined ? {} : { 'content-type': 'application/json' }) },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('error', lost);
          res.on('end', () => {
            try {
              const reply = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
              if (res.statusCode === 200) return resolve(reply);
              const { code, message, ...rest } = reply;
              // 옛 데몬은 새 옵션을 모르는 값이라고 거절한다. 명령을 고쳐서는 풀리지 않는다
              const old = this.otherVersion && (code === 'bad_request' || code === 'not_found');
              reject(new CliError(String(code), `${String(message)}${old ? '. 돌고 있는 도구가 이 명령과 다른 판이라 그럴 수 있습니다. 사람이 자기 터미널에서 qav stop-daemon을 실행한 뒤 다시 불러야 합니다' : ''}`, rest));
            } catch {
              lost();
            }
          });
        },
      );
      req.on('error', lost);
      req.end(data);
    });
  }
}

/**
 * 데몬을 떨어진 프로세스로 띄운다. 이 명령이 끝나도 돈다. 돌려주는 것은 그 데몬이 끝나면 풀린다.
 * found는 도는 데몬을 찾으면 그 번호와 함께 온다. 다른 데몬이면 띄운 것을 거둔다. 두면 늦게 뜨다가, 그 데몬을 끈 뒤에 저절로 다시 돈다.
 */
export function spawnDaemon(found: AbortSignal): Promise<void> {
  mkdirSync(homeDir(), { recursive: true, mode: 0o700 });
  const file = join(homeDir(), 'daemon.log');
  // 한꺼번에 띄운 다른 데몬의 기록을 지우지 않도록 이어 쓴다
  const log = openSync(file, (statSync(file, { throwIfNoEntry: false })?.size ?? 0) > MAX_LOG ? 'w' : 'a', 0o600);
  const script = fileURLToPath(new URL('../daemon/process.js', import.meta.url));
  const child = spawn(process.execPath, [script], { detached: true, stdio: ['ignore', log, log], cwd: homeDir(), env: daemonEnv() });
  child.unref();
  closeSync(log);
  found.addEventListener('abort', () => void (found.reason !== child.pid && child.kill()), { once: true });
  return new Promise((resolve) => {
    child.once('exit', () => resolve());
    child.once('error', () => resolve());
  });
}

/** 다른 명령이 막 띄운 데몬이 뜨는 중인지. 오래된 잠금은 답하지 않는 데몬의 것이라 기다려도 소용없다 */
const starting = (): boolean => Date.now() - (statSync(lockFile(), { throwIfNoEntry: false })?.mtimeMs ?? 0) < START_MS;

export async function ensureDaemon(start: (found: AbortSignal) => Promise<void> | void): Promise<Client> {
  const running = await Client.find();
  if (running) return running;
  const found = new AbortController();
  let exited = false;
  void start(found.signal)?.then(() => (exited = true));
  for (const until = Date.now() + START_MS; Date.now() < until; await sleep(100)) {
    const over = exited && !starting(); // 찾기 전에 봐야, 그 사이에 뜬 데몬을 놓치지 않는다
    const client = await Client.find();
    if (client) {
      found.abort(client.info.pid);
      return client;
    }
    if (over) break;
  }
  throw new CliError('daemon_failed', `도구를 띄우지 못했습니다. ${join(homeDir(), 'daemon.log')}의 마지막 줄에서 까닭을 보고 다시 불러 주세요. 그래도 안 되면 사람이 터미널에서 qav stop-daemon을 한 뒤에 다시 해야 합니다`);
}
