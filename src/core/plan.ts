import type { Expectation, Plan, PlanCase, ProgramCheck } from './types.js';

export const MAX_TEXT = 4000;
const MAX_ITEMS = 200;
export const CASE_ID = /^[A-Za-z0-9._-]{1,32}$/;
/** how.state에 쓸 수 있는 것. 이 밖에 value=…도 된다 */
export const STATES = ['visible', 'hidden', 'checked', 'unchecked', 'enabled', 'disabled'];

/** 계획서나 주행 설정이 틀렸을 때의 오류. path는 틀린 자리다(예: cases[0].title). 받은 글은 문구에 넣지 않는다 */
export class PlanError extends Error {
  constructor(
    public path: string,
    message: string,
  ) {
    super(path ? `${path}: ${message}` : message);
    this.name = 'PlanError';
  }
}

export type Fields = Record<string, unknown>;

export function fields(v: unknown, path: string, known: string[]): Fields {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new PlanError(path, '객체여야 합니다');
  for (const key of Object.keys(v)) {
    // 받은 이름을 되돌려 주면 가려진 자리로 비밀값을 알아낼 수 있다
    if (!known.includes(key)) throw new PlanError(path, `모르는 속성이 있습니다. 쓸 수 있는 것: ${known.join(', ')}`);
  }
  return v as Fields;
}

export function text(v: unknown, path: string, max = MAX_TEXT): string {
  if (typeof v !== 'string') throw new PlanError(path, '글이어야 합니다');
  if (v.trim() === '') throw new PlanError(path, '비어 있습니다');
  if (v.length > max) throw new PlanError(path, `${max}자를 넘습니다`);
  return v;
}

export function list<T>(v: unknown, path: string, parse: (item: unknown, path: string) => T, max = MAX_ITEMS): T[] {
  if (!Array.isArray(v)) throw new PlanError(path, '목록이어야 합니다');
  if (v.length === 0) throw new PlanError(path, '하나 이상 있어야 합니다');
  if (v.length > max) throw new PlanError(path, `${max}개를 넘습니다`);
  return v.map((item, i) => parse(item, `${path}[${i}]`));
}

function parseHow(v: unknown, path: string): ProgramCheck {
  if (v === undefined) throw new PlanError(path, '프로그램이 무엇을 볼지 적어야 합니다');
  const { kind } = fields(v, path, ['kind', 'value', 'pattern', 'role', 'name', 'state']);
  if (kind === 'text') {
    const f = fields(v, path, ['kind', 'value']);
    return { kind, value: text(f.value, `${path}.value`) };
  }
  if (kind === 'url') {
    const f = fields(v, path, ['kind', 'pattern']);
    return { kind, pattern: text(f.pattern, `${path}.pattern`) };
  }
  if (kind === 'state') {
    const f = fields(v, path, ['kind', 'role', 'name', 'state']);
    const state = text(f.state, `${path}.state`);
    if (!STATES.includes(state) && !state.startsWith('value=')) {
      throw new PlanError(`${path}.state`, `${STATES.join(', ')}, value=… 가운데 하나여야 합니다`);
    }
    return { kind, role: text(f.role, `${path}.role`), name: text(f.name, `${path}.name`), state };
  }
  throw new PlanError(`${path}.kind`, 'text, url, state 가운데 하나여야 합니다');
}

function parseExpectation(v: unknown, path: string): Expectation {
  const { verify } = fields(v, path, ['text', 'verify', 'how', 'basis']);
  if (verify === 'program') {
    const f = fields(v, path, ['text', 'verify', 'how']);
    return { text: text(f.text, `${path}.text`), verify, how: parseHow(f.how, `${path}.how`) };
  }
  if (verify === 'agent') {
    const f = fields(v, path, ['text', 'verify', 'basis']);
    return { text: text(f.text, `${path}.text`), verify, basis: text(f.basis, `${path}.basis`) };
  }
  if (verify === 'human') {
    const f = fields(v, path, ['text', 'verify']);
    return { text: text(f.text, `${path}.text`), verify };
  }
  throw new PlanError(`${path}.verify`, 'program, agent, human 가운데 하나여야 합니다');
}

function parseCase(v: unknown, path: string): PlanCase {
  const f = fields(v, path, ['id', 'title', 'source', 'steps', 'expectations']);
  if (typeof f.id !== 'string' || !CASE_ID.test(f.id)) {
    throw new PlanError(`${path}.id`, '영문, 숫자, 점, 밑줄, 붙임표로 32자까지 쓸 수 있습니다');
  }
  return {
    id: f.id,
    title: text(f.title, `${path}.title`),
    ...(f.source === undefined ? {} : { source: text(f.source, `${path}.source`) }),
    steps: list(f.steps, `${path}.steps`, text),
    expectations: list(f.expectations, `${path}.expectations`, parseExpectation),
  };
}

/** 계획서를 검사해 돌려준다. 글은 바꾸지 않고, 틀리면 PlanError를 던진다 */
export function parsePlan(json: unknown): Plan {
  const f = fields(json, '', ['title', 'cases']);
  const plan = { title: text(f.title, 'title'), cases: list(f.cases, 'cases', parseCase) };
  const seen = new Set<string>();
  plan.cases.forEach((c, i) => {
    if (seen.has(c.id)) throw new PlanError(`cases[${i}].id`, '앞의 케이스와 번호가 겹칩니다');
    seen.add(c.id);
  });
  return plan;
}
