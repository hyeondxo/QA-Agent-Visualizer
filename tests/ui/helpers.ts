import type { Page } from 'playwright';
import { expect } from 'vitest';
import type { ActionRequest, PlanCase } from '../../src/core/types.js';
import type { DaemonOptions } from '../../src/daemon/main.js';
import { config, daemon } from '../daemon/server-helpers.js';

export const base = {
  title: '연습 계획',
  cases: [
    {
      id: '1', title: '로그인', source: '연습 문서', steps: ['비밀번호 입력', '로그인 누르기'],
      expectations: [
        { text: '환영 글이 보임', verify: 'program', how: { kind: 'text', value: '환영합니다' } },
        { text: '안내가 맞음', verify: 'agent', basis: '안내 문구의 뜻' },
        { text: '어색하지 않음', verify: 'human' },
      ],
    },
    { id: '2', title: '보기', steps: ['보기'], expectations: [{ text: '보기 좋음', verify: 'human' }] },
  ] as PlanCase[],
};

export const WELCOME: PlanCase['expectations'][number] = { text: '환영', verify: 'program', how: { kind: 'text', value: '환영합니다' } };
export const simple = (id: string, over: Partial<PlanCase> = {}): PlanCase => ({ id, title: `케이스 ${id}`, steps: ['첫 줄'], expectations: [WELCOME], ...over });

/** 데몬이 띄운 패널 창을 보이지 않게 열고, 에이전트가 하는 일을 짧게 부른다 */
export async function open(o: DaemonOptions & { config?: object } = {}) {
  const { config: extra, ...options } = o;
  const s = await daemon({ panel: true, ...options });
  await s.agent('start', { config: { ...config, ...extra } });
  const page = s.d.panel!.page()!;
  page.context().setDefaultTimeout(15_000);
  await page.setViewportSize({ width: 400, height: 900 });
  let revision = 0;
  const submit = async (plan: unknown): Promise<void> => {
    const r = await s.agent('plan', { plan });
    expect(r.status, r.text).toBe(200);
    revision = (r.body as { revision: number }).revision;
  };
  const approve = async (plan: unknown): Promise<void> => {
    await submit(plan);
    await s.ui('approve', { revision });
  };
  const act = (over: Partial<ActionRequest> = {}) =>
    s.agent('act', { request: { caseId: '1', step: 0, say: '누르기', kind: 'click', ref: 'e1', ...over } });
  const check = (caseId = '1', index = 0, over: object = {}) => s.agent('check', { caseId, index, ...over });
  /** 확인이 실패하게 한다 */
  const failing = async (actual: string, caseId = '1', index = 0): Promise<void> => {
    s.engine().checkResult = { ok: false, actual };
    await check(caseId, index);
    s.engine().checkResult = { ok: true, actual: '환영합니다' };
  };
  /** 패널의 버튼으로 전체 기록 창을 연다 */
  const record = async (): Promise<Page> => {
    await page.getByRole('button', { name: '전체 기록 열기' }).click();
    await expect.poll(() => s.d.panel!.recordPage()?.url()).toContain('/record.html');
    const opened = s.d.panel!.recordPage()!;
    await opened.setViewportSize({ width: 1200, height: 900 });
    return opened;
  };
  const phase = async (): Promise<string> => (await s.ui('state')).body.phase;
  return { ...s, page, submit, approve, act, check, failing, record, phase };
}

/** 결과 요약의 이름과 수 */
export const table = async (page: Page): Promise<Record<string, string>> =>
  Object.fromEntries(await page.locator('.counts div').evaluateAll((all) => all.map((d) => [d.children[0]!.textContent!, d.children[1]!.textContent!])));

export const press = (page: Page, name: string): Promise<void> => page.getByRole('button', { name, exact: true }).click();
/** 글이 보일 때까지 기다린다. 끝내 안 보이면 그때 창에 있던 것을 함께 알린다 */
export const shows = (page: Page, text: string | RegExp): Promise<void> =>
  page.getByText(text).first().waitFor({ timeout: 15_000 }).catch(async (e: Error) => {
    throw new Error(`${e.message}\n주소: ${page.url()}\n창의 글: ${await body(page).catch(() => '읽지 못함')}`);
  });
export const body = (page: Page): Promise<string> => page.locator('body').innerText();
export const overflow = (page: Page): Promise<number> => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
