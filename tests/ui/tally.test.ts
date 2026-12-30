import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runDir } from '../../src/core/paths.js';
import { EngineError } from '../../src/engine/engine.js';
import { cells, isolateHome, sleep } from '../daemon/helpers.js';
import { base, open, shows, simple, table } from './helpers.js';

isolateHome();

describe('결과 요약', () => {
  it('패널, 기록 화면, 보고서의 수가 언제나 같다. 취소가 늦게 끝나도 같다', async () => {
    const s = await open({ holdMs: 200 });
    const { page, approve, act, check, failing, engine, ui } = s;
    await approve({ title: '여섯', cases: [...['1', '2', '3', '4'].map((id) => simple(id)), base.cases[0]!, base.cases[1]!].map((c, i) => ({ ...c, id: String(i + 1) })) });
    const record = await s.record();
    const same = async (): Promise<void> => {
      await expect.poll(async () => JSON.stringify(await table(record))).toBe(JSON.stringify(await table(page)));
    };
    await act();
    await failing('없음');
    await check(); // 다시 확인해 통과
    await check('2'); // 액션 없이 통과
    await act({ caseId: '3' });
    await failing('오류', '3');
    engine().performError = new EngineError('wrong_element');
    await act({ caseId: '4' });
    engine().performError = undefined;
    await expect.poll(() => table(page)).toMatchObject({ '전체 케이스': '6', 통과: '2', 실패: '1', '다시 확인해 통과': '1', '액션 없이 통과': '1', '막힌 액션': '1', '끊긴 액션': '0' });
    await same();
    await approve({ title: '다섯', cases: ['1', '2', '4', '5'].map((id) => simple(id)) });
    await expect.poll(() => table(page)).toMatchObject({ '전체 케이스': '4', '앞선 계획의 실패': '1' });
    await same();
    // 멈춤을 듣고도 하던 것을 늦게 끝내는 브라우저. 끊김으로 셌다가 끝난 것으로 바뀐다
    const e = engine();
    e.perform = async (_r, o) => {
      o.beforeInput(e.url);
      await sleep(700);
      return {};
    };
    const last = act({ caseId: '5' });
    await shows(page, '누르기');
    await sleep(100);
    await ui('stop', {});
    await expect.poll(() => table(page)).toMatchObject({ '끊긴 액션': '1' });
    await same();
    await last;
    await expect.poll(() => table(page)).toMatchObject({ '끊긴 액션': '0' });
    await same();
    const { runId } = (await ui('state')).body;
    expect(cells(readFileSync(join(runDir(runId), 'report.md'), 'utf8'))).toMatchObject(await table(page));
  }, 20_000);

  it('남은 판단을 알리는 글은 기대 결과를 센 것이라고 적는다', async () => {
    const { page, approve, act, failing, agent, record } = await open();
    await approve({ title: '하나', cases: [base.cases[0]!] });
    await act();
    await failing('오류');
    await agent('done', { timeoutMs: 0 });
    await shows(page, '사람이 판단하지 않은 기대 결과가 1건 남아 있습니다');
    await shows(await record(), '기대 결과 1건이 판단하지 않은 채로 남습니다');
  });
});

describe('실패와 되풀이를 숨기지 않는다', () => {
  it.each([['마무리됨', ['finalize']], ['멈춤', ['stop']], ['에이전트가 다 돎', []]])('끝난 단계의 딱지는 통과나 실패의 색이 아니다: %s', async (text, presses) => {
    const { page, approve, act, failing, agent, ui } = await open();
    await approve({ title: '하나', cases: [simple('1')] });
    await act();
    await failing('오류');
    await agent('done', { timeoutMs: 0 });
    for (const path of presses) await ui(path, {});
    const tag = page.locator('header .tag');
    await expect.poll(() => tag.innerText()).toBe(text);
    expect(await tag.getAttribute('class')).toBe('tag wait');
  });

  it('여러 번 실패한 뒤의 통과와 액션 없는 통과는 점의 이름과 모양에서도 구분되고, 진행률 옆에 판단 대기와 미확인이 있다', async () => {
    const { page, approve, act, failing, check, agent } = await open();
    await approve({ title: '넷', cases: [simple('1'), simple('2'), simple('3'), { ...base.cases[1]!, id: '4' }] });
    await act();
    await failing('없음');
    await check();
    await check('2');
    await act({ caseId: '3' });
    await check('3');
    await check('4', 0);
    await agent('case-end', { caseId: '4' });
    await page.getByRole('img', { name: '1번 통과, 다시 확인해 통과' }).waitFor();
    await page.getByRole('img', { name: '2번 통과, 액션 없이 통과' }).waitFor();
    expect(await page.locator('.dots .dot.flag').count()).toBe(2);
    expect(await page.locator('.percent').innerText()).toContain('판단 대기 케이스 1개, 미확인 케이스 0개');
  });
});
