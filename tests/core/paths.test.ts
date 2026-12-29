import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { homeDir, profileDir, runDir } from '../../src/core/paths.js';

beforeEach(() => void vi.stubEnv('QAV_HOME', '/tmp/qav-home'));
afterEach(() => void vi.unstubAllEnvs());

it('QAV_HOME 아래에 주행과 프로필의 폴더를 둔다', () => {
  expect(homeDir()).toBe('/tmp/qav-home');
  expect(runDir('r1')).toBe(join('/tmp/qav-home', 'runs', 'r1'));
  expect(profileDir('기본')).toBe(join('/tmp/qav-home', 'profiles', '기본'));
});

it.each(['', '.', '..', '../x', 'a/b', 'a\\b', 'a\0b'])('폴더 밖을 가리킬 수 있는 이름 %j 를 거절한다', (name) => {
  expect(() => runDir(name)).toThrow();
  expect(() => profileDir(name)).toThrow();
});
