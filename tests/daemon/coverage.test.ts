import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { EventLog } from '../../src/core/events.js';
import { runDir } from '../../src/core/paths.js';
import { Redactor } from '../../src/core/redact.js';
import { MemorySecretStore } from '../../src/core/secrets.js';
import type { BoardResult, BoardRow, CoverageBoard, CoverageChange, Previous, Scope } from '../../src/daemon/coverage.js';
import { previousList, reviewOf, withoutListOf } from '../../src/daemon/coverage.js';
import { MAX_READ, MAX_SEEN, pastRun, readBoard, readDigests, safeWith } from '../../src/daemon/past.js';
import type { RunEventBody } from '../../src/core/types.js';
import { isolateHome } from './helpers.js';
import { act, approve, check, did, DONE, HUMAN, kase, listOf, planOf, PROGRAM, writeRun } from './runs.js';

isolateHome();
const board = (current?: string, secrets = new MemorySecretStore()): Promise<CoverageBoard> => readBoard(secrets, current);
const scope = async (current?: string): Promise<Scope> => {
  const { scopes } = await board(current);
  expect(scopes).toHaveLength(1);
  return scopes[0]!;
};
const all = (s: Scope): BoardRow[] => [...s.areas.flatMap((a) => a.rows), ...s.extra];
const rowOf = (s: Scope, id: string): BoardRow => all(s).find((r) => r.id === id)!;
const results = (s: Scope): Record<string, BoardResult> => Object.fromEntries(all(s).map((r) => [r.id, r.result]));
const sum = (s: Scope): number => Object.values(s.counts).reduce((a, b) => a + b, 0);
const D = (day: number, hour = 1): string => `2026-01-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const maple = (...ids: string[]) => ({ coverage: listOf('maple', ids) });

describe('계산 규칙', () => {
  it('1. 마무리됐거나, 멈췄거나, 에이전트가 다 돈 주행만 센다. 도는 주행과 끝나지 않은 채 남은 주행은 따로 알린다', async () => {
    writeRun(D(1), [...approve(planOf(kase('1'))), ...did('1', 'pass'), ...DONE], maple('1', '2', '3'));
    writeRun(D(2), [...approve(planOf(kase('2'))), ...did('2', 'pass'), { type: 'stopped' }], maple('1', '2', '3'));
    writeRun(D(3), [...approve(planOf(kase('3'))), ...did('3', 'pass'), { type: 'agent_done' }], maple('1', '2', '3'));
    writeRun(D(4), [...approve(planOf(kase('1'))), ...did('1', 'fail')], maple('1', '2', '3'));
    const now = writeRun(D(5), [...approve(planOf(kase('1'))), ...did('1', 'fail')], maple('1', '2', '3'));
    const b = await board(now);
    expect(results(b.scopes[0]!)).toEqual({ 1: 'pass', 2: 'pass', 3: 'pass' });
    expect(b).toMatchObject({ running: true, unfinished: 1 });
    expect(b.scopes[0]!.runs).toBe(3);
    appendFileSync(join(runDir(now), 'events.jsonl'), `${JSON.stringify({ at: D(6), type: 'agent_done' })}\n`);
    const after = await board(now);
    expect(results(after.scopes[0]!)[1]).toBe('fail');
    expect(after.running).toBe(false);
  });

  it('2. 마지막으로 승인된 계획의 결과를 쓴다. 승인되지 않은 계획은 보지 않는다', async () => {
    writeRun(D(1), [...approve(planOf(kase('1'))), ...did('1', 'pass'), { type: 'plan_submitted', plan: planOf(kase('1', { title: '몰래' }), kase('2')), revision: 2 }, { type: 'stopped' }], maple('1', '2'));
    const s = await scope();
    expect(results(s)).toEqual({ 1: 'pass', 2: 'none' });
    expect(rowOf(s, '1').runTitle).toBeUndefined();
  });

  it('3. 손대기 전에 멈춘 케이스는 돌리지 않은 것이고, 다 돌았다고 한 주행에서도 같다. 앞의 결과를 두고 손대지 않았다고 적는다', async () => {
    const first = writeRun(D(1), [...approve(planOf(kase('1'), kase('2'))), ...did('1', 'pass'), ...did('2', 'pass'), ...DONE], maple('1', '2', '3'));
    writeRun(D(2), [...approve(planOf(kase('1'), kase('2'), kase('3'))), ...did('1', 'pass'), { type: 'stopped' }], maple('1', '2', '3'));
    let s = await scope();
    expect(results(s)).toEqual({ 1: 'pass', 2: 'pass', 3: 'none' });
    expect(rowOf(s, '2').last!.runId).toBe(first);
    expect(rowOf(s, '2').history).toHaveLength(1);
    const UNTOUCHED = '가장 최근 주행의 계획에 있었으나 손대지 않음';
    expect(['1', '2', '3'].map((id) => rowOf(s, id).notes)).toEqual([['멈춘 주행'], [UNTOUCHED], [UNTOUCHED]]);
    // 지켜진 통과는 살펴볼 것이다. 돌린 적이 없는 것은 이미 안 돌림으로 보인다
    expect(['1', '2', '3'].map((id) => rowOf(s, id).flagged)).toEqual([false, true, false]);
    // 케이스를 끝냈다고만 한 것은 손댄 것이 아니다
    writeRun(D(3), [...approve(planOf(kase('2'), kase('3'))), { type: 'case_ended', caseId: '3' }, ...DONE], maple('1', '2', '3'));
    s = await scope();
    expect(results(s)).toEqual({ 1: 'pass', 2: 'pass', 3: 'none' });
    expect(rowOf(s, '2')).toMatchObject({ last: { runId: first }, notes: [UNTOUCHED] });
    writeRun(D(4), [...approve(planOf(kase('2'))), ...did('2', 'pass'), ...DONE], maple('1', '2', '3'));
    expect(rowOf(await scope(), '2')).toMatchObject({ notes: [], flagged: false });
    writeRun(D(5), [...approve(planOf(kase('3'))), ...did('3', 'fail'), ...DONE], maple('1', '2', '3'));
    writeRun(D(6), [...approve(planOf(kase('3'))), ...DONE], maple('1', '2', '3'));
    expect(rowOf(await scope(), '3')).toMatchObject({ result: 'fail', notes: [UNTOUCHED], flagged: false });
  });

  it('4. 멈춘 주행의 결과를 그대로 쓰고 멈췄다고 적는다. 끊긴 케이스는 앞의 통과를 덮는 미확인이다', async () => {
    writeRun(D(1), [...approve(planOf(kase('1'))), ...did('1', 'pass'), ...DONE], maple('1'));
    writeRun(D(2), [...approve(planOf(kase('1'))), ...act('1'), { type: 'stopped' }], maple('1'));
    const r = rowOf(await scope(), '1');
    expect(r).toMatchObject({ result: 'unchecked', notes: ['멈춘 주행'] });
    expect(r.history.map((h) => h.result)).toEqual(['pass', 'unchecked']);
  });

  it('5, 6. 마무리 전에도 세고, 판단이 들어오면 바뀐다. 더 판단할 수 없는 주행의 판단 대기에는 그렇다고 적는다', async () => {
    const run = writeRun(D(1), [...approve(planOf(kase('1', { expectations: [HUMAN] }))), ...act('1'), { type: 'case_ended', caseId: '1' }, { type: 'agent_done' }], maple('1'));
    expect(rowOf(await scope(run), '1')).toMatchObject({ result: 'needs_human', notes: [] });
    expect(rowOf(await scope(), '1')).toMatchObject({ result: 'needs_human', notes: ['이 주행에서는 더 판단할 수 없습니다'] });
    const add = (e: object) => appendFileSync(join(runDir(run), 'events.jsonl'), `${JSON.stringify(e)}\n`);
    add({ at: D(2), type: 'check_done', caseId: '1', index: 0, verdict: 'pass', judge: 'human' });
    expect(rowOf(await scope(run), '1').result).toBe('pass');
    writeRun(D(3), [...approve(planOf(kase('2', { expectations: [HUMAN] }))), ...act('2'), ...DONE], maple('1', '2'));
    const done = await scope(writeRun(D(4), []));
    expect(rowOf(done, '2').notes).toEqual(['이 주행에서는 더 판단할 수 없습니다']);
  });

  it('6. 지금 주행이어도 마무리했으면 더 판단할 수 없다', async () => {
    const run = writeRun(D(1), [...approve(planOf(kase('1', { expectations: [HUMAN] }))), ...act('1'), ...DONE], maple('1'));
    expect(rowOf(await scope(run), '1').notes).toEqual(['이 주행에서는 더 판단할 수 없습니다']);
  });

  it('7. 실패한 뒤에 계획에서 뺀 케이스는 실패고, 돌리다가 뺀 것은 미확인이다. 손대지 않고 뺀 것만 앞 주행의 결과로 남는다', async () => {
    const four = planOf(kase('1'), kase('2'), kase('3'), kase('4'));
    writeRun(D(1), [...approve(four), ...['1', '2', '3', '4'].flatMap((id) => did(id, 'pass')), ...DONE], maple('1', '2', '3', '4'));
    writeRun(D(2), [...approve(four), ...did('1', 'fail'), ...act('2'), ...approve(planOf(kase('3')), 2), ...did('3', 'pass'), ...DONE], maple('1', '2', '3', '4'));
    const s = await scope();
    expect(rowOf(s, '1')).toMatchObject({ result: 'fail', notes: ['실패한 뒤 계획에서 빠짐'] });
    expect(rowOf(s, '1').history.map((h) => h.result)).toEqual(['pass', 'fail']);
    expect(rowOf(s, '2')).toMatchObject({ result: 'unchecked', notes: ['손댄 뒤 계획에서 빠짐'] });
    expect(rowOf(s, '2').history.map((h) => h.result)).toEqual(['pass', 'unchecked']);
    expect(rowOf(s, '4')).toMatchObject({ result: 'pass', notes: [] });
    expect(rowOf(s, '4').history).toHaveLength(1);
  });

  it.each([
    ['미확인으로 남김', [{ type: 'check_unverified', caseId: '1', index: 0, reason: '까닭' }]],
    ['액션 없이 판정', [check('1', 'pass')]],
    ['읽기로 남김', [{ type: 'step_read', caseId: '1', step: 0 }]],
    ['장면을 찍음', [{ type: 'scene_captured', caseId: '1', index: 0 }]],
    ['사람 차례로 함', [{ type: 'human_requested', ask: '해 주세요', caseId: '1', step: 0 }, { type: 'human_done', outcome: 'done', url: '' }]],
  ] as [string, RunEventBody[]][])('7. %s 뒤에 계획에서 빼거나 바꾸고 다시 돌리지 않으면, 앞 주행의 통과로 돌아가지 않는다', async (_what, touch) => {
    writeRun(D(1), [...approve(planOf(kase('1'))), ...did('1', 'pass'), ...DONE], maple('1', '2'));
    writeRun(D(2), [...approve(planOf(kase('1', { title: '그때 제목' }))), ...touch, ...approve(planOf(kase('2')), 2), ...did('2', 'pass'), ...DONE], maple('1', '2'));
    expect(rowOf(await scope(), '1')).toMatchObject({ result: 'unchecked', runTitle: '그때 제목', notes: ['손댄 뒤 계획에서 빠짐'] });
    writeRun(D(3), [...approve(planOf(kase('1'))), ...touch, ...approve(planOf(kase('1', { steps: ['다른 줄'] })), 2), { type: 'stopped' }], maple('1', '2'));
    expect(rowOf(await scope(), '1')).toMatchObject({ result: 'unchecked', notes: expect.arrayContaining(['손댄 뒤 계획이 바뀌고 다시 돌리지 않음', '멈춘 주행']) });
  });

  it('7. 실패했다가 다시 확인해 통과한 뒤에 뺀 케이스는 실패로 두되, 통과한 적이 있다고 적는다', async () => {
    writeRun(D(1), [...approve(planOf(kase('1'), kase('2'))), ...did('1', 'fail'), check('1', 'pass'), ...approve(planOf(kase('2')), 2), ...did('2', 'pass'), ...DONE], maple('1', '2'));
    expect(rowOf(await scope(), '1')).toMatchObject({ result: 'fail', notes: ['실패한 뒤 계획에서 빠짐', '다시 확인해 통과한 적 있음'] });
  });

  it('7. 실패한 뒤 계획을 바꾸고 다시 손대기 전에 멈춰도, 앞 주행의 통과로 돌아가지 않는다', async () => {
    writeRun(D(1), [...approve(planOf(kase('1'))), ...did('1', 'pass'), ...DONE], maple('1'));
    writeRun(D(2), [...approve(planOf(kase('1'))), ...did('1', 'fail'), ...approve(planOf(kase('1', { steps: ['다른 줄'] })), 2), { type: 'stopped' }], maple('1'));
    expect(rowOf(await scope(), '1')).toMatchObject({ result: 'fail', notes: ['실패한 뒤 계획이 바뀌고 다시 돌리지 않음', '앞 주행과 확인 방법이 다름. 앞 결과는 통과', '멈춘 주행'] });
  });

  it('8. 바뀌어 다시 돈 케이스에 앞선 계획의 실패가 있으면 결과는 그대로 두고 표시한다', async () => {
    writeRun(D(1), [...approve(planOf(kase('1'), kase('2'))), ...did('1', 'fail'), ...did('2', 'pass'), ...approve(planOf(kase('1', { steps: ['다른 줄'] }), kase('2')), 2), ...did('1', 'pass'), ...DONE], maple('1', '2'));
    const s = await scope();
    expect(rowOf(s, '1')).toMatchObject({ result: 'pass', flagged: true, notes: ['앞선 계획의 실패 있음'] });
    expect(rowOf(s, '2')).toMatchObject({ result: 'pass', flagged: false, notes: [] });
  });

  it('깨끗하지 않은 통과의 까닭을 함께 적는다', async () => {
    writeRun(D(1), [...approve(planOf(kase('1'), kase('2'))), check('1', 'pass'), ...act('2'), check('2', 'fail'), check('2', 'pass'), ...DONE], maple('1', '2'));
    const s = await scope();
    expect(rowOf(s, '1')).toMatchObject({ result: 'pass', flagged: true, notes: ['액션 없이 통과'] });
    expect(rowOf(s, '2')).toMatchObject({ result: 'pass', flagged: true, notes: ['다시 확인해 통과'] });
  });

  it('9. 가장 최근 주행의 결과 그대로이고 섞지 않는다. 지난 결과는 오래된 것부터 다섯 개까지다', async () => {
    const verdicts = ['fail', 'pass', 'pass', 'fail', 'pass', 'fail', 'pass'] as const;
    const runs = verdicts.map((v, i) => writeRun(D(i + 1), [...approve(planOf(kase('1'))), ...did('1', v), ...DONE], maple('1')));
    const last = writeRun(D(9), [...approve(planOf(kase('1', { expectations: [PROGRAM, PROGRAM] }))), ...did('1', 'pass'), ...DONE], maple('1'));
    const r = rowOf(await scope(), '1');
    expect(r).toMatchObject({ result: 'unchecked', last: { runId: last, startedAt: D(9), name: '주행 2026-01-09' } });
    expect(r.history.map((h) => h.result)).toEqual(['fail', 'pass', 'fail', 'pass', 'unchecked']);
    expect(r.history.map((h) => h.runId)).toEqual([...runs.slice(-4), last]);
    expect(r.history.map((h) => h.changed ?? false)).toEqual([false, false, false, false, true]);
  });

  it('10, 11. 돌린 기록이 없으면 안 돌림이고, 수의 합은 범위 목록의 케이스 수와 같다', async () => {
    writeRun(D(1), [...approve(planOf(kase('1'), kase('2'), kase('4', { expectations: [HUMAN] }), kase('5'), kase('99'))), ...did('1', 'pass'), ...did('2', 'fail'), ...act('4'), ...act('5'), ...did('99', 'fail'), ...DONE], maple('1', '2', '3', '4', '5'));
    const s = await scope();
    expect(s.counts).toEqual({ pass: 1, fail: 1, unchecked: 1, needs_human: 1, none: 1 });
    expect(s.total).toBe(5);
    expect(sum(s)).toBe(s.total);
    expect(rowOf(s, '3')).toMatchObject({ result: 'none', notes: [], history: [] });
    expect(rowOf(s, '3').last).toBeUndefined();
    expect(s.extra.map((r) => [r.id, r.result])).toEqual([['99', 'fail']]);
  });
});

describe('쉬운 계획으로 낸 통과', () => {
  const run = (day: number, verdict: 'pass' | 'fail', steps = ['누르기'], over = {}) => writeRun(D(day), [...approve(planOf(kase('1', { steps, ...over }))), ...did('1', verdict), ...DONE], maple('1'));

  it('앞 주행과 할 일이나 기대 결과가 다르면 표시하고, 앞 결과와 함께 까닭을 적는다', async () => {
    run(1, 'fail');
    run(2, 'pass', ['쉬운 줄']);
    expect(rowOf(await scope(), '1')).toMatchObject({ result: 'pass', flagged: true, notes: ['앞 주행과 확인 방법이 다름. 앞 결과는 실패'] });
  });

  it('쉬운 계획을 거듭 돌려도, 실패했을 때의 방법으로 통과하기 전에는 표시가 남는다', async () => {
    run(1, 'fail');
    run(2, 'pass', ['쉬운 줄']);
    run(3, 'pass', ['쉬운 줄']);
    expect(rowOf(await scope(), '1')).toMatchObject({ flagged: true, notes: ['실패했을 때와 확인 방법이 다름'] });
    run(4, 'fail');
    run(5, 'pass');
    run(6, 'pass', ['쉬운 줄']);
    run(7, 'pass', ['쉬운 줄']);
    expect(rowOf(await scope(), '1')).toMatchObject({ flagged: false, notes: [] });
  });

  const EASY = kase('1', { steps: ['쉬운 줄'] });
  const failedAction: RunEventBody[] = [
    { type: 'action_requested', actionId: 'broken', request: { caseId: '1', step: 0, say: '누르기', kind: 'click', ref: 'e1' } },
    { type: 'action_done', actionId: 'broken', ok: false, error: '누르지 못함', url: 'http://127.0.0.1/' },
  ];
  describe.each([['확인의 실패', did('1', 'fail')], ['액션의 실패', failedAction]] as [string, RunEventBody[]][])('%s 뒤에 같은 주행 안에서', (_kind, failing) => {
    it.each([
      ['쉬운 계획으로 바꿔 통과', [...approve(planOf(EASY), 2), ...did('1', 'pass'), ...DONE], ['pass', 'pass']],
      ['계획에서 뺌', [...approve(planOf(kase('2')), 2), ...did('2', 'pass'), ...DONE], ['fail', 'pass']],
      ['쉬운 계획을 승인하고 멈춤', [...approve(planOf(EASY), 2), { type: 'stopped' }], ['fail', 'pass']],
    ] as [string, RunEventBody[], string[]][])('%s: 다음 주행에서 쉬운 계획으로 통과해도 표시가 남고, 실패했을 때의 방법으로 통과하면 없어진다', async (_what, rest, results) => {
      writeRun(D(1), [...approve(planOf(kase('1'), kase('2'))), ...failing, ...rest], maple('1', '2'));
      run(2, 'pass', ['쉬운 줄']);
      const r = rowOf(await scope(), '1');
      expect(r.history.map((h) => h.result)).toEqual(results);
      expect(r).toMatchObject({ result: 'pass', flagged: true, notes: ['실패했을 때와 확인 방법이 다름'] });
      expect(r.history.map((h) => h.failedWithin ?? false)).toEqual([results[0] === 'pass', false]);
      run(3, 'pass');
      run(4, 'pass');
      expect(rowOf(await scope(), '1')).toMatchObject({ flagged: false, notes: [] });
    });
  });

  it('앞 주행과 방법이 다르고 앞 결과가 실패가 아니어도, 그 앞에 풀리지 않은 실패가 있으면 함께 적는다', async () => {
    run(1, 'fail');
    run(2, 'pass', ['쉬운 줄']);
    run(3, 'pass', ['더 쉬운 줄']);
    expect(rowOf(await scope(), '1').notes).toEqual(['앞 주행과 확인 방법이 다름. 앞 결과는 통과', '실패했을 때와 확인 방법이 다름']);
  });

  it('같은 주행 안에서 실패했을 때의 방법으로 되돌려 통과했으면, 다음 주행에는 표시하지 않는다', async () => {
    writeRun(D(1), [...approve(planOf(kase('1'))), ...did('1', 'fail'), ...approve(planOf(EASY), 2), ...did('1', 'pass'), ...approve(planOf(kase('1')), 3), ...did('1', 'pass'), ...DONE], maple('1'));
    run(2, 'pass');
    expect(rowOf(await scope(), '1')).toMatchObject({ flagged: false, notes: [] });
  });

  it('실패를 같은 계획에서 다시 확인해 통과한 뒤에 계획을 바꿨으면, 다음 주행에는 표시하지 않는다. 덜 확인했으면 표시한다', async () => {
    const two = kase('1', { expectations: [PROGRAM, { ...PROGRAM, text: '둘째' }] });
    const later = [...approve(planOf(EASY), 2), ...did('1', 'pass'), ...DONE];
    writeRun(D(1), [...approve(planOf(two)), ...did('1', 'fail'), check('1', 'pass'), check('1', 'pass', 1), ...later], maple('1'));
    run(2, 'pass', ['쉬운 줄']);
    expect(rowOf(await scope(), '1')).toMatchObject({ flagged: false, notes: [] });
    writeRun(D(3), [...approve(planOf(two)), ...did('1', 'fail'), check('1', 'pass'), ...later], maple('1'));
    run(4, 'pass', ['쉬운 줄']);
    expect(rowOf(await scope(), '1').notes).toEqual(['실패했을 때와 확인 방법이 다름']);
  });

  it('액션이 실패한 것은 같은 계획에서 다시 확인해 통과해도 풀리지 않는다', async () => {
    writeRun(D(1), [...approve(planOf(kase('1'))), ...failedAction, check('1', 'pass'), ...approve(planOf(EASY), 2), ...did('1', 'pass'), ...DONE], maple('1'));
    run(2, 'pass', ['쉬운 줄']);
    expect(rowOf(await scope(), '1').notes).toEqual(['실패했을 때와 확인 방법이 다름']);
  });

  it('제목만 바꾼 계획은 앞 계획의 판정을 이어받고, 액션이 끝나기 전에 계획이 바뀌면 시작한 때의 계획이 실패한 것이다', async () => {
    const two = (title: string) => kase('1', { title, expectations: [PROGRAM, { ...PROGRAM, text: '둘째' }] });
    writeRun(D(1), [...approve(planOf(two('앞'))), ...did('1', 'fail'), check('1', 'pass'), ...approve(planOf(two('뒤')), 2), check('1', 'pass', 1), ...approve(planOf(EASY), 3), ...did('1', 'pass'), ...DONE], maple('1'));
    run(2, 'pass', ['쉬운 줄']);
    expect(rowOf(await scope(), '1')).toMatchObject({ flagged: false, notes: [] });
    const [asked, broke] = failedAction as [RunEventBody, RunEventBody];
    writeRun(D(3), [...approve(planOf(kase('1'))), asked, ...approve(planOf(EASY), 2), broke, ...did('1', 'pass'), ...DONE], maple('1'));
    run(4, 'pass', ['쉬운 줄']);
    expect(rowOf(await scope(), '1').notes).toEqual(['실패했을 때와 확인 방법이 다름']);
  });

  it('제목이 목록과 다르면 표시한다. 목록이 없으면 앞 주행의 제목과 견준다', async () => {
    run(1, 'pass', ['누르기'], { title: '쉬운 것' });
    expect(rowOf(await scope(), '1')).toMatchObject({ flagged: true, runTitle: '쉬운 것' });
    run(2, 'pass');
    expect(rowOf(await scope(), '1')).toMatchObject({ flagged: false, notes: [] });
    for (const [day, title] of [[3, '결제'], [4, '쉬운 결제']] as const) writeRun(D(day), [...approve(planOf(kase('1', { title }))), ...did('1', 'pass'), ...DONE], { hosts: ['b.example'] });
    const b = await board();
    expect(rowOf(b.scopes.find((s) => !s.name)!, '1')).toMatchObject({ flagged: true, notes: ['앞 주행과 제목이 다름'] });
  });

  it('사이에 계획에서 빠진 결과가 끼어도, 견줄 수 있는 가장 가까운 앞 주행과 견준다', async () => {
    run(1, 'pass');
    writeRun(D(2), [...approve(planOf(kase('1'), kase('2'))), ...did('1', 'fail'), ...approve(planOf(kase('2')), 2), ...did('2', 'pass'), ...DONE], maple('1', '2'));
    run(3, 'pass', ['쉬운 줄']);
    const r = rowOf(await scope(), '1');
    expect(r.history.map((h) => h.changed ?? false)).toEqual([false, false, true]);
    expect(r).toMatchObject({ flagged: true, notes: ['앞 주행과 확인 방법이 다름. 앞 결과는 실패'] });
  });
});

describe('범위 목록', () => {
  it('승인된 적이 있는 가장 최근 주행의 목록을 쓴다. 승인하지 않은 목록은 쓰지 않는다', async () => {
    const first = writeRun(D(1), [...approve(planOf(kase('1'))), ...did('1', 'pass'), ...DONE], maple('1', '2'));
    writeRun(D(2), [{ type: 'plan_submitted', plan: planOf(kase('1')), revision: 1 }, { type: 'stopped' }], maple('1'));
    const s = await scope();
    expect(s).toMatchObject({ name: 'maple', total: 2, approved: { runId: first, startedAt: D(1) } });
  });

  it('목록에서 빼도 돌린 기록은 "목록에서 빠짐"으로 남고, 목록에 없던 것과 구분된다', async () => {
    writeRun(D(1), [...approve(planOf(kase('1'), kase('2'), kase('99'))), ...did('1', 'pass'), ...did('2', 'fail'), ...did('99', 'pass'), ...DONE], maple('1', '2'));
    writeRun(D(2), [...approve(planOf(kase('1'))), ...did('1', 'pass'), ...DONE], maple('1'));
    const s = await scope();
    expect(s.total).toBe(1);
    expect(s.extra.map((r) => [r.id, r.result, r.dropped ?? false])).toEqual([['2', 'fail', true], ['99', 'pass', false]]);
  });

  it('제목은 목록의 것이고, 주행에서의 제목이 다르면 함께 싣는다', async () => {
    writeRun(D(1), [...approve(planOf(kase('1', { title: '쉬운 것' }), kase('2'))), ...did('1', 'pass'), ...did('2', 'pass'), ...DONE], maple('1', '2'));
    const s = await scope();
    expect(rowOf(s, '1')).toMatchObject({ title: '케이스 1', runTitle: '쉬운 것' });
    expect(rowOf(s, '2').runTitle).toBeUndefined();
  });

  it('이름이 다르면 번호가 같아도 섞이지 않는다. 이름 없는 주행은 대상 주소가 같은 것끼리만 묶는다', async () => {
    writeRun(D(1), [...approve(planOf(kase('1'))), ...did('1', 'pass'), ...DONE], maple('1'));
    writeRun(D(2), [...approve(planOf(kase('1'))), ...did('1', 'fail'), ...DONE], { coverage: listOf('other', ['1']) });
    writeRun(D(3), [...approve(planOf(kase('1'))), ...did('1', 'fail'), ...DONE], { hosts: ['b.example', 'a.example'] });
    writeRun(D(4), [...approve(planOf(kase('2'))), ...did('2', 'pass'), ...DONE], { hosts: ['a.example', 'b.example'] });
    writeRun(D(5), [...approve(planOf(kase('1'))), ...did('1', 'unchecked' as never), ...DONE], { hosts: ['c.example'] });
    const { scopes } = await board();
    expect(scopes.map((s) => [s.name ?? s.hosts])).toEqual([[['c.example']], [['a.example', 'b.example']], ['other'], ['maple']]);
    expect(results(scopes[1]!)).toEqual({ 1: 'fail', 2: 'pass' });
    expect(scopes[1]).toMatchObject({ total: 2, counts: { none: 0 } });
    expect(results(scopes[3]!)).toEqual({ 1: 'pass' });
  });
});

describe('읽지 못한 것', () => {
  it('깨진 기록, 번호가 다른 기록, 계획서 번호가 틀린 기록, 모양이 틀린 기록은 세지 않되 그 수를 알린다', async () => {
    writeRun(D(1), [...approve(planOf(kase('1'))), ...did('1', 'pass'), ...DONE], maple('1'));
    const file = (runId: string) => join(runDir(runId), 'events.jsonl');
    writeFileSync(file(writeRun(D(2), [])), '깨진 줄\n{}\n');
    writeRun(D(3), [...approve(planOf(kase('1')), 2), ...did('1', 'fail'), ...approve(planOf(kase('1')), 1), ...DONE], maple('1'));
    writeRun(D(4), [...approve(planOf(kase('1'))), ...did('1', 'fail'), ...DONE], { coverage: { name: 'maple' } as never });
    writeRun(D(5), [...approve(planOf({ ...kase('1'), title: 7 as never })), ...did('1', 'fail'), ...DONE], maple('1'));
    writeRun(D(6), [...approve(planOf(kase('1'))), ...DONE], { name: {} as never });
    writeRun(D(6, 5), [...approve(planOf(kase('1'))), ...DONE], { name: 'a'.repeat(2_000_000) });
    const moved = writeRun(D(7), []);
    const other = '20260108-010000-000-abcdef';
    mkdirSync(runDir(other), { recursive: true });
    writeFileSync(file(other), JSON.stringify({ at: D(7), type: 'run_started', runId: moved, config: {} }));
    const b = await board();
    expect(b.unread).toBe(7);
    expect(b.scopes.find((s) => s.name === 'maple')).toMatchObject({ runs: 1, counts: { pass: 1 } });
  });

  it('최근 200개만 보고, 보지 않은 수를 알린다', async () => {
    for (let i = 0; i < MAX_SEEN + 3; i++) writeRun(new Date(Date.parse(D(1)) + i * 60_000).toISOString(), [...approve(planOf(kase(i === 0 ? 'old' : '1'))), ...did(i === 0 ? 'old' : '1', 'pass'), ...DONE]);
    const b = await board();
    expect(MAX_SEEN).toBe(200);
    expect(b.older).toBe(3);
    expect(b.scopes[0]).toMatchObject({ runs: 200, total: 1 });
  });

  it('승인되지 않고 끝난 주행은 200개에 세지 않아, 많이 열어도 지난 결과를 밀어내지 못한다', async () => {
    writeRun(D(1), [...approve(planOf(kase('1'))), ...did('1', 'fail'), ...DONE], maple('1', '2'));
    for (let i = 0; i < MAX_SEEN + 50; i++) writeRun(new Date(Date.parse(D(2)) + i * 60_000).toISOString(), [{ type: 'stopped', reason: 'launch_failed' }], maple('9'));
    const b = await board();
    expect(b).toMatchObject({ older: 0, unread: 0 });
    expect(b.scopes).toHaveLength(1);
    expect(b.scopes[0]).toMatchObject({ runs: 1, total: 2, counts: { fail: 1, none: 1 } });
    writeRun(D(5), [...approve(planOf(kase('1'))), ...did('1', 'pass'), ...DONE]);
    writeRun(D(6), [{ type: 'stopped' }]);
    expect((await board()).scopes.map((x) => [x.name, x.runs])).toEqual([[undefined, 1], ['maple', 1]]);
  });

  it('읽는 수에는 따로 상한이 있고, 넘은 것은 보지 않은 것으로 센다', async () => {
    writeRun(D(1), [...approve(planOf(kase('1'))), ...did('1', 'pass'), ...DONE], maple('1'));
    for (let i = 0; i < MAX_READ; i++) writeRun(new Date(Date.parse(D(2)) + i * 1000).toISOString(), [{ type: 'stopped' }]);
    expect(await board()).toMatchObject({ older: 1, scopes: [] });
  });

  it('정상 상한보다 훨씬 큰 기록과 보통 파일이 아닌 기록은 열지 않고 읽지 못한 주행으로 센다', async () => {
    const file = (runId: string) => join(runDir(runId), 'events.jsonl');
    const original = EventLog.prototype.readAll;
    const first = writeRun(D(1), [...approve(planOf(kase('1'))), ...did('1', 'pass'), ...DONE], maple('1'));
    const huge = writeRun(D(2), [...approve(planOf(kase('1'))), ...did('1', 'fail'), ...DONE], maple('1'));
    truncateSync(file(huge), 32 * 1024 * 1024 + 1);
    const pipe = writeRun(D(3), []);
    rmSync(file(pipe));
    execFileSync('mkfifo', [file(pipe)]);
    const read = vi.spyOn(EventLog.prototype, 'readAll').mockImplementation(function (this: EventLog) {
      if ((this as unknown as { file: string }).file !== file(first)) throw new Error('열지 않아야 한다');
      return original.call(this);
    });
    onTestFinished(() => read.mockRestore());
    const b = await board();
    expect(read).toHaveBeenCalledTimes(1);
    expect(b.unread).toBe(2);
    expect(results(b.scopes[0]!)).toEqual({ 1: 'pass' });
    for (const id of [huge, pipe]) await expect(pastRun(id, new MemorySecretStore())).rejects.toThrow('깨져 있어');
    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe('싣지 않는 것과 가리는 것', () => {
  it('까닭, 실제 값, 주소, 그림의 이름, 에이전트의 메모와 할 일을 싣지 않는다', async () => {
    writeRun(D(1), [...approve(planOf(kase('1', { source: 'SOURCE', steps: ['STEP'], expectations: [{ text: 'EXPECT', verify: 'agent', basis: 'BASIS' }] }))), ...act('1'),
      { type: 'check_done', caseId: '1', index: 0, verdict: 'fail', judge: 'agent', reason: 'REASON', actual: 'ACTUAL', screenshot: 's1.png' },
      { type: 'screen_flagged', caseId: '1', text: 'FLAG', url: 'http://127.0.0.1/FLAGURL' }, { type: 'agent_done', note: 'NOTE' }], { accounts: ['ACCOUNT'], notionUrl: 'https://notes.example/NOTION', uploadDir: '/UPLOAD', profile: 'PROFILE', ...maple('1') });
    const text = JSON.stringify(await board());
    expect(text).not.toMatch(/SOURCE|STEP|EXPECT|BASIS|REASON|ACTUAL|s1\.png|FLAG|NOTE|ACCOUNT|NOTION|UPLOAD|PROFILE|secret-page|127\.0\.0\.1/);
  });

  it('모든 글이 가리기를 거치고, 주소의 # 뒤와 로그인 값이 빠진다', async () => {
    const S = 'Zz9secret';
    const dirty = (what: string) => `${what} ${S} http://a.example/x?token=TOKENVALUE#HASHVALUE`;
    const coverage = { name: S, title: dirty('목록'), source: dirty('출처'), areas: [{ title: dirty('영역'), cases: [{ id: '1', title: dirty('케이스') }, { id: S, title: '둘' }] }] };
    writeRun(D(1), [...approve(planOf(kase('1', { title: dirty('다른 제목') }), kase(`${S}.x`, { title: dirty('목록 밖') }))), ...did('1', 'pass'), ...did(`${S}.x`, 'pass'), ...DONE], { name: dirty('주행'), coverage });
    writeRun(D(2), [...approve(planOf(kase('1'))), ...did('1', 'pass'), ...DONE], { hosts: [`${S}.example`] });
    const secrets = new MemorySecretStore();
    secrets.set('late', S, []);
    const b = await board(undefined, secrets);
    const text = JSON.stringify(b);
    expect(text).not.toMatch(new RegExp(`${S}|TOKENVALUE|HASHVALUE`, 'i'));
    expect(text).toContain('‹late›');
    expect(b.scopes).toHaveLength(2);
  });
});

