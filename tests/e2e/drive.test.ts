import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { startDemo } from '../../demo/server.js';
import { homeDir, runDir } from '../../src/core/paths.js';
import { MemorySecretStore } from '../../src/core/secrets.js';
import type { PlanCase } from '../../src/core/types.js';
import { alive } from '../../src/daemon/info.js';
import type { DaemonInfo } from '../../src/daemon/info.js';
import { PlaywrightEngine } from '../../src/engine/playwright.js';
import { counts } from '../../src/ui/labels.js';
import { isolateHome, sleep, tempDir } from '../daemon/helpers.js';
import { daemon } from '../daemon/server-helpers.js';
import { press, shows, simple, table } from '../ui/helpers.js';
import { shell } from './shell.js';

/** 진짜 데몬, 보이지 않는 진짜 Chromium, 연습용 사이트로 돈다. 에이전트는 qav 명령으로, 사람은 화면의 버튼으로 한다 */
isolateHome();
const PASSWORD = 'made-up-pass-1';
const text = (value: string): PlanCase['expectations'][number] => ({ text: value, verify: 'program', how: { kind: 'text', value } });

async function world() {
  const demo = await startDemo();
  onTestFinished(() => demo.close());
  const secrets = new MemorySecretStore();
  secrets.set('demo-password', PASSWORD, ['127.0.0.1']);
  const engineFor = () => new PlaywrightEngine();
  const s = await daemon({ engineFor, secrets, panel: true, holdMs: 1000 });
  const sh = shell();
  await sh.ok('start', '--name', '연습용 사이트', '--hosts', '127.0.0.1', '--profile', 'demo', '--account', 'demo@example.test');
  const page = s.d.panel!.page()!;
  page.context().setDefaultTimeout(5000);
  await page.setViewportSize({ width: 400, height: 900 });
  const submit = async (cases: PlanCase[]): Promise<void> => {
    const file = join(tempDir(), 'plan.json');
    writeFileSync(file, JSON.stringify({ title: '연습용 사이트', cases }));
    await sh.ok('plan', 'submit', file);
  };
  const approve = async (cases: PlanCase[]): Promise<void> => {
    await submit(cases);
    await press(page, '승인');
    expect(await sh.ok('plan', 'wait', '--timeout', '5')).toEqual({ status: 'approved' });
  };
  const ref = async (role: string, name: string): Promise<string> => {
    const { elements } = (await sh.ok('snapshot')) as { elements: { ref: string; role: string; name: string }[] };
    const found = elements.find((e) => e.role === role && e.name === name);
    expect(found, `${role} ${name}: ${JSON.stringify(elements)}`).toBeDefined();
    return found!.ref;
  };
  const args = (kind: string, caseId: string, step: number, say: string, ...rest: string[]) => ['act', kind, '--case', caseId, '--step', String(step), '--say', say, ...rest];
  const act = (kind: string, caseId: string, step: number, say: string, ...rest: string[]) => sh.ok(...args(kind, caseId, step, say, ...rest));
  const go = (path: string, caseId = '1') => act('goto', caseId, 1, '화면을 엽니다', '--url', `${demo.appUrl}/${path}`);
  const record = async (): Promise<Page> => {
    await press(page, '전체 기록 열기');
    await expect.poll(() => s.d.panel!.recordPage()?.url()).toContain('/record.html');
    return s.d.panel!.recordPage()!;
  };
  const view = async () => (await s.ui('state')).body;
  return { ...s, ...sh, demo, page, submit, approve, ref, args, act, go, record, view, secrets, engineFor };
}

