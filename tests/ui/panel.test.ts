import { mkdirSync } from 'node:fs';
import { Server } from 'node:http';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { EngineError, StaleRefError } from '../../src/engine/engine.js';
import { isolateHome, tempDir } from '../daemon/helpers.js';
import { daemon, send } from '../daemon/server-helpers.js';
import { base, body, open, overflow, press, shows, simple } from './helpers.js';

isolateHome();

describe('승인 화면', () => {
  it('케이스 제목과 확인 방법이 보이고, 승인을 누르면 주행 화면으로 바뀐다', async () => {
    const { page, submit, phase } = await open();
    await submit(base);
    await shows(page, '연습 계획');
    const text = await body(page);
    for (const s of ['로그인', '연습 문서', '비밀번호 입력', '프로그램이 확인. 화면에 이 글이 보이는지: 환영합니다', '에이전트가 판정. 근거: 안내 문구의 뜻', '사람이 판단']) expect(text).toContain(s);
    await press(page, '승인');
    await page.getByRole('button', { name: '일시중지' }).waitFor();
    expect(await phase()).toBe('running');
  });

  it('갈 수 있는 주소, 올릴 파일의 폴더, 계정, 비밀값의 이름과 넣을 사이트가 보이고 비밀값은 보이지 않는다', async () => {
    const uploads = join(tempDir(), 'files');
    mkdirSync(uploads);
    const { page, submit } = await open({ config: { uploadDir: uploads, hosts: ['127.0.0.1', '*.example.test'] } });
    await submit(base);
    const scope = page.getByRole('region', { name: '승인하는 범위' });
    await scope.waitFor();
    const text = await scope.innerText();
    for (const s of ['127.0.0.1', '*.example.test', '/files', 'demo', '‹qa-password› → 127.0.0.1']) expect(text).toContain(s);
    expect(text).not.toContain('S3cret');
  });

  it('되돌려 보내기를 누르면 메모가 에이전트의 plan wait에 전달되고 화면에도 남는다', async () => {
    const { page, submit, agent } = await open({ holdMs: 3000 });
    await submit(base);
    await page.getByLabel('되돌려 보낼 때의 메모').fill('케이스를 더해 주세요');
    const waiting = agent('plan/wait', {});
    await press(page, '되돌려 보내기');
    expect((await waiting).body).toEqual({ status: 'returned', memo: '케이스를 더해 주세요' });
    await shows(page, '에이전트가 계획서를 쓰는 중입니다');
    await shows(page, '케이스를 더해 주세요');
  });

  it('다시 낸 계획서에는 달라진 케이스, 빠지는 실패, 다시 확인할 실패, 끊긴 액션, 제목만 바뀐 것이 승인 위에 보인다', async () => {
    const { page, approve, submit, failing, act, engine } = await open();
    await approve({ title: '첫', cases: ['1', '2', '3', '4', '5'].map((id) => simple(id)) });
    await failing('첫째 실제', '1');
    await failing('둘째 실제', '2');
    const e = engine();
    e.onInput = () => {
      e.onInput = undefined;
      throw new EngineError('closed', '닫힘');
    };
    await act({ caseId: '4' }); // 실패
    await submit({ title: '둘', cases: [simple('2', { steps: ['바뀐 줄'] }), simple('3', { title: '새 제목' }), simple('4'), simple('5', { source: '새 출처' }), simple('6')] });
    const box = page.getByRole('region', { name: '앞의 계획과 달라진 것' });
    await box.waitFor();
    const text = await box.innerText();
    expect(text).toContain('승인하면 케이스의 결과에서 빠지는 실패 2건');
    expect(text).toMatch(/케이스가 빠져 결과에서 사라짐\s*계획 1의 \[1\]/);
    expect(text).toMatch(/처음부터 다시 확인함\s*계획 1의 \[2\]/);
    expect(text).toMatch(/제목이나 출처만 바뀜. 결과는 이어받음\s*\[3\] 새 제목\s*앞의 제목 케이스 3/);
    expect(text).toMatch(/이어받음\s*\[5\]/);
    expect(text).toMatch(/새 케이스\s*\[6\]/);
    expect(text).toMatch(/빠지는 케이스\s*\[1\]/);
    expect(text).not.toContain('[4]');
    const order = await page.evaluate(() => {
      const top = (s: Element) => s.getBoundingClientRect().top;
      const approve = [...document.querySelectorAll('button')].find((b) => b.textContent === '승인')!;
      return top(document.querySelector('.changes')!) < top(approve);
    });
    expect(order).toBe(true);
    await shows(page, '달라진 케이스 5개, 결과에서 빠지는 실패 2건과 끊긴 액션 0건을 위에서 확인해 주세요');
  });

  it('끊긴 액션이 있던 케이스가 바뀌면 승인 전에 보인다', async () => {
    const { page, approve, submit, engine, d } = await open();
    await approve({ title: '첫', cases: [simple('1')] });
    const caller = new AbortController();
    engine().delayAfterGateMs = 5000;
    const sent = send(d.port, 'POST', '/agent/act', { headers: { 'x-qav-agent': d.agentToken }, body: { request: { caseId: '1', step: 0, say: '저장 누르기', kind: 'click', ref: 'e1' } }, signal: caller.signal }).catch(() => {});
    await shows(page, '저장 누르기');
    await expect.poll(() => engine().calls).toContain('point');
    await new Promise((r) => setTimeout(r, 100));
    caller.abort();
    await sent;
    await shows(page, '끊김');
    await expect.poll(async () => { try { await submit({ title: '둘', cases: [simple('1', { steps: ['다른 줄'] })] }); return true; } catch { return false; } }).toBe(true);
    await shows(page, '결과에서 빠지는 끊긴 액션 1건');
  });

  it('처음 내는 계획서에는 달라진 것이 보이지 않는다', async () => {
    const { page, submit } = await open();
    await submit(base);
    await shows(page, '연습 계획');
    expect(await page.getByRole('region', { name: '앞의 계획과 달라진 것' }).count()).toBe(0);
  });

  it('쓰던 메모와 초점은 상태가 바뀌어 다시 그려도 남는다', async () => {
    const { page, submit, engine } = await open();
    await submit(base);
    const memo = page.getByLabel('되돌려 보낼 때의 메모');
    await memo.pressSequentially('쓰던 ');
    engine().dialog({ type: 'alert', message: '안내', handled: 'dismissed' });
    await page.waitForTimeout(100);
    await page.keyboard.type('메모');
    expect(await memo.inputValue()).toBe('쓰던 메모');
  });
});

