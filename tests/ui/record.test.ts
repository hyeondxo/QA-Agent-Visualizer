import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { homeDir, runDir } from '../../src/core/paths.js';
import { EngineError } from '../../src/engine/engine.js';
import { isolateHome, tempDir } from '../daemon/helpers.js';
import { config, send } from '../daemon/server-helpers.js';
import { base, body, open, overflow, press, shows, simple } from './helpers.js';

isolateHome();

/** 케이스 1의 사람 판단 줄까지 장면을 남긴 주행 */
async function driven() {
  const s = await open();
  await s.approve(base);
  await s.act({ say: '비밀번호를 넣습니다' });
  await s.check('1', 0);
  await s.act({ step: 1, say: '로그인을 누릅니다' });
  await s.check('1', 1, { verdict: 'pass', reason: '안내가 맞음을 봄' });
  await s.check('1', 2);
  await s.agent('case-end', { caseId: '1' });
  return s;
}
/** 케이스 1의 셋째 기대 결과가 사람이 판단할 항목이다 */
const judge = (page: Page, n = 3) => page.getByRole('region', { name: `사람이 판단할 항목 ${n}` });
const look = async (page: Page): Promise<void> => {
  await judge(page).getByRole('button', { name: '크게 보기' }).click();
  await page.locator('#viewer img').waitFor();
  await press(page, '닫기');
};

