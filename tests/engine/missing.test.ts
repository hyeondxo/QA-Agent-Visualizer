import { existsSync } from 'node:fs';
import { expect, it } from 'vitest';
import { EngineError } from '../../src/engine/engine.js';

it('Chromium이 없을 때의 안내에 그대로 칠 수 있는 설치 명령이 있다', () => {
  const { message } = new EngineError('no_browser');
  const [, node, cli] = /"([^"]+)" "([^"]+)" install chromium/.exec(message)!;
  expect(node).toBe(process.execPath);
  expect(cli).toMatch(/playwright.cli\.js$/);
  expect(existsSync(cli!)).toBe(true);
});