describe('주행 화면', () => {
  it('진행률이 케이스 6개 중 3개 끝남일 때 50%로 보인다', async () => {
    const { page, approve, act, check } = await open();
    await approve({ title: '여섯', cases: ['1', '2', '3', '4', '5', '6'].map((id) => simple(id)) });
    for (const id of ['1', '2', '3']) {
      await act({ caseId: id });
      await check(id);
    }
    await shows(page, '케이스 6개 중 3개 끝남');
    expect(await page.locator('.percent').innerText()).toContain('50%');
    expect(await page.getByRole('progressbar').getAttribute('value')).toBe('50');
    expect(await page.getByRole('img', { name: '1번 통과' }).count()).toBe(1);
    expect(await page.getByRole('img', { name: '4번 대기' }).count()).toBe(1);
  });

  it('실패한 확인은 빨간 줄이고 기대와 실제가 함께 보인다', async () => {
    const { page, approve, failing } = await open();
    await approve(base);
    await failing('오류가 났습니다');
    const row = page.locator('.row.fail');
    await row.waitFor();
    expect(await row.innerText()).toMatch(/실패[\s\S]*기대 화면에 이 글이 보이는지: 환영합니다[\s\S]*실제 오류가 났습니다/);
    expect(await row.evaluate((e) => getComputedStyle(e).borderLeftColor)).toBe('rgb(220, 38, 38)');
  });

  it('다음 액션에 케이스, 계획 줄, 할 일, 기대가 보인다', async () => {
    const { page, approve, act, engine } = await open({ dwellMs: 1500 });
    await approve(base);
    const acting = act({ step: 1, say: '로그인을 누릅니다', expect: '설정 화면이 열림' });
    const next = page.getByRole('region', { name: '다음 액션' });
    await shows(page, '로그인을 누릅니다');
    const text = await next.innerText();
    for (const s of ['[1] 로그인', '계획 2 로그인 누르기', '로그인을 누릅니다', '설정 화면이 열림']) expect(text).toContain(s);
    await acting;
    expect(engine().inputs).toHaveLength(1);
  });

  it('일시중지를 누르면 재개로 바뀌고 어디까지 나갔을 수 있는지 안내한다. 재개하면 이어진다', async () => {
    const { page, approve, act, engine } = await open();
    await approve(base);
    await press(page, '일시중지');
    await page.getByRole('button', { name: '재개', exact: true }).waitFor();
    const text = await body(page);
    expect(text).toContain('재개할 때까지 새 입력은 나가지 않습니다');
    expect(text).toContain('이미 브라우저에 보낸 클릭 한 번이나 글자 한 조각은 되돌리지 못합니다');
    const acting = act();
    await page.waitForTimeout(100);
    expect(engine().inputs).toHaveLength(0);
    await press(page, '재개');
    expect((await acting).body).toMatchObject({ ok: true });
  });

  it('멈춤을 누르면 다시 묻지 않고 stopped가 되고, 이어 갈 수 없다는 글이 보이고 조작 버튼이 사라진다', async () => {
    const { page, approve, phase } = await open();
    await approve(base);
    await press(page, '멈춤');
    await shows(page, '멈췄습니다. 이 주행은 다시 이어 갈 수 없습니다');
    expect(await phase()).toBe('stopped');
    for (const name of ['멈춤', '일시중지', '재개']) expect(await page.getByRole('button', { name, exact: true }).count()).toBe(0);
  });

  it('사람 차례에는 해 달라는 일과 계속·못 함이 보이고, 누른 답이 에이전트에게 간다', async () => {
    const { page, approve, agent } = await open({ holdMs: 3000 });
    await approve(base);
    for (const [name, outcome] of [['계속', 'done'], ['못 함', 'cannot']] as const) {
      const asked = agent('human', { ask: `사람 확인을 눌러 주세요 ${outcome}` });
      await shows(page, `사람 확인을 눌러 주세요 ${outcome}`);
      expect(await page.getByRole('button', { name: '일시중지' }).count()).toBe(0);
      await press(page, name);
      expect((await asked).body).toEqual({ status: 'answered', outcome });
    }
  });

  it('직접 해 보려면에 주소, 계정, 마지막 입력이 있고 비밀값은 이름으로만 보인다. 복사 버튼은 보이는 글을 넣는다', async () => {
    const { page, approve, act } = await open();
    await approve(base);
    await act({ kind: 'fill', say: '이름 입력', text: '지어낸 이름' });
    await page.evaluate(() => {
      // 이 컴퓨터의 클립보드를 건드리지 않는다
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (s: string) => void ((window as unknown as { copied: string }).copied = s) } });
    });
    const copied = () => page.evaluate(() => (window as unknown as { copied: string }).copied);
    await page.getByText('직접 해 보려면').click();
    await press(page, '주소 복사');
    await expect.poll(copied).toBe('http://127.0.0.1/');
    await press(page, '입력값 복사');
    await expect.poll(copied).toBe('지어낸 이름');
    await act({ kind: 'fill', say: '비밀번호 입력', secretName: 'qa-password' });
    await shows(page, '비밀값은 이름만 보입니다');
    const text = await page.getByRole('region', { name: '직접 해 보려면' }).innerText();
    expect(text).toContain('‹qa-password›');
    expect(text).toContain('demo');
    expect(await page.getByRole('button', { name: '입력값 복사' }).count()).toBe(0);
  });

  it('앞선 계획의 실패가 주행 화면과 끝난 화면에 남고, 뒤에 통과로 바뀐 것이 구분된다', async () => {
    const { page, approve, failing, check, agent } = await open();
    await approve({ title: '첫', cases: [simple('1'), simple('2')] });
    await failing('가', '1');
    await check('1');
    await failing('나', '2');
    await approve({ title: '둘', cases: [simple('1', { steps: ['바뀜'] })] });
    const summary = page.getByText('앞선 계획에서의 실패 2건 (뒤에 통과로 바뀐 것 1건)');
    await summary.click();
    await shows(page, /계획 1의 \[1\]/);
    const region = page.getByRole('region', { name: '앞선 계획에서의 실패' });
    expect(await region.innerText()).toMatch(/뒤에 통과로 바뀜\s*계획 1의 \[1\][\s\S]*계획 1의 \[2\]/);
    await agent('done', { timeoutMs: 0 });
    await shows(page, '에이전트가 다 돌았습니다. 전체 기록에서 판단을 마치고 마무리해 주세요');
    expect(await region.innerText()).toContain('계획 1의 [2]');
  });
});