it('계획 제출부터 패널의 승인, 케이스 셋(통과·실패·판단 대기), 기록 화면의 판단, 마무리, 보고서까지 이어지고 비밀값은 어디에도 없다', async () => {
  const w = await world();
  const { ok, qav, act, ref, page, demo } = w;
  await w.submit([
    { id: '1', title: '로그인', steps: ['화면 열기', '이메일 입력', '비밀번호 입력', '로그인 누르기'], expectations: [{ text: '설정 화면이 열림', verify: 'program', how: { kind: 'url', pattern: '*/settings.html' } }] },
    { id: '2', title: '좌석 2로 결제', steps: ['좌석 수를 2로', '결제 누르기'], expectations: [text('결제 금액: 24,000원')] },
    { id: '3', title: '화면 보기', steps: ['화면 보기'], expectations: [{ text: '어색하지 않음', verify: 'human' }] },
  ]);
  // 승인 전에는 읽지도 누르지도 못한다
  expect((await qav('snapshot')).body).toMatchObject({ code: 'not_approved' });
  expect((await qav(...w.args('goto', '1', 1, '승인 전', '--url', demo.appUrl))).body).toMatchObject({ code: 'not_approved' });
  expect(demo.hits()).toBe(0);
  const waiting = ok('plan', 'wait', '--timeout', '10');
  await press(page, '승인');
  expect(await waiting).toEqual({ status: 'approved' });

  await w.go('login.html');
  await act('fill', '1', 2, '이메일을 넣습니다', '--ref', await ref('textbox', '이메일'), '--text', 'demo@example.test');
  await act('fill', '1', 3, '비밀번호를 넣습니다', '--ref', await ref('textbox', '비밀번호'), '--secret', 'demo-password');
  await act('click', '1', 4, '비밀번호를 보이게 합니다', '--ref', await ref('button', '비밀번호 보기'));
  await act('click', '1', 4, '로그인을 누릅니다', '--ref', await ref('button', '로그인'));
  expect(await ok('check', '--case', '1', '--expect', '1')).toMatchObject({ verdict: 'pass' });
  await ok('case', 'end', '1');
  await act('fill', '2', 1, '좌석 수를 2로 바꿉니다', '--ref', await ref('textbox', '좌석 수'), '--text', '2');
  await act('click', '2', 2, '결제를 누릅니다', '--ref', await ref('button', '결제'));
  const failed = await ok('check', '--case', '2', '--expect', '1');
  expect(failed).toMatchObject({ verdict: 'fail' });
  expect(failed.actual).toContain('24,012');
  await ok('case', 'end', '2');
  await ok('snapshot');
  await act('press', '3', 1, '화면을 봅니다', '--key', 'Tab');
  await ok('case', 'end', '3');
  expect((await ok('status')).cases.map((c: { result: string }) => c.result)).toEqual(['pass', 'fail', 'needs_human']);
  await shows(page, /실제.*24,012/);
  await page.getByText('직접 해 보려면').click();

  const done = ok('done', '--timeout', '30');
  await shows(page, '에이전트가 다 돌았습니다');
  const record = await w.record();
  await record.getByRole('button', { name: '[2] 좌석 2로 결제' }).click();
  await shows(record, /24,012/);
  const seen: string[] = [];
  for (const id of ['1', '2', '3']) {
    await record.getByRole('button', { name: new RegExp(`\\[${id}\\]`) }).click();
    seen.push(await record.content());
  }
  await record.locator('.judge').getByRole('button', { name: '크게 보기' }).click();
  await expect.poll(() => record.locator('#viewer img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(300);
  await press(record, '닫기');
  await record.locator('.judge').getByRole('button', { name: '통과' }).click();
  await expect.poll(async () => (await w.view()).cases[2].result).toBe('pass');
  await press(record, '마무리');
  const finished = await done;
  expect(finished).toMatchObject({ status: 'finalized' });

  // 보고서는 qav report가 준 자리에 있고, 화면의 상태와 같다
  const report = await ok('report');
  expect(report.report).toBe(finished.report);
  expect(report.report).toBe(join(runDir(report.runId), 'report.md'));
  const markdown = readFileSync(report.report, 'utf8');
  const { results } = counts(await w.view());
  expect(results).toMatchObject({ pass: 2, fail: 1, unchecked: 0, needs_human: 0 });
  expect(markdown).toContain(`| 전체 케이스 | 통과 | 실패 | 미확인 | 판단 대기 케이스 |\n| --- | --- | --- | --- | --- |\n| 3 | ${results.pass} | ${results.fail} | 0 | 0 |`);
  await shows(page, '마무리했습니다');
  expect(await table(page)).toMatchObject({ '전체 케이스': '3', 통과: '2', 실패: '1' });
  expect(report.images.map((i: { caption: string }) => i.caption)).toEqual(['[2] 좌석 2로 결제 - 실패: 결제 금액: 24,000원', '[3] 화면 보기 - 사람 판단: 어색하지 않음']);

  // 비밀값은 사건 기록, 보고서, 그림 파일의 이름, 에이전트의 출력, 화면에 없다
  seen.push(await page.content(), await record.content(), JSON.stringify(await w.view()), w.outputs.join(''), markdown);
  const files = readdirSync(runDir(report.runId));
  expect(files.filter((f) => f.endsWith('.png')).length).toBeGreaterThan(5);
  for (const f of files) seen.push(f, readFileSync(join(runDir(report.runId), f), 'latin1'));
  for (const s of seen) expect(s.includes(PASSWORD)).toBe(false);
  expect(seen.join('')).toContain('‹demo-password›');
}, 60_000);

it('README의 5분 안내에 적힌 계획서와 명령이 그대로 된다', async () => {
  const w = await world();
  const guide = readFileSync('README.md', 'utf8').split('## 5분 안에 해 보기')[1]!.split('\n## ')[0]!;
  await w.approve((JSON.parse(/```json\n([\s\S]*?)```/.exec(guide)![1]!) as { cases: PlanCase[] }).cases);
  const lines = guide.split('\n').map((l) => l.trim()).filter((l) => /^qav (act|snapshot|check|case) ?/.test(l));
  expect(lines).toHaveLength(7);
  for (const line of lines) {
    const args = [...line.replace('<appUrl>', w.demo.appUrl).matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]!);
    await w.ok(...args.slice(1));
  }
  expect((await w.view()).cases[0]).toMatchObject({ result: 'needs_human', expectations: [{ verdict: 'pass' }, { verify: 'human' }] });
});

describe('멈춤과 일시중지', () => {
  it('일시중지 중의 액션은 재개 뒤에 실행되고, 멈춘 뒤에는 연습용 사이트에 요청이 더 오지 않는다', async () => {
    const w = await world();
    await w.approve([simple('1', { steps: ['열기'] })]);
    await w.go('index.html');
    await press(w.page, '일시중지');
    await w.page.getByRole('button', { name: '재개', exact: true }).waitFor();
    const before = w.demo.hits();
    const paused = w.go('docs.html');
    await shows(w.page, '화면을 엽니다');
    await sleep(500);
    expect(w.demo.hits()).toBe(before);
    await press(w.page, '재개');
    expect(await paused).toMatchObject({ ok: true });
    expect(w.demo.hits()).toBeGreaterThan(before);

    const slow = w.qav(...w.args('goto', '1', 1, '천천히 오는 화면을 엽니다', '--url', `${w.demo.appUrl}/settings.html?wait=5000`));
    await expect.poll(() => w.demo.hits()).toBeGreaterThan(before + 2);
    await press(w.page, '멈춤');
    await shows(w.page, '멈췄습니다. 이 주행은 다시 이어 갈 수 없습니다');
    expect((await slow).body).toMatchObject({ code: 'stopped' });
    const at = w.demo.hits();
    expect((await w.qav(...w.args('goto', '1', 1, '멈춘 뒤', '--url', w.demo.appUrl))).body).toMatchObject({ code: 'stopped' });
    await sleep(1000);
    expect(w.demo.hits()).toBe(at);
    await shows(w.page, '멈췄습니다');
    expect(readFileSync((await w.ok('report')).report, 'utf8')).toContain('**중단됨**');
  }, 30_000);
});

describe('화면의 여러 모습', () => {
  it('천천히 오는 화면은 다 온 뒤에 답한다', async () => {
    const w = await world();
    await w.approve([simple('1', { steps: ['열기'], expectations: [text('첨부 파일')] })]);
    const from = Date.now();
    expect(await w.go('upload.html?wait=1500')).toMatchObject({ ok: true });
    expect(Date.now() - from).toBeGreaterThan(1400);
    expect((await w.ok('snapshot')).truncated).toBeUndefined();
    expect(await w.ok('check', '--case', '1', '--expect', '1')).toMatchObject({ verdict: 'pass' });
  }, 30_000);

  it('확인 창은 기본으로 닫고, --on-dialog accept면 수락하고, 둘 다 화면에 글로 보인다', async () => {
    const w = await world();
    await w.approve([simple('1', { steps: ['열기', '지우기 누르기'], expectations: [text('지웠습니다')] })]);
    await w.go('notes.html');
    expect(await w.act('click', '1', 2, '지우기를 눌러 봅니다', '--ref', await w.ref('button', '메모 지우기'))).toMatchObject({ dialogs: [{ type: 'confirm', message: '메모를 지울까요?', handled: 'dismissed' }] });
    await shows(w.page, '확인 창을 닫음');
    expect(await w.act('click', '1', 2, '지우고 수락합니다', '--ref', await w.ref('button', '메모 지우기'), '--on-dialog', 'accept')).toMatchObject({ dialogs: [{ handled: 'accepted' }] });
    await shows(w.page, '확인 창을 수락함');
    expect(await w.ok('check', '--case', '1', '--expect', '1')).toMatchObject({ verdict: 'pass' });
  }, 30_000);

  it('목록 밖 주소로는 갈 수 없고, 화면에 이동을 막은 것으로 보인다', async () => {
    const w = await world();
    await w.approve([simple('1')]);
    const outside = w.demo.payUrl; // 같은 컴퓨터의 다른 호스트 이름이다
    expect((await w.qav(...w.args('goto', '1', 1, '바깥으로', '--url', outside))).body).toMatchObject({ code: 'host' });
    await shows(w.page, '대상 주소 목록 밖');
    expect(w.demo.hits()).toBe(0);
  }, 30_000);

  it('계획서를 고쳐 다시 승인받으면 앞선 실패가 화면에 남는다', async () => {
    const w = await world();
    await w.approve([simple('1', { steps: ['열기'] })]);
    await w.go('index.html');
    expect(await w.ok('check', '--case', '1', '--expect', '1')).toMatchObject({ verdict: 'fail' });
    await w.submit([simple('1', { steps: ['다르게 열기'] })]);
    await shows(w.page, '승인하면 케이스의 결과에서 빠지는 실패 1건');
    await press(w.page, '승인');
    await shows(w.page, '앞선 계획에서의 실패 1건');
    expect((await w.view()).cases[0].result).toBe('waiting');
  }, 30_000);
});

it('사람 확인 화면에서 사람 차례를 청하면, 계속 뒤에 주행이 이어지고 그 구간의 스크린샷이 없다', async () => {
  const w = await world();
  await w.approve([simple('1', { steps: ['열기'], expectations: [{ text: '설정이 열림', verify: 'program', how: { kind: 'url', pattern: '*/settings.html' } }] })]);
  await w.go('captcha.html');
  const pictures = () => readdirSync(runDir(readdirSync(join(homeDir(), 'runs'))[0]!)).filter((f) => f.endsWith('.png'));
  const before = pictures();
  const asked = w.ok('human', '사람인지 확인을 눌러 주세요', '--timeout', '20');
  await shows(w.page, '사람인지 확인을 눌러 주세요');
  expect((await w.qav('snapshot')).body).toMatchObject({ code: 'busy' });
  // 사람이 전용 브라우저에서 누르는 것
  const target = (w.d.host as unknown as { engine: { context: { pages(): Page[] } } }).engine.context.pages()[0]!;
  await target.getByLabel('사람입니다').check();
  await target.waitForURL('**/settings.html');
  expect(pictures()).toEqual(before);
  await press(w.page, '계속');
  expect(await asked).toEqual({ status: 'answered', outcome: 'done' });
  expect(await w.ok('check', '--case', '1', '--expect', '1')).toMatchObject({ verdict: 'pass' });
  const record = await w.record();
  await shows(record, /사람 차례: \d\d:\d\d:\d\d~\d\d:\d\d:\d\d 계속/);
}, 30_000);

it('plan wait, human, done을 도중에 죽이고 다시 불러도 사람의 답을 잃지 않는다', async () => {
  const w = await world();
  const phase = (p: string) => async () => (await w.view()).phase === p;
  await w.submit([simple('1')]);
  // 단계는 부르기 전부터 같으므로, 명령이 데몬에 닿은 것을 보고 죽인다
  const waited = vi.spyOn(w.d.host.current()!, 'waitPlan');
  await w.killed(['plan', 'wait'], () => waited.mock.calls.length > 0);
  await press(w.page, '승인');
  expect(await w.ok('plan', 'wait')).toEqual({ status: 'approved' });

  await w.killed(['human', '눌러 주세요'], phase('human_turn'));
  await press(w.page, '못 함');
  expect(await w.ok('human', '눌러 주세요')).toEqual({ status: 'answered', outcome: 'cannot' });
  expect((await w.view()).humanTurns).toHaveLength(1);

  await w.killed(['done', '--note', '여기까지'], phase('agent_done'));
  const record = await w.record();
  await press(record, '마무리');
  expect(await w.ok('done', '--note', '여기까지')).toMatchObject({ status: 'finalized', report: expect.stringMatching(/report\.md$/) });
}, 30_000);

describe('다시 띄우기', () => {
  it('데몬을 닫았다 다시 띄워도 지난 주행이 전체 기록 화면에 그대로 보인다', async () => {
    const w = await world();
    await w.approve([simple('1', { steps: ['열기'] })]);
    await w.go('docs.html');
    await w.ok('check', '--case', '1', '--expect', '1');
    await press(w.page, '멈춤');
    await shows(w.page, '멈췄습니다');
    const rows = async (page: Page) => {
      await shows(page, '화면을 엽니다');
      return page.locator('main > .row').allInnerTexts();
    };
    const before = await rows(await w.record());
    await w.close();

    const again = await daemon({ engineFor: w.engineFor, secrets: w.secrets, panel: true });
    await again.agent('panel', {});
    const page = again.d.panel!.page()!;
    await press(page, '전체 기록 열기');
    await expect.poll(() => again.d.panel!.recordPage()?.url()).toContain('/record.html');
    expect(await rows(again.d.panel!.recordPage()!)).toEqual(before);
    expect(before.join()).toContain('환영합니다');
  }, 30_000);

  it('죽은 데몬이 남긴 잠금 파일과 데몬 정보가 있어도 start가 된다', async () => {
    const { ok } = shell();
    writeFileSync(join(homeDir(), 'daemon.lock'), JSON.stringify({ pid: 99_999_999, startedAt: 1 }));
    writeFileSync(join(homeDir(), 'daemon.json'), JSON.stringify({ pid: 99_999_999, port: 1, agentToken: 'x' }));
    await ok('start', '--name', '연습', '--hosts', '127.0.0.1', '--profile', 'demo');
    const { pid } = JSON.parse(readFileSync(join(homeDir(), 'daemon.json'), 'utf8')) as DaemonInfo;
    onTestFinished(() => void (alive(pid) && process.kill(pid, 'SIGTERM')));
    expect(await ok('status')).toMatchObject({ state: 'active' });
    process.kill(pid, 'SIGTERM');
    await expect.poll(() => alive(pid), { timeout: 10_000 }).toBe(false);
  }, 30_000);
});
