import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runDir } from '../../src/core/paths.js';
import { isolateHome, plan, SECRET } from './helpers.js';
import { approve, did, DONE, kase, listOf, planOf, writeRun } from './runs.js';
import { config, daemon, send } from './server-helpers.js';

isolateHome();
const coverage = listOf('maple', ['1', '2', '3']);
const file = (runId: string): string => join(runDir(runId), 'events.jsonl');
const state = async (s: Awaited<ReturnType<typeof daemon>>) => (await s.ui('state')).body;
/** 지난 목록과 견준 뒤의 상태 */
const compared = async (s: Awaited<ReturnType<typeof daemon>>) => {
  await expect.poll(async () => (await state(s)).coverage?.change).toBeDefined();
  return (await state(s)).coverage;
};

describe('모아 보기의 경로', () => {
  it('화면용 열쇠값이 있어야 읽는다. 에이전트의 열쇠값이나 다른 자리로는 읽지 못한다', async () => {
    const s = await daemon();
    writeRun('2026-01-01T01:00:00.000Z', [...approve(planOf(kase('1'))), ...did('1', 'pass'), ...DONE], { coverage });
    expect(await s.ui('coverage')).toMatchObject({ status: 200, body: { scopes: [{ name: 'maple', total: 3 }] } });
    expect((await send(s.d.port, 'GET', '/ui/coverage')).status).toBe(401);
    expect((await send(s.d.port, 'GET', '/ui/coverage', { headers: { 'x-qav-agent': s.d.agentToken } })).status).toBe(401);
    expect((await send(s.d.port, 'GET', `/ui/coverage?key=${s.d.uiToken}`)).status).toBe(401);
    expect((await send(s.d.port, 'GET', '/ui/coverage', { headers: { 'x-qav-ui': s.d.uiToken, origin: 'http://a.example' } })).status).toBe(403);
    expect((await send(s.d.port, 'POST', '/ui/coverage', { body: {} })).status).toBe(401);
    expect((await s.agent('coverage')).status).toBe(404);
    expect((await send(s.d.port, 'GET', '/coverage')).status).toBe(404);
  });

  it('지금 주행을 표시하고, 나중에 등록한 비밀값을 가린다', async () => {
    const s = await daemon();
    await s.agent('start', { config: { ...config, coverage } });
    await s.agent('plan', { plan });
    await s.ui('approve', { revision: 1 });
    expect((await s.ui('coverage')).body).toMatchObject({ running: true, unread: 0 });
    await s.agent('check', { caseId: '1', index: 0, verdict: 'unchecked', reason: '볼 수 없음' });
    await s.agent('done', { timeoutMs: 0 });
    const { body } = await s.ui('coverage');
    expect(body.running).toBe(false);
    expect(body.scopes[0].areas[0].rows[0]).toMatchObject({ id: '1', result: 'unchecked', last: { current: true } });
    s.secrets.set('late', '목록 maple', []);
    const { text } = await s.ui('coverage');
    expect(text).not.toContain('목록 maple');
    expect(text).toContain('‹late›');
  });
});

describe('범위 목록을 받는 것', () => {
  it('내용만 기록에 남고, 에이전트에게 돌려주는 답에는 없다', async () => {
    const s = await daemon();
    const started = await s.agent('start', { config: { ...config, coverage } });
    const first = JSON.parse(readFileSync(file(started.body.runId), 'utf8').split('\n')[0]!);
    expect(first.config).toEqual({ ...config, coverage });
    await s.agent('plan', { plan });
    for (const path of ['status', 'report']) expect((await s.agent(path)).text).not.toContain('목록 maple');
  });

  it('64KB보다 큰 목록도 start에서만 받고, 300KB를 넘으면 받지 않는다', async () => {
    const s = await daemon();
    const cases = Array.from({ length: 1000 }, (_, i) => ({ id: `${i}`, title: '가'.repeat(64) }));
    const big = { ...coverage, areas: [{ title: '영역', cases }] };
    expect(Buffer.byteLength(JSON.stringify(big))).toBeGreaterThan(200 * 1024);
    expect((await s.agent('act', { request: { say: 'a'.repeat(70_000) } })).status).toBe(413);
    expect((await s.agent('start', { config: { ...config, name: 'a'.repeat(310_000) } })).status).toBe(413);
    expect((await s.agent('start', { config: { ...config, coverage: big } })).status).toBe(200);
    await s.agent('plan', { plan });
    expect((await state(s)).coverage).toMatchObject({ total: 1000, planned: 2 });
  });

  it('등록된 비밀값이 들어 있거나 모양이 틀리면 거절하고, 받은 글을 되풀이하지 않는다. 기록도 남기지 않는다', async () => {
    const s = await daemon();
    for (const bad of [{ ...coverage, title: `x ${SECRET}` }, { ...coverage, areas: [{ title: '영역', cases: [{ id: '1', title: SECRET }] }] }, { ...coverage, name: '몰래 넣은 글' }, { ...coverage, 몰래: 1 }]) {
      const r = await s.agent('start', { config: { ...config, coverage: bad } });
      expect(r).toMatchObject({ status: 409, body: { code: 'bad_request' } });
      expect(r.text).not.toMatch(/몰래|S3cret/);
    }
    expect((await s.ui('runs')).body).toEqual([]);
  });
});