describe('딱지', () => {
  it('막힘, 시간 초과, 이동 막힘, 계획 밖, 넣은 값, 대화 상자, 잘린 화면이 글로 구분된다', async () => {
    const { page, approve, act, agent, engine } = await open();
    await approve({ title: '딱지', cases: [simple('1')] });
    const e = engine();
    const tagsOf = async (say: string) => {
      await shows(page, say);
      return page.locator('.row', { hasText: say }).locator('.tags').innerText();
    };
    for (const [kind, text] of [['wrong_element', '그 요소에 할 수 없는 액션'], ['bad_value', '넣을 수 없는 값'], ['no_tab', '없는 탭']] as const) {
      e.performError = new EngineError(kind);
      await act({ say: `실수 ${kind}` });
      expect(await tagsOf(`실수 ${kind}`)).toMatch(new RegExp(`막힘[\\s\\S]*조작 실수[\\s\\S]*${text}`));
    }
    e.performError = new StaleRefError('낡음');
    await act({ say: '낡은 번호로 누르기' });
    expect(await tagsOf('낡은 번호로 누르기')).toMatch(/막힘[\s\S]*요소 번호가 낡음/);

    e.performError = new EngineError('timeout');
    await act({ say: '늦은 화면 누르기' });
    expect(await tagsOf('늦은 화면 누르기')).toMatch(/^[\d:]+\n시간 초과$/);
    e.performError = undefined;

    e.onInput = () => e.block('http://outside.test/a');
    await act({ say: '바깥 링크 누르기' });
    expect(await tagsOf('바깥 링크 누르기')).toMatch(/눌렀지만 이동은 막힘/);
    e.onInput = () => (e.dialog({ type: 'confirm', message: '지울까요', handled: 'dismissed' }), e.dialog({ type: 'alert', message: '지웠음', handled: 'accepted' }));
    await act({ say: '지우기 누르기', step: null, unplannedReason: '먼저 치워야 함' });
    expect(await tagsOf('지우기 누르기')).toMatch(/계획 밖[\s\S]*확인 창을 닫음[\s\S]*알림 창을 수락함/);
    e.onInput = undefined;

    const perform = e.perform.bind(e);
    e.perform = async (r, o) => ({ ...(await perform(r, o)), valueMatched: false as const });
    await act({ say: '전화번호 넣기', kind: 'fill', text: '01000000000' });
    expect(await tagsOf('전화번호 넣기')).toContain('넣은 값과 칸의 값이 다름');
    e.perform = perform;
    const snapshot = e.snapshot.bind(e);
    e.snapshot = async () => ({ ...(await snapshot()), truncated: true as const });
    await agent('snapshot', {});
    await agent('snapshot', {});
    await shows(page, '화면을 다 받지 못함');
    expect(await tagsOf('전화번호 넣기')).toContain('화면을 다 받지 못함');
  });

  it('다시 확인해 통과로 바뀐 것과 액션 없이 통과한 케이스가 전체 기록에 글로 보인다', async () => {
    const { approve, failing, check, record } = await open();
    await approve({ title: '둘', cases: [simple('1')] });
    await failing('없음');
    await check();
    const page = await record();
    await shows(page, '다시 확인해 통과(앞서 실패 1번)');
    const text = await body(page);
    for (const s of ['다시 확인해 통과로 바뀜', '액션 없이 통과', '뒤에 다시 확인함']) expect(text).toContain(s);
  });
});