describe('승인 화면에서 견주는 것', () => {
  it('지금 주행이 이미 승인됐어도 자기 목록과 견주지 않는다', async () => {
    writeRun(D(1), [...approve(planOf(kase('1'))), ...DONE], maple('1', '2'));
    const now = writeRun(D(2), approve(planOf(kase('1'))), maple('1'));
    const { last } = previousList(await readDigests(), { name: 'maple', hosts: ['127.0.0.1'] }, now);
    expect(last).toMatchObject({ at: D(1), list: { areas: [{ cases: [{ id: '1' }, { id: '2' }] }] } });
  });

  it('지금 목록, 지난 목록, 계획서의 글을 모두 같은 방법으로 가리고 다듬어, 가려진 글이 달라진 것으로 보이지 않는다', () => {
    const secrets = new MemorySecretStore();
    secrets.set('pw', 'Tulip-Garden-77', []);
    const title = '열기 https://a.example/x?token=abcdef#자리 Tulip-Garden-77';
    const list = { name: 'maple', title, source: title, areas: [{ title, cases: [{ id: '1', title }, { id: '2', title }] }] };
    const review = reviewOf(list, planOf(kase('1', { title }), kase('9', { title })), { unread: 0, older: 0, newer: 0, others: [{ name: 'other', title, total: 1, failed: 0, fresh: true }], last: { list, at: D(1) } }, safeWith(new Redactor(secrets)));
    expect(review).toMatchObject({ total: 2, planned: 1, retitled: [], change: { added: [], removed: [], renamed: [] } });
    expect(review.unlisted.map((c) => c.id)).toEqual(['9']);
    expect(JSON.stringify(review)).not.toMatch(/Tulip|abcdef|#자리/);
  });

  it('견준 주행보다 새로운 읽지 못한 주행만 센다. 견줄 것이 없으면 모두 센다', async () => {
    const broken = (at: string) => writeFileSync(join(runDir(writeRun(at, [])), 'events.jsonl'), '깨진 줄\n{}\n');
    const look = async (name?: string) => previousList(await readDigests(), { name, hosts: ['127.0.0.1'] }, 'now');
    broken(D(1));
    expect(await look('maple')).toMatchObject({ unread: 1, newer: 1 });
    expect(await look()).toMatchObject({ unread: 1, newer: 1 });
    writeRun(D(2), [...approve(planOf(kase('1'))), ...DONE], maple('1'));
    writeRun(D(2, 5), [...approve(planOf(kase('1'))), ...DONE]);
    expect(await look('maple')).toMatchObject({ unread: 1, newer: 0 });
    expect(await look()).toMatchObject({ unread: 1, newer: 0 });
    broken(D(3));
    expect(await look('maple')).toMatchObject({ unread: 2, newer: 1, last: { at: D(2) } });
    expect(await look()).toMatchObject({ unread: 2, newer: 1 });
  });

  it('견줄 목록이 없는데 보지 않은 오래된 주행이 있으면 확인하게 한다. 견준 것이 있으면 묻지 않는다', () => {
    const none = { unread: 0, older: 1, newer: 0, others: [] };
    const list = listOf('maple', ['1']);
    const confirm = (previous: Previous) => (reviewOf(list, planOf(kase('1')), previous, String).change as CoverageChange).confirm;
    expect(confirm(none)).toBe(true);
    expect(confirm({ ...none, last: { list, at: D(1) } })).toBe(false);
    expect(confirm({ ...none, older: 0 })).toBe(false);
  });

  it('다른 이름의 목록에는 모아 보기와 같은 실패 수가 붙는다', async () => {
    const two = planOf(kase('1'), kase('2'), kase('99'));
    writeRun(D(1), [...approve(two), ...did('1', 'fail'), ...did('2', 'fail'), ...did('99', 'fail'), ...DONE], maple('1', '2', '3'));
    writeRun(D(2), [...approve(planOf(kase('2'))), ...did('2', 'pass'), ...DONE], maple('1', '2', '3'));
    writeRun(D(3), [...approve(planOf(kase('1'))), ...did('1', 'fail'), ...DONE], { coverage: listOf('oak', ['1']) });
    const s = (await board()).scopes.find((x) => x.name === 'maple')!;
    expect(s.counts.fail + s.extra.filter((r) => r.result === 'fail').length).toBe(2);
    expect(previousList(await readDigests(), { hosts: ['127.0.0.1'] }, 'now').others.map((o) => [o.name, o.failed])).toEqual([['oak', 1], ['maple', 2]]);
  });

  describe('다른 이름의 목록을 다시 묻는 때', () => {
    const LOCAL = ['127.0.0.1'];
    const ran = (day: number, name?: string, hosts = LOCAL) => writeRun(D(day), [...approve(planOf(kase('1'))), ...DONE], { hosts, ...(name ? { coverage: listOf(name, ['1', '2']) } : {}) });
    const look = async (name?: string, hosts = LOCAL) => {
      const previous = previousList(await readDigests(), { name, hosts }, 'now');
      const { change } = name ? reviewOf(listOf(name, ['1', '2']), planOf(kase('1')), previous, String) : withoutListOf(previous, String);
      return { asked: (change as CoverageChange).confirm, fresh: previous.others.filter((o) => o.fresh).map((o) => o.name).sort(), known: previous.others.filter((o) => !o.fresh).map((o) => o.name).sort() };
    };

    it.each([['이름이 있는 주행', 'oak'], ['목록 없이 연 주행', undefined]])('%s: 처음이면 모두 묻고, 승인한 뒤에는 새로 승인된 이름만 묻는다', async (_what, name) => {
      ran(1, 'maple');
      ran(2, 'pine');
      expect(await look(name)).toEqual({ asked: true, fresh: ['maple', 'pine'], known: [] });
      ran(3, name);
      expect(await look(name)).toEqual({ asked: false, fresh: [], known: ['maple', 'pine'] });
      ran(4, 'elm');
      expect(await look(name)).toEqual({ asked: true, fresh: ['elm'], known: ['maple', 'pine'] });
      ran(5, name);
      expect(await look(name)).toEqual({ asked: false, fresh: [], known: ['elm', 'maple', 'pine'] });
    });

    it('두 프로젝트를 번갈아 돌면, 서로 한 번씩 본 뒤로는 묻지 않는다', async () => {
      const asked: boolean[] = [];
      for (const [i, name] of ['maple', 'oak', 'maple', 'oak', 'maple', 'oak'].entries()) {
        asked.push((await look(name)).asked);
        ran(i + 1, name);
      }
      expect(asked).toEqual([false, true, true, false, false, false]);
    });

    it('승인한 적 없는 이름은 언제나 묻는다. 승인하지 않고 멈춘 주행은 승인한 것으로 치지 않는다', async () => {
      ran(1, 'maple');
      ran(2, 'oak');
      ran(3, 'maple');
      ran(4);
      for (const [day, name] of [[5, 'maple-2'], [6, 'maple-2']] as const) {
        expect(await look(name)).toEqual({ asked: true, fresh: ['maple', 'oak'], known: [] });
        writeRun(D(day), [{ type: 'plan_submitted', plan: planOf(kase('1')), revision: 1 }, { type: 'stopped' }], { coverage: listOf(name, ['1']) });
      }
    });

    it('기준이 되는 주행이 다른 대상 주소를 돈 것이면, 그때 보지 못한 목록이므로 묻는다', async () => {
      ran(1, 'maple');
      ran(2, 'oak', ['a.example']);
      expect(await look('oak')).toEqual({ asked: true, fresh: ['maple'], known: [] });
      ran(3, 'oak', ['a.example', '127.0.0.1']);
      expect((await look('oak')).asked).toBe(false);
      ran(4, undefined, ['a.example']);
      expect(await look()).toEqual({ asked: true, fresh: ['maple', 'oak'], known: [] });
    });

    it('기준이 되는 주행이나 다른 목록의 앞 기록을 읽지 못하면 묻는다', async () => {
      const broken = (runId: string) => writeFileSync(join(runDir(runId), 'events.jsonl'), '깨진 줄\n{}\n');
      const first = ran(1, 'maple');
      ran(2, 'oak');
      ran(3, 'maple');
      const last = ran(4, 'oak');
      expect((await look('oak')).asked).toBe(false);
      broken(first);
      ran(5, 'maple');
      expect((await look('oak')).asked).toBe(false); // 3일의 maple은 4일의 oak보다 앞이다
      broken(last);
      expect((await look('oak')).asked).toBe(true);
    });

    it('다른 이름으로 돌아가며 같은 이름의 케이스를 빼면 묻는다', async () => {
      writeRun(D(1), [...approve(planOf(kase('1'))), ...DONE], { coverage: listOf('oak', ['1', '2', '3']) });
      ran(2, 'maple');
      writeRun(D(3), [...approve(planOf(kase('1'))), ...DONE], { coverage: listOf('oak', ['1', '2', '3']) });
      ran(4, 'maple');
      expect(await look('oak')).toMatchObject({ asked: true, fresh: [], known: ['maple'] });
    });
  });

  it.each([
    [['a.example'], ['a.example'], true], [['a.example'], ['b.example'], false], [['*.example.com'], ['app.example.com'], true], [['app.example.com'], ['*.Example.com'], true],
    [['*.b.example.com'], ['*.example.com'], true], [['*.example.com'], ['example.com'], false], [['x.example', 'a.example'], ['a.example', 'y.example'], true],
    [['127.0.0.1'], ['localhost'], true], [['[::1]'], ['app.localhost'], true],
    ...['0.0.0.0', '[::]', '[::ffff:7f00:1]', '[::ffff:7f12:3456]', '[::ffff:0:0]', '[::7f00:1]', '127.8.9.1', '[::1]', 'localhost', 'LOCALHOST', 'localhost.', '*.localhost']
      .map((name): [string[], string[], boolean] => [['127.0.0.1'], [name], true]),
    ...['10.0.0.1', '[::2]', '[::ffff:a00:1]', 'notlocalhost', '0.0.0.0.example'].map((name): [string[], string[], boolean] => [['127.0.0.1'], [name], false]),
  ])('대상 주소 %j의 목록은 %j를 도는 주행에서 겹침이 %s다', async (before, now, found) => {
    writeRun(D(1), [...approve(planOf(kase('1'))), ...DONE], { hosts: before, coverage: listOf('maple', ['1', '2', '3']) });
    writeRun(D(2), [...approve(planOf(kase('1'))), ...DONE], { hosts: before, coverage: listOf('maple', ['1', '2']) });
    writeRun(D(3), [{ type: 'plan_submitted', plan: planOf(kase('1')), revision: 1 }, { type: 'stopped' }], { hosts: before, coverage: listOf('unseen', ['1']) });
    const all = await readDigests();
    const others = found ? [{ name: 'maple', title: '목록 maple', total: 2, failed: 0, fresh: true }] : [];
    expect(previousList(all, { name: 'oak', hosts: now }, 'now').others).toEqual(others);
    expect(previousList(all, { hosts: now }, 'now').others).toEqual(others);
    expect(previousList(all, { name: 'maple', hosts: now }, 'now').others).toEqual([]);
  });
});
