import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { tempDir } from './temp.js';

it('시험이 끝나면 임시 폴더에 아무것도 남지 않는다', async () => {
  const TMPDIR = tempDir();
  const files = ['tests/core/secrets.test.ts', 'tests/daemon/lock.test.ts', 'tests/daemon/panel.test.ts'];
  await promisify(execFile)(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', ...files], { env: { ...process.env, TMPDIR, QAV_TEST_TMP: '', QAV_TEST_SLOW: '' } });
  expect(readdirSync(TMPDIR).filter((name) => /qav|playwright/.test(name))).toEqual([]);
}, 60_000);

it('시험은 임시 폴더를 tempDir로만 만든다', () => {
  const files = readdirSync('tests', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && !/^temp\./.test(f));
  expect(files.filter((f) => readFileSync(join('tests', f), 'utf8').includes('mkdtemp'))).toEqual([]);
});