it('리다이렉트로 막힌 화면 열기는 입력이 아니라 이동이 막힌 것으로 보인다', async () => {
  const { page, approve, act, engine } = await open();
  await approve({ title: '하나', cases: [simple('1')] });
  engine().onInput = () => engine().block('http://outside.test/a');
  await act({ kind: 'goto', ref: undefined, url: 'http://127.0.0.1/a', say: '화면 열기' });
  await shows(page, '열던 화면의 이동이 막힘');
  expect(await body(page)).not.toContain('입력했지만');
});

it('끝난 패널에 보고서의 실제 경로가 보인다', async () => {
  const { page, approve, agent, ui } = await open();
  await approve({ title: '하나', cases: [simple('1')] });
  await agent('done', { timeoutMs: 0 });
  await ui('finalize', {});
  await shows(page, (await agent('report')).body.report);
});

it('적지 않은 대화 상자가 더 있으면 패널과 기록에 보인다', async () => {
  const { page, approve, engine, record } = await open();
  await approve({ title: '하나', cases: [simple('1')] });
  for (let i = 0; i < 201; i++) engine().dialog({ type: 'alert', message: '알림', handled: 'accepted' });
  for (const p of [page, await record()]) await shows(p, '대화 상자가 너무 많아 일부는 적지 않았습니다');
});

