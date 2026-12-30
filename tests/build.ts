import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * 시험을 시작하기 전에 한 번 빌드한다. 화면 시험과 끝에서 끝까지 시험은 빌드한 것을 쓴다.
 * 같은 폴더에서 다른 시험이 돌고 있으면 쓰는 중인 화면 파일을 읽어 창이 끝까지 비므로, 다른 곳에 지은 뒤 달라진 파일만 한 번에 바꿔 넣는다.
 */
export function setup(): void {
  if (process.env.QAV_TEST_BUILT) return; // 시험이 안에서 띄운 시험
  const out = join('dist', `.new-${process.pid}`);
  const node = (...args: string[]): void => void execFileSync(process.execPath, args, { stdio: 'inherit' });
  try {
    node('node_modules/typescript/bin/tsc', '-p', '.', '--outDir', out);
    node('node_modules/typescript/bin/tsc', '-p', 'tsconfig.demo.json', '--outDir', join(out, 'demo'));
    node('scripts/copy-assets.mjs', out);
    replaceChanged(out, 'dist');
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
  process.env.QAV_TEST_BUILT = '1';
}

export function replaceChanged(from: string, to: string): void {
  for (const name of readdirSync(from, { recursive: true, encoding: 'utf8' })) {
    const [built, used] = [join(from, name), join(to, name)];
    if (statSync(built).isDirectory() || (existsSync(used) && readFileSync(used).equals(readFileSync(built)))) continue;
    mkdirSync(dirname(used), { recursive: true });
    renameSync(built, used);
  }
}