describe('케이스의 기록', () => {
  it('케이스를 고르면 그 케이스의 액션과 확인이 시간 순서로 보이고, 판정한 쪽이 보인다', async () => {
    const { record, act } = await driven();
    await act({ caseId: '2', say: '둘째 케이스의 일' });
    const page = await record();
    await shows(page, '로그인을 누릅니다');
    const rows = await page.locator('main > .row').allInnerTexts();
    const at = (s: string) => rows.findIndex((r) => r.includes(s));
    expect([at('비밀번호를 넣습니다'), at('환영 글이 보임'), at('로그인을 누릅니다'), at('안내가 맞음'), at('어색하지 않음')]).toEqual([0, 1, 2, 3, 4]);
    expect(rows[1]).toContain('판정: 프로그램');
    expect(rows[1]).toContain('실제 환영합니다');
    expect(rows[3]).toMatch(/판정: 에이전트[\s\S]*이유 안내가 맞음을 봄/);
    expect(rows[4]).toContain('판정: 사람');
    expect(rows[2]).toMatch(/계획 2 로그인 누르기[\s\S]*주소 http:\/\/127\.0\.0\.1\//);
    expect(await body(page)).not.toContain('둘째 케이스의 일');
    await page.getByRole('button', { name: '[2] 보기' }).click();
    await shows(page, '둘째 케이스의 일');
    expect(await body(page)).not.toContain('로그인을 누릅니다');
  });

  it('계획 밖 액션에 이유가 보이고, 막힌 주소는 링크가 아닌 글로 보인다', async () => {
    const { approve, act, record, engine } = await open();
    await approve(base);
    engine().onInput = () => engine().block('http://outside.test/path');
    await act({ step: null, unplannedReason: '안내 창을 먼저 닫아야 함' });
    const page = await record();
    await shows(page, '안내 창을 먼저 닫아야 함');
    const text = await body(page);
    for (const s of ['계획 밖', '눌렀지만 이동은 막힘', '막힌 주소 http://outside.test/path']) expect(text).toContain(s);
    expect(await page.locator('a').count()).toBe(0);
  });

  it('목록 밖의 틀이라 올리지 않은 것은 이동이 아니라 올리기가 막힌 것으로 보인다', async () => {
    const files = tempDir();
    writeFileSync(join(files, 'a.txt'), '올릴 것');
    const { approve, act, record, engine } = await open({ config: { uploadDir: files } });
    await approve(base);
    const upload = { kind: 'upload', file: join(files, 'a.txt') } as const;
    engine().performError = new EngineError('outside');
    await act({ ...upload, say: '거절된 올리기' });
    engine().performError = undefined;
    engine().onInput = () => engine().block('http://outside.test/path');
    await act({ ...upload, say: '이동한 올리기' });
    const page = await record();
    await shows(page, '이동한 올리기');
    const rows = await page.locator('.row.action').allInnerTexts();
    const row = (say: string): string => rows.find((r) => r.includes(say))!;
    expect(row('거절된 올리기')).toMatch(/올리기가 막힘/);
    expect(row('거절된 올리기')).not.toMatch(/이동/);
    expect(row('이동한 올리기')).toMatch(/올리던 도중에 이동이 막힘/);
  });

  it('앞선 계획의 액션은 접힌 묶음으로 남고, 빠진 케이스의 액션도 볼 수 있다', async () => {
    const { approve, act, record } = await open();
    await approve({ title: '첫', cases: [simple('1'), simple('2')] });
    await act({ say: '첫 계획의 일' });
    await act({ caseId: '2', say: '빠질 케이스의 일' });
    await approve({ title: '둘', cases: [simple('1', { steps: ['바뀜'] })] });
    await act({ say: '새 계획의 일' });
    const page = await record();
    await shows(page, '새 계획의 일');
    expect(await body(page)).not.toContain('첫 계획의 일');
    await page.getByText('앞선 계획의 액션 1개').click();
    await shows(page, '첫 계획의 일');
    await page.getByRole('button', { name: '빠진 케이스의 액션' }).click();
    await page.getByText('앞선 계획: [2] 케이스 2 (액션 1개)').click();
    await shows(page, '빠질 케이스의 일');
  });

  it('사람 차례 구간은 시작과 끝 시각의 한 줄로 보인다', async () => {
    const { approve, act, agent, ui, record } = await open();
    await approve(base);
    await act();
    await agent('human', { ask: '사람 확인', timeoutMs: 0 });
    await ui('human', { outcome: 'done' });
    const page = await record();
    await shows(page, /사람 차례: \d\d:\d\d:\d\d~\d\d:\d\d:\d\d 계속/);
    expect(await page.locator('.row', { hasText: '사람 차례:' }).locator('img').count()).toBe(0);
  });

  it('도구의 오류로 하지 못한 확인은 사이트의 실패와 다르게 보인다', async () => {
    const { approve, act, check, record, engine } = await open();
    await approve(base);
    await act();
    engine().checkError = new Error('안쪽 오류');
    await check();
    const page = await record();
    await shows(page, '도구 오류');
    expect(await body(page)).toContain('확인을 하지 못함');
    expect(await page.locator('.row.fail').count()).toBe(0);
  });
});

describe('사람의 판단', () => {
  it('장면을 크게 본 뒤에만 판단할 수 있고, 통과를 누르면 케이스가 needs_human에서 pass로 바뀐다', async () => {
    const { ui, record } = await driven();
    const result = async () => (await ui('state')).body.cases[0].result;
    expect(await result()).toBe('needs_human');
    const page = await record();
    const pass = judge(page).getByRole('button', { name: '통과' });
    await pass.waitFor();
    expect(await pass.isDisabled()).toBe(true);
    expect(await judge(page).getByRole('button', { name: '실패' }).isDisabled()).toBe(true);
    await shows(page, '장면을 크게 본 뒤에 판단할 수 있습니다');
    await look(page);
    await judge(page).getByLabel('메모').fill('봤음');
    await pass.click();
    await expect.poll(result).toBe('pass');
    await shows(page, '메모 봤음');
    expect(await pass.getAttribute('aria-pressed')).toBe('true');
    await judge(page).getByRole('button', { name: '실패' }).click();
    await expect.poll(result).toBe('fail');
    await shows(page, /앞의 판단 \d\d:\d\d:\d\d 통과/);
  });

  it('장면이 새로 바뀌면 다시 봐야 판단할 수 있다', async () => {
    const { check, record } = await driven();
    const page = await record();
    await look(page);
    const pass = judge(page).getByRole('button', { name: '통과' });
    await expect.poll(() => pass.isEnabled()).toBe(true);
    await check('1', 2);
    await expect.poll(() => pass.isDisabled()).toBe(true);
  });

  it('다른 주행으로 바뀌면 앞 주행에서 본 장면과 쓰던 메모를 이어받지 않는다', async () => {
    const { record, ui, agent, engine } = await driven();
    const page = await record();
    await look(page);
    await judge(page).getByLabel('메모').fill('앞 주행의 메모');
    const name = async () => (await ui('state')).body.cases[0].expectations[2].screenshot;
    const before = await name();
    await ui('stop', {});
    await agent('start', { config });
    await agent('plan', { plan: base });
    await ui('approve', { revision: 1 });
    const act = (step: number) => agent('act', { request: { caseId: '1', step, say: '새 주행의 누르기', kind: 'click', ref: 'e1' } });
    await act(0);
    await agent('check', { caseId: '1', index: 0 });
    await act(1);
    await agent('check', { caseId: '1', index: 1, verdict: 'pass', reason: '맞음' });
    await agent('check', { caseId: '1', index: 2 });
    expect(await name()).toBe(before);
    expect(engine().inputs).toHaveLength(2);
    await expect.poll(async () => (await page.locator('main > .row').allInnerTexts()).filter((t) => t.includes('새 주행의 누르기')).length).toBe(2);
    await judge(page).getByRole('button', { name: '크게 보기' }).waitFor();
    expect(await judge(page).getByRole('button', { name: '통과' }).isDisabled()).toBe(true);
    expect(await judge(page).getByLabel('메모').inputValue()).toBe('');
  });

  it.each([
    ['비밀값이 보여 찍지 않음', '화면에 비밀값이 글자로 보여 스크린샷을 찍지 않았습니다', (e: { text: string }) => void (e.text = 'S3cret!x')],
    ['찍지 못함', '스크린샷을 찍지 못했습니다', (e: { screenshotError?: Error }) => void (e.screenshotError = new Error('실패'))],
  ])('스크린샷이 없는 줄은 까닭과 함께 보이고, 통과를 누르기 전에 알린다: %s', async (_name, reason, arrange) => {
    const { approve, check, record, engine, ui } = await open();
    await approve(base);
    arrange(engine());
    await check('1', 2);
    const page = await record();
    await shows(page, reason);
    await shows(page, '이 항목에는 판단할 장면이 없습니다');
    expect(await judge(page).getByRole('button', { name: '통과', exact: true }).count()).toBe(0);
    await judge(page).getByRole('button', { name: '장면 없이 통과' }).click();
    await expect.poll(async () => (await ui('state')).body.cases[0].expectations[2].verdict).toBe('pass');
  });

  it('그림 파일이 사라졌으면 본 것으로 치지 않고 알린다', async () => {
    const { ui, record } = await driven();
    const { runId, cases } = (await ui('state')).body;
    rmSync(join(runDir(runId), cases[0].expectations[2].screenshot));
    const page = await record();
    await shows(page, '스크린샷 파일을 읽지 못했습니다');
    await judge(page).getByRole('button', { name: '장면 없이 통과' }).waitFor();
  });
});

describe('마무리', () => {
  it('agent_done일 때만 마무리 버튼이 보이고, 남은 판단의 수를 알리고, 누르면 finalized가 되어 판단은 needs_human으로 남는다', async () => {
    const { agent, record, phase, act, check, ui } = await driven();
    await act({ caseId: '2' });
    await check('2', 0);
    const page = await record();
    await judge(page).waitFor();
    expect(await page.getByRole('button', { name: '마무리' }).count()).toBe(0);
    await agent('done', { timeoutMs: 0 });
    await page.getByRole('button', { name: '마무리' }).waitFor();
    await shows(page, '기대 결과 2건이 판단하지 않은 채로 남습니다');
    await press(page, '마무리');
    await shows(page, '마무리됨');
    expect(await phase()).toBe('finalized');
    expect((await ui('state')).body.cases.map((c: { result: string }) => c.result)).toEqual(['needs_human', 'needs_human']);
    expect(await page.getByRole('button', { name: /통과|실패|마무리/ }).count()).toBe(0);
  });
});

describe('지난 주행', () => {
  it.each([['마무리됨', ['finalize']], ['멈춤', ['stop']]])('목록에서 골라 열면 내용과 그림은 보이고 판단·마무리 버튼은 없다: %s', async (state, presses) => {
    const s = await driven();
    await s.agent('done', { timeoutMs: 0 });
    for (const path of presses) await s.ui(path, {});
    expect((await s.agent('start', { config: { ...config, name: '둘째 주행' } })).status).toBe(200);
    await expect.poll(() => s.d.panel!.page()).toBeDefined();
    const page = await s.record();
    await page.getByText('주행 목록 2개').click();
    await page.getByRole('button', { name: `연습 (${state})` }).click();
    await shows(page, '지난 주행입니다. 읽기만 할 수 있습니다');
    await shows(page, '로그인을 누릅니다');
    const shown = page.locator('main > .row img').first();
    await expect.poll(() => shown.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(1);
    expect(await page.getByRole('button', { name: /^(통과|실패|마무리|장면 없이 통과)$/ }).count()).toBe(0);
    expect(await page.getByLabel('메모').count()).toBe(0);
    await page.getByText('주행 목록 2개').click();
    await press(page, '지금 주행으로 돌아가기');
    await shows(page, '둘째 주행');
    await shows(page, '승인된 계획서가 아직 없습니다');
  });

  it('번호의 모양이 틀리거나 없는 주행이면 오류 화면이 보이고, 받은 글은 화면에 넣지 않는다', async () => {
    const s = await driven();
    const page = await s.record();
    for (const run of ['../../etc', '20260101-000000-000-aaaaaa', '<img src=x>', '']) {
      await page.goto(`http://127.0.0.1:${s.d.port}/record.html?run=${encodeURIComponent(run)}`);
      await shows(page, '주행을 열 수 없습니다');
      await shows(page, '없는 주행입니다');
      if (run) expect(await body(page)).not.toContain(run);
    }
  });

  it('서버도 번호의 모양을 보고, 기록이 깨진 주행은 열지 않는다', async () => {
    const s = await driven();
    const { runId } = (await s.ui('state')).body;
    const other = '20260101-000000-000-aaaaaa';
    mkdirSync(runDir(other), { recursive: true });
    writeFileSync(join(runDir(other), 'events.jsonl'), '깨진 줄\n{}\n');
    writeFileSync(join(homeDir(), 'secret.png'), 'x');
    for (const run of ['..', '../runs', `${runId}/..`, 'r1', '%2e%2e']) {
      for (const path of [`state?run=${run}`, `shot/a1.png?run=${run}`]) expect((await s.ui(path)).status, path).toBe(404);
    }
    expect(await s.ui(`state?run=${other}`)).toMatchObject({ status: 409, body: { message: '이 주행의 기록이 깨져 있어 열 수 없습니다' } });
    expect((await s.ui('runs')).body.map((r: { runId: string }) => r.runId)).toEqual([runId]);
    // 다른 주행의 기록을 옮겨 놓은 것도 열지 않는다
    writeFileSync(join(runDir(other), 'events.jsonl'), readFileSync(join(runDir(runId), 'events.jsonl')));
    expect((await s.ui(`state?run=${other}`)).status).toBe(409);
  });

  it('지난 주행에도 나중에 등록한 비밀값을 가린다', async () => {
    const s = await driven();
    const { runId } = (await s.ui('state')).body;
    appendFileSync(join(runDir(runId), 'events.jsonl'), '');
    s.secrets.set('late', '비밀번호를 넣습니다', []);
    for (const path of [`state?run=${runId}`, 'state', 'runs']) expect((await s.ui(path)).text).not.toContain('비밀번호를 넣습니다');
    expect((await s.ui(`state?run=${runId}`)).text).toContain('‹late›');
  });
});

it('스크린샷과 상태, 목록은 열쇠값 없이 열면 401이고, 화면의 그림은 /ui/shot/에서 온다', async () => {
  const s = await driven();
  const { runId } = (await s.ui('state')).body;
  for (const path of ['shot/a1.png', `shot/a1.png?run=${runId}`, `state?run=${runId}`, 'runs']) {
    expect((await send(s.d.port, 'GET', `/ui/${path}`)).status).toBe(401);
    expect((await s.ui(path)).status).toBe(200);
  }
  expect((await send(s.d.port, 'POST', '/ui/record', { body: {} })).status).toBe(401);
  const page = await s.record();
  await shows(page, '로그인을 누릅니다');
  for (const src of await page.locator('img').evaluateAll((all) => all.map((i) => (i as HTMLImageElement).src))) expect(src).toMatch(/\/ui\/shot\/[as]\d+\.png$/);
});

it('전체 기록 창은 하나만 열리고, 닫았다 다시 열 수 있고, 데몬을 닫으면 함께 닫힌다', async () => {
  const s = await driven();
  const first = await s.record();
  expect(await s.record()).toBe(first);
  await first.close();
  const second = await s.record();
  expect(second).not.toBe(first);
  await s.close();
  expect(second.isClosed()).toBe(true);
  expect(readdirSync(homeDir()).filter((n) => n.startsWith('qav-panel-'))).toEqual([]);
});

it('긴 글과 케이스 100개에서도 기록 화면의 너비를 넘기지 않는다', async () => {
  const wide = 'W'.repeat(4000);
  const { approve, act, failing, record } = await open();
  await approve({ title: wide, cases: Array.from({ length: 100 }, (_, i) => simple(String(i + 1), i ? { title: wide } : { title: wide, source: wide, steps: [wide] })) });
  await act({ say: wide, expect: wide });
  await failing(wide);
  const page = await record();
  await shows(page, '실패');
  for (const width of [1200, 600, 400]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await overflow(page), String(width)).toBeLessThanOrEqual(0);
  }
});
