import { mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = 'qav-tests-';
const DAY_MS = 24 * 60 * 60 * 1000;
const real = (): string => realpathSync.native(tmpdir());
const remove = (dir: string): void => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

/** 시험이 쓸 빈 폴더. 모두 한 폴더 아래에 만들고, 시험이 다 끝나면 그 폴더째 지운다. 시험은 임시 폴더를 이것으로만 만든다 */
export const tempDir = (): string => mkdtempSync(join(process.env.QAV_TEST_TMP!, 't-'));

/** vitest가 시험 전체의 앞뒤에 한 번씩 부른다 */
export function setup(): void {
  // 강제로 끝난 시험이 남긴 것
  for (const name of readdirSync(real())) {
    if (name.startsWith(ROOT) && Date.now() - statSync(join(real(), name)).mtimeMs > DAY_MS) remove(join(real(), name));
  }
  process.env.QAV_TEST_TMP = mkdtempSync(join(real(), ROOT));
}

export function teardown(): void {
  remove(process.env.QAV_TEST_TMP!);
}
