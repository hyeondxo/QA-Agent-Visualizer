import { describe, expect, it } from 'vitest';
import { parseRunConfig } from '../../src/core/config.js';
import { MAX_COVERAGE_BYTES, parseCoverage } from '../../src/core/coverage.js';

const list = {
  name: 'maple-notes', title: 'Maple Notes', source: '화면 목록',
  areas: [
    { title: '로그인', cases: [{ id: '1', title: '로그인' }, { id: '2', title: '결제' }] },
    { title: '읽기', cases: [{ id: '4', title: '공지' }] },
  ],
};
const area = (...ids: string[]) => ({ title: '영역', cases: ids.map((id) => ({ id, title: `케이스 ${id}` })) });

describe('범위 목록의 모양', () => {
  it('올바른 목록을 그대로 돌려준다. source는 없어도 된다', () => {
    expect(parseCoverage(list)).toEqual(list);
    const { source, ...bare } = list;
    expect(parseCoverage(bare)).toEqual(bare);
  });

  it.each([
    ['name', { name: '한글' }], ['name', { name: 'a'.repeat(33) }], ['name', { name: undefined }], ['name', { name: 'a b' }],
    ['title', { title: ' ' }], ['title', { title: 'a'.repeat(201) }], ['source', { source: '' }], ['source', { source: 'a'.repeat(201) }],
    ['areas', { areas: [] }], ['areas', { areas: {} }], ['areas', { areas: Array.from({ length: 101 }, (_, i) => area(`${i}`)) }],
    ['areas[0].title', { areas: [{ ...area('1'), title: 'a'.repeat(201) }] }],
    ['areas[0].cases', { areas: [area()] }],
    ['areas[0].cases[0].id', { areas: [{ title: '영역', cases: [{ id: 1, title: '숫자' }] }] }],
    ['areas[0].cases[0].title', { areas: [{ title: '영역', cases: [{ id: '1', title: '' }] }] }],
    ['areas[1].cases[1].id', { areas: [area('1', '2'), area('3', '1')] }],
    ['areas', { areas: [area(...Array.from({ length: 1001 }, (_, i) => `${i}`))] }],
    ['', { approved: true }], ['areas[0]', { areas: [{ ...area('1'), result: 'pass' }] }],
    ['areas[0].cases[0]', { areas: [{ title: '영역', cases: [{ id: '1', title: '하나', result: 'pass' }] }] }],
  ])('%s 이 틀리면 거절한다', (path, patch) => {
    expect(() => parseCoverage({ ...list, ...patch })).toThrow(expect.objectContaining({ path }));
  });

  it('케이스 1,000개와 영역 100개까지 받는다', () => {
    const areas = Array.from({ length: 100 }, (_, i) => area(...Array.from({ length: 10 }, (_, j) => `${i}-${j}`)));
    expect(parseCoverage({ ...list, areas }).areas).toHaveLength(100);
  });

  it('256KB를 넘으면 거절한다', () => {
    const areas = [{ title: '영역', cases: Array.from({ length: 1000 }, (_, i) => ({ id: `${i}`, title: '가'.repeat(100) })) }];
    expect(Buffer.byteLength(JSON.stringify(areas))).toBeGreaterThan(MAX_COVERAGE_BYTES);
    expect(() => parseCoverage({ ...list, areas })).toThrow(/256KB/);
  });

  it('거절하는 문구에 받은 글이 없다', () => {
    for (const patch of [{ name: '몰래 넣은 글' }, { '몰래 넣은 글': 1 }, { areas: [{ title: '몰래 넣은 글', cases: [{ id: '몰래 넣은 글', title: 'x' }] }] }]) {
      expect(() => parseCoverage({ ...list, ...patch })).toThrow(/^(?!.*몰래)/);
    }
  });
});

it('주행 설정에 넣을 수 있고, 틀린 자리는 coverage부터 알린다', () => {
  const config = { name: '연습', hosts: ['127.0.0.1'], profile: 'default', accounts: [] };
  expect(parseRunConfig({ ...config, coverage: list })).toEqual({ ...config, coverage: list });
  expect(() => parseRunConfig({ ...config, coverage: { ...list, name: '' } })).toThrow(expect.objectContaining({ path: 'coverage.name' }));
  expect(() => parseRunConfig({ ...config, coverage: null })).toThrow(expect.objectContaining({ path: 'coverage' }));
});
