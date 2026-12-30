// 명령과 데몬이 함께 쓴다. 명령이 빨리 뜨도록 브라우저 엔진을 부르지 않는다.
import { join } from 'node:path';
import { homeDir } from '../core/paths.js';

export interface DaemonInfo {
  pid: number;
  port: number;
  agentToken: string;
}

export const daemonFile = (): string => join(homeDir(), 'daemon.json');
export const lockFile = (): string => join(homeDir(), 'daemon.lock');

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}
