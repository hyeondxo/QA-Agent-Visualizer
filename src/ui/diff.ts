import type { CaseChange, CaseView, ExpectationView } from '../core/state.js';
import { el, long } from './dom.js';
import { verifyText } from './labels.js';
import { line, tags } from './rows.js';
import { caseKey, expectationKey } from './same.js';

type Expected = Pick<ExpectationView, 'text' | 'verify' | 'how' | 'basis'>;
/** 계획서의 케이스와, 화면에 있는 승인된 케이스를 함께 받는다 */
type Case = Pick<CaseView, 'id' | 'title' | 'source' | 'steps'> & { expectations: Expected[] };

/** 앞에만 있는 것. 같은 것이 여러 번 있으면 수까지 본다 */
function missing<T>(from: T[], to: T[], key: (x: T) => string): T[] {
  const left = to.map(key);
  return from.filter((x) => {
    const at = left.indexOf(key(x));
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
}

const EFFECT: Record<CaseChange['effect'], string> = {
  added: '새 케이스',
  removed: '빠지는 케이스',
  recheck: '내용이 바뀜',
  renamed: '제목이나 출처만 바뀜',
};
/** 클수록 사람이 덜 봐도 되는 확인이다 */
const STRENGTH: Record<Expected['verify'], number> = { human: 0, agent: 1, program: 2 };

const block = (key: string, name: string, list: string[], tone: 'gone' | 'new'): HTMLElement | false => list.length > 0 && el('div', { class: `diff ${tone}` },
  el('p', { class: 'name' }, name), el('ul', {}, ...list.map((l, i) => el('li', {}, long(`${key}-${tone}-${i}`, l)))));

function stepsDiff(key: string, before: string[], after: string[]): (HTMLElement | false)[] {
  const same = (s: string): string => s;
  const [gone, added] = [missing(before, after, same), missing(after, before, same)];
  return [
    block(`${key}-step`, '할 일에서 없어진 줄', gone, 'gone'), block(`${key}-step`, '할 일에서 더해진 줄', added, 'new'),
    gone.length + added.length === 0 && before.join('\n') !== after.join('\n') && el('p', { class: 'hint' }, '할 일의 순서가 바뀌었습니다.'),
  ];
}

const programs = (list: Expected[]): number => list.filter((x) => x.verify === 'program').length;
const fewer = (what: string, from: number, to: number): HTMLElement | false => to < from && el('p', { class: 'warn weaker' }, `${what} ${from}개에서 ${to}개로 줄었습니다`);

/** 케이스를 빼거나 번호를 바꾸며 줄인 것은 케이스끼리 견줘서는 드러나지 않아, 계획서 전체의 수도 견준다 */
export function fewerPrograms(before: Case[], after: Case[]): (HTMLElement | false)[] {
  const count = (cases: Case[]): number => cases.reduce((n, c) => n + programs(c.expectations), 0);
  return [fewer('계획서 전체에서 프로그램이 확인하는 기대 결과가', count(before), count(after))];
}

/** 두 케이스에 함께 있는 줄의 몫. 제목, 할 일, 기대 결과의 글을 본다 */
function likeness(a: Case, b: Case): number {
  const all = (c: Case): string[] => [c.title, ...c.steps, ...c.expectations.map((x) => x.text)];
  const [x, y] = [all(a), all(b)];
  return (x.length - missing(x, y, (s) => s).length) / Math.min(x.length, y.length);
}

/** 번호가 새것인 케이스와 가장 비슷한, 빠지는 케이스. 절반도 같지 않으면 다른 케이스로 본다 */
export function renumbered(id: string, before: Case[], after: Case[]): Case | undefined {
  const next = after.find((c) => c.id === id);
  if (!next || before.some((c) => c.id === id)) return undefined;
  const gone = before.filter((c) => !after.some((x) => x.id === c.id)).map((c) => ({ c, like: likeness(c, next) }));
  const [best] = gone.sort((a, b) => b.like - a.like);
  return best && best.like >= 0.5 ? best.c : undefined;
}

function moved(key: string, old: Case, next: Case): (HTMLElement | false)[] {
  const { weaker, rest } = expectationsDiff(`${key}-moved`, old.expectations, next.expectations);
  const told = (text: string): HTMLElement => el('p', { class: 'warn' }, `빠지는 케이스 [${old.id}]과 비슷합니다. ${text}`);
  if (caseKey(old) === caseKey(next)) return [told('번호만 바뀌었습니다')];
  const checks = [...weaker, ...rest].filter((x) => x !== false);
  return [told(checks.length ? '번호가 바뀌고 확인이 줄거나 달라졌습니다' : '번호와 할 일이 바뀌었습니다'), ...checks];
}

/** 확인이 줄거나 약해진 것은 다른 변경에 묻히지 않게 먼저 보인다 */
function expectationsDiff(key: string, before: Expected[], after: Expected[]): { weaker: (HTMLElement | false)[]; rest: (HTMLElement | false)[] } {
  const gone = missing(before, after, expectationKey);
  const added = missing(after, before, expectationKey);
  const pairs: [Expected, Expected][] = [];
  for (const old of [...gone]) {
    const at = added.findIndex((x) => x.text === old.text);
    if (at < 0) continue;
    pairs.push([old, added.splice(at, 1)[0]!]);
    gone.splice(gone.indexOf(old), 1);
  }
  const text = (x: Expected): string => `${x.text} (${verifyText(x)})`;
  return {
    weaker: [
      fewer('기대 결과가', before.length, after.length),
      fewer('프로그램이 확인하는 기대 결과가', programs(before), programs(after)),
      ...pairs.map(([old, next], i) => el('div', { class: 'warn weaker' },
        el('p', {}, `확인 방법이 ${STRENGTH[next.verify] < STRENGTH[old.verify] ? '약해졌습니다' : '바뀌었습니다'}: `, long(`${key}-pair-${i}`, old.text)),
        el('p', {}, long(`${key}-pair-old-${i}`, verifyText(old))), el('p', {}, '→ ', long(`${key}-pair-new-${i}`, verifyText(next))))),
    ],
    rest: [
      block(`${key}-expect`, '기대 결과에서 없어진 줄', gone.map(text), 'gone'), block(`${key}-expect`, '기대 결과에서 더해진 줄', added.map(text), 'new'),
      gone.length + added.length + pairs.length === 0 && before.map(expectationKey).join() !== after.map(expectationKey).join() && el('p', { class: 'hint' }, '기대 결과의 순서가 바뀌었습니다.'),
    ],
  };
}

/** 달라진 케이스 하나를 앞뒤와 함께 보인다. key는 접은 글을 구분하는 앞머리고, was는 번호를 바꾼 것으로 보이는 앞의 케이스다 */
export function changed(key: string, effect: CaseChange['effect'], before: Case | undefined, after: Case | undefined, note = '', was?: Case): HTMLElement {
  const now = (after ?? before)!;
  const both = before && after;
  const checks = both && expectationsDiff(key, before.expectations, after.expectations);
  return el('li', {}, tags([{ text: EFFECT[effect] + note, tone: 'human' }]), long(`${key}-title`, `[${now.id}] ${now.title}`),
    ...(was && after ? moved(key, was, after) : []),
    ...(checks ? checks.weaker : []),
    both && before.title !== after.title && line('앞의 제목', long(`${key}-previous`, before.title)),
    both && before.source !== after.source && line('앞의 출처', long(`${key}-source`, before.source ?? '없음')),
    both && before.source !== after.source && line('새 출처', long(`${key}-new-source`, after.source ?? '없음')),
    ...(both ? stepsDiff(key, before.steps, after.steps) : []),
    ...(checks ? checks.rest : []));
}

/** 두 계획서를 견줘 달라진 케이스를 늘어놓는다. 같으면 비어 있다 */
export function compare(key: string, before: Case[], after: Case[]): HTMLElement[] {
  const nodes = after.flatMap((next, i) => {
    const old = before.find((c) => c.id === next.id);
    if (!old) return [changed(`${key}-${i}`, 'added', undefined, next, '', renumbered(next.id, before, after))];
    const same = caseKey(old) === caseKey(next);
    if (same && old.title === next.title && old.source === next.source) return [];
    return [changed(`${key}-${i}`, same ? 'renamed' : 'recheck', old, next)];
  });
  const removed = before.filter((c) => !after.some((next) => next.id === c.id));
  return [...nodes, ...removed.map((c, i) => changed(`${key}-removed-${i}`, 'removed', c, undefined))];
}
