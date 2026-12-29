import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { expect, it } from 'vitest';
import { runDir } from '../../src/core/paths.js';
import type { SnapElement } from '../../src/engine/engine.js';
import { PlaywrightEngine } from '../../src/engine/playwright.js';
import { isolateHome, sleep } from '../daemon/helpers.js';
import { daemon } from '../daemon/server-helpers.js';
import { press, shows } from '../ui/helpers.js';
import { AUTO, CALL, CHECK, firstScreen, FOLD } from './holdem.js';
import { shell } from './shell.js';

isolateHome();
const PLAN = 'examples/holdem/plan.json';
/** 떠 있는 게임의 첫 화면 주소. 없으면 건너뛴다(examples/holdem/README.md) */
const url = process.env.QAV_HOLDEM_URL;
/** 내 차례를 기다리며 화면을 다시 읽는 간격과, 기다리는 끝 */
const READ_MS = 2_000;
const TURN_MS = 150_000;

/** 진짜 게임에 새 판을 하나 열어 예시 계획서를 끝까지 돈다. 에이전트가 할 일은 qav 명령으로, 사람이 할 일은 화면의 버튼으로 한다 */
it.runIf(url)('떠 있는 게임에서 예시 계획서로 한 바퀴 돌고, 자리의 열쇠는 어디에도 남지 않는다', { timeout: 300_000 }, async ({ signal }) => {
  const { href, hostname } = firstScreen(url!);
  const engine = new PlaywrightEngine();
  const s = await daemon({ engineFor: () => engine, panel: true, holdMs: 1000 });
  const { ok: run, outputs } = shell();
  /** 시간이 다 돼 끊긴 뒤에는 데이터 폴더가 되돌아가 있어, 명령을 더 보내면 사람이 쓰는 데몬에 닿을 수 있다 */
  const ok: typeof run = (...args) => (signal.throwIfAborted(), run(...args));
  await ok('start', '--name', '홀덤 시연', '--hosts', hostname, '--profile', 'holdem', '--account', '없음');
  const page = s.d.panel!.page()!;
  page.context().setDefaultTimeout(15_000);
  await ok('plan', 'submit', PLAN);
  await press(page, '승인');
  expect(await ok('plan', 'wait', '--timeout', '30')).toEqual({ status: 'approved' });

  const read = async (): Promise<SnapElement[]> => (await ok('snapshot')).elements;
  const act = (kind: string, id: string, step: number, say: string, ...rest: string[]) => ok('act', kind, '--case', id, '--step', String(step), '--say', say, ...rest);
  const find = (all: SnapElement[], role: string, name: RegExp): SnapElement => {
    const found = all.find((e) => e.role === role && name.test(e.name));
    expect(found, `${role} ${name}: ${JSON.stringify(all)}`).toBeDefined();
    return found!;
  };
  const check = async (id: string, index: number, ...rest: string[]): Promise<void> =>
    void expect(await ok('check', '--case', id, '--expect', String(index), ...rest), `${id}-${index}`).toMatchObject({ verdict: 'pass' });
  /** 이름이 want인 버튼이 있는 내 차례까지 기다린다. 체크만 되는 차례는 체크로 넘긴다 */
  const myTurn = async (id: string, want: RegExp): Promise<{ all: SnapElement[]; button: SnapElement }> => {
    for (const from = Date.now(); Date.now() - from < TURN_MS; await sleep(READ_MS)) {
      const all = await read();
      const ready = all.filter((e) => e.role === 'button' && !e.states.includes('disabled'));
      const button = ready.find((e) => want.test(e.name));
      if (button) return { all, button };
      const pass = ready.find((e) => CHECK.test(e.name));
      if (pass) await act('click', id, 1, '이번 차례는 체크로 넘깁니다', '--ref', pass.ref);
    }
    throw new Error('차례가 오지 않음');
  };
  const chips = (s: string): number => Number(/[\d,]+$/.exec(s)![0].replaceAll(',', ''));
  /** 내 이름 바로 뒤의 글이 내 칩이다 */
  const stack = (all: SnapElement[]): number => chips(all[all.findIndex((e) => e.name === '시연 (나)') + 1]!.name);

  await act('goto', '1', 1, '첫 화면을 엽니다', '--url', href);
  await act('click', '1', 2, '바로 시작 탭을 누릅니다', '--ref', find(await read(), 'tab', /^바로 시작$/).ref);
  await act('fill', '1', 3, '닉네임에 시연을 넣습니다', '--ref', find(await read(), 'textbox', /닉네임/).ref, '--text', '시연');
  await act('click', '1', 4, '혼자 바로 시작을 누릅니다', '--ref', find(await read(), 'button', /^혼자 바로 시작$/).ref);
  for (const index of [1, 2, 3]) await check('1', index);
  const bots = (await read()).filter((e) => /^봇\d+$/.test(e.name)).map((e) => e.name);
  expect(bots).toHaveLength(3);
  await check('1', 4, '--verdict', 'pass', '--reason', `화면에서 ${bots.join(', ')}를 읽음`);
  await ok('case', 'end', '1');

  const hand = (all: SnapElement[]): string => find(all, 'text', /^현재 핸드 #\d+$/).name;
  for (;;) {
    const call = await myTurn('2', CALL);
    await act('click', '2', 1, '콜을 누릅니다', '--ref', call.button.ref);
    await check('2', 1);
    const all = await read();
    // 콜로 핸드가 끝나면 딴 칩이 더해져 셈이 맞지 않는다. 다음 콜에서 본다
    if (hand(all) !== hand(call.all) || all.some((e) => / 획득$/.test(e.name))) continue;
    const [before, paid, after] = [stack(call.all), chips(call.button.name), stack(all)];
    expect(before - after).toBe(paid);
    await check('2', 2, '--verdict', 'pass', '--reason', `${before}에서 ${paid}을 내고 ${after}이 됨`);
    break;
  }
  await ok('case', 'end', '2');

  const fold = await myTurn('3', FOLD);
  await check('3', 1);
  await act('click', '3', 1, '폴드를 누릅니다', '--ref', fold.button.ref);
  await check('3', 2);
  const mine = find(await read(), 'text', /^시연: 폴드/).name;
  await check('3', 3);
  expect(mine).not.toMatch(AUTO);
  await check('3', 4, '--verdict', 'pass', '--reason', `행동 기록에 "${mine}"만 있음`);
  await ok('case', 'end', '3');

  await read();
  await ok('check', '--case', '4', '--expect', '1');
  await ok('case', 'end', '4');

  const token = new URL((engine as unknown as { active(): Page }).active().url()).hash.slice(1);
  expect(token.length).toBeGreaterThan(8);
  const done = ok('done', '--timeout', '60');
  await shows(page, '에이전트가 다 돌았습니다');
  await press(page, '전체 기록 열기');
  await expect.poll(() => s.d.panel!.recordPage()?.url()).toContain('/record.html');
  const record = s.d.panel!.recordPage()!;
  await record.getByRole('button', { name: /\[4\]/ }).click();
  await record.locator('.judge').getByRole('button', { name: '크게 보기' }).click();
  await expect.poll(() => record.locator('#viewer img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(300);
  await press(record, '닫기');
  // 끝까지 도는지 보려고 누른다. 배치를 확인한 것이 아니다
  await record.locator('.judge').getByRole('button', { name: '통과' }).click();
  await expect.poll(async () => (await s.ui('state')).body.cases[3].result).toBe('pass');
  await press(record, '마무리');
  expect(await done).toMatchObject({ status: 'finalized' });

  // 주소의 # 뒤는 자리의 열쇠다. 주행 폴더의 파일, 명령의 출력, 패널과 기록 화면의 HTML에서 찾는다. 그림에 보이는 글자는 찾지 못한다
  const { runId } = await ok('report');
  const files = readdirSync(runDir(runId));
  expect(files.filter((f) => f.endsWith('.png')).length).toBeGreaterThan(3);
  const seen = [...files, ...files.map((f) => readFileSync(join(runDir(runId), f), 'latin1')), outputs.join(''), await page.content(), await record.content()];
  for (const text of seen) expect(text.includes(token)).toBe(false);
  expect(seen.join('')).toContain('/t/');
});
