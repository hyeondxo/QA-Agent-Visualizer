import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { flat, visible } from '../../src/ui/text.js';
import { isolateHome } from '../daemon/helpers.js';
import { base, body, open, shows, simple } from './helpers.js';

isolateHome();

const RLO = '\u202e';
const inView = async (page: Page, selector: string): Promise<void> => {
  for (const y of [0, 100_000]) {
    await page.evaluate((to) => scrollTo(0, to), y);
    const box = await page.locator(selector).first().evaluate((e) => {
      const r = e.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, height: innerHeight };
    });
    expect(box.top, `${selector} ${y}`).toBeGreaterThanOrEqual(0);
    expect(box.bottom, `${selector} ${y}`).toBeLessThanOrEqual(box.height);
  }
};

describe('글이 화면을 밀어내지 못한다', () => {
  const lines = (n: number, first = '✓ 모든 케이스 통과\n결과 요약\n전체 2 통과 2 실패 0'): string => `${first}${'\n'.repeat(n)}끝`;

  it('줄바꿈이 든 이름과 할 일이 있어도 요약과 조작 버튼, 방금의 실패가 보인다', async () => {
    const { page, approve, act, failing } = await open({ config: { name: `이름${'\n'.repeat(280)}끝` } });
    await approve(base);
    await failing('진짜 실패');
    await act({ say: lines(280) });
    await shows(page, '모든 케이스 통과');
    for (const s of ['button.stop', '.counts', '.dots']) await inView(page, s);
    await page.evaluate(() => scrollTo(0, 0));
    expect(await page.locator('.row.fail').first().evaluate((e) => e.getBoundingClientRect().top)).toBeLessThan(900);
  });

  it('줄바꿈이 든 청에도 사람 차례의 버튼이 언제나 보인다', async () => {
    const { page, approve, agent } = await open();
    await approve(base);
    await agent('human', { ask: lines(280), timeoutMs: 0 });
    await page.getByRole('button', { name: '계속' }).waitFor();
    for (const s of ['button.approve', 'button.stop', '.counts']) await inView(page, s);
  });

  it('다 돈 뒤의 메모는 에이전트의 말로 구분되고, 도구가 센 요약보다 아래에 있다', async () => {
    const { page, approve, failing, agent, record } = await open();
    await approve(base);
    await failing('진짜 실패');
    await agent('done', { note: lines(230), timeoutMs: 0 });
    for (const p of [page, await record()]) {
      await shows(p, '모든 케이스 통과');
      const said = p.locator('.said', { hasText: '모든 케이스 통과' });
      expect(await said.innerText()).toMatch(/^에이전트의 말/);
      expect(await p.evaluate(() => {
        const top = (s: string) => document.querySelector(s)!.getBoundingClientRect().top;
        return top('.counts') < top('.said');
      })).toBe(true);
      expect(await said.evaluate((e) => e.getBoundingClientRect().height)).toBeLessThan(250);
      await inView(p, '.counts');
    }
  });
});

describe('보이지 않는 글자', () => {
  it('방향을 바꾸는 글자와 폭 없는 글자는 표시로 바뀌고, 이모지를 잇는 것은 그대로다', () => {
    expect(visible(`a${RLO}b\u200bc\u2066d\ufeff`)).toBe('a[U+202E]b[U+200B]c[U+2066]d[U+FEFF]');
    expect(visible('👩\u200d💻 ❤️ 가\n나')).toBe('👩\u200d💻 ❤️ 가\n나');
    expect(visible('a\u2800b\u3164c\u2003d\u3000e\u00ade\u061cf')).toBe('a[U+2800]b[U+3164]c[U+2003]d[U+3000]e[U+00AD]e[U+061C]f');
    expect(visible('1\u00a0000원')).toBe('1\u00a0000원'); // 사이트가 흔히 쓰는, 너비가 있는 빈칸
    expect(flat('가\r\n나\u2028\u0085다  라')).toBe('가 나 다 라');
  });

  it('승인 화면과 버튼, 그림의 설명에서도 표시로 보이고, 옆의 글과 방향이 섞이지 않는다', async () => {
    const { page, approve, submit, check, record } = await open();
    const c = simple('1', { title: `결제 ${RLO}취소`, expectations: [{ text: `보기 ${RLO}좋음`, verify: 'human' }] });
    await submit({ title: '가', cases: [c] });
    await shows(page, '결제 [U+202E]취소');
    await approve({ title: '가', cases: [c] });
    await check('1', 0);
    const full = await record();
    await shows(full, '보기 [U+202E]좋음');
    for (const p of [page, full]) expect(await p.content()).not.toContain(RLO);
    expect(await body(full)).toContain('[1] 결제 [U+202E]취소');
    expect(await full.locator('.text').first().evaluate((e) => getComputedStyle(e).unicodeBidi)).toBe('isolate');
  });
});
