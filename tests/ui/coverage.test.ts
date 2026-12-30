import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runDir } from '../../src/core/paths.js';
import { isolateHome } from '../daemon/helpers.js';
import { act, approve, check, did, DONE, HUMAN, kase, listOf, planOf, writeRun } from '../daemon/runs.js';
import { daemon, send } from '../daemon/server-helpers.js';
import { body, open, overflow, press, shows, simple, table } from './helpers.js';

isolateHome();
const DAY = 86_400_000;
const ago = (days: number): string => new Date(Date.now() - days * DAY).toISOString();
const row = (page: Page, id: string) => page.locator('.board tr').filter({ hasText: `[${id}]` });
const ids = (page: Page): Promise<string[]> => page.locator('.board tbody tr').evaluateAll((all) => all.map((r) => /\[(.+?)\]/.exec(r.textContent!)![1]!));

/** 주행이 없는 패널에서 모아 보기를 연다 */
async function board() {
  const s = await daemon({ panel: true });
  await s.agent('panel', {});
  const panel = s.d.panel!.page()!;
  panel.context().setDefaultTimeout(15_000);
  return { ...s, panel, page: await openBoard(s, panel) };
}
async function openBoard(s: { d: Awaited<ReturnType<typeof daemon>>['d'] }, panel: Page): Promise<Page> {
  await press(panel, '모아 보기 열기');
  await expect.poll(() => s.d.panel!.recordPage()?.url()).toContain('/coverage.html');
  const page = s.d.panel!.recordPage()!;
  await page.setViewportSize({ width: 1200, height: 900 });
  return page;
}
const coverage = listOf('maple', [], {
  source: '화면 목록',
  areas: [
    { title: '로그인과 결제', cases: [{ id: '1', title: '로그인' }, { id: '2', title: '결제' }, { id: '3', title: '모양' }] },
    { title: '메모', cases: [{ id: '4', title: '메모 쓰기' }, { id: '5', title: '메모 지우기' }] },
  ],
});

const breakLog = (runId: string): void => writeFileSync(join(runDir(runId), 'events.jsonl'), '깨진 줄\n{}\n');
const scopes = (page: Page): Promise<string[]> => page.locator('.scopes button').allInnerTexts();

