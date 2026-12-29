import { execFile } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { replaceChanged } from './build.js';
import { tempDir } from './temp.js';

const run = (env: NodeJS.ProcessEnv, ...files: string[]) =>
  promisify(execFile)(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', ...files], { env: { ...process.env, QAV_TEST_TMP: '', QAV_TEST_SLOW: '', ...env } });

it('시험용 빌드는 쓰고 있는 파일을 고쳐 쓰지 않고, 달라진 것만 새 파일로 바꿔 넣는다', () => {
  const [from, to] = [tempDir(), tempDir()];
  for (const dir of [from, to]) mkdirSync(join(dir, 'ui'));
  for (const [name, now] of [['ui/same.js', '같음'], ['ui/changed.js', '새것'], ['added.js', '더함']] as const) writeFileSync(join(from, name), now);
  writeFileSync(join(to, 'ui/same.js'), '같음');
  writeFileSync(join(to, 'ui/changed.js'), '옛것');
  const file = (name: string): number => statSync(join(to, name)).ino;
  const before = [file('ui/same.js'), file('ui/changed.js')];
  replaceChanged(from, to);
  expect(file('ui/same.js')).toBe(before[0]);
  expect(file('ui/changed.js')).not.toBe(before[1]);
  expect(['ui/changed.js', 'added.js'].map((n) => readFileSync(join(to, n), 'utf8'))).toEqual(['새것', '더함']);
});

it('시험이 끝나면 임시 폴더에 아무것도 남지 않는다', async () => {
  const TMPDIR = tempDir();
  const files = ['tests/core/secrets.test.ts', 'tests/daemon/lock.test.ts', 'tests/daemon/panel.test.ts'];
  const built = statSync('dist/ui/record.js').mtimeMs;
  await run({ TMPDIR }, ...files);
  expect(statSync('dist/ui/record.js').mtimeMs).toBe(built); // 함께 도는 시험이 쓰는 파일이다
  expect(readdirSync(TMPDIR).filter((name) => /qav|playwright/.test(name))).toEqual([]);
});

it('시험은 임시 폴더를 tempDir로만 만든다', () => {
  const files = readdirSync('tests', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && !/^temp\./.test(f));
  expect(files.filter((f) => readFileSync(join('tests', f), 'utf8').includes('mkdtemp'))).toEqual([]);
});
