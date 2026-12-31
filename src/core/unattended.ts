import { lstatSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homeDir } from './paths.js';

/** 보통 파일로 있을 때만 사람이 무인 주행을 켠 것이다. 내용은 보지 않고, 만든 때가 켠 때다 */
const markFile = (): string => join(homeDir(), 'unattended-on');

/** 사람이 무인 주행을 켠 때(ms). 켜지 않았거나 알 수 없으면 undefined */
export function unattendedSince(): number | undefined {
  try {
    const mark = lstatSync(markFile());
    return mark.isFile() ? mark.mtimeMs : undefined;
  } catch {
    return undefined;
  }
}

/** 사람용 명령만 부른다. 데몬에는 이것을 바꾸는 길이 없다. 이미 켜져 있어도 켠 때를 새로 적어, 그 앞의 멈춤을 푼다 */
export function setUnattended(on: boolean): void {
  rmSync(markFile(), { force: true });
  if (!on) return;
  mkdirSync(homeDir(), { recursive: true, mode: 0o700 });
  writeFileSync(markFile(), '', { mode: 0o600, flag: 'wx' });
}
