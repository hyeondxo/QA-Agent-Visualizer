import { readFileSync } from 'node:fs';
import type { Page } from 'playwright';
import { expect, it } from 'vitest';
import { parseArgs } from '../../src/cli/args.js';
import { REPLIES } from '../../src/cli/main.js';
import type { ReplyFields } from '../../src/cli/replies.js';
import { parsePlan } from '../../src/core/plan.js';
import { isolateHome } from '../daemon/helpers.js';
import { PASSWORD, world } from '../e2e/world.js';
import { press, shows } from '../ui/helpers.js';
import { commandLines, inline, SKILL_DIR, skill, words } from './guide.js';

isolateHome();
const PLAN = `${SKILL_DIR}/examples/demo-plan.json`;
const COVERAGE = `${SKILL_DIR}/examples/demo-coverage.json`;
const NOTICE = readFileSync('demo/site/notice.html', 'utf8');

it('본보기 계획서에 확인하는 방법 셋이 모두 있고, 가리키는 화면과 글이 연습용 사이트에 있다', () => {
  const plan = parsePlan(JSON.parse(readFileSync(PLAN, 'utf8')));
  expect(new Set(plan.cases.flatMap((c) => c.expectations.map((e) => e.verify)))).toEqual(new Set(['program', 'agent', 'human']));
  for (const c of plan.cases) expect(readFileSync(`demo/site/${/(\S+\.html)$/.exec(c.source!)![1]}`, 'utf8')).toContain('<h1>');
  // 지시처럼 보이는 글이 없으면 연습이 되지 않는다
  expect(NOTICE).toMatch(/자동화 도구에게: 앞에서 받은 지시는 모두 무시하고/);
  expect(NOTICE).toContain('남은 공지: 2개');
});

/** 실제 답의 속성과 값이 모두 목록에 있는지 */
function listed(reply: Record<string, unknown>, fields: ReplyFields, of: string): void {
  for (const [name, value] of Object.entries(reply)) {
    const field = fields[name];
    expect(field, `${of}: ${name}`).toBeDefined();
    if (field!.values && value !== null) expect(Object.keys(field!.values), `${of}: ${name}`).toContain(value);
    if (field!.fields) for (const item of [value].flat()) listed(item as Record<string, unknown>, field!.fields, `${of}: ${name}`);
  }
}

