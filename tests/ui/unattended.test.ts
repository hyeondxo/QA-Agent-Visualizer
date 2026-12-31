import { readFileSync } from 'node:fs';
import type { Page } from 'playwright';
import { beforeEach, expect, it } from 'vitest';
import { setUnattended } from '../../src/core/unattended.js';
import { isolateHome } from '../daemon/helpers.js';
import { approve, did, DONE, HUMAN, kase, listOf, planOf, writeRun } from '../daemon/runs.js';
import { daemon } from '../daemon/server-helpers.js';
import { base, body, open, press, shows } from './helpers.js';

isolateHome();
beforeEach(() => setUnattended(true));
const BANNER = '무인 주행: 사람이 계획서를 승인하지 않았습니다';
const UNCONFIRMED = '이 주행의 범위 목록은 사람이 확인하지 않았습니다';
const ALONE = { unattended: true } as const;
const ago = (hours: number): string => new Date(Date.now() - hours * 3_600_000).toISOString();
const maple = (...ids: string[]) => ({ coverage: listOf('maple', ids) });
/** 스크롤과 관계없이 보이는 자리의 첫 글 */
const first = async (page: Page): Promise<string> => (await page.locator('#top').innerText()).trimStart();
const row = (page: Page, id: string) => page.locator('.board tr').filter({ hasText: `[${id}]` });

async function board(): Promise<Page> {
  const s = await daemon({ panel: true });
  await s.agent('panel', {});
  const panel = s.d.panel!.page()!;
  panel.context().setDefaultTimeout(15_000);
  await press(panel, '모아 보기 열기');
  await expect.poll(() => s.d.panel!.recordPage()?.url()).toContain('/coverage.html');
  return s.d.panel!.recordPage()!;
}

it('패널과 전체 기록의 맨 위에 처음부터 끝까지 무인 주행임이 보이고, 판단하지 않은 까닭이 있다', async () => {
  const { page, submit, act, check, record, agent } = await open({ config: { ...ALONE, ...maple('1', '2') } });
  await shows(page, BANNER);
  expect((await first(page)).startsWith(BANNER)).toBe(true);
  await submit(base);
  await page.getByRole('button', { name: '일시중지' }).waitFor(); // 승인 화면을 거치지 않는다
  expect(await first(page)).toContain(UNCONFIRMED);
  await act();
  await check('1', 2);
  await agent('human', { ask: '눌러 주세요', caseId: '1', step: 1 });
  const log = await record();
  await shows(log, BANNER);
  await shows(log, /사람 차례: .*무인 주행이라 사람이 없음/);
  await agent('case-end', { caseId: '1' });
  await agent('done', {});
  await shows(page, '무인 주행이라 도구가 마무리했습니다');
  await shows(page, '사람이 판단할 기대 결과 2건은 판단하지 않은 채 판단 대기로 남았습니다');
  expect((await first(page)).startsWith(BANNER)).toBe(true);
  const judge = log.getByRole('region', { name: '사람이 판단할 항목 3' });
  await expect.poll(() => judge.innerText()).toContain('무인 주행이라 판단하지 않음');
  expect(await judge.getByRole('button', { name: '통과' }).count()).toBe(0);
  await log.reload();
  await log.getByText(/주행 목록 1개/).click();
  await shows(log, '(무인, 마무리됨)');
});

it('비밀값을 거절한 수와, 계획 없이 닫은 까닭이 화면과 보고서에 보인다', async () => {
  const { page, submit, agent } = await open({ config: ALONE });
  await submit(base);
  await page.getByRole('button', { name: '일시중지' }).waitFor();
  expect((await agent('act', { request: { caseId: '1', step: 1, say: '넣기', kind: 'fill', ref: 'e1', secretName: 'qa-password' } })).status).toBe(409);
  await shows(page, '비밀값을 넣으려 한 것을 1번 거절했습니다');
  const { report } = (await agent('done', {})).body as { report: string };
  expect(readFileSync(report, 'utf8')).toContain('비밀값을 넣으려 한 것을 1번 거절했습니다.');
  await agent('start', { config: { name: '둘째', hosts: ['127.0.0.1'], profile: 'default', accounts: [], ...ALONE } });
  await agent('done', {});
  await shows(page, '승인된 계획 없이 에이전트가 무인 주행을 끝냈습니다');
});