describe('모아 보기', () => {
  it('목록의 모든 케이스가 영역별로 한 줄씩 있고, 결과가 글과 기호로 보이고, 수의 합이 케이스 수와 같다', async () => {
    const plan = planOf(kase('1', { title: '로그인' }), kase('2', { title: '쉬운 결제' }), kase('3', { title: '모양', expectations: [HUMAN] }), kase('4', { title: '메모 쓰기' }), kase('99'));
    writeRun(ago(2), [...approve(plan), ...did('1', 'pass'), ...DONE], { coverage });
    writeRun(ago(1), [...approve(plan), ...did('1', 'pass'), ...did('2', 'fail'), ...act('3'), ...act('4'), ...did('99', 'fail'), ...DONE], { coverage, name: '둘째 주행' });
    writeFileSync(join(runDir(writeRun(ago(3), [])), 'events.jsonl'), '깨진 줄\n{}\n');
    const { page } = await board();
    await shows(page, '목록 maple');
    expect(await ids(page)).toEqual(['1', '2', '3', '4', '5', '99']);
    for (const [id, text] of [['1', '통과'], ['2', '실패'], ['3', '판단 대기'], ['4', '미확인'], ['5', '안 돌림']]) expect(await row(page, id!).locator('td').first().innerText()).toContain(text);
    expect(await row(page, '5').innerText()).toContain('없음');
    expect(await row(page, '5').locator('.dot').first().innerText()).toBe('○');
    expect(await row(page, '1').innerText()).toContain('둘째 주행');
    expect(await row(page, '2').innerText()).toContain('주행에서의 제목이 다름');
    expect(await row(page, '3').innerText()).toContain('이 주행에서는 더 판단할 수 없습니다');
    const color = (id: string) => row(page, id).locator('.dot').first().evaluate((d) => getComputedStyle(d).backgroundColor);
    expect([await color('1'), await color('2')]).toEqual(['rgb(21, 128, 61)', 'rgb(220, 38, 38)']);
    const counts = await table(page);
    expect(counts).toEqual({ 통과: '1', 실패: '1', 미확인: '1', '판단 대기': '1', '안 돌림': '1', 합: '5' });
    for (const text of ['범위 목록의 케이스 5개', '화면 목록', '본 주행 2개', '읽지 못한 주행 1개가 있습니다. 더 최근의 결과가 빠졌을 수 있습니다', '더 오래되어 보지 않은 주행 0개', '범위 목록에 없는 케이스 1개가 실패했습니다', '로그인과 결제 (3)', '범위 목록에 없는 케이스 (1)']) await shows(page, text);
    expect(await page.locator('.warn').filter({ hasText: '읽지 못한 주행 1개' }).count()).toBe(1);
    expect(await row(page, '1').locator('.history button').count()).toBe(2);
    expect(await row(page, '1').locator('.history button').first().getAttribute('aria-label')).toMatch(/\d{4}-\d\d-\d\d \d\d:\d\d 통과/);
  });

  it('기록 열기는 그 주행을 그 케이스를 고른 채로 열고, 지난 결과의 점은 그때의 주행을 연다. 두 자리를 오갈 수 있다', async () => {
    const plan = planOf(kase('1'), kase('2'));
    const first = writeRun(ago(2), [...approve(plan), ...did('1', 'pass'), ...did('2', 'fail'), ...DONE], { coverage });
    const second = writeRun(ago(1), [...approve(plan), ...did('1', 'pass'), ...did('2', 'pass'), ...DONE], { coverage });
    writeRun(ago(0.5), [...approve(planOf(kase('1'))), ...did('1', 'pass'), ...DONE], { coverage }); // 마지막 주행은 지금 주행으로 되살아난다
    const { page } = await board();
    await row(page, '2').getByRole('button', { name: '기록 열기' }).click();
    await page.waitForURL(`**/record.html?run=${second}&case=2`);
    await shows(page, '지난 주행입니다');
    expect(await page.locator('.cases button[aria-current]').innerText()).toContain('[2]');
    await press(page, '모아 보기');
    await page.waitForURL('**/coverage.html');
    await row(page, '2').locator('.history button').first().click();
    await page.waitForURL(`**/record.html?run=${first}&case=2`);
    expect(await page.locator('.cases button[aria-current]').innerText()).toContain('[2]');
    await press(page, '전체 기록');
    await page.waitForURL('**/record.html');
  });

  it('실패한 뒤 계획에서 뺀 케이스의 기록은 앞선 계획에서의 실패를 연다', async () => {
    writeRun(ago(1), [...approve(planOf(kase('1'), kase('2'))), ...did('2', 'fail'), ...approve(planOf(kase('1')), 2), ...did('1', 'pass'), ...DONE], { coverage });
    const { page } = await board();
    expect(await row(page, '2').innerText()).toContain('실패한 뒤 계획에서 빠짐');
    await row(page, '2').getByRole('button', { name: '기록 열기' }).click();
    await shows(page, '계획 1의 [2] 케이스 2');
    expect(await page.locator('.cases button[aria-current]').innerText()).toBe('앞선 계획에서의 실패');
  });

  it('실패한 뒤 바뀐 계획에서 다시 돌리지 않은 케이스의 기록도 앞선 계획에서의 실패를 연다', async () => {
    writeRun(ago(1), [...approve(planOf(kase('1'), kase('2'))), ...did('2', 'fail'), ...approve(planOf(kase('1'), kase('2', { steps: ['다른 줄'] })), 2), ...did('1', 'pass'), { type: 'stopped' }], { coverage });
    const { page } = await board();
    await row(page, '2').getByRole('button', { name: '기록 열기' }).click();
    await shows(page, '계획 1의 [2] 케이스 2');
    expect(await page.locator('.cases button[aria-current]').innerText()).toBe('앞선 계획에서의 실패');
  });

  it('돌리다가 계획에서 뺀 케이스의 기록은 그 액션을 연다', async () => {
    writeRun(ago(1), [...approve(planOf(kase('1'), kase('2'))), ...act('2'), ...approve(planOf(kase('1')), 2), ...did('1', 'pass'), ...DONE], { coverage });
    const { page } = await board();
    expect(await row(page, '2').innerText()).toContain('손댄 뒤 계획에서 빠짐');
    await row(page, '2').getByRole('button', { name: '기록 열기' }).click();
    await expect.poll(() => page.locator('.cases button[aria-current]').innerText()).toBe('빠진 케이스의 액션');
  });

  it('기록에 그 케이스가 없으면 다른 케이스를 열지 않고 찾지 못했다고 알린다. 받은 번호는 되풀이하지 않는다', async () => {
    const run = writeRun(ago(2), [...approve(planOf(kase('1'), kase('2'))), ...did('1', 'pass'), ...DONE], { coverage });
    writeRun(ago(1), [...approve(planOf(kase('1'))), ...did('1', 'pass'), ...DONE], { coverage });
    const { page, d } = await board();
    for (const query of [`?run=${run}&case=nothing`, '?case=nothing']) {
      await page.goto(`http://127.0.0.1:${d.port}/record.html${query}`);
      await shows(page, '그 케이스를 찾지 못했습니다');
      expect(await page.locator('.cases button[aria-current]').count()).toBe(0);
      expect(await body(page)).not.toContain('nothing');
      await page.locator('.cases button').first().click();
      expect(await page.locator('.cases button[aria-current]').innerText()).toContain('[1]');
      expect(await body(page)).not.toContain('그 케이스를 찾지 못했습니다');
    }
  });

  it('쉬운 계획으로 낸 통과는 점에 테두리가 있고 까닭이 글로 보이며, 맨 위에 살펴볼 통과의 수가 있다', async () => {
    const titled = (id: string, title: string, over = {}) => kase(id, { title, ...over });
    writeRun(ago(3), [...approve(planOf(titled('1', '로그인'), titled('2', '결제'))), ...did('1', 'fail'), ...did('2', 'pass'), ...DONE], { coverage });
    writeRun(ago(2), [...approve(planOf(titled('1', '로그인', { steps: ['쉬운 줄'] }), titled('2', '결제'), titled('3', '쉬운 모양'), titled('4', '메모 쓰기'))), ...['1', '2', '3'].flatMap((id) => did(id, 'pass')), check('4', 'pass'), ...DONE], { coverage });
    const { page } = await board();
    await shows(page, '통과 가운데 살펴볼 것 3개');
    expect(await row(page, '1').innerText()).toContain('앞 주행과 확인 방법이 다름. 앞 결과는 실패');
    expect(await row(page, '3').innerText()).toContain('주행에서의 제목이 다름');
    expect(await row(page, '4').innerText()).toContain('액션 없이 통과');
    const outlined = (id: string) => row(page, id).locator('.dot').first().evaluate((d) => getComputedStyle(d).outlineStyle === 'solid');
    expect(await Promise.all(['1', '2', '3', '4'].map(outlined))).toEqual([true, false, true, true]);
  });

  it('주행 안에서 실패한 뒤 쉬운 계획으로 바꿔 통과한 결과는, 지난 결과에 실패가 있었다고 보인다', async () => {
    const easy = kase('1', { title: '로그인', steps: ['쉬운 줄'] });
    writeRun(ago(2), [...approve(planOf(kase('1', { title: '로그인' }))), ...did('1', 'fail'), ...approve(planOf(easy), 2), ...did('1', 'pass'), ...DONE], { coverage });
    writeRun(ago(1), [...approve(planOf(easy)), ...did('1', 'pass'), ...DONE], { coverage });
    const { page } = await board();
    await shows(page, '통과 가운데 살펴볼 것 1개');
    expect(await row(page, '1').innerText()).toContain('실패했을 때와 확인 방법이 다름');
    const dots = row(page, '1').locator('.history button');
    expect(await dots.evaluateAll((all) => all.map((b) => b.textContent))).toEqual(['✕✓', '✓']);
    expect(await dots.first().getAttribute('aria-label')).toMatch(/통과, 그 주행의 앞선 계획에서 실패함$/);
  });

  it('기간을 고르면 그보다 오래된 결과를 흐리게 하고 글로 알리며, 맨 위에 그 수를 적는다', async () => {
    writeRun(ago(20), [...approve(planOf(kase('1'), kase('2'))), ...did('1', 'pass'), ...did('2', 'fail'), ...DONE], { coverage });
    writeRun(ago(10), [...approve(planOf(kase('3'))), ...did('3', 'pass'), ...DONE], { coverage });
    writeRun(ago(1), [...approve(planOf(kase('4'))), ...did('4', 'pass'), ...DONE], { coverage });
    const { page } = await board();
    await shows(page, '목록 maple');
    expect(await body(page)).not.toContain('일보다 오래');
    const old = async (text: string): Promise<string[]> => {
      const marked: string[] = [];
      for (const id of ['1', '2', '3', '4', '5']) {
        const faded = await row(page, id).locator('td').first().evaluate((d) => Number(getComputedStyle(d).opacity) < 1);
        expect((await row(page, id).innerText()).includes(text)).toBe(faded);
        if (faded) marked.push(id);
      }
      return marked;
    };
    for (const [name, found] of [['7일', ['1', '2', '3']], ['14일', ['1', '2']], ['30일', []]] as const) {
      await press(page, name);
      expect([name, await old(`${name}보다 오래됨`)]).toEqual([name, found]);
      await shows(page, `${name}보다 오래된 결과 ${found.length}개`);
    }
    await press(page, '전체');
    expect(await body(page)).not.toContain('일보다 오래');
  });

  it('범위마다 실패 수가 있고, 지금 보는 범위 밖의 실패를 맨 위에 알린다', async () => {
    writeRun(ago(3), [...approve(planOf(kase('1'), kase('99'))), ...did('1', 'fail'), ...did('99', 'fail'), ...DONE], { coverage });
    writeRun(ago(2), [...approve(planOf(kase('1'))), ...did('1', 'fail'), ...DONE], { hosts: ['a.example'] });
    writeRun(ago(1), [...approve(planOf(kase('1'))), ...did('1', 'pass'), ...DONE], { coverage: listOf('oak', ['1']) });
    const { page } = await board();
    await shows(page, '지금 보는 범위 밖에 실패한 케이스가 3개 있습니다');
    expect(await scopes(page)).toEqual(['oak (실패 0)', '범위 이름 없이 돌린 주행: a.example (실패 1)', 'maple (실패 2)']);
    await page.locator('.scopes').getByRole('button', { name: /maple/ }).click();
    await shows(page, '지금 보는 범위 밖에 실패한 케이스가 1개 있습니다');
  });

  it('기간을 고르고 돌리지 않은 케이스만 켜면 안 돌림과 오래된 것만 남는다. 결과로도 추리고, 수는 바뀌지 않는다', async () => {
    writeRun(ago(20), [...approve(planOf(kase('1'), kase('2'))), ...did('1', 'pass'), ...did('2', 'fail'), ...DONE], { coverage });
    writeRun(ago(10), [...approve(planOf(kase('3'))), ...did('3', 'pass'), ...DONE], { coverage });
    writeRun(ago(1), [...approve(planOf(kase('4'))), ...did('4', 'pass'), ...DONE], { coverage });
    const { page } = await board();
    await shows(page, '목록 maple');
    const counts = await table(page);
    await press(page, '이 기간에 돌리지 않은 케이스만');
    expect(await ids(page)).toEqual(['5']);
    for (const [name, left] of [['7일', ['1', '2', '3', '5']], ['14일', ['1', '2', '5']], ['30일', ['5']], ['7일', ['1', '2', '3', '5']]] as const) {
      await press(page, name);
      expect([name, await ids(page)]).toEqual([name, left]);
    }
    expect(await table(page)).toEqual(counts);
    await page.locator('.filters').getByRole('button', { name: '실패', exact: true }).click();
    expect(await ids(page)).toEqual(['2']);
    await press(page, '이 기간에 돌리지 않은 케이스만');
    await page.locator('.filters').getByRole('button', { name: '실패', exact: true }).click();
    expect(await ids(page)).toEqual(['1', '2', '3', '4', '5']);
  });

  it('범위 이름 없이 돌린 주행에는 안내가 늘 보이고, 안 돌림이 없다. 범위를 바꿔 볼 수 있다', async () => {
    writeRun(ago(2), [...approve(planOf(kase('1'))), ...did('1', 'fail'), ...DONE], { coverage });
    writeRun(ago(1), [...approve(planOf(kase('1'))), ...did('1', 'pass'), ...DONE], { hosts: ['a.example', 'b.example'] });
    const { page } = await board();
    await shows(page, '범위 이름 없이 돌린 주행');
    await shows(page, '대상 주소가 같은 주행을 묶었습니다. 다른 프로젝트가 섞였을 수 있습니다');
    await shows(page, '범위 목록이 없어, 한 번도 돌리지 않은 케이스는 보이지 않습니다');
    expect(await row(page, '1').innerText()).toContain('통과');
    expect(await body(page)).not.toContain('안 돌림 0');
    await page.locator('.scopes').getByRole('button', { name: /maple/ }).click();
    await shows(page, '범위 목록의 케이스 5개');
    expect(await row(page, '1').innerText()).toContain('실패');
  });

  it('도는 주행은 세지 않고 알리다가, 끝나면 새로 고치지 않아도 들어온다', async () => {
    const s = await open({ config: { coverage } });
    await s.approve({ title: '연습', cases: [simple('1')] });
    const page = await openBoard(s, s.page);
    await shows(page, '지금 도는 주행이 있습니다. 끝나면 여기에 들어옵니다');
    expect(await row(page, '1').innerText()).toContain('안 돌림');
    await s.act();
    await s.check();
    await s.agent('done', { timeoutMs: 0 });
    await expect.poll(() => row(page, '1').innerText()).toContain('통과');
    expect(await body(page)).not.toContain('지금 도는 주행이 있습니다');
    await row(page, '1').getByRole('button', { name: '기록 열기' }).click();
    await page.waitForURL('**/record.html?case=1');
    await press(page, '마무리');
    await expect.poll(s.phase).toBe('finalized');
  });

  it('기록이 하나도 없으면 그렇다고 알리고, [새로 고침]을 누르면 새 기록이 보인다', async () => {
    const { page } = await board();
    await shows(page, '모아 볼 주행이 아직 없습니다');
    writeRun(ago(1), [...approve(planOf(kase('1'))), ...did('1', 'pass'), ...DONE], { coverage });
    await press(page, '새로 고침');
    await shows(page, '목록 maple');
  });

  it('목록과 계획서의 글이 요소가 되지 않고, 긴 글과 케이스 1,000개에서도 너비를 넘기지 않으며, 밖으로 가는 링크가 없다', async () => {
    const evil = '<img src=x onerror="document.title=1"><a href="http://a.example">링크</a>';
    const cases = Array.from({ length: 1000 }, (_, i) => ({ id: `c${i}`, title: i ? 'W'.repeat(100) : evil }));
    writeRun(ago(1), [...approve(planOf(kase('c0', { title: evil }), kase('c1', { title: 'W'.repeat(4000) }))), ...did('c1', 'pass'), ...DONE], { coverage: { name: 'a'.repeat(32), title: 'W'.repeat(200), source: 'W'.repeat(200), areas: [{ title: evil, cases }] }, name: 'W'.repeat(4000) });
    const { page } = await board();
    await shows(page, '범위 목록의 케이스 1000개');
    expect(await page.locator('a, img, form, iframe').count()).toBe(0);
    expect(await page.title()).toBe('QA 모아 보기');
    expect(await overflow(page)).toBe(0);
    await page.setViewportSize({ width: 600, height: 800 });
    expect(await overflow(page)).toBe(0);
  });

  it('데몬이 띄우지 않은 창에서는 아무것도 보이지 않는다', async () => {
    writeRun(ago(1), [...approve(planOf(kase('1'))), ...did('1', 'pass'), ...DONE], { coverage });
    const s = await board();
    const other = await s.page.context().browser()!.newContext();
    const page = await other.newPage();
    await page.goto(`http://127.0.0.1:${s.d.port}/coverage.html`);
    await shows(page, '이 창은 qav가 엽니다');
    expect(await body(page)).not.toContain('maple');
    await other.close();
    expect((await send(s.d.port, 'POST', '/ui/coverage', { body: {} })).status).toBe(401);
  });
});

