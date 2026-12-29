import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { useEngine } from './helpers.js';

const { s, perform, open, find } = useEngine();
/** 화면을 시험에 맞게 바꾼다 */
const edit = (html: string): Promise<void> => {
  const page = (s.engine as unknown as { active(): import('playwright').Page }).active();
  return page.evaluate((h) => void (document.body.innerHTML = h), html);
};

it('설정 화면에서 좌석 수 칸, 결제 버튼, 예상 결제 글자를 읽는다', async () => {
  await open('settings.html');
  const seen = await s.engine.snapshot();
  expect(seen).toMatchObject({ url: `${s.demo.appUrl}/settings.html`, title: '설정 - Maple Notes', tabs: [{ index: 0, active: true }] });
  expect(seen.elements).toContainEqual(expect.objectContaining({ role: 'textbox', name: '좌석 수', value: '1' }));
  expect(seen.elements).toContainEqual(expect.objectContaining({ role: 'button', name: '결제' }));
  expect(seen.elements).toContainEqual(expect.objectContaining({ role: 'combobox', name: '결제 주기', value: '매달', options: ['매달', '매년'] }));
  expect(seen.elements).toContainEqual(expect.objectContaining({ role: 'text', name: '예상 결제: 12,000원' }));
});

it('이름 없는 버튼도 빠뜨리지 않고 name이 빈 글로 나온다', async () => {
  await open('settings.html');
  expect((await s.engine.snapshot()).elements).toContainEqual(expect.objectContaining({ role: 'button', name: '' }));
});

it('끼워진 결제 틀 안의 칸이 f로 시작하는 번호로 나온다', async () => {
  await open('settings.html');
  const field = await find('textbox', '카드 이름');
  expect(field.ref).toMatch(/^f1e\d+$/);
  expect(field.frame).toBe(`${s.demo.payUrl}/pay-frame.html`);
});

it('비밀번호 칸과 카드 칸의 value는 나오지 않고, 채워졌다는 것만 나온다', async () => {
  await open('login.html');
  await perform({ kind: 'fill', ref: (await find('textbox', '비밀번호')).ref, text: 'made-up-value' });
  const field = await find('textbox', '비밀번호');
  expect(field.value).toBeUndefined();
  expect(field.states).toContain('filled');
  // "비밀번호 보기"로 글자 칸이 되어도 마찬가지다
  await perform({ kind: 'click', ref: (await find('button', '비밀번호 보기')).ref });
  expect(JSON.stringify(await s.engine.snapshot())).not.toContain('made-up-value');

  await open('settings.html');
  await perform({ kind: 'fill', ref: (await find('textbox', '카드 번호')).ref, text: '1234' });
  expect((await find('textbox', '카드 번호')).value).toBeUndefined();
  await edit('<input aria-label="보안 번호" autocomplete="section-a billing CC-csc" value="987">');
  expect((await find('textbox', '보안 번호')).value).toBeUndefined();
});

it('숨겨진 요소는 나오지 않는다', async () => {
  await open('settings.html');
  await edit('<p hidden>숨김1</p><button style="display:none">숨김2</button><div style="visibility:hidden">숨김3<b style="visibility:visible">보임</b></div>');
  const text = JSON.stringify((await s.engine.snapshot()).elements);
  expect(text).not.toContain('숨김');
  expect(text).toContain('보임');
});

it('그림자 뿌리(shadow root) 안의 글과 버튼도 읽는다', async () => {
  await open('docs.html');
  const page = (s.engine as unknown as { active(): import('playwright').Page }).active();
  await page.evaluate(() => {
    const host = document.body.appendChild(document.createElement('x-card'));
    host.attachShadow({ mode: 'open' }).innerHTML = '<p>안쪽 글</p><button onclick="this.textContent=\'눌림\'">안쪽 버튼</button>';
  });
  await perform({ kind: 'click', ref: (await find('button', '안쪽 버튼')).ref });
  await find('button', '눌림');
  expect(await s.engine.visibleText()).toMatch(/안쪽 글[\s\S]*눌림/);
});

it('요소가 너무 많으면 요소째 빼고 잘랐다고 알린다', async () => {
  await open('docs.html');
  await edit('<button>버튼</button>'.repeat(4000));
  const seen = await s.engine.snapshot();
  expect(seen.truncated).toBe(true);
  expect(seen.elements).toHaveLength(3000);
});

it('띄운 브라우저의 명령줄에 디버깅 포트가 없다', async () => {
  const lines = execFileSync('ps', ['-axww', '-o', 'pid=,ppid=,command='], { encoding: 'utf8' }).split('\n').map((l) => l.trim());
  const mine = lines.filter((l) => l.split(/\s+/)[1] === String(process.pid) && /user-data-dir/.test(l));
  expect(mine).toHaveLength(1);
  expect(mine[0]).toContain('--remote-debugging-pipe');
  expect(mine[0]).not.toMatch(/remote-debugging-(port|address)|--no-sandbox/);
  // 이 노트북의 다른 브라우저와 섞이지 않도록, 띄운 브라우저가 연 포트를 적는 파일로 본다
  const dir = /--user-data-dir=(\S+)/.exec(mine[0]!)![1]!;
  expect(existsSync(join(dir, 'DevToolsActivePort'))).toBe(false);
});