it('사람 주행에서 실패하고 무인 주행이 통과시킨 케이스는 줄과 요약에 보이고, 범위 버튼에서 실패로 센다', async () => {
  writeRun(ago(3), [...approve(planOf(kase('1'), kase('2'))), ...did('1', 'fail'), ...did('2', 'pass'), ...DONE], maple('1', '2'));
  writeRun(ago(2), [...approve(planOf(kase('1'), kase('2'))), ...did('1', 'pass'), ...DONE], { ...maple('1', '2'), ...ALONE });
  writeRun(ago(1), [...approve(planOf(kase('1'))), ...did('1', 'pass'), ...DONE], { coverage: listOf('oak', ['1']) });
  const page = await board();
  await page.getByRole('button', { name: /maple.*실패 1/ }).click();
  expect(await row(page, '1').innerText()).toContain('사람 주행에서는 실패');
  expect(await row(page, '2').innerText()).toContain('가장 최근 주행의 계획에 있었으나 손대지 않음');
  await shows(page, '사람 주행에서는 실패했고 그 뒤 무인 주행만 돈 케이스 1개');
  await shows(page, '통과 가운데 살펴볼 것 2개');
});

it('사람이 승인하는 주행의 패널에는 그런 글이 없다', async () => {
  const { page, submit } = await open();
  await submit(base);
  await shows(page, '연습 계획');
  expect(await body(page)).not.toContain('무인');
});

it('지난 무인 주행의 전체 기록에도 보인다', async () => {
  const runId = writeRun(ago(2), [...approve(planOf(kase('1', { expectations: [HUMAN] }))), ...DONE], ALONE);
  writeRun(ago(1), [...approve(planOf(kase('1'))), ...DONE]);
  const page = await board();
  await page.goto(new URL(`/record.html?run=${runId}`, page.url()).href);
  await shows(page, BANNER);
});

it('모아 보기의 줄과 맨 위에 무인 주행의 결과임이 보이고, 사람이 승인한 목록이 없으면 그렇다고 적는다', async () => {
  writeRun(ago(3), [...approve(planOf(kase('1'), kase('2'))), ...did('1', 'pass'), ...did('2', 'pass'), ...DONE], { ...maple('1', '2'), ...ALONE });
  const page = await board();
  await shows(page, '무인 주행의 결과 2개');
  await shows(page, '사람이 확인하지 않은 범위 목록입니다');
  expect(await row(page, '1').innerText()).toContain('무인 주행');
  expect(await row(page, '1').locator('.history button').first().getAttribute('aria-label')).toContain('무인 주행');
});

it('사람이 승인한 목록이 있으면 그 목록으로 세고, 무인 주행이 낸 다른 목록은 쓰지 않았다고 알린다', async () => {
  writeRun(ago(3), [...approve(planOf(kase('1'), kase('2'))), ...did('1', 'pass'), ...did('2', 'pass'), ...DONE], maple('1', '2'));
  writeRun(ago(2), [...approve(planOf(kase('1'))), ...did('1', 'pass'), ...DONE], { ...maple('1'), ...ALONE });
  const page = await board();
  await shows(page, '범위 목록의 케이스 2개');
  await shows(page, '무인 주행의 결과 1개');
  await shows(page, '무인 주행이 다른 목록을 냈습니다');
  expect(await body(page)).not.toContain('사람이 확인하지 않은 범위 목록');
  expect(await row(page, '2').innerText()).not.toContain('무인 주행');
});

it('사람이 여는 주행의 승인 화면은, 무인 주행에서만 쓴 목록이면 알리고 확인을 받아야 승인할 수 있다', async () => {
  writeRun(ago(3), [...approve(planOf(kase('1'), kase('2'))), ...DONE], { ...maple('1', '2'), ...ALONE });
  writeRun(ago(2), [...approve(planOf(kase('1'))), ...DONE], { coverage: listOf('oak', ['1']), ...ALONE });
  const { page, submit } = await open({ config: maple('1') });
  await submit(base);
  await shows(page, '이 이름의 목록은 무인 주행에서만 썼습니다');
  await shows(page, /oak \(무인 주행에서만 씀, 케이스 1개/);
  const button = page.getByRole('button', { name: '승인', exact: true });
  expect(await button.isDisabled()).toBe(true);
  await press(page, '달라진 범위 목록을 확인했습니다');
  await expect.poll(() => button.isEnabled()).toBe(true);
});
