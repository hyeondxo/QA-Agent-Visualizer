import { homedir } from 'node:os';
import { join } from 'node:path';

/** 데이터 폴더. QAV_HOME으로 바꿀 수 있다 */
export function homeDir(): string {
  return process.env.QAV_HOME || join(homedir(), '.qav');
}

function safeName(name: string): string {
  if (name === '' || name === '.' || name === '..' || /[/\\\0]/.test(name)) {
    throw new Error('폴더 이름으로 쓸 수 없습니다');
  }
  return name;
}

export function runDir(runId: string): string {
  return join(homeDir(), 'runs', safeName(runId));
}

/** 무인 주행의 프로필은 사람의 것과 다른 폴더다. 이름이 같아도 사람이 해 둔 로그인을 쓰지 못한다 */
export function profileDir(name: string, unattended = false): string {
  return join(homeDir(), unattended ? 'profiles-unattended' : 'profiles', safeName(name));
}
