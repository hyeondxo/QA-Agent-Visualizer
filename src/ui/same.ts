// 케이스가 같은지 보는 기준. 상태를 계산하는 쪽과 화면이 함께 쓴다.
import type { ExpectationView } from '../core/state.js';

type Checked = Pick<ExpectationView, 'text' | 'verify' | 'how' | 'basis'>;

export const expectationKey = (e: Checked): string => JSON.stringify([e.text, e.verify, e.how ?? null, e.basis ?? null]);

/** 할 일과 기대 결과를 구조 그대로 견준다. 글로 이어 붙이면 할 일에 적은 기대 결과가 진짜와 같아 보인다 */
export const caseKey = (c: { steps: string[]; expectations: Checked[] }): string => JSON.stringify([c.steps, c.expectations.map(expectationKey)]);
