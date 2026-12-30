import { expect, it } from 'vitest';
import { parseRunConfig } from '../../src/core/config.js';

const ok = { name: '연습', hosts: ['127.0.0.1'], profile: 'default', accounts: ['demo'] };

it('올바른 설정을 그대로 돌려준다', () => {
  expect(parseRunConfig(ok)).toEqual(ok);
  const full = { ...ok, notionUrl: 'https://notes.example/p', uploadDir: '/work/files' };
  expect(parseRunConfig(full)).toEqual(full);
});

it.each([
  ['hosts', { hosts: [] }],
  ['hosts[0]', { hosts: ['*.com'] }],
  ['hosts', { hosts: 'a.example' }],
  ['name', { name: ' ' }],
  ['profile', { profile: '../x' }],
  ['profile', { profile: 'a'.repeat(81) }],
  ['accounts[0]', { accounts: [1] }],
  ['uploadDir', { uploadDir: 'files' }],
  ['', { approved: true }],
])('%s 이 틀리면 거절한다: %j', (path, patch) => {
  expect(() => parseRunConfig({ ...ok, ...patch })).toThrow(expect.objectContaining({ path }));
});
