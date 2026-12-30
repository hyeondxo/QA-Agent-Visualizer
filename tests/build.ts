import { execFileSync } from 'node:child_process';

/** 시험을 시작하기 전에 한 번 빌드한다. 화면 시험과 끝에서 끝까지 시험은 빌드한 것을 쓴다 */
export function setup(): void {
  const node = (...args: string[]): void => void execFileSync(process.execPath, args, { stdio: 'inherit' });
  node('node_modules/typescript/bin/tsc', '-p', '.');
  node('node_modules/typescript/bin/tsc', '-p', 'tsconfig.demo.json');
  node('scripts/copy-assets.mjs');
}