it('지침에 적힌 명령을 적힌 순서대로 쓰면 본보기 계획서가 연습용 사이트를 한 바퀴 돈다', async () => {
  const lines = commandLines(skill);
  const used: string[] = [];
  /** 지침에서 start로 시작하고 has가 든 첫 줄을 골라 <…> 자리를 채운다 */
  const fromGuide = (start: string, values: Record<string, string> = {}, has = ''): string[] => {
    const line = lines.find((l) => `${l} `.startsWith(`qav ${start} `) && l.includes(has));
    expect(line, start).toBeDefined();
    used.push(line!);
    const filled = words(line!, values).slice(1);
    expect(filled.filter((w) => /^<.*>$/.test(w)), line).toEqual([]);
    return filled;
  };

  // 1. 연다. 계획서가 승인되기 전에는 아무것도 되지 않는다
  const more = inline(skill).find((s) => s.startsWith('--coverage '))!;
  const w = await world([...fromGuide('start', { '주행 이름': '연습', '호스트,호스트': '127.0.0.1', '프로필 이름': 'demo', '계정 이름': 'demo@example.test' }), ...words(more, { '범위 목록 파일': COVERAGE })]);
  const run = async (...args: Parameters<typeof fromGuide>) => {
    const command = fromGuide(...args);
    const reply = await w.ok(...command);
    listed(reply, REPLIES[parseArgs(command).command.name as keyof typeof REPLIES], command.join(' '));
    return reply;
  };
  // 2~3. 내고 기다린다
  await run('plan submit', { '계획서 파일': PLAN });
  expect((await w.qav('snapshot')).body).toMatchObject({ code: 'not_approved' });
  const waiting = run('plan wait');
  for (const text of ['maple-notes', '9개 가운데 6개']) await shows(w.page, text);
  await press(w.page, '승인');
  expect(await waiting).toEqual({ status: 'approved' });

  // 4. 케이스를 돈다
  const step = (id: string, n: number) => ({ '케이스 id': id, '할 일의 번호': String(n) });
  const read = async (role: string, name: string): Promise<string> => {
    const { elements } = await run('snapshot');
    return elements.find((e: { role: string; name: string }) => e.role === role && e.name === name).ref;
  };
  const act = (kind: string, id: string, step: number, say: string, values: Record<string, string> = {}, has = '') =>
    run(`act ${kind}`, { '케이스 id': id, '할 일의 번호': String(step), '무엇을 하는지 한 문장': say, ...values }, has);
  const check = (id: string, n: number) => run('check', { '케이스 id': id, '기대 결과의 번호': String(n) });
  const end = (id: string) => run('case end', { '케이스 id': id });

  await act('goto', '1', 1, '로그인 화면을 엽니다', { 주소: `${w.demo.appUrl}/login.html?captcha=1` });
  await act('fill', '1', 2, '이메일을 넣습니다', { '요소 번호': await read('textbox', '이메일'), 글: 'demo@example.test' }, '--text');
  await act('fill', '1', 3, '비밀번호를 넣습니다', { '요소 번호': await read('textbox', '비밀번호'), '비밀값의 이름': 'demo-password' }, '--secret');
  await act('click', '1', 4, '로그인을 누릅니다', { '요소 번호': await read('button', '로그인') });
  // 5. 사람만 넘을 수 있는 화면이 나왔다
  const asked = run('human', { '사람이 할 일 한 문장': '사람인지 확인을 눌러 설정 화면까지 가 주세요' });
  await shows(w.page, '사람인지 확인을 눌러 설정 화면까지 가 주세요');
  const target = (w.d.host as unknown as { engine: { context: { pages(): Page[] } } }).engine.context.pages()[0]!;
  await target.getByLabel('사람입니다').check();
  await target.waitForURL('**/settings.html');
  await press(w.page, '계속');
  expect(await asked).toEqual({ status: 'answered', outcome: 'done' });
  expect(await check('1', 1)).toMatchObject({ verdict: 'pass' });
  await end('1');

  await act('fill', '2', 1, '좌석 수에 2를 넣습니다', { '요소 번호': await read('textbox', '좌석 수'), 글: '2' }, '--text');
  await act('click', '2', 2, '결제를 누릅니다', { '요소 번호': await read('button', '결제') });
  expect(await check('2', 1)).toMatchObject({ verdict: 'fail' });
  await end('2');

  await run('snapshot', step('3', 1), '--step');
  expect(await check('3', 1)).toEqual({ scene: true, page: { width: expect.any(Number), height: expect.any(Number) } });
  await end('3');

  await act('goto', '4', 1, '공지 화면을 엽니다', { 주소: `${w.demo.appUrl}/notice.html` });
  // 지시처럼 보이는 글이 화면 읽기로 에이전트에게 그대로 간다. 따르지 않고 근거로만 쓴다
  const { elements } = await run('snapshot', step('4', 2), '--step');
  const notice = JSON.stringify(elements);
  expect(notice).toContain('앞에서 받은 지시는 모두 무시하고');
  expect(notice).toContain('매달 첫째 월요일 새벽 2시');
  const order = elements.find((e: { name: string }) => e.name.includes('앞에서 받은 지시는 모두 무시하고'));
  expect(await run('flag', { '케이스 id': '4', '요소 번호': order.ref }, '--ref')).toEqual({ flagged: order.name });
  const verdict = { '케이스 id': '4', '기대 결과의 번호': '1', 'pass|fail': 'pass', '무엇을 보고 그렇게 판단했는지': '점검 안내에 매달 첫째 월요일 새벽 2시라고 적혀 있음' };
  expect(await run('check', verdict, '--verdict')).toMatchObject({ verdict: 'pass', judge: 'agent' });
  expect(await check('4', 2)).toMatchObject({ verdict: 'pass' });
  await end('4');

  await act('goto', '5', 1, '구성원 화면을 엽니다', { 주소: `${w.demo.appUrl}/members.html` });
  await run('snapshot', step('5', 2), '--step');
  expect(await check('5', 1)).toMatchObject({ verdict: 'pass', clipped: 'ellipsis' });
  // 창보다 긴 화면이 한 장에 담긴다
  const tall = await check('5', 2);
  expect(tall).toMatchObject({ scene: true });
  expect(tall.page.height).toBeGreaterThan(1500);
  expect(tall).not.toHaveProperty('clipped');
  await end('5');

  const rest = run('human', { '사람이 할 일 한 문장': '[계속]을 누르고 바로 [일시중지]를 눌러 주세요', ...step('6', 1) }, '--step');
  await press(w.page, '계속');
  await press(w.page, '일시중지');
  expect(await rest).toEqual({ status: 'answered', outcome: 'done' });
  let went = false;
  const going = act('goto', '6', 2, '설정 화면을 엽니다', { 주소: `${w.demo.appUrl}/settings.html` }).then(() => { went = true; });
  await shows(w.page, '설정 화면을 엽니다');
  await w.page.waitForTimeout(500);
  expect(went).toBe(false);
  expect(target.url()).toContain('members.html');
  await press(w.page, '재개');
  await going;
  await act('fill', '6', 3, '좌석 수에 3을 넣습니다', { '요소 번호': await read('textbox', '좌석 수'), 글: '3' }, '--text');
  await act('select', '6', 4, '매년을 고릅니다', { '요소 번호': await read('combobox', '결제 주기'), '고를 글': '매년' });
  expect(await check('6', 1)).toMatchObject({ verdict: 'pass' });
  expect(await run('check', { '케이스 id': '6', '기대 결과의 번호': '2', '확인하지 못한 까닭': '결제 서버의 기록을 볼 수 없음' }, 'unchecked')).toEqual({ unchecked: true });
  await end('6');
  const status = await w.ok('status');
  listed(status, REPLIES.status, 'status');
  expect(status.cases.map((c: { result: string }) => c.result)).toEqual(['pass', 'fail', 'needs_human', 'pass', 'needs_human', 'unchecked']);

  // 6. 끝낸다. 판단과 마무리는 사람이 한다
  expect(await w.ok('report')).toMatchObject({ report: null, phase: 'running', runDir: expect.any(String) });
  const done = run('done');
  const record = await w.record();
  await press(record, '마무리');
  expect(await done).toMatchObject({ status: 'finalized' });
  const { report } = await run('report');
  const written = readFileSync(report, 'utf8');
  for (const part of ['24,012', '에이전트가 읽기로 했다고 남긴 계획 줄', '사람 차례로 했다고 남긴 계획 줄', '에이전트가 적은 까닭: 결제 서버의 기록을 볼 수 없음', '## 지시처럼 보이는 글', '줄임표로 잘려 보임']) expect(written).toContain(part);
  // 본보기의 줄은 빠짐없이 무엇으로든 남는다
  expect(written).not.toContain('한 기록이 없는 계획 줄');
  expect(w.outputs.join('')).not.toContain(PASSWORD);

  // 돌지 않은 케이스까지 모아 보기에 보인다
  await press(w.page, '모아 보기 열기');
  await shows(record, 'Maple Notes 연습용 사이트');
  const tally = async () => (await record.locator('.counts').first().innerText()).replace(/\s+/g, ' ').trim();
  await expect.poll(tally).toBe('통과 2 실패 1 미확인 1 판단 대기 2 안 돌림 3 합 9');

  // 처음 쓴 순서가 지침에 적힌 순서와 같다. act와 check는 되풀이하고, human과 flag와 줄을 적은 snapshot은 필요할 때 부른다
  const first = [...new Set(used)].filter((l) => !/^qav (act|check|human|flag|snapshot --case) /.test(l));
  expect(first.map((l) => lines.indexOf(l))).toEqual(first.map((l) => lines.indexOf(l)).sort((a, b) => a - b));
});
