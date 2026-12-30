import { execFileSync } from 'node:child_process';

export interface Proc {
  pid: number;
  parent: number;
  command: string;
}

/** root가 띄운 모든 프로세스와 그 명령줄. root 자신은 뺀다 */
export function descendants(root: number): Proc[] {
  const all = execFileSync('ps', ['-axww', '-o', 'pid=,ppid=,command='], { encoding: 'utf8', maxBuffer: 1 << 26 })
    .split('\n')
    .map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l))
    .filter((m) => m !== null)
    .map((m) => ({ pid: Number(m[1]), parent: Number(m[2]), command: m[3]! }));
  const under = (pid: number): Proc[] => all.filter((p) => p.parent === pid).flatMap((p) => [p, ...under(p.pid)]);
  return under(root);
}
