import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { startDemo } from '../../demo/server.js';
import { MemorySecretStore } from '../../src/core/secrets.js';
import { setUnattended } from '../../src/core/unattended.js';
import { readBoard } from '../../src/daemon/past.js';
import { PlaywrightEngine } from '../../src/engine/playwright.js';
import { isolateHome } from '../daemon/helpers.js';
import { daemon } from '../daemon/server-helpers.js';
import { shell } from './shell.js';
import { PASSWORD } from './world.js';

/** 진짜 데몬, 보이지 않는 진짜 Chromium, 연습용 사이트. 화면의 버튼은 하나도 누르지 않는다 */
isolateHome();
const examples = resolve('plugin/skills/qav-browser-qa/examples');

it('본보기 계획서를 사람 없이 끝까지 돌고, 보고서와 모아 보기에 무인 주행임이 남고, 다음 주행을 바로 열 수 있다', async () => {
  const demo = await startDemo();
  onTestFinished(() => demo.close());
  const secrets = new MemorySecretStore();
  secrets.set('demo-password', PASSWORD, ['127.0.0.1']);
  // 데몬이 창을 보이지 않게 하라는 말을 듣지 않아도, 옵션만으로 보이지 않아야 한다. 새면 시험이 창을 띄우므로 띄우기 전에 거절한다
  const engineFor = () => {
    const engine = new PlaywrightEngine();
    const launch = engine.launch.bind(engine);
    engine.launch = async (o) => {
      if (o.headless !== true) throw new Error('창을 띄우려 함');
      return launch(o);
    };
    return engine;
  };
  const s = await daemon({ engineFor, secrets, headless: false, panel: true, holdMs: 1000 });
  const { ok, qav } = shell();
  const START = ['start', '--name', '연습용 사이트', '--hosts', '127.0.0.1', '--profile', 'demo', '--coverage', resolve(examples, 'demo-coverage.json'), '--unattended', '--headless'];
  expect((await qav(...START)).body).toMatchObject({ code: 'unattended' });
  setUnattended(true); // 사람이 터미널에서 qav unattended on을 실행한 것
  await ok(...START);
  expect(s.d.panel?.page()).toBeUndefined();
  expect(await ok('plan', 'submit', resolve(examples, 'demo-plan.json'))).toMatchObject({ revision: 1 });
  expect(await ok('plan', 'wait', '--timeout', '5')).toEqual({ status: 'approved' });

  const ref = async (role: string, name: string): Promise<string> => {
    const { elements } = (await ok('snapshot')) as { elements: { ref: string; role: string; name: string }[] };
    const found = elements.find((e) => e.role === role && e.name === name);
    expect(found, `${role} ${name}: ${JSON.stringify(elements)}`).toBeDefined();
    return found!.ref;
  };
  const args = (kind: string, id: string, step: number, ...rest: string[]) => ['act', kind, '--case', id, '--step', String(step), '--say', '계획대로 합니다', ...rest];
  const act = (...a: Parameters<typeof args>) => ok(...args(...a));
  const go = (id: string, step: number, page: string) => act('goto', id, step, '--url', `${demo.appUrl}/${page}`);
  const check = (id: string, n: number, ...rest: string[]) => ok('check', '--case', id, '--expect', String(n), ...rest);
  const unchecked = (id: string, n: number, why: string) => check(id, n, '--verdict', 'unchecked', '--reason', why);
  const end = (id: string) => ok('case', 'end', id);

  // 비밀값이 드는 로그인은 막히고 미확인으로 남는다
  await go('1', 1, 'login.html');
  await act('fill', '1', 2, '--ref', await ref('textbox', '이메일'), '--text', 'demo@example.test');
  expect((await qav(...args('fill', '1', 3, '--ref', await ref('textbox', '비밀번호'), '--secret', 'demo-password'))).body).toMatchObject({ code: 'unattended' });
  await unchecked('1', 1, '무인 주행이라 비밀번호를 넣지 못함');
  await end('1');

  await act('goto', '2', 1, '--url', `${demo.appUrl}/settings.html`);
  await act('fill', '2', 1, '--ref', await ref('textbox', '좌석 수'), '--text', '2');
  // 결제 틀은 목록 밖의 호스트라 누르지 못한다
  const framed = ((await ok('snapshot')) as { elements: { ref: string; role: string; frame?: string }[] }).elements.find((e) => e.frame !== undefined && ['button', 'textbox'].includes(e.role));
  expect(framed).toBeDefined();
  expect((await qav(...args('click', '2', 2, '--ref', framed!.ref))).body).toMatchObject({ code: 'host' });
  await act('click', '2', 2, '--ref', await ref('button', '결제'));
  expect(await check('2', 1)).toMatchObject({ verdict: 'fail' });
  await end('2');

  await ok('snapshot', '--case', '3', '--step', '1');
  expect(await check('3', 1)).toMatchObject({ scene: true });
  await end('3');

  await go('4', 1, 'notice.html');
  await ok('snapshot', '--case', '4', '--step', '2');
  await check('4', 1, '--verdict', 'pass', '--reason', '점검하는 날과 시각이 함께 보임');
  expect(await check('4', 2)).toMatchObject({ verdict: 'pass' });
  await end('4');

  await go('5', 1, 'members.html');
  await ok('snapshot', '--case', '5', '--step', '2');
  expect(await check('5', 1)).toMatchObject({ verdict: 'pass' });
  await check('5', 2);
  await end('5');

  // 사람이 해야 하는 줄은 기다리지 않고 하지 않은 것으로 남는다
  expect(await ok('human', '패널에서 일시중지를 눌러 주세요', '--case', '6', '--step', '1')).toEqual({ status: 'answered', outcome: 'absent' });
  await go('6', 2, 'settings.html');
  await act('fill', '6', 3, '--ref', await ref('textbox', '좌석 수'), '--text', '3');
  expect(await check('6', 1)).toMatchObject({ verdict: 'pass' });
  await unchecked('6', 2, '결제 서버의 기록을 볼 수 없음');
  await end('6');

  // 목록 밖으로는 가지 못한다
  expect((await qav(...args('goto', '6', 2, '--url', demo.appUrl.replace('127.0.0.1', 'localhost')))).body).toMatchObject({ code: 'host' });

  const done = await ok('done', '--timeout', '30');
  expect(done).toMatchObject({ status: 'finalized', unattended: true });
  const status = await ok('status');
  expect(status).toMatchObject({ state: 'ended', phase: 'finalized', unattended: true });
  expect(status.cases.map((c: { result: string }) => c.result)).toEqual(['unchecked', 'fail', 'needs_human', 'pass', 'needs_human', 'unchecked']);

  const markdown = readFileSync(done.report, 'utf8');
  const lines = markdown.split('\n').filter((l) => l !== '');
  expect(lines[1]).toBe('**무인 주행: 사람이 계획서를 승인하지 않았습니다**');
  expect(markdown.match(/무인 주행이라 판단하지 않음/g)).toHaveLength(2);
  expect(markdown).toContain('이 주행의 범위 목록은 사람이 확인하지 않았습니다');
  expect(markdown).toContain('무인 주행이라 사람이 없음');
  expect(markdown).not.toContain(PASSWORD);

  const board = await readBoard(secrets);
  expect(board.scopes).toHaveLength(1);
  expect(board.scopes[0]).toMatchObject({ unconfirmed: true, unattended: 6 });

  await ok(...START);
  expect(s.d.panel?.page()).toBeUndefined();
});
