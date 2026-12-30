import type { SceneShot } from '../core/types.js';
import type { ActionView, Attempt, CaseView, EngineFailure, ExpectationView, HumanTurn, RunView, ScreenFlag, StepMark, Unverified } from '../core/state.js';

export type Item =
  | { kind: 'action'; at: string; key: string; action: ActionView }
  /** latest가 아니면 뒤에 다시 확인한 것이다 */
  | { kind: 'check'; at: string; key: string; expectation: ExpectationView; index: number; attempt: Attempt; latest: boolean }
  | { kind: 'human'; at: string; key: string; turn: HumanTurn; index: number; planned: boolean } // planned는 이 케이스의 계획 줄을 사람이 하는 것
  | { kind: 'read'; at: string; key: string; mark: StepMark }
  | { kind: 'unverified'; at: string; key: string; expectation: ExpectationView; index: number; left: Unverified }
  | { kind: 'scene'; at: string; key: string; expectation: ExpectationView; index: number; shot: SceneShot }
  | { kind: 'flag'; at: string; key: string; flag: ScreenFlag }
  | { kind: 'engine'; at: string; key: string; failure: EngineFailure };

const byTime = (a: Item, b: Item): number => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0);

/** 사람 차례가 지금의 어느 케이스의 계획 줄을 하는 것인지. 케이스가 빠졌거나 바뀌었으면 없다 */
export const turnCase = (view: RunView, t: HumanTurn): string | undefined =>
  view.cases.find((c) => c.id === t.caseId && t.revision! >= c.sinceRevision)?.id;

/** 사람이 판단할 장면을 찍은 것. 전체 기록에서는 판단하는 자리에 보이므로 패널만 쓴다 */
export const scenes = (c: CaseView): Item[] => c.expectations.flatMap((expectation, index) => {
  const { sceneAt, earlierScenes = [] } = expectation;
  const all = [...earlierScenes, ...(sceneAt === undefined ? [] : [{ ...expectation, at: sceneAt }])];
  return all.map((shot, i): Item => ({ kind: 'scene', at: shot.at, key: `scene-${index}-${i}`, expectation, index, shot }));
});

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
    ...expectations.flatMap((expectation, index) => (expectation.unverified ?? []).map((left, i): Item => ({ kind: 'unverified', at: left.at, key: `unverified-${index}-${i}`, expectation, index, left }))),
    ...(view.cases.find((c) => c.id === caseId)?.marks ?? []).flatMap((mark, i): Item[] => (mark.by === 'read' ? [{ kind: 'read', at: mark.at, key: `read-${i}`, mark }] : [])),
    ...view.flags.filter((f) => f.caseId === caseId).map((flag, i): Item => ({ kind: 'flag', at: flag.at, key: `flag-${i}`, flag })),
    ...view.humanTurns.flatMap((turn, index): Item[] => {
      const home = turnCase(view, turn);
      const planned = home !== undefined;
      return (planned ? home === caseId : here(turn)) ? [{ kind: 'human', at: turn.startedAt, key: `human-${turn.startedAt}`, turn, index, planned }] : [];
    }),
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