describe('승인 화면의 테스트 범위 목록', () => {
  const start = (list?: object) => open(list ? { config: { coverage: list } } : {});
  const plan = { title: '연습', cases: [simple('1', { title: '로그인' }), simple('2', { title: '다른 제목' }), simple('9')] };
  const approveButton = (page: Page) => page.getByRole('button', { name: '승인', exact: true });
  /** 나타난 뒤 잠깐 눌리지 않는 것(aria-disabled)이 아니라 정말 꺼져 있는지 */
  const off = (page: Page): Promise<boolean> => approveButton(page).evaluate((b) => (b as HTMLButtonElement).disabled);

  it('이름, 수, 전체 목록, 목록에 없는 케이스, 제목이 다른 케이스가 보인다. 처음 쓰는 이름이면 바로 승인할 수 있다', async () => {
    const s = await start(coverage);
    await s.submit(plan);
    for (const text of ['테스트 범위 목록', 'maple', '목록 maple', '영역 2개, 케이스 5개', '5개 가운데 2개', '목록에 없는 케이스 1개', '목록과 제목이 다른 케이스 1개', '이 이름으로 승인한 목록이 앞의 주행에 없습니다']) await shows(s.page, text);
    expect(await body(s.page)).not.toContain('메모 지우기');
    await s.page.getByText('전체 목록 보기').click();
    await shows(s.page, '[5] 메모 지우기');
    await expect.poll(() => approveButton(s.page).isEnabled()).toBe(true);
    await approveButton(s.page).click();
    await expect.poll(s.phase).toBe('running');
  });

  it('주지 않았으면 없다고 알린다', async () => {
    const s = await start();
    await s.submit(plan);
    await shows(s.page, '없음. 한 번도 돌리지 않은 케이스는 모아 보기에 보이지 않습니다');
    expect(await off(s.page)).toBe(false);
  });

  it.each([
    ['뺀 것', (c: typeof coverage) => ({ ...c, areas: [c.areas[0]!] }), '뺀 케이스 2개'],
    ['제목이 바뀐 것', (c: typeof coverage) => ({ ...c, areas: [c.areas[0]!, { title: '메모', cases: [{ id: '4', title: '메모 쓰기' }, { id: '5', title: '메모 고치기' }] }] }), '제목이 바뀐 케이스 1개'],
  ])('지난번에 승인한 목록에서 %s이 있으면 확인했다고 누르기 전에는 승인할 수 없다', async (_what, change, text) => {
    writeRun(ago(1), [...approve(planOf(kase('1'))), ...did('1', 'pass'), ...DONE], { coverage });
    const s = await start(change(coverage));
    await s.submit(plan);
    await shows(s.page, text);
    await shows(s.page, '메모 지우기');
    expect(await off(s.page)).toBe(true);
    // 계획서를 다시 내도 확인한 것으로 치지 않는다
    await s.submit({ ...plan, title: '둘' });
    await shows(s.page, '바뀐 계획서를 확인했습니다');
    await press(s.page, '바뀐 계획서를 확인했습니다');
    await expect.poll(() => s.page.getByRole('button', { name: '바뀐 계획서를 확인했습니다' }).count()).toBe(0);
    expect(await off(s.page)).toBe(true);
    await press(s.page, '달라진 범위 목록을 확인했습니다');
    await expect.poll(() => off(s.page)).toBe(false);
    await approveButton(s.page).click();
    await expect.poll(s.phase).toBe('running');
  });

  it('지난 기록을 읽는 동안에는 승인할 수 없고, 읽지 못했으면 확인했다고 눌러야 한다. 그동안에도 멈출 수 있다', async () => {
    const s = await start(coverage);
    const host = s.d.host as unknown as { compared?: { runId: string; previous?: 'failed' }; compare(runId: string): void; changed(): void };
    host.compare = (runId) => { host.compared = { runId }; };
    await s.submit(plan);
    await shows(s.page, '지난번에 승인한 목록과 견주는 중입니다');
    expect(await off(s.page)).toBe(true);
    expect(await s.page.getByRole('button', { name: '멈춤' }).isEnabled()).toBe(true);
    host.compared!.previous = 'failed';
    host.changed();
    await shows(s.page, '지난번에 승인한 목록과 견주지 못했습니다');
    expect(await off(s.page)).toBe(true);
    await press(s.page, '달라진 범위 목록을 확인했습니다');
    await expect.poll(() => off(s.page)).toBe(false);
  });

  it.each([
    ['가장 최근에 승인한 주행의 기록이 깨졌으면', '더 최근에 승인한 목록이 있었을 수 있습니다', () => {
      writeRun(ago(2), [...approve(planOf(kase('1'))), ...DONE], { coverage });
      breakLog(writeRun(ago(1), [...approve(planOf(kase('1'))), ...DONE], { coverage: { ...coverage, areas: [...coverage.areas, { title: '더', cases: [{ id: '6', title: '여섯' }] }] } }));
      writeRun(ago(0.5), [{ type: 'stopped' }]);
    }],
    ['견줄 기록이 깨진 그것뿐이면', '거기에 승인한 목록이 있었을 수 있습니다', () => {
      breakLog(writeRun(ago(1), [...approve(planOf(kase('1'))), ...DONE], { coverage }));
      writeRun(ago(0.5), [{ type: 'stopped' }]);
    }],
  ])('%s 같다고 하지 않고, 확인했다고 누르기 전에는 승인할 수 없다', async (_what, text, before) => {
    before();
    const s = await start(coverage);
    await s.submit(plan);
    await shows(s.page, '읽지 못한 주행 1개');
    await shows(s.page, text);
    expect(await body(s.page)).not.toContain('목록과 같습니다');
    expect(await off(s.page)).toBe(true);
    await press(s.page, '달라진 범위 목록을 확인했습니다');
    await expect.poll(() => off(s.page)).toBe(false);
    await approveButton(s.page).click();
    await expect.poll(s.phase).toBe('running');
  });

  it.each([
    ['다른 이름의 목록으로', { ...coverage, name: 'maple-2' }, '달라진 범위 목록을 확인했습니다'],
    ['범위 목록 없이', undefined, '범위 목록 없이 도는 것을 확인했습니다'],
  ])('같은 대상 주소에 승인된 목록이 있는데 %s 열면, 그 이름과 케이스 수를 보이고 확인하게 한다', async (_what, list, name) => {
    writeRun(ago(1), [...approve(planOf(kase('1'))), ...did('1', 'fail'), ...DONE], { coverage });
    const s = await start(list);
    await s.submit(plan);
    await shows(s.page, '같은 대상 주소에, 지난번에 확인하지 않은 다른 이름의 목록 1개');
    await shows(s.page, 'maple (케이스 5개, 실패 1)');
    expect(await off(s.page)).toBe(true);
    await press(s.page, name);
    await expect.poll(() => off(s.page)).toBe(false);
    await approveButton(s.page).click();
    await expect.poll(s.phase).toBe('running');
  });

  it.each([
    ['전에 승인한 이름으로 돌아가면', coverage],
    ['전에 승인한 것처럼 목록 없이 열면', undefined],
  ])('%s 묻지 않지만, 다른 목록이 있다는 알림과 모아 보기의 범위 밖 실패는 남는다', async (_what, list) => {
    const own = list ? { coverage: list } : {};
    writeRun(ago(4), [...approve(planOf(kase('1'))), ...did('1', 'fail'), ...DONE], { coverage: listOf('oak', ['1', '2']) });
    writeRun(ago(3), [...approve(planOf(kase('1'))), ...did('1', 'pass'), ...DONE], own);
    writeRun(ago(2), [...approve(planOf(kase('1'))), ...did('1', 'fail'), ...DONE], { coverage: listOf('oak', ['1', '2']) });
    const s = await start(list);
    await s.submit(plan);
    await shows(s.page, '같은 대상 주소에 다른 이름으로 승인한 목록 1개');
    await shows(s.page, '이번 결과는 그 범위에 들어가지 않고');
    await shows(s.page, 'oak (케이스 2개, 실패 1)');
    await expect.poll(() => approveButton(s.page).isEnabled()).toBe(true);
    expect(await s.page.getByRole('button', { name: /확인했습니다/ }).count()).toBe(0);
    await approveButton(s.page).click();
    await expect.poll(s.phase).toBe('running');
    await s.act();
    await s.check();
    await s.agent('done', { timeoutMs: 0 });
    const page = await openBoard(s, s.page);
    await page.locator('.scopes button').filter({ hasNotText: 'oak' }).click();
    await shows(page, '지금 보는 범위 밖에 실패한 케이스가 1개 있습니다');
  });

  it('더하기만 했거나 같으면 달라진 것을 보이되 막지 않는다', async () => {
    writeRun(ago(1), [...approve(planOf(kase('1'))), ...DONE], { coverage: { ...coverage, areas: [coverage.areas[0]!] } });
    const s = await start(coverage);
    await s.submit(plan);
    await shows(s.page, '더한 케이스 2개');
    await expect.poll(() => approveButton(s.page).isEnabled()).toBe(true);
  });

  it('같으면 케이스가 지난번과 같다고 알린다', async () => {
    writeRun(ago(1), [...approve(planOf(kase('1'))), ...DONE], { coverage });
    const s = await start(coverage);
    await s.submit(plan);
    await shows(s.page, '케이스는 지난번에 승인한 목록과 같습니다');
    await expect.poll(() => approveButton(s.page).isEnabled()).toBe(true);
  });
});
