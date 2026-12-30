import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { startDemo } from '../../demo/server.js';
import { main } from '../../src/cli/main.js';
import { homeDir, runDir } from '../../src/core/paths.js';
import { MemorySecretStore } from '../../src/core/secrets.js';
import { alive } from '../../src/daemon/info.js';
import type { DaemonInfo } from '../../src/daemon/info.js';
import { PlaywrightEngine } from '../../src/engine/playwright.js';
import { isolateHome, sleep, tempDir } from '../daemon/helpers.js';
import { descendants } from '../daemon/processes.js';
import { daemon } from '../daemon/server-helpers.js';
import { shell } from './shell.js';

/** 빌드한 qav 명령과 보이지 않는 진짜 브라우저로 처음부터 끝까지 돈다 */
isolateHome();
const PASSWORD = 'made-up-pass-1';

/** 이 시험의 데이터 폴더를 쓰는 데몬들. 명령이 띄웠지만 daemon.json에 없는 것까지 본다 */
const daemons = (home = homeDir()): number[] =>
  execFileSync('ps', ['axeww', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n')
    .filter((l) => l.includes('dist/daemon/process.js') && l.includes(`QAV_HOME=${home}`)).map((l) => Number.parseInt(l, 10));

/** 어디에서 실패해도, 띄운 데몬과 그 브라우저가 다 끝난 뒤에 다음으로 간다 */
function leaveNothing(): void {
  const home = homeDir();
  onTestFinished(async () => {
    const left = daemons(home).flatMap((pid) => [pid, ...descendants(pid).map((p) => p.pid)]);
    for (const pid of daemons(home)) process.kill(pid, 'SIGTERM');
    await expect.poll(() => left.filter(alive)).toEqual([]);
  });
}

it('일반 화면, 끼워진 틀, 새 탭, 파일 올리기를 명령만으로 한 바퀴 돈다', async () => {
  const demo = await startDemo();
  onTestFinished(() => demo.close());
  const secrets = new MemorySecretStore();
  secrets.set('demo-password', PASSWORD, ['127.0.0.1']);
  const uploads = tempDir();
  writeFileSync(join(uploads, 'note.txt'), '지어낸 첫 줄\n둘째 줄');
  const { d } = await daemon({ engineFor: () => new PlaywrightEngine(), secrets, panel: true, holdMs: 1000 });
  const { qav, ok, outputs } = shell();
  /** 사람이 패널에서 누르는 것 */
  const press = (path: string, body: object = {}) =>
    d.panel!.page()!.evaluate(
      async ({ path, body }) => (await fetch(`/ui/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status,
      { path, body },
    );
  const ref = async (role: string, name: string): Promise<string> => {
    const { elements } = (await ok('snapshot')) as { elements: { ref: string; role: string; name: string }[] };
    const found = elements.find((e) => e.role === role && e.name === name);
    expect(found, `${role} ${name}: ${JSON.stringify(elements)}`).toBeDefined();
    return found!.ref;
  };
  const act = (kind: string, caseId: string, step: number, say: string, ...rest: string[]) =>
    ok('act', kind, '--case', caseId, '--step', String(step), '--say', say, ...rest);

  await ok('start', '--name', '연습용 사이트', '--hosts', '127.0.0.1', '--profile', 'demo', '--upload-dir', uploads);
  const plan = {
    title: '연습용 사이트 한 바퀴',
    cases: [
      { id: '1', title: '로그인', steps: ['로그인 화면 열기', '이메일 입력', '비밀번호 입력', '로그인 누르기'], expectations: [
        { text: '설정 화면이 열림', verify: 'program', how: { kind: 'url', pattern: '*/settings.html' } },
        { text: '플랜이 보임', verify: 'program', how: { kind: 'text', value: '팀 플랜' } },
      ] },
      { id: '2', title: '결제 금액', steps: ['좌석 수를 3으로 바꾸기', '결제 누르기'], expectations: [
        { text: '예상 결제가 맞음', verify: 'program', how: { kind: 'text', value: '예상 결제: 36,000원' } },
        { text: '결제 금액이 예상과 같음', verify: 'program', how: { kind: 'text', value: '결제 금액: 36,000원' } },
      ] },
      { id: '3', title: '결제 틀', steps: ['카드 이름 입력', '저장 누르기'], expectations: [
        { text: '저장됨이 보임', verify: 'agent', basis: '틀 안의 글' }, { text: '어색하지 않음', verify: 'human' },
      ] },
      { id: '4', title: '도움말', steps: ['도움말 누르기', '새 탭으로 옮기기'], expectations: [
        { text: '도움말이 보임', verify: 'program', how: { kind: 'text', value: '좌석 수를 바꾸면' } },
      ] },
      { id: '5', title: '파일', steps: ['화면 열기', '파일 올리기'], expectations: [
        { text: '파일 내용이 보임', verify: 'program', how: { kind: 'text', value: '첫 줄: 지어낸 첫 줄' } },
      ] },
    ],
  };
  const file = join(tempDir(), 'plan.json');
  writeFileSync(file, JSON.stringify(plan));
  await ok('plan', 'submit', file);
  expect((await qav('act', 'goto', '--case', '1', '--step', '1', '--say', '승인 전', '--url', demo.appUrl)).body).toMatchObject({ code: 'not_approved' });
  const waiting = ok('plan', 'wait', '--timeout', '30');
  expect(await press('approve', { revision: 1 })).toBe(200);
  expect(await waiting).toEqual({ status: 'approved' });

  await act('goto', '1', 1, '로그인 화면을 엽니다', '--url', `${demo.appUrl}/login.html`);
  await act('fill', '1', 2, '이메일을 넣습니다', '--ref', await ref('textbox', '이메일'), '--text', 'demo@example.test');
  await act('fill', '1', 3, '비밀번호를 넣습니다', '--ref', await ref('textbox', '비밀번호'), '--secret', 'demo-password');
  await act('click', '1', 4, '로그인을 누릅니다', '--ref', await ref('button', '로그인'));
  for (const n of ['1', '2']) expect(await ok('check', '--case', '1', '--expect', n)).toMatchObject({ verdict: 'pass' });
  await ok('case', 'end', '1');

  await act('fill', '2', 1, '좌석 수를 3으로 바꿉니다', '--ref', await ref('textbox', '좌석 수'), '--text', '3');
  await act('click', '2', 2, '결제를 누릅니다', '--ref', await ref('button', '결제'));
  expect(await ok('check', '--case', '2', '--expect', '1')).toMatchObject({ verdict: 'pass' });
  expect(await ok('check', '--case', '2', '--expect', '2')).toMatchObject({ verdict: 'fail' }); // 사이트가 12원 많게 받는다
  await ok('case', 'end', '2');

  const name = await ref('textbox', '카드 이름');
  expect(name).toMatch(/^f\d+e\d+$/);
  expect((await qav('act', 'fill', '--case', '3', '--step', '1', '--say', '다른 사이트의 틀', '--ref', name, '--secret', 'demo-password')).body).toMatchObject({ code: 'secret_site' });
  await act('fill', '3', 1, '카드 이름을 넣습니다', '--ref', await ref('textbox', '카드 이름'), '--text', '지어낸 이름');
  await act('click', '3', 2, '저장을 누릅니다', '--ref', await ref('button', '저장'));
  await ok('check', '--case', '3', '--expect', '1', '--verdict', 'pass', '--reason', '틀 안에 저장됨이 보임');
  expect(await ok('check', '--case', '3', '--expect', '2')).toEqual({ scene: true, page: { width: expect.any(Number), height: expect.any(Number) }, clipped: 'small_scroll' }); // 결제 틀 안에 스크롤이 있다
  await ok('case', 'end', '3');

  await act('click', '4', 1, '도움말을 누릅니다', '--ref', await ref('link', '도움말'));
  const { tabs } = (await ok('snapshot')) as { tabs: { index: number; url: string }[] };
  await act('tab', '4', 2, '새 탭을 봅니다', '--tab', String(tabs.find((t) => t.url.endsWith('/docs.html'))!.index));
  expect(await ok('check', '--case', '4', '--expect', '1')).toMatchObject({ verdict: 'pass' });
  await ok('case', 'end', '4');

  await act('goto', '5', 1, '파일 화면을 엽니다', '--url', `${demo.appUrl}/upload.html`);
  await act('upload', '5', 2, '파일을 올립니다', '--ref', await ref('button', '파일 고르기'), '--file', join(uploads, 'note.txt'));
  expect(await ok('check', '--case', '5', '--expect', '1')).toMatchObject({ verdict: 'pass' });
  await ok('case', 'end', '5');

  // 데몬 자신의 화면으로는 갈 수 없다
  expect((await qav('act', 'goto', '--case', '5', '--unplanned', '시험', '--say', '패널로', '--url', `http://127.0.0.1:${d.port}/panel.html`)).body).toMatchObject({ code: 'host' });

  // 브라우저가 떠 있는 동안 그 프로세스들의 인자를 본다
  const commands = descendants(process.pid).map((p) => p.command).join('\n');
  expect(commands).toContain('qav-panel-');
  expect(commands).toContain(homeDir());
  expect(commands).not.toContain(d.uiToken);
  expect(commands).not.toContain('--remote-debugging-port');

  expect(await ok('done', '--timeout', '0')).toEqual({ status: 'waiting' });
  const done = ok('done', '--timeout', '30');
  const scene = await d.panel!.page()!.evaluate(async () => (await (await fetch('/ui/state')).json()).cases[2].expectations[1].scene as number);
  expect(await press('judge', { caseId: '3', index: 1, verdict: 'pass', memo: '좋음', scene })).toBe(200);
  expect(await press('finalize')).toBe(200);
  expect(await done).toMatchObject({ status: 'finalized' });

  const report = await ok('report');
  expect(report).toMatchObject({ phase: 'finalized', report: join(runDir(report.runId), 'report.md') });
  expect(report.images.map((i: { caption: string }) => i.caption)).toEqual([
    '[2] 결제 금액 - 실패: 결제 금액이 예상과 같음', '[3] 결제 틀 - 사람 판단: 어색하지 않음',
  ]);
  for (const { file } of report.images) expect(readFileSync(file).subarray(1, 4).toString()).toBe('PNG');
  const { cases } = await ok('status');
  expect(cases.map((c: { result: string }) => c.result)).toEqual(['pass', 'fail', 'pass', 'pass', 'pass']);

  const written = readFileSync(join(runDir(report.runId), 'events.jsonl'), 'utf8') + outputs.join('');
  expect(written).not.toContain(d.uiToken);
  expect(written).not.toContain(PASSWORD);
}, 90_000);

describe('떨어진 데몬', () => {
  beforeEach(leaveNothing);

  it('디버그 출력을 켜는 환경 변수가 있어도 로그에 아무것도 남지 않는다', async () => {
    const elsewhere = join(tempDir(), 'x.log'); // Playwright는 이것이 있으면 디버그 글을 여기에 쓴다
    for (const [name, v] of [['DEBUG', '*'], ['NODE_DEBUG', 'http,net,stream'], ['DEBUG_FILE', elsewhere]] as const) vi.stubEnv(name, v);
    const { ok } = shell();
    await ok('start', '--name', '연습', '--hosts', '127.0.0.1', '--profile', 'demo');
    const { pid } = JSON.parse(readFileSync(join(homeDir(), 'daemon.json'), 'utf8')) as DaemonInfo;
    await ok('status');
    process.kill(pid, 'SIGTERM');
    await expect.poll(() => alive(pid)).toBe(false);
    expect(readFileSync(join(homeDir(), 'daemon.log'), 'utf8')).toBe('');
    // 데몬을 직접 띄워도 Playwright를 읽기 전에 지운다
    const child = spawn(process.execPath, [resolve('dist/daemon/process.js')], { env: { ...process.env, QAV_HEADLESS: '1' } });
    let said = '';
    child.stderr.on('data', (d: Buffer) => (said += d.toString()));
    await expect.poll(async () => (await ok('status')).state).not.toBe('no_daemon');
    await ok('start', '--name', '연습', '--hosts', '127.0.0.1', '--profile', 'demo').catch(() => {}); // 앞의 주행이 되살아나 있으면 거절된다
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    await exited;
    expect(said).not.toMatch(/pw:|[0-9a-f]{64}/);
    expect(existsSync(elsewhere)).toBe(false);
  });

  it('start를 한꺼번에 불러도 데몬과 주행은 하나다', async () => {
    const { qav } = shell();
    const replies = await Promise.all([1, 2, 3, 4].map(() => qav('start', '--name', '연습', '--hosts', '127.0.0.1', '--profile', 'demo')));
    const { pid } = JSON.parse(readFileSync(join(homeDir(), 'daemon.json'), 'utf8')) as DaemonInfo;
    expect(replies.filter((r) => r.code === 0)).toHaveLength(1);
    expect(readdirSync(join(homeDir(), 'runs'))).toHaveLength(1);
    expect(readFileSync(join(homeDir(), 'daemon.log'), 'utf8')).toMatch(/^(띄우지 못함: 이미 도는 데몬이 있습니다\n)*$/);
    // 늦게 뜬 데몬이 남아 있으면 이 데몬이 끝난 뒤에 그 자리를 얻어 저절로 돈다
    await expect.poll(() => daemons()).toEqual([pid]);
    process.kill(pid, 'SIGTERM');
    await expect.poll(() => alive(pid)).toBe(false);
  });

  it('띄우는 사이에 다른 데몬을 찾았으면 띄운 것을 거두고, 띄운 것이 그 데몬이면 둔다', async () => {
    const { spawnDaemon } = (await import(resolve('dist/cli/client.js'))) as typeof import('../../src/cli/client.js');
    vi.stubEnv('QAV_HEADLESS', '1');
    const [other, mine] = [new AbortController(), new AbortController()];
    const ended = spawnDaemon(other.signal);
    other.abort(process.pid);
    await ended;
    expect(existsSync(join(homeDir(), 'daemon.json'))).toBe(false);
    void spawnDaemon(mine.signal);
    await expect.poll(() => existsSync(join(homeDir(), 'daemon.json'))).toBe(true);
    const [pid] = daemons();
    mine.abort(pid);
    await sleep(300);
    expect(daemons()).toEqual([pid]);
  });

  it('start가 띄우고, 명령이 끝나도 돌고, 열쇠값을 남기지 않고, stop-daemon에 브라우저까지 정리한다', async () => {
    const { ok, qav } = shell();
    expect(await ok('status')).toEqual({ state: 'no_daemon' });
    await ok('start', '--name', '연습', '--hosts', '127.0.0.1', '--profile', 'demo');
    const info = JSON.parse(readFileSync(join(homeDir(), 'daemon.json'), 'utf8')) as DaemonInfo;
    expect(Object.keys(info).sort()).toEqual(['agentToken', 'pid', 'port']);
    expect(await ok('status')).toMatchObject({ state: 'active', phase: 'awaiting_plan' });
    const children = descendants(info.pid);
    expect(children.some((p) => p.command.includes('qav-panel-'))).toBe(true);
    // 누구의 것인지 알 수 없는 64자리 16진수는 화면용 열쇠값일 수 있다
    for (const { command } of children) expect(command).not.toMatch(/[0-9a-f]{64}/);
    expect(readFileSync(join(homeDir(), 'daemon.log'), 'utf8')).not.toMatch(/[0-9a-f]{64}/);
    expect((await qav('stop-daemon')).body).toMatchObject({ code: 'not_terminal' });

    const said: string[] = [];
    const terminal = Object.assign(new PassThrough(), { isTTY: true });
    expect(await main(['stop-daemon'], { out: (s) => said.push(s), err: (s) => said.push(s), stdin: terminal })).toBe(0);
    expect(said).toEqual(['{"stopped":true}']);
    await expect.poll(() => [info.pid, ...children.map((p) => p.pid)].filter(alive)).toEqual([]);
    expect(readdirSync(homeDir())).not.toContain('daemon.json');
    expect(await ok('status')).toEqual({ state: 'no_daemon' });
    // 꺼진 뒤에도 report는 데몬을 다시 띄워 답한다
    expect(await ok('report')).toMatchObject({ name: '연습' });
    const again = JSON.parse(readFileSync(join(homeDir(), 'daemon.json'), 'utf8')) as DaemonInfo;
    process.kill(again.pid, 'SIGTERM');
    await expect.poll(() => alive(again.pid)).toBe(false);
  });
});

it('demo는 연습용 사이트를 띄우고 신호를 받으면 끝난다', async () => {
  const code = `import { main } from ${JSON.stringify(resolve('dist/cli/main.js'))};
    process.exitCode = await main(['demo'], { out: console.log, err: console.error, stdin: { isTTY: true } });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code]);
  onTestFinished(() => void child.kill('SIGKILL'));
  const first = await new Promise<string>((r) => child.stdout.once('data', (d: Buffer) => r(d.toString())));
  const { appUrl } = JSON.parse(first) as { appUrl: string };
  expect(await (await fetch(`${appUrl}/login.html`)).text()).toContain('Maple Notes');
  const ended = new Promise((r) => child.once('exit', r));
  child.kill('SIGINT');
  expect(await ended).toBe(0);
});
