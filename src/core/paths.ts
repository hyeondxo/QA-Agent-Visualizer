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

export function profileDir(name: string): string {
  return join(homeDir(), 'profiles', safeName(name));
}
