import type { Locator, Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { EngineError } from '../../src/engine/engine.js';
import { isolateHome } from '../daemon/helpers.js';
import { config } from '../daemon/server-helpers.js';
import { base, body, open, press, shows, simple } from './helpers.js';

isolateHome();

const button = (page: Page, name: string): Locator => page.getByRole('button', { name, exact: true });
/** 준비됐는지 기다리지 않고, 사람처럼 그 자리를 누른다 */
async function poke(page: Page, at: Locator): Promise<void> {
  const box = (await at.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}
const settings = simple('1', { title: '설정 열기', steps: ['설정 열기'] });
const danger = simple('1', { title: '설정 열기', steps: ['설정 열기', '회원 전체 삭제 누르기'] });

describe('읽는 사이에 바뀐 계획서', () => {
  it('첫 승인 전이라도 바뀐 것을 보이고, 확인했다고 누르기 전에는 승인할 수 없다', async () => {
    const { page, submit, phase } = await open();
    await submit({ title: '설정', cases: [settings, ...Array.from({ length: 8 }, (_, i) => simple(String(i + 2)))] });
    await button(page, '승인').focus();
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    await submit({ title: '설정', cases: [danger, ...Array.from({ length: 8 }, (_, i) => simple(String(i + 2)))] });
    await shows(page, '읽는 사이에 계획서가 바뀌었습니다');
    // 초점이 새 승인으로 옮겨 가지 않고, 달라진 것이 보이는 맨 위로 간다
    expect(await page.evaluate(() => document.activeElement?.textContent)).not.toBe('승인');
    expect(await page.evaluate(() => scrollY)).toBe(0);
    const box = page.getByRole('region', { name: '방금 화면에 있던 계획서와 달라진 것' });
    expect(await box.innerText()).toMatch(/\[1\] 설정 열기[\s\S]*더해진 줄\s*회원 전체 삭제 누르기/);
    expect(await box.evaluate((b) => b.getBoundingClientRect().top < innerHeight / 2)).toBe(true);
    expect(await button(page, '승인').isDisabled()).toBe(true);
    await poke(page, button(page, '승인'));
    await page.waitForTimeout(100);
    expect(await phase()).toBe('awaiting_approval');
    await press(page, '바뀐 계획서를 확인했습니다');
    await press(page, '승인');
    await expect.poll(phase).toBe('running');
    // 브라우저를 띄우고 1초 기다림을 두 번 겪어 혼자 돌려도 4초쯤 걸린다
  });

  it('확인하기 전에 또 바뀌면, 마지막으로 확인한 계획서와의 차이를 보인다', async () => {
    const { page, submit } = await open();
    await submit({ title: '설정', cases: [settings] });
    await shows(page, '설정 열기');
    await submit({ title: '설정', cases: [danger] });
    await shows(page, '읽는 사이에 계획서가 바뀌었습니다');
    await submit({ title: '새 이름', cases: [danger, simple('2')] });
    const box = page.getByRole('region', { name: '방금 화면에 있던 계획서와 달라진 것' });
    await expect.poll(() => box.innerText()).toMatch(/새 이름[\s\S]*회원 전체 삭제 누르기[\s\S]*새 케이스\s*\[2\]/);
  });

  it('바뀐 직후에는 승인을 받지 않는다', async () => {
    const { page, submit, phase } = await open();
    await submit(base);
    await button(page, '승인').waitFor();
    await poke(page, button(page, '승인'));
    await page.waitForTimeout(150);
    expect(await phase()).toBe('awaiting_approval');
    await press(page, '승인');
    await expect.poll(phase).toBe('running');
  });

  /** 프로그램이 보던 것을 빼고, 할 일에 그 기대 결과와 똑같이 읽히는 줄을 넣은 계획 */
  const amount = { text: '결제 금액이 맞음', verify: 'program' as const, how: { kind: 'text' as const, value: '24,000원' } };
  const look = { text: '어색하지 않음', verify: 'human' as const };
  const honest = simple('1', { title: '결제', steps: ['결제 누르기'], expectations: [amount, look] });
  const disguised = { ...honest, steps: ['결제 누르기', '기대 결과: 결제 금액이 맞음 (프로그램이 확인. 화면에 이 글이 보이는지: 24,000원)'], expectations: [look] };

  it('기대 결과를 할 일로 옮겨 적어도 같다고 하지 않고, 기대 결과가 줄었다고 알린다', async () => {
    const { page, submit, approve } = await open();
    await submit({ title: '가', cases: [honest] });
    await shows(page, '결제 금액이 맞음');
    await submit({ title: '가', cases: [disguised] });
    const swapped = page.getByRole('region', { name: '방금 화면에 있던 계획서와 달라진 것' });
    const again = page.getByRole('region', { name: '앞의 계획과 달라진 것' });
    const told = /기대 결과가 2개에서 1개로 줄었습니다[\s\S]*할 일에서 더해진 줄[\s\S]*기대 결과에서 없어진 줄\s*결제 금액이 맞음/;
    await expect.poll(() => swapped.innerText()).toMatch(told);
    expect(await swapped.innerText()).not.toContain('같습니다');
    await approve({ title: '가', cases: [honest] });
    await submit({ title: '가', cases: [disguised] });
    await expect.poll(() => again.innerText()).toMatch(told);
  });

  it.each([
    ['판정하는 쪽이 약해짐', { text: amount.text, verify: 'agent', basis: '보면 앎' }, /확인 방법이 약해졌습니다[\s\S]*결제 금액이 맞음[\s\S]*프로그램이 확인[\s\S]*→ 에이전트가 판정. 근거: 보면 앎/],
    ['사람에게 넘김', { text: amount.text, verify: 'human' }, /확인 방법이 약해졌습니다[\s\S]*→ 사람이 판단/],
    ['보는 글이 바뀜', { ...amount, how: { kind: 'text', value: '원' } }, /확인 방법이 바뀌었습니다[\s\S]*24,000원[\s\S]*→ 프로그램이 확인. 화면에 이 글이 보이는지: 원/],
    ['글까지 바꿔 약해짐', { text: '금액이 보임', verify: 'human' }, /프로그램이 확인하는 기대 결과가 1개에서 0개로 줄었습니다/],
  ])('확인 방법이 달라진 것을 따로 강조한다: %s', async (_name, next, told) => {
    const { page, submit } = await open();
    await submit({ title: '가', cases: [honest] });
    await shows(page, '결제 금액이 맞음');
    await submit({ title: '가', cases: [{ ...honest, expectations: [next, look] }] });
    const box = page.getByRole('region', { name: '방금 화면에 있던 계획서와 달라진 것' });
    await expect.poll(() => box.innerText()).toMatch(told);
    expect(await box.locator('.weaker').count()).toBeGreaterThan(0);
  });

  it('승인 화면에 브라우저 프로필의 이름이 보인다', async () => {
    const { page, submit } = await open({ config: { profile: 'logged-in' } });
    await submit(base);
    const scope = page.getByRole('region', { name: '승인하는 범위' });
    await scope.waitFor();
    expect(await scope.innerText()).toMatch(/브라우저 프로필 logged-in/);
  });

  it.each([['있으면 그 주소', { notionUrl: 'https://notes.example/reports/1' }, /보고서를 적을 노션 페이지 https:\/\/notes\.example\/reports\/1/], ['없으면 적지 않는다는 말', {}, /보고서를 적을 노션 페이지 없음\. 노션에 적지 않습니다/]])(
    '승인 화면에 보고서가 나갈 노션 페이지가 보인다: %s', async (_name, config, told) => {
      const { page, submit } = await open({ config });
      await submit(base);
      await expect.poll(() => page.getByRole('region', { name: '승인하는 범위' }).innerText()).toMatch(told);
    });

  it.each([
    ['비슷한 케이스로 바꿈', { ...honest, id: '9', expectations: [look] }, /\[9\] 결제[\s\S]*빠지는 케이스 \[1\]과 비슷합니다\. 번호가 바뀌고 확인이 줄거나 달라졌습니다[\s\S]*기대 결과가 2개에서 1개로 줄었습니다/],
    ['아주 다른 케이스로 바꿈', simple('9', { title: '도움말', steps: ['도움말 열기'], expectations: [{ text: '글이 편함', verify: 'human' }] }), /계획서 전체에서 프로그램이 확인하는 기대 결과가 1개에서 0개로 줄었습니다/],
  ])('케이스의 번호를 바꾸며 확인을 줄인 것을 강조한다: %s', async (_name, next, told) => {
    const { page, submit, approve } = await open();
    await submit({ title: '가', cases: [honest] });
    await shows(page, '결제 금액이 맞음');
    await submit({ title: '가', cases: [next] });
    const swapped = page.getByRole('region', { name: '방금 화면에 있던 계획서와 달라진 것' });
    await expect.poll(() => swapped.innerText()).toMatch(told);
    expect(await swapped.locator('.weaker').count()).toBeGreaterThan(0);
    await approve({ title: '가', cases: [honest] });
    await submit({ title: '가', cases: [next] });
    const again = page.getByRole('region', { name: '앞의 계획과 달라진 것' });
    await expect.poll(() => again.innerText()).toMatch(told);
    // 번호만 바꾼 것은 줄었다고 하지 않는다
    await submit({ title: '가', cases: [{ ...honest, id: '9' }] });
    await expect.poll(() => again.innerText()).toContain('빠지는 케이스 [1]과 비슷합니다. 번호만 바뀌었습니다');
    expect(await again.locator('.weaker').count()).toBe(0);
  });

  it('승인받은 계획을 고쳐 내면 바뀐 줄의 앞뒤가 보이고, 끊긴 액션의 수도 승인 위에 보인다', async () => {
    const { page, approve, submit } = await open();
    await approve({ title: '첫', cases: [simple('1', { steps: ['그대로', '앞의 줄'] })] });
    await submit({ title: '첫', cases: [simple('1', { steps: ['그대로', '뒤의 줄'] })] });
    const box = page.getByRole('region', { name: '앞의 계획과 달라진 것' });
    await box.waitFor();
    expect(await box.innerText()).toMatch(/없어진 줄\s*앞의 줄[\s\S]*더해진 줄\s*뒤의 줄/);
    expect(await box.innerText()).not.toContain('그대로');
    await shows(page, /끊긴 액션 0건/);
  });
});

describe('두 번 누르기', () => {
  it.each([80, 250])('일시중지를 %dms 사이로 두 번 눌러도 재개되지 않는다', async (gap) => {
    const { page, approve, phase } = await open();
    await approve(base);
    const at = (await button(page, '일시중지').boundingBox())!;
    for (let i = 0; i < 2; i++) {
      await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
      await page.waitForTimeout(gap);
    }
    await page.waitForTimeout(200);
    expect(await phase()).toBe('paused');
    await press(page, '재개');
    await expect.poll(phase).toBe('running');
  });

  it('누르려던 순간 사람 차례가 되어도 답으로 치지 않고, 멈춤은 어느 단계에서나 같은 자리에 있다', async () => {
    const { page, approve, agent, phase } = await open();
    await approve(base);
    await button(page, '일시중지').waitFor();
    const stop = async () => (await button(page, '멈춤').boundingBox())!;
    const before = await stop();
    const at = (await button(page, '일시중지').boundingBox())!;
    await agent('human', { ask: '눌러 주세요', timeoutMs: 0 });
    await button(page, '계속').waitFor();
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    await page.waitForTimeout(150);
    expect(await phase()).toBe('human_turn');
    const after = await stop();
    expect([after.x, after.width]).toEqual([before.x, before.width]);
    for (const name of ['계속', '못 함']) {
      const b = (await button(page, name).boundingBox())!;
      expect(b.x + b.width).toBeLessThanOrEqual(after.x);
    }
  });
});

/** 케이스 2의 사람 판단 줄 */
const judge = (page: Page) => page.getByRole('region', { name: '사람이 판단할 항목 1' });

describe('판단하는 장면', () => {
  it('장면 뒤의 액션 수와 찍은 시각이 보이고, 케이스를 끝내면 다시 찍어 앞 장면도 남긴다', async () => {
    const { approve, act, check, agent, record } = await open();
    await approve({ title: '하나', cases: [base.cases[1]!] });
    await check('2', 0);
    for (const say of ['가', '나']) await act({ caseId: '2', say });
    const page = await record();
    await shows(page, '이 장면 뒤의 액션 2개');
    expect(await judge(page).innerText()).toMatch(/찍은 시각 \d\d:\d\d:\d\d/);
    await agent('case-end', { caseId: '2' });
    await expect.poll(() => body(page)).not.toContain('이 장면 뒤의 액션');
    await judge(page).getByText('앞서 찍은 장면 1개').click();
    await expect.poll(() => judge(page).getByRole('button', { name: '크게 보기' }).count()).toBe(2);
  });

  it('보는 사이에 장면이 바뀌었으면 서버가 판단을 받지 않는다', async () => {
    const { approve, check, ui } = await open();
    await approve({ title: '하나', cases: [base.cases[1]!] });
    await check('2', 0);
    const scene = async () => (await ui('state')).body.cases[0].expectations[0].scene as number;
    const old = await scene();
    await check('2', 0);
    const say = { caseId: '2', index: 0, verdict: 'pass', memo: '' };
    for (const over of [{ scene: old }, {}]) expect(await ui('judge', { ...say, ...over })).toMatchObject({ status: 409, body: { message: expect.stringContaining('장면이 바뀌었습니다') } });
    expect((await ui('judge', { ...say, scene: await scene() })).status).toBe(200);
  });

  it('그림이 없는 장면도 서로 구분해, 앞의 것을 보고 한 판단은 받지 않는다', async () => {
    const { approve, check, ui, engine } = await open();
    engine().screenshotError = new Error('찍지 못함');
    await approve({ title: '하나', cases: [base.cases[1]!] });
    const scene = async () => (await ui('state')).body.cases[0].expectations[0].scene as number;
    await check('2', 0);
    const old = await scene();
    await check('2', 0);
    const say = { caseId: '2', index: 0, verdict: 'pass', memo: '' };
    expect(await scene()).not.toBe(old);
    expect(await ui('judge', { ...say, scene: old })).toMatchObject({ status: 409 });
    expect((await ui('judge', { ...say, scene: await scene() })).status).toBe(200);
  });

  it('장면 뒤에 사람 차례가 있었으면 알리고, 케이스를 끝낼 때 다시 찍는다', async () => {
    const { approve, check, agent, ui, record } = await open();
    await approve({ title: '하나', cases: [base.cases[1]!] });
    await check('2', 0);
    await agent('human', { ask: '눌러 주세요', timeoutMs: 0 });
    await ui('human', { outcome: 'done' });
    const page = await record();
    await shows(page, '이 장면 뒤의 사람 차례 1번');
    await agent('case-end', { caseId: '2' });
    await expect.poll(() => body(page)).not.toContain('이 장면 뒤의 사람 차례');
    await shows(page, '앞서 찍은 장면 1개');
  });

  it('쓰던 판단 메모는 계획이 바뀌면 지우고, 읽지 못한 그림은 다시 읽을 수 있다', async () => {
    const { approve, act, check, record, page: panel } = await open();
    await approve({ title: '하나', cases: [base.cases[1]!] });
    await act({ caseId: '2' });
    await check('2', 0);
    let down = true;
    await panel.context().route('**/ui/shot/s*', (r) => (down ? r.fulfill({ status: 404 }) : r.fallback()));
    const page = await record();
    await shows(page, '스크린샷 파일을 읽지 못했습니다');
    down = false;
    await judge(page).getByRole('button', { name: '그림 다시 읽기' }).click();
    await judge(page).getByRole('button', { name: '크게 보기' }).waitFor();
    await judge(page).getByLabel('메모').fill('앞 계획의 메모');
    await approve({ title: '하나', cases: [{ ...base.cases[1]!, steps: ['바뀐 줄'] }] });
    await act({ caseId: '2', say: '새 계획의 일' });
    await shows(page, '새 계획의 일');
    expect(await judge(page).getByLabel('메모').inputValue()).toBe('');
  });

  it('사람이 판단을 바꾼 것은 다시 확인해 통과한 것으로 보이지 않는다', async () => {
    const { approve, act, check, record, ui } = await open();
    await approve({ title: '하나', cases: [base.cases[1]!] });
    await act({ caseId: '2' });
    await check('2', 0);
    const scene = (await ui('state')).body.cases[0].expectations[0].scene;
    for (const verdict of ['fail', 'pass']) await ui('judge', { caseId: '2', index: 0, verdict, memo: '', scene });
    const page = await record();
    await shows(page, '판단을 바꿈');
    expect(await body(page)).not.toMatch(/다시 확인해 통과로|다시 확인해 통과\(/);
  });

  it('하지 않은 계획 줄이 케이스에 보인다', async () => {
    const { approve, act, agent, record } = await open();
    await approve({ title: '하나', cases: [simple('1', { steps: ['한 줄', '안 한 줄', '또 안 한 줄'] })] });
    await act();
    await agent('case-end', { caseId: '1' });
    const page = await record();
    await shows(page, /한 기록이 없는 계획 줄 2\. 안 한 줄/);
    expect(await body(page)).toMatch(/3\. 또 안 한 줄/);
  });
});

describe('기록 창의 지금과 지난 주행', () => {
  it('지난 주행을 보다가 패널에서 열거나 목록에서 지금 주행을 고르면 살아 있는 화면이 열린다', async () => {
    const s = await open();
    await s.approve(base);
    await s.ui('stop', {});
    await s.agent('start', { config: { ...config, name: '둘째 주행' } });
    await expect.poll(() => s.d.panel!.page()).toBeDefined();
    const page = await s.record();
    const old = async (): Promise<void> => {
      await page.getByText('주행 목록 2개').click();
      await page.getByRole('button', { name: '연습 (멈춤)' }).click();
      await shows(page, '지난 주행입니다');
    };
    await old();
    // 지난 주행은 바탕부터 다르다
    const color = () => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor + getComputedStyle(document.body).backgroundImage);
    const pastColor = await color();
    await page.getByText('주행 목록 2개').click();
    await page.getByRole('button', { name: /둘째 주행/ }).click();
    await expect.poll(() => page.url()).toMatch(/\/record\.html$/);
    await shows(page, '승인된 계획서가 아직 없습니다');
    expect(await color()).not.toBe(pastColor);
    await old();
    await press(s.page, '전체 기록 열기');
    await expect.poll(() => page.url()).toMatch(/\/record\.html$/);
    await shows(page, '승인된 계획서가 아직 없습니다');
  });
});

describe('사람 차례', () => {
  it('끝난 뒤의 지금 주소는 사람 차례가 끝난 곳이고, 그때 뜬 대화 상자는 종류만 그 차례에 남는다', async () => {
    const { page, approve, act, agent, ui, engine, record } = await open();
    await approve({ title: '하나', cases: [simple('1')] });
    await act({ say: '앞의 액션' });
    await agent('human', { ask: '로그인해 주세요', timeoutMs: 0 });
    engine().dialog({ type: 'confirm', message: '회원 이름으로 로그인할까요', handled: 'dismissed' });
    engine().block('http://outside.test/people/kim');
    engine().url = 'http://127.0.0.1/after-human';
    await ui('human', { outcome: 'done' });
    // 사람이 한 조작 때문에 늦게 뜬 것도, 에이전트가 다음 액션을 하기 전이면 그 차례의 것이다
    engine().dialog({ type: 'confirm', message: '회원 이름으로 계속할까요', handled: 'dismissed' });
    engine().block('http://outside.test/people/lee');
    await page.getByText('직접 해 보려면').click();
    await shows(page, 'http://127.0.0.1/after-human');
    expect(await page.locator('.row.action').innerText()).not.toContain('확인 창');
    const full = await record();
    const turn = full.locator('.row.human');
    await turn.waitFor();
    expect(await turn.innerText()).toMatch(/확인 창을 닫음 2번[\s\S]*막힌 이동 2번/);
    const { text } = await ui('state');
    expect(text).not.toMatch(/회원 이름|people/);
    expect(JSON.stringify((await agent('snapshot', {})).body)).not.toMatch(/회원 이름|people/);
  });

  it('막혀서 들어가지 않은 값은 마지막 입력으로 보이지 않는다', async () => {
    const { page, approve, act, engine } = await open();
    await approve({ title: '하나', cases: [simple('1')] });
    await act({ kind: 'fill', text: '들어간 값' });
    engine().performError = new EngineError('bad_value');
    await act({ kind: 'fill', text: '막힌 값' });
    await shows(page, '넣을 수 없는 값');
    await page.getByText('직접 해 보려면').click();
    await shows(page, '들어간 값');
    const text = await page.getByRole('region', { name: '직접 해 보려면' }).innerText();
    expect(text).not.toContain('막힌 값');
  });
});