describe('견디기', () => {
  const evil = '<img src=x onerror="window.__xss=1"><script>window.__xss=1</script>';

  it('계획서, 에이전트, 페이지, 대화 상자의 글이 요소나 스크립트가 되지 않고 글자로 보인다', async () => {
    const { page, submit, ui, act, check, engine, record, agent } = await open({ config: { name: `주행 ${evil}`, accounts: [evil] } });
    const hostile = {
      title: evil,
      cases: [{ id: '1', title: `제목 ${evil}`, source: evil, steps: [evil], expectations: [
        { text: evil, verify: 'program', how: { kind: 'text', value: evil } }, { text: evil, verify: 'agent', basis: evil }, { text: evil, verify: 'human' },
      ] }],
    };
    await submit(hostile);
    await shows(page, `제목 ${evil}`);
    const clean = async (p: typeof page) => p.evaluate(() => ({
      images: [...document.querySelectorAll('img')].filter((i) => !i.src.startsWith(`${location.origin}/ui/shot/`)).length,
      scripts: document.querySelectorAll('script').length, links: document.querySelectorAll('a').length, xss: '__xss' in window,
    }));
    const safe = { images: 0, scripts: 1, links: 0, xss: false };
    expect(await clean(page)).toEqual(safe);
    await ui('approve', { revision: 1 });
    const e = engine();
    e.url = 'http://127.0.0.1/?q=<img src=x>';
    e.onInput = () => (e.dialog({ type: 'confirm', message: evil, handled: 'dismissed' }), undefined);
    await act({ say: evil, expect: evil, step: null, unplannedReason: evil });
    e.checkResult = { ok: false, actual: evil };
    await check('1', 0);
    await check('1', 1, { verdict: 'fail', reason: evil });
    await check('1', 2);
    await shows(page, '실패');
    expect(await clean(page)).toEqual(safe);
    const full = await record();
    await shows(full, `실제 ${evil}`);
    await ui('judge', { caseId: '1', index: 2, verdict: 'fail', memo: evil });
    await agent('done', { note: evil, timeoutMs: 0 });
    await shows(full, /^마무리$/);
    await expect.poll(() => full.locator('.said', { hasText: evil }).count()).toBeGreaterThan(0);
    expect(await clean(full)).toEqual(safe);
    await submit(hostile).catch(() => {});
    await expect.poll(() => page.locator('.ending .said', { hasText: evil }).count()).toBe(1);
    expect(await clean(page)).toEqual(safe);
  });

  it('4000자짜리 한 줄 글, 긴 주소, 케이스 100개에서도 패널의 너비를 넘기지 않는다', async () => {
    const wide = 'W'.repeat(4000);
    const { page, submit, ui, act, failing, engine } = await open({ config: { name: 'N'.repeat(200) } });
    const cases = Array.from({ length: 100 }, (_, i) => simple(i === 0 ? '1' : `case-with-a-long-name-${i}`, i === 0 ? { title: wide, steps: [wide], source: wide } : { title: 'T'.repeat(250) }));
    await submit({ title: wide, cases });
    await shows(page, '케이스 100개');
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.locator('summary').first().click();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    expect(await page.getByRole('button', { name: '승인', exact: true }).evaluate((b) => b.getBoundingClientRect().bottom <= innerHeight)).toBe(true);
    await ui('approve', { revision: 1 });
    engine().url = `http://127.0.0.1/${'p'.repeat(3000)}`;
    await act({ say: wide, expect: wide });
    await failing(wide);
    await page.getByText('직접 해 보려면').click();
    await shows(page, '주소 복사');
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    // 케이스가 많아도 멈춤에 바로 닿는다
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    expect(await page.getByRole('button', { name: '멈춤', exact: true }).evaluate((b) => { const r = b.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })).toBe(true);
  });

  it('키보드로 모든 버튼에 닿고, 모든 버튼에 글로 된 이름이 있다', async () => {
    const { page, approve, submit } = await open();
    const reach = async (): Promise<void> => {
      const names = await page.locator('button').evaluateAll((all) => all.map((b) => b.textContent!.trim()));
      expect(names.length).toBeGreaterThan(0);
      expect(names).not.toContain('');
      const reached = new Set<string>();
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      for (let i = 0; i < 40; i++) {
        await page.keyboard.press('Tab');
        const at = await page.evaluate(() => (document.activeElement instanceof HTMLButtonElement ? document.activeElement.textContent!.trim() : ''));
        if (at) reached.add(at);
      }
      expect([...reached].sort()).toEqual([...new Set(names)].sort());
    };
    await submit(base);
    await shows(page, '연습 계획');
    await reach();
    await approve(base);
    await page.getByRole('button', { name: '일시중지' }).waitFor();
    await reach();
    // 키보드로 누른 뒤에도 바뀐 버튼에 초점이 남는다
    await page.getByRole('button', { name: '일시중지' }).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: '재개', exact: true }).waitFor();
    await expect.poll(() => page.evaluate(() => document.activeElement?.textContent)).toBe('재개');
  });

  it('연결이 끊기면 알리고 버튼을 끄고, 다시 이어지면 지금 상태로 돌아온다', async () => {
    const { page, approve, ui } = await open();
    await approve(base);
    await page.getByRole('button', { name: '일시중지' }).waitFor();
    // 이미 이어진 흐름은 끊고, 새 요청은 닿지 못하게 한다
    const down = (r: { abort(): Promise<void> }) => r.abort();
    await page.route('**/ui/**', down);
    await page.reload();
    await shows(page, '연결이 끊겼습니다');
    await page.unroute('**/ui/**', down);
    await page.getByRole('button', { name: '일시중지' }).waitFor({ timeout: 5000 });
    expect(await page.locator('#lost').isVisible()).toBe(false);
    await ui('pause', {});
    await page.getByRole('button', { name: '재개', exact: true }).waitFor();
  });

  it('도는 중에 데몬이 답하지 않으면 마지막 화면을 남기고 버튼을 끈다', async () => {
    const listen = vi.spyOn(Server.prototype, 'listen');
    const { page, approve } = await open();
    const server = listen.mock.contexts[0] as Server;
    listen.mockRestore();
    await approve(base);
    const stop = page.getByRole('button', { name: '멈춤', exact: true });
    await stop.waitFor();
    server.close();
    server.closeAllConnections();
    await shows(page, '연결이 끊겼습니다');
    expect(await stop.isEnabled()).toBe(true);
    expect(await page.getByRole('button', { name: '일시중지' }).isDisabled()).toBe(true);
    await stop.click();
    await shows(page, '전용 브라우저의 창을 닫으면');
    expect(await body(page)).toContain('케이스 2개 중 0개 끝남');
  });

  it('데몬이 띄우지 않은 창에서 열면 상태를 읽지 못하고 안내만 보인다. 열쇠값은 화면의 스크립트가 볼 수 없다', async () => {
    const { d } = await daemon();
    const browser = await chromium.launch();
    onTestFinished(() => browser.close());
    const page = await browser.newPage();
    for (const name of ['panel', 'record']) {
      await page.goto(`http://127.0.0.1:${d.port}/${name}.html`);
      await shows(page, '이 창은 qav가 엽니다');
      expect(await page.locator('button:enabled').count()).toBe(0);
    }
    for (const file of ['panel.html', 'panel.js', 'api.js', 'record.html']) {
      expect(await (await fetch(`http://127.0.0.1:${d.port}/${file}`)).text()).not.toMatch(new RegExp(`${d.uiToken}|x-qav-ui|location\\.hash`));
    }
  });
});

it('멈춘 까닭이 사람이 아니면 함께 보인다', async () => {
  const { page, approve, engine } = await open();
  await approve(base);
  engine().closeWindow();
  await shows(page, '전용 브라우저의 창이 닫혔습니다');
});
