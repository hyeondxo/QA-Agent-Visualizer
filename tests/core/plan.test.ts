import { describe, expect, it } from 'vitest';
import { parsePlan, PlanError } from '../../src/core/plan.js';

const expectation = { text: '환영 문구가 보임', verify: 'program', how: { kind: 'text', value: '환영합니다' } };
const oneCase = { id: '1', title: '로그인', steps: ['로그인 화면으로 이동'], expectations: [expectation] };
const ok = { title: '연습', cases: [oneCase] };

/** 거절된 자리(path)를 돌려준다. 거절되지 않으면 시험이 실패한다 */
function rejectedPath(json: unknown): string {
  try {
    parsePlan(json);
  } catch (e) {
    if (e instanceof PlanError) return e.path;
    throw e;
  }
  throw new Error('거절되지 않았다');
}
const withCase = (patch: object) => ({ title: '연습', cases: [{ ...oneCase, ...patch }] });
const withExpectation = (e: unknown) => withCase({ expectations: [e] });

describe('parsePlan', () => {
  it('올바른 계획서를 그대로 돌려준다', () => {
    expect(parsePlan(ok)).toEqual(ok);
  });

  it('세 가지 확인 방법과 출처를 모두 받는다', () => {
    const plan = withCase({
      source: 'https://example.com/cases/1',
      expectations: [
        { text: '주소', verify: 'program', how: { kind: 'url', pattern: '*/settings.html' } },
        { text: '좌석', verify: 'program', how: { kind: 'state', role: 'textbox', name: '좌석 수', state: 'value=2' } },
        { text: '안내', verify: 'agent', basis: '안내 문구의 뜻' },
        { text: '어색하지 않음', verify: 'human' },
      ],
    });
    expect(parsePlan(plan)).toEqual(plan);
  });

  it('케이스가 없으면 거절한다', () => {
    expect(rejectedPath({ title: 'x', cases: [] })).toBe('cases');
  });

  it('케이스 id가 겹치면 거절한다', () => {
    expect(rejectedPath({ title: 'x', cases: [oneCase, oneCase] })).toBe('cases[1].id');
  });

  it.each(['', '한글', 'a b', 'a'.repeat(33), '<b>'])('케이스 번호 %j 를 거절한다', (id) => {
    expect(rejectedPath(withCase({ id }))).toBe('cases[0].id');
  });

  it('기대 결과가 없는 케이스를 거절한다', () => {
    expect(rejectedPath(withCase({ expectations: [] }))).toBe('cases[0].expectations');
  });

  it('program 확인에 how가 없으면 거절한다', () => {
    expect(rejectedPath(withExpectation({ text: 'x', verify: 'program' }))).toBe('cases[0].expectations[0].how');
  });

  it('agent 확인에 basis가 없으면 거절한다', () => {
    expect(rejectedPath(withExpectation({ text: 'x', verify: 'agent' }))).toBe('cases[0].expectations[0].basis');
  });

  it('모르는 verify 값을 거절한다', () => {
    expect(rejectedPath(withExpectation({ text: 'x', verify: 'auto' }))).toBe('cases[0].expectations[0].verify');
  });

  it('언제나 통과하는 빈 글자 확인을 거절한다', () => {
    const e = { text: 'x', verify: 'program', how: { kind: 'text', value: '' } };
    expect(rejectedPath(withExpectation(e))).toBe('cases[0].expectations[0].how.value');
  });

  it('프로그램이 볼 수 없는 상태 이름을 거절한다', () => {
    const e = { text: 'x', verify: 'program', how: { kind: 'state', role: 'button', name: '결제', state: 'pretty' } };
    expect(rejectedPath(withExpectation(e))).toBe('cases[0].expectations[0].how.state');
  });

  it('모르는 속성을 거절한다', () => {
    expect(rejectedPath({ ...ok, approved: true })).toBe('');
    expect(rejectedPath(withExpectation({ text: 'x', verify: 'human', how: { kind: 'text', value: 'a' } }))).toBe(
      'cases[0].expectations[0]',
    );
  });

  it('HTML 태그와 줄바꿈이 든 글을 바꾸지 않고 받는다', () => {
    const title = '<img src=x onerror=alert(1)>\n둘째 줄';
    expect(parsePlan(withCase({ title })).cases[0]!.title).toBe(title);
  });

  it('글 하나가 4000자를 넘으면 거절한다', () => {
    expect(parsePlan({ ...ok, title: 'a'.repeat(4000) }).title).toHaveLength(4000);
    expect(rejectedPath({ ...ok, title: 'a'.repeat(4001) })).toBe('title');
  });

  it('케이스가 200개를 넘으면 거절한다', () => {
    const many = (n: number) => ({ title: 'x', cases: Array.from({ length: n }, (_, i) => ({ ...oneCase, id: `${i}` })) });
    expect(parsePlan(many(200)).cases).toHaveLength(200);
    expect(rejectedPath(many(201))).toBe('cases');
  });

  it.each([null, 'x', 3, []])('객체가 아닌 것(%j)을 거절한다', (json) => {
    expect(() => parsePlan(json)).toThrow(PlanError);
  });
});
