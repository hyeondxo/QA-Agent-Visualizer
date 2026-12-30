import { lstatSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homeDir } from './paths.js';

/** 이 파일이 있으면 사람이 무인 주행을 꺼 둔 것이다. 내용은 보지 않는다 */
const offFile = (): string => join(homeDir(), 'unattended-off');

/** 사람이 무인 주행을 꺼 두었는지. 알 수 없으면 꺼진 것으로 본다 */
export function unattendedOff(): boolean {
  try {
    lstatSync(offFile());
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

/** 사람용 명령만 부른다. 데몬에는 이것을 바꾸는 길이 없다 */
export function setUnattended(on: boolean): void {
  if (on) return rmSync(offFile(), { force: true });
  mkdirSync(homeDir(), { recursive: true, mode: 0o700 });
  if (!unattendedOff()) writeFileSync(offFile(), '', { mode: 0o600 });
}
