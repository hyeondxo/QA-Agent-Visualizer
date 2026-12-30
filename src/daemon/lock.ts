// 시험이 다른 프로세스에서 이 파일만 따로 불러오므로 상대 경로의 모듈을 부르지 않는다.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';

interface Owner {
  pid: number;
  /** 프로세스가 시작한 시각(ms). 알 수 없는 시스템이면 없다 */
  startedAt?: number;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const TOLERANCE_MS = 3_000;
/** 낡은 잠금을 치우는 일은 순식간이다. 이보다 오래된 표시는 치우다 죽은 것이다 */
const CLEARING_MS = 5_000;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function startTime(pid: number): number | undefined {
  try {
    const at = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { PATH: process.env.PATH, LC_ALL: 'C', TZ: 'UTC' }, stdio: ['ignore', 'pipe', 'ignore'] });
    const ms = Date.parse(`${at.trim()} UTC`);
    return Number.isNaN(ms) ? undefined : ms;
  } catch {
    return undefined;
  }
}

/** 이 프로세스의 것은 바뀌지 않으므로 한 번만 잰다 */
let mineStartedAt: number | undefined;
const startTimeOf = (pid: number): number | undefined => (pid === process.pid ? (mineStartedAt ??= startTime(pid)) : startTime(pid));

/** 잠금을 쥔 프로세스가 아직 도는지. 번호가 다른 프로그램에 다시 쓰였으면 시작한 시각이 다르다 */
function held(content: string): boolean {
  let owner: Owner | null;
  try {
    owner = JSON.parse(content) as Owner | null;
  } catch {
    return false; // 잠금은 다 쓴 채로만 놓이므로, 읽을 수 없는 것은 쓰는 중인 것이 아니다
  }
  if (typeof owner !== 'object' || owner === null || !Number.isInteger(owner.pid) || owner.pid <= 0 || !alive(owner.pid)) return false;
  const now = startTimeOf(owner.pid);
  return owner.startedAt === undefined || now === undefined || Math.abs(now - owner.startedAt) < TOLERANCE_MS;
}

const read = (file: string): string | undefined => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
};

/** 낡은 잠금을 치운다. 여럿이 함께 치우다 새 잠금까지 지우지 않도록, 표시를 만든 하나만 다시 보고 치운다 */
async function clear(file: string, stale: string): Promise<void> {
  const mark = `${file}.stale`;
  try {
    mkdirSync(mark);
  } catch {
    try {
      if (Date.now() - statSync(mark).mtimeMs > CLEARING_MS) rmdirSync(mark);
    } catch {
      // 다른 쪽이 막 다 치웠다
    }
    return sleep(20);
  }
  try {
    if (read(file) === stale) rmSync(file, { force: true });
  } finally {
    rmdirSync(mark);
  }
}

/** 잠금을 얻으면 놓는 함수를, 도는 데몬이 쥐고 있으면 undefined를 돌려준다 */
export async function acquireLock(file: string): Promise<(() => void) | undefined> {
  const mine = `${file}.${randomUUID()}`;
  writeFileSync(mine, JSON.stringify({ pid: process.pid, startedAt: startTimeOf(process.pid) } satisfies Owner), { mode: 0o600 });
  try {
    for (;;) {
      try {
        linkSync(mine, file); // 다 쓴 내용이 한 번에 놓인다
        return () => rmSync(file, { force: true });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
      const content = read(file);
      if (content === undefined) continue; // 그 사이에 놓았다
      if (held(content)) return undefined;
      await clear(file, content);
    }
  } finally {
    rmSync(mine, { force: true });
  }
}