describe('start로 비밀값을 맞혀 보는 것', () => {
  it('비밀값 때문에 30번 거절하면 그 뒤로는 맞든 틀리든 같은 답을 하고 주행을 열지 않는다. 다른 거절은 세지 않는다', async () => {
    const s = await daemon();
    const guess = (name: string) => s.agent('start', { config: { ...config, name, notionUrl: 'http://틀린 주소' } });
    for (let i = 0; i < 40; i++) expect((await guess(`틀린 값 ${i}`)).body.message).toContain('notionUrl');
    for (let i = 0; i < 30; i++) expect((await guess(SECRET)).body.message).toContain('비밀값이 들어 있습니다');
    const right = await guess(SECRET);
    expect(right).toMatchObject({ status: 409, body: { code: 'bad_request', message: expect.stringContaining('사람에게 알려') } });
    expect((await guess('틀린 값')).text).toBe(right.text);
    expect((await s.agent('start', { config })).text).toBe(right.text);
    expect((await s.ui('runs')).body).toEqual([]);
  });
});

describe('승인 화면에 보낼 범위 목록', () => {
  const open = async (list: object, cases = planOf(kase('1'), kase('2', { title: '다른 제목' }), kase('9'))) => {
    const s = await daemon();
    await s.agent('start', { config: { ...config, coverage: list } });
    await s.agent('plan', { plan: cases });
    return s;
  };

  it('목록과 계획서를 견준 것이 있다. 처음 쓰는 이름이면 지난번 것이 없다', async () => {
    const c = await compared(await open(coverage));
    expect(c).toMatchObject({ name: 'maple', title: '목록 maple', total: 3, planned: 2, unlisted: [{ id: '9' }], retitled: [{ id: '2', title: '다른 제목', before: '케이스 2' }] });
    expect(c.change).toEqual({ added: [], removed: [], renamed: [], others: [], unread: 0, older: 0, newer: 0, confirm: false });
  });

  it('지난번에 승인한 목록에서 더하고, 빼고, 제목을 바꾼 것이 있다. 승인하지 않은 목록과는 견주지 않는다', async () => {
    writeRun('2026-01-01T01:00:00.000Z', [...approve(planOf(kase('1'))), ...DONE], { coverage: listOf('maple', ['1', '2', '4']) });
    writeRun('2026-01-02T01:00:00.000Z', [{ type: 'plan_submitted', plan: planOf(kase('1')), revision: 1 }, { type: 'stopped' }], { coverage });
    writeRun('2026-01-03T01:00:00.000Z', [...approve(planOf(kase('1'))), ...DONE], { coverage: listOf('other', ['7']) });
    writeFileSync(file(writeRun('2026-01-04T01:00:00.000Z', [])), '깨진 줄\n{}\n');
    const now = { ...coverage, areas: [{ title: '영역', cases: [{ id: '1', title: '새 제목' }, { id: '2', title: '케이스 2' }, { id: '3', title: '케이스 3' }] }] };
    const { change } = await compared(await open(now));
    expect(change).toEqual({
      since: '2026-01-01T01:00:00.000Z', added: [{ id: '3', title: '케이스 3' }], removed: [{ id: '4', title: '케이스 4' }],
      renamed: [{ id: '1', title: '새 제목', before: '케이스 1' }], unread: 1, older: 0, newer: 1,
      others: [{ name: 'other', title: '목록 other', total: 1, failed: 0, fresh: true }], confirm: true,
    });
  });

  it.each([
    ['가장 최근에 승인한 주행의 기록이 깨졌으면', true, () => {
      writeRun('2026-01-01T01:00:00.000Z', [...approve(planOf(kase('1'))), ...DONE], { coverage });
      writeFileSync(file(writeRun('2026-01-02T01:00:00.000Z', [])), '깨진 줄\n{}\n');
    }],
    ['견줄 기록이 깨진 그것뿐이면', true, () => writeFileSync(file(writeRun('2026-01-02T01:00:00.000Z', [])), '깨진 줄\n{}\n')],
    ['깨진 기록이 견준 주행보다 오래됐으면', false, () => {
      writeFileSync(file(writeRun('2026-01-01T01:00:00.000Z', [])), '깨진 줄\n{}\n');
      writeRun('2026-01-02T01:00:00.000Z', [...approve(planOf(kase('1'))), ...DONE], { coverage });
    }],
  ])('%s 확인이 필요한지가 %s다', async (_what, confirm, before) => {
    before();
    expect((await compared(await open(coverage))).change).toMatchObject({ confirm, unread: 1 });
  });

  it('범위 목록 없이 연 주행에도, 같은 대상 주소에 승인된 목록이 있는지 알린다', async () => {
    writeRun('2026-01-01T01:00:00.000Z', [...approve(planOf(kase('1'))), ...DONE], { coverage });
    const s = await daemon();
    await s.agent('start', { config });
    await s.agent('plan', { plan });
    await expect.poll(async () => (await state(s)).withoutList?.change).toMatchObject({ others: [{ name: 'maple', title: '목록 maple', total: 3, failed: 0, fresh: true }], confirm: true });
    expect((await state(s)).coverage).toBeUndefined();
    await s.ui('approve', { revision: 1 });
    expect((await state(s)).withoutList).toBeUndefined();
  });

  it('승인을 기다릴 때만 싣고, 주행 설정에서는 언제나 뺀다', async () => {
    const s = await open(coverage);
    expect((await state(s)).config.coverage).toBeUndefined();
    const { runId } = await state(s);
    await s.ui('approve', { revision: 1 });
    const running = await state(s);
    expect(running.coverage).toBeUndefined();
    expect(running.config).toEqual(config);
    expect((await s.ui(`state?run=${runId}`)).body.config).toEqual(config);
  });

  it('견주는 동안에도 상태가 바로 오고, 다 견주면 화면에 다시 알린다', async () => {
    const s = await open(coverage);
    const changed = vi.fn();
    s.d.host.onChange(changed);
    const first = await state(s);
    expect(first.coverage.total).toBe(3);
    await compared(s);
    expect(changed).toHaveBeenCalled();
  });
});
