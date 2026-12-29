import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('배포하는 묶음에 시험용 가짜 엔진이 없고, 실제 코드는 그것을 불러오지 않는다', () => {
  expect(existsSync('dist/engine/playwright.js')).toBe(true);
  expect(existsSync('dist/engine/fake.js')).toBe(false);
  for (const name of readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'))) {
    expect(readFileSync(join('src', name), 'utf8'), name).not.toMatch(/fake\.js/);
  }
});
