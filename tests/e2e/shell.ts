import { execFile } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { expect } from 'vitest';

export interface Ran {
  code: number;
  body: any;
}

/** 빌드한 qav를 따로 된 프로세스로 돌린다 */
export function shell() {
  const outputs: string[] = [];
  const run = (args: string[]): { child: ChildProcess; result: Promise<Ran> } => {
    let child!: ChildProcess;
    const result = new Promise<Ran>((done) => {
      child = execFile(process.execPath, [resolve('dist/cli/bin.js'), ...args], { env: { ...process.env, QAV_HEADLESS: '1' } }, (e, out, err) => {
        outputs.push(out, err);
        const code = e ? Number(e.code) : 0;
        // NODE_DEBUG가 켜져 있으면 Node가 앞뒤에 제 글을 쓴다
        const line = (code === 0 ? out : err).split('\n').find((l) => l.startsWith('{'));
        done({ code, body: line === undefined ? undefined : JSON.parse(line) });
      });
      child.stdin!.end();
    });
    return { child, result };
  };
  const qav = (...args: string[]): Promise<Ran> => run(args).result;
  const ok = async (...args: string[]) => {
    const r = await qav(...args);
    expect(r.code, `${args.join(' ')}: ${JSON.stringify(r.body)}`).toBe(0);
    return r.body;
  };
  /** 명령을 시작하고, ready가 참이 되면 강제로 끝낸다 */
  const killed = async (args: string[], ready: () => boolean | Promise<boolean>): Promise<void> => {
    const { child, result } = run(args);
    await expect.poll(ready, { timeout: 5000 }).toBe(true);
    child.kill('SIGKILL');
    await result;
  };
  return { qav, ok, outputs, killed };
}
