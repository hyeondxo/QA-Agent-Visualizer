import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { homeDir } from '../../src/core/paths.js';
import { acquireLock } from '../../src/daemon/lock.js';
import { isolateHome, tempDir } from './helpers.js';
import { daemon } from './server-helpers.js';

/** 낡은 잠금을 치우려고 표시를 만든 바로 뒤에 끼어든다 */
const hook = vi.hoisted(() => ({ marked: undefined as (() => void) | undefined }));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  const mkdir = (...a: Parameters<typeof fs.mkdirSync>): string | undefined => {
    const made = fs.mkdirSync(...a);
    if (String(a[0]).endsWith('.stale')) hook.marked?.();
    return made;
  };
  return { ...fs, mkdirSync: mkdir };
});

isolateHome();
const file = (): string => join(tempDir(), 'daemon.lock');

describe('데몬 잠금', () => {
  it('도는 데몬이 쥐고 있으면 얻지 못하고, 놓으면 얻는다', async () => {
    const at = file();
    const release = await acquireLock(at);
    expect(release).toBeTypeOf('function');
    expect(await acquireLock(at)).toBeUndefined();
    release!();
    expect(existsSync(at)).toBe(false);
    expect(await acquireLock(at)).toBeTypeOf('function');
  });

  it('쥐던 데몬이 죽고 그 번호를 다른 프로그램이 쓰고 있으면 낡은 잠금으로 본다', async () => {
    const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
    try {
      const at = file();
      writeFileSync(at, JSON.stringify({ pid: other.pid, startedAt: Date.now() - 3_600_000 }));
      expect(await acquireLock(at)).toBeTypeOf('function');
      expect((JSON.parse(readFileSync(at, 'utf8')) as { pid: number }).pid).toBe(process.pid);
    } finally {
      other.kill();
    }
  });

  it.each(['', '1', String(process.pid), 'null', '{"pid":12'])('내용이 이상한 잠금(%j)도 낡은 것으로 본다', async (content) => {
    const at = file();
    writeFileSync(at, content);
    expect(await acquireLock(at)).toBeTypeOf('function');
  });

  it.each(['잠금이 없을 때', '죽은 데몬의 잠금이 있을 때', '치우다 만 표시까지 있을 때'])('여럿이 한꺼번에 달려들어도 하나만 얻는다(%s)', async (how) => {
    for (let i = 0; i < 40; i++) {
      const at = file();
      if (how !== '잠금이 없을 때') writeFileSync(at, JSON.stringify({ pid: 99_999_999, startedAt: 1 }));
      if (how === '치우다 만 표시까지 있을 때') {
        mkdirSync(`${at}.stale`);
        utimesSync(`${at}.stale`, 1, 1);
      }
      const got = await Promise.all(Array.from({ length: 6 }, () => acquireLock(at)));
      expect(got.filter(Boolean)).toHaveLength(1);
    }
  });

  it('낡은 잠금을 치우려는 사이에 다른 데몬이 새로 쥐었으면 그것을 지우지 않는다', async () => {
    const at = file();
    writeFileSync(at, JSON.stringify({ pid: 99_999_999, startedAt: 1 }));
    const fresh = JSON.stringify({ pid: process.ppid });
    hook.marked = () => writeFileSync(at, fresh);
    try {
      expect(await acquireLock(at)).toBeUndefined();
    } finally {
      hook.marked = undefined;
    }
    expect(readFileSync(at, 'utf8')).toBe(fresh);
  });

  it('다른 프로세스끼리 한꺼번에 달려들어도 하나만 얻는다', async () => {
    const code = `import { acquireLock } from ${JSON.stringify(new URL('../../src/daemon/lock.ts', import.meta.url).href)};
      while (Date.now() < Number(process.argv[2]));
      console.log((await acquireLock(process.argv[1])) ? 'UP' : 'NO');
      setTimeout(() => {}, 1500);`;
    for (const stale of [false, true]) {
      const at = file();
      if (stale) writeFileSync(at, JSON.stringify({ pid: 99_999_999, startedAt: 1 }));
      const when = String(Date.now() + 700);
      const said = await Promise.all(Array.from({ length: 5 }, () => new Promise<string>((done) => {
        let out = '';
        const child = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', code, at, when]);
        child.stdout.on('data', (d: Buffer) => (out += d.toString()));
        child.stderr.on('data', (d: Buffer) => (out += d.toString()));
        child.on('exit', () => done(out.trim()));
      })));
      expect(said.sort()).toEqual(['NO', 'NO', 'NO', 'NO', 'UP']);
    }
  }, 15_000);

  it('데몬이 닫히면 잠금을 놓고, 앞의 데몬이 남긴 패널 폴더를 뜰 때 치운다', async () => {
    const first = await daemon();
    expect(existsSync(join(homeDir(), 'daemon.lock'))).toBe(true);
    await first.close();
    expect(existsSync(join(homeDir(), 'daemon.lock'))).toBe(false);
    mkdirSync(join(homeDir(), 'qav-panel-old', 'Default'), { recursive: true });
    await daemon();
    expect(existsSync(join(homeDir(), 'qav-panel-old'))).toBe(false);
  });
});
