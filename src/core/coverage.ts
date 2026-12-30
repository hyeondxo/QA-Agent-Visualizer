import { CASE_ID, fields, list, PlanError, text } from './plan.js';
import type { CoverageList } from './types.js';

const MAX_TITLE = 200;
const MAX_AREAS = 100;
const MAX_CASES = 1_000;
export const MAX_COVERAGE_BYTES = 256 * 1024;

const title = (v: unknown, path: string): string => text(v, path, MAX_TITLE);

function word(v: unknown, path: string): string {
  if (typeof v !== 'string' || !CASE_ID.test(v)) throw new PlanError(path, '영문, 숫자, 점, 밑줄, 붙임표로 32자까지 쓸 수 있습니다');
  return v;
}

/** 테스트 범위 목록을 검사해 돌려준다. 계획서처럼 틀린 자리만 알리고 받은 글은 문구에 넣지 않는다 */
export function parseCoverage(json: unknown, at = ''): CoverageList {
  const under = (name: string): string => (at ? `${at}.${name}` : name);
  const f = fields(json, at, ['name', 'title', 'source', 'areas']);
  if (Buffer.byteLength(JSON.stringify(json)) > MAX_COVERAGE_BYTES) throw new PlanError(at, '256KB를 넘습니다');
  const seen = new Set<string>();
  const parsed: CoverageList = {
    name: word(f.name, under('name')),
    title: title(f.title, under('title')),
    ...(f.source === undefined ? {} : { source: title(f.source, under('source')) }),
    areas: list(f.areas, under('areas'), (v, path) => {
      const area = fields(v, path, ['title', 'cases']);
      return {
        title: title(area.title, `${path}.title`),
        cases: list(area.cases, `${path}.cases`, (item, where) => {
          const c = fields(item, where, ['id', 'title']);
          const id = word(c.id, `${where}.id`);
          if (seen.has(id)) throw new PlanError(`${where}.id`, '앞의 케이스와 번호가 겹칩니다');
          seen.add(id);
          return { id, title: title(c.title, `${where}.title`) };
        }, MAX_CASES + 1),
      };
    }, MAX_AREAS),
  };
  if (seen.size > MAX_CASES) throw new PlanError(under('areas'), `케이스가 모두 합쳐 ${MAX_CASES}개를 넘습니다`);
  return parsed;
}
