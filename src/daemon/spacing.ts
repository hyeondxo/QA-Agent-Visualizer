import type { Redactor } from '../core/redact.js';
import type { RunView } from '../core/state.js';
import { STRUCTURAL } from './recorder.js';

/** 붙은 글에서, 띄운 글에만 빈칸이 있는 자리. 빈칸 말고 다른 것이 있으면 없다 */
export function gapsOf(joined: string, spaced: string): number[] {
  const gaps: number[] = [];
  let at = 0;
  for (let i = 0; i < spaced.length; i++) {
    const c = spaced[i]!;
    if (c === joined[at] || (c === ' ' && /\s/.test(joined[at] ?? ''))) at++;
    else if (c === ' ') gaps.push(at);
    else return [];
  }
  return at === joined.length ? gaps : [];
}

export const spread = (s: string, gaps: readonly number[]): string =>
  [...gaps, s.length].map((end, i) => s.slice(i === 0 ? 0 : gaps[i - 1], end)).join(' ');

/**
 * 밖에 보일 상태. 가린 뒤에, 화면에 떨어져 보이는 글을 띄운다.
 * 가리면서 달라진 글은 띄우지 않는다. 띄우면 갈라지는 비밀값은 붙은 글에서만 알아볼 수 있기 때문이다. 띄운 뒤에 드러난 것은 다시 가린다.
 */
export function shownView(raw: RunView, redactor: Redactor, o: { lenient?: boolean } = {}): RunView {
  const safe = redactor.deep(raw, STRUCTURAL, { ...o, remember: true });
  const fix = <K extends 'actual' | 'detail'>(to: { [P in K]?: string } & { gaps?: number[] }, from: { [P in K]?: string } & { gaps?: number[] }, key: K): void => {
    const { gaps } = from;
    if (!gaps) return;
    delete to.gaps;
    const text = from[key];
    if (text !== undefined && to[key] === text) Object.assign(to, { [key]: redactor.again(spread(text, gaps)) });
  };
  safe.cases.forEach((c, i) => c.expectations.forEach((x, j) => {
    const own = raw.cases[i]!.expectations[j]!;
    fix(x, own, 'actual');
    x.attempts?.forEach((a, k) => fix(a, own.attempts![k]!, 'actual'));
  }));
  safe.priorFailures.forEach((f, i) => fix(f, raw.priorFailures[i]!, 'detail'));
  safe.pendingPlan?.affectedFailures.forEach((f, i) => fix(f, raw.pendingPlan!.affectedFailures[i]!, 'detail'));
  return safe;
}
