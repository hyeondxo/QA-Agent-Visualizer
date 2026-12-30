import type { ActionView, Attempt, CaseView, EngineFailure, ExpectationView, HumanTurn, RunView } from '../core/state.js';

export type Item =
  | { kind: 'action'; at: string; key: string; action: ActionView }
  /** latest가 아니면 뒤에 다시 확인한 것이다 */
  | { kind: 'check'; at: string; key: string; expectation: ExpectationView; index: number; attempt: Attempt; latest: boolean }
  | { kind: 'human'; at: string; key: string; turn: HumanTurn; index: number }
  | { kind: 'engine'; at: string; key: string; failure: EngineFailure };

const byTime = (a: Item, b: Item): number => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0);

/** 한 액션 무리와 그 뒤에 일어난 일을 시간 순서로 늘어놓는다. 하지 못한 확인은 caseId의 것만 넣는다. 사람이 판단할 항목은 따로 보이므로 넣지 않는다 */
export function timeline(view: RunView, actions: ActionView[], expectations: ExpectationView[] = [], caseId?: string): Item[] {
  const mine = new Set(actions.map((a) => a.actionId));
  const here = (x: { actionId?: string }): boolean => x.actionId !== undefined && mine.has(x.actionId);
  return [
    ...actions.map((action): Item => ({ kind: 'action', at: action.at, key: action.actionId, action })),
    ...expectations.flatMap((expectation, index) =>
      expectation.verify === 'human' ? [] : (expectation.attempts ?? []).map((attempt, i, all): Item => ({
        kind: 'check', at: attempt.at, key: `check-${index}-${i}`, expectation, index, attempt, latest: i === all.length - 1,
      }))),
    ...view.humanTurns.flatMap((turn, index): Item[] => (here(turn) ? [{ kind: 'human', at: turn.startedAt, key: `human-${turn.startedAt}`, turn, index }] : [])),
    ...view.engineFailures.filter((f) => (f.caseId === undefined ? here(f) : f.caseId === caseId)).map((failure, i): Item => ({ kind: 'engine', at: failure.at, key: `engine-${i}-${failure.at}`, failure })),
  ].sort(byTime);
}

/** 결과에 쓰이는 액션과, 앞선 계획에서 한 액션 */
export function splitActions(c: CaseView): { current: ActionView[]; earlier: ActionView[] } {
  return {
    current: c.actions.filter((a) => a.revision >= c.sinceRevision),
    earlier: c.actions.filter((a) => a.revision < c.sinceRevision),
  };
}
