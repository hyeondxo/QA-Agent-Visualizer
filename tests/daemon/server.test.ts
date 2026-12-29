import { mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { connect } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { homeDir, runDir } from '../../src/core/paths.js';
import { startDaemon } from '../../src/daemon/main.js';
import { RunHost } from '../../src/daemon/host.js';
import { FakeEngine } from '../../src/engine/fake.js';
import { click, fillSecret, isolateHome, plan, SECRET, sleep } from './helpers.js';
import { config, daemon, driving, send } from './server-helpers.js';

isolateHome();
const types = (): string[] => {
  const [id] = readdirSync(join(homeDir(), 'runs'));
  return readFileSync(join(runDir(id!), 'events.jsonl'), 'utf8').trim().split('\n').map((l) => (JSON.parse(l) as { type: string }).type);
};

describe('열쇠값과 출처', () => {
  it('열쇠값이 없거나 자리가 틀리면 /agent/*와 /ui/*는 401이다', async () => {
    const { d } = await daemon();
    const ui = (v: string) => ({ 'x-qav-ui': v });
    const cases: [string, string, Record<string, string>][] = [
      ['GET', '/agent/status', {}],
      ['GET', '/ui/state', {}],
      ['GET', '/ui/events', {}],
      ['GET', '/ui/shot/a1.png', {}],
      ['GET', '/ui/none', {}],
      ['POST', '/ui/approve', { 'x-qav-agent': d.agentToken }], // 에이전트 열쇠값으로 화면 쪽
      ['POST', '/ui/approve', ui(d.agentToken)],
      ['POST', '/agent/act', ui(d.uiToken)], // 화면 열쇠값으로 에이전트 쪽
      ['POST', '/agent/act', { 'x-qav-agent': d.uiToken }],
      ['GET', `/ui/state?t=${d.uiToken}`, {}], // 주소에 실은 열쇠값은 받지 않는다
      ['GET', '/ui/state', { cookie: `qav_ui=${d.uiToken}; x-qav-ui=${d.uiToken}` }],
      ['GET', '/ui/state', ui('')],
      ['GET', '/ui/state', ui(d.uiToken.slice(1))],
    ];
    for (const [method, path, headers] of cases) {
      const reply = await send(d.port, method, path, { headers, ...(method === 'POST' ? { body: {} } : {}) });
      expect([path, reply.status]).toEqual([path, 401]);
    }
  });

  it('Host나 Origin이 다르거나 다른 사이트의 화면이 보냈으면 열쇠값이 맞아도 403이다', async () => {
    const { d } = await daemon();
    const ok = { 'x-qav-agent': d.agentToken, 'x-qav-ui': d.uiToken };
    for (const bad of [{ host: 'evil.example' }, { host: `localhost:${d.port}` }, { host: '127.0.0.1' }, { origin: 'http://evil.example' }, { origin: 'null' }, { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }] as Record<string, string>[]) {
      for (const path of ['/agent/status', '/ui/state', '/panel.html']) {
        expect((await send(d.port, 'GET', path, { headers: { ...ok, ...bad } })).status).toBe(403);
      }
    }
    for (const good of [{}, { origin: `http://127.0.0.1:${d.port}` }, { 'sec-fetch-site': 'same-origin' }] as Record<string, string>[]) {
      expect((await send(d.port, 'GET', '/ui/state', { headers: { ...ok, ...good } })).status).toBe(200);
    }
  });

  it('서버는 127.0.0.1에만 묶인다', async () => {
    const { d } = await daemon();
    const others = Object.values(networkInterfaces()).flat().filter((n) => n && !n.internal && n.family === 'IPv4').map((n) => n!.address);
    for (const host of [...others, '::1']) {
      await expect(new Promise((resolve, reject) => connect({ port: d.port, host, timeout: 1000 }).on('connect', resolve).on('error', reject).on('timeout', () => reject(new Error('닿지 않음'))))).rejects.toThrow();
    }
  });

  it('화면 파일은 열쇠값 없이 나가고, 모든 응답에 보호 머리말이 붙는다', async () => {
    const { d } = await daemon();
    const page = await send(d.port, 'GET', '/panel.html');
    expect(page.status).toBe(200);
    expect(page.text).not.toContain(d.uiToken);
    for (const path of ['/panel.html', '/none.html', '/agent/status', '/ui/state', '/']) {
      const { headers } = await send(d.port, 'GET', path);
      expect(headers['content-security-policy']).toBe("default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'");
      expect(headers['x-content-type-options']).toBe('nosniff');
    }
  });

  it('daemon.json의 권한은 600이고 화면용 열쇠값이 어떤 파일에도 없다', async () => {
    const { d } = await driving(plan);
    const file = join(homeDir(), 'daemon.json');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ pid: process.pid, port: d.port, agentToken: d.agentToken });
    for (const name of readdirSync(homeDir(), { recursive: true, withFileTypes: true })) {
      if (name.isFile()) expect(readFileSync(join(name.parentPath, name.name), 'utf8')).not.toContain(d.uiToken);
    }
  });
});

describe('도구 자신의 포트', () => {
  it('서버가 실제로 듣는 포트가 엔진에 가고, 그리로 가는 goto가 거절된다', async () => {
    const { d, agent, engine } = await driving(plan);
    expect(d.port).toBeGreaterThan(0);
    expect(engine().denyPorts).toEqual([d.port]);
    const request = { caseId: '1', step: 0, say: '이동', kind: 'goto', url: `http://127.0.0.1:${d.port}/panel.html` };
    expect((await agent('act', { request })).body).toMatchObject({ code: 'host' });
    expect(engine().inputs).toEqual([]);
  });

  it('포트를 모르면 주행을 열 수 있는 것이 만들어지지 않는다', () => {
    const o = { engineFor: () => { throw new Error(); }, secrets: {} as never, dwellMs: 0, openPanel: async () => {}, openRecord: async () => {} };
    for (const port of [0, NaN, undefined as never]) expect(() => new RunHost({ ...o, port })).toThrow(/포트/);
  });
});

describe('요청의 모양', () => {
  it('JSON이 아니거나, 너무 크거나, 모양이 틀리면 제어기에 가지 않는다', async () => {
    const { d, agent } = await driving(plan);
    const headers = { 'x-qav-agent': d.agentToken };
    const post = async (path: string, o: { raw?: string; headers?: Record<string, string> }) => (await send(d.port, 'POST', `/agent/${path}`, { ...o, headers: { ...headers, ...o.headers } })).status;
    expect(await post('snapshot', { raw: '{}', headers: { 'content-type': 'text/plain' } })).toBe(400);
    expect(await post('snapshot', { raw: '{' })).toBe(400);
    expect(await post('act', { raw: JSON.stringify({ request: { say: 'a'.repeat(70_000) } }) })).toBe(413);
    expect(await post('plan', { raw: JSON.stringify({ plan: 'a'.repeat(1_100_000) }) })).toBe(413);
    for (let i = 0; i < 20; i++) expect(await post('snapshot', { raw: ' '.repeat(2_000_000) })).toBe(413); // 답을 읽기 전에 끊기지 않는다
    for (const [path, body] of [
      ['act', []], ['act', {}], ['act', { request: 'x' }], ['act', { request: null }], ['check', { caseId: '1', index: '0' }],
      ['check', { caseId: 1, index: 0 }], ['snapshot', { x: 1 }], ['human', {}], ['start', { config: [] }], ['plan/wait', { timeoutMs: 'x' }],
    ] as const) {
      expect([path, (await agent(path, body)).body.code]).toEqual([path, 'bad_request']);
    }
    expect((await agent('plan', { plan: { ...plan, title: 'a'.repeat(100_000) } })).body.code).toBe('bad_request');
    expect(types().filter((t) => t === 'action_requested')).toEqual([]);
  });

  it('없는 경로와 이름이 이상한 스크린샷을 거절한다', async () => {
    const { d, agent, ui } = await driving(plan);
    await agent('act', { request: click });
    expect((await ui('shot/a1.png')).headers['content-type']).toBe('image/png');
    expect((await ui('shot/a9.png')).status).toBe(404);
    symlinkSync(join(homeDir(), 'daemon.json'), join(runDir((await ui('state')).body.runId), 'a8.png'));
    expect((await ui('shot/a8.png')).status).toBe(404);
    for (const name of ['../daemon.json', '..%2f..%2fdaemon.json', 'events.jsonl', 'a1.png/..', 'a1.png%00']) expect([name, (await ui(`shot/${name}`)).status]).toEqual([name, 400]);
    for (const path of ['/../daemon.json', '/daemon.json', '/', '/constructor.js', '/ui.map']) expect((await send(d.port, 'GET', path)).status).toBe(404);
    for (const path of ['approve', '__proto__', 'constructor', 'toString']) expect((await agent(path)).status).toBe(404);
  });

  it('오류 응답에 등록된 비밀값이나 브라우저의 원문이 들어 있지 않다', async () => {
    const { agent, engine } = await driving(plan);
    engine().performError = new Error(`page.fill: ${SECRET} at http://127.0.0.1/?token=abc`);
    engine().snapshotError = engine().performError;
    for (const reply of [await agent('act', { request: click }), await agent('snapshot', {}), await agent('check', { caseId: SECRET, index: 0 })]) {
      expect(reply.text).not.toMatch(/S3cret|page\.fill|token|abc/);
    }
  });

  it('예상하지 못한 오류는 500과 정해진 문구로 답한다', async () => {
    const { d, agent } = await driving(plan);
    vi.spyOn(d.host.current()!, 'snapshot').mockRejectedValue(new Error(`안쪽 ${SECRET}`));
    expect(await agent('snapshot', {})).toMatchObject({ status: 500, body: { code: 'internal', message: '도구 안에서 오류가 났습니다' } });
  });
});

describe('기다리는 호출', () => {
  it('다시 불러도 같은 청이 쌓이지 않고 답을 잃지 않는다', async () => {
    const { agent, ui } = await driving(plan);
    for (let i = 0; i < 3; i++) expect((await agent('human', { ask: '캡차 풀기' })).body).toEqual({ status: 'waiting' });
    await ui('human', { outcome: 'done' });
    expect((await agent('human', { ask: '캡차 풀기' })).body).toEqual({ status: 'answered', outcome: 'done' });
    for (let i = 0; i < 3; i++) expect((await agent('done', { note: '끝' })).body).toEqual({ status: 'waiting' });
    await ui('finalize', {});
    expect((await agent('done', { note: '끝' })).body).toMatchObject({ status: 'finalized', phase: 'finalized' });
    expect(types().filter((t) => t === 'human_requested')).toHaveLength(1);
    expect(types().filter((t) => t === 'agent_done')).toHaveLength(1);
  });

  it('명령이 끊긴 사이에 사람이 답하면, 다시 불렀을 때 그 답을 준다', async () => {
    const { d, agent, ui } = await driving(plan, { holdMs: 5000 });
    const cut = new AbortController();
    const waiting = agent('human', { ask: '캡차 풀기' }, cut.signal).catch(() => 'cut');
    await expect.poll(types).toContain('human_requested');
    cut.abort();
    expect(await waiting).toBe('cut');
    await sleep(50); // 끊긴 것이 서버에 닿을 틈
    await ui('human', { outcome: 'cannot' });
    expect((await agent('human', { ask: '캡차 풀기' })).body).toEqual({ status: 'answered', outcome: 'cannot' });
    expect(d.host.current()!.view().humanTurns).toHaveLength(1);
    // 받은 뒤에 같은 일을 청하면 새로 청한다
    expect((await agent('human', { ask: '캡차 풀기', timeoutMs: 10 })).body).toEqual({ status: 'waiting' });
    expect(d.host.current()!.view().humanTurns).toHaveLength(2);
  });

  it('일시중지 중에는 정한 시간만 기다리고, 청을 만들지 않은 채 아직이라고 답한다', async () => {
    const { d, agent, ui } = await driving(plan, { holdMs: 5000 });
    await ui('pause', {});
    expect((await agent('human', { ask: '캡차 풀기', timeoutMs: 30 })).body).toEqual({ status: 'waiting' });
    expect(d.host.current()!.view().humanTurns).toEqual([]);
    expect((await agent('done', { timeoutMs: 30 })).body).toEqual({ status: 'waiting' });
  });

  it('승인 기다림은 정한 만큼만 붙들고, 그 사이의 승인은 바로 알린다', async () => {
    const { agent, ui } = await daemon({ holdMs: 2000 });
    await agent('start', { config });
    await agent('plan', { plan });
    expect((await agent('plan/wait', { timeoutMs: 20 })).body).toEqual({ status: 'waiting' });
    const waiting = agent('plan/wait', {});
    await sleep(20);
    await ui('approve', { revision: 1 });
    expect((await waiting).body).toEqual({ status: 'approved' });
  });

  it('에이전트의 연결이 끊기면 기다리던 액션을 취소한다', async () => {
    const { agent, ui, engine } = await driving(plan);
    await ui('pause', {});
    const cut = new AbortController();
    const acting = agent('act', { request: click }, cut.signal).catch(() => 'cut');
    await sleep(50);
    cut.abort();
    expect(await acting).toBe('cut');
    await expect.poll(types).toContain('action_blocked');
    await ui('resume', {});
    await sleep(20);
    expect(engine().inputs).toEqual([]);
    expect(types().filter((t) => t === 'action_requested')).toHaveLength(1);
    expect((await agent('act', { request: click })).body.ok).toBe(true);
  });
});

describe('화면 쪽', () => {
  it('승인 뒤 /ui/events로 phase가 running인 상태가 오고, 끊으면 더 듣지 않는다', async () => {
    const { d, agent, ui } = await daemon();
    await agent('start', { config });
    await agent('plan', { plan });
    let seen = '';
    const req = request({ host: '127.0.0.1', port: d.port, path: '/ui/events', headers: { 'x-qav-ui': d.uiToken } }, (res) => res.on('data', (c: Buffer) => (seen += c.toString()))).end();
    req.on('error', () => {});
    await expect.poll(() => seen).toContain('"phase":"awaiting_approval"');
    await ui('approve', { revision: 1 });
    await expect.poll(() => seen).toContain('"phase":"running"');
    req.destroy();
  });

  it('일시중지, 재개, 되돌려 보내기, 판정, 멈춤이 된다', async () => {
    const { agent, ui } = await daemon();
    expect((await ui('state')).body).toBeNull();
    await agent('start', { config });
    await agent('plan', { plan });
    await ui('return', { memo: '케이스를 더' });
    expect((await agent('plan/wait', {})).body).toEqual({ status: 'returned', memo: '케이스를 더' });
    expect((await agent('plan', { plan })).body).toEqual({ revision: 2 });
    await ui('approve', { revision: 2 });
    await ui('pause', {});
    expect((await ui('state')).body.phase).toBe('paused');
    await ui('resume', {});
    expect((await ui('judge', { caseId: '2', index: 0, verdict: 'pass', memo: '' })).body).toEqual({ ok: true });
    await ui('stop', {});
    expect((await agent('act', { request: click })).body.code).toBe('stopped');
  });
});

describe('주행의 처음과 끝', () => {
  it('끝나지 않은 주행이 있으면 새로 열지 않고, 멈춘 뒤에는 연다', async () => {
    const { agent, ui, engines } = await daemon();
    const first = (await agent('start', { config })).body.runId;
    expect((await agent('start', { config })).body.code).toBe('unfinished_run');
    await ui('stop', {});
    const second = await agent('start', { config });
    expect(second.status).toBe(200);
    expect(second.body.runId).not.toBe(first);
    expect(engines).toHaveLength(2);
  });

  it('브라우저가 뜨는 사이에 멈추면 start는 성공이 아니라 stopped다', async () => {
    const engine = new FakeEngine();
    let launched = () => {};
    engine.launch = () => new Promise((done) => void (launched = done));
    const { agent, ui, d } = await daemon({ engineFor: () => engine });
    const starting = agent('start', { config });
    await expect.poll(() => d.host.current()).not.toBeNull();
    await ui('stop', {});
    launched();
    expect((await starting).body).toMatchObject({ code: 'stopped' });
    expect((await agent('status')).body).toMatchObject({ phase: 'stopped' });
  });

  it('상태를 만들지 못해도 사건 흐름 때문에 죽지 않는다', async () => {
    const { d, ui } = await driving(plan);
    const run = d.host.current()!;
    const req = request({ host: '127.0.0.1', port: d.port, path: '/ui/events', headers: { 'x-qav-ui': d.uiToken } }, (res) => res.resume());
    req.on('error', () => {}).end();
    const died = vi.fn();
    process.prependOnceListener('uncaughtException', died);
    const view = vi.spyOn(run, 'view').mockImplementation(() => { throw new Error('읽지 못함'); });
    run.pause();
    await expect.poll(() => view.mock.calls.length).toBeGreaterThan(0);
    await sleep(20);
    view.mockRestore();
    process.off('uncaughtException', died);
    expect(died).not.toHaveBeenCalled();
    expect((await ui('state')).body.phase).toBe('paused');
    req.destroy();
  });

  it('같은 초에 연 주행도 연 순서대로 늘어선다', async () => {
    const { agent, ui } = await daemon();
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) {
      ids.push((await agent('start', { config })).body.runId);
      await ui('stop', {});
    }
    expect([...ids].sort()).toEqual(ids);
  });

  it('열린 주행이 없으면 no_run이고, 상태는 null이다', async () => {
    const { agent } = await daemon();
    expect((await agent('status')).body).toBeNull();
    expect((await agent('snapshot', {})).body.code).toBe('no_run');
    expect((await agent('report')).body.code).toBe('no_run');
  });

  it('브라우저를 띄우지 못하면 까닭을 알리고, 다시 열 수 있다', async () => {
    const { agent, engines } = await daemon({});
    const { FakeEngine } = await import('../../src/engine/fake.js');
    const launch = vi.spyOn(FakeEngine.prototype, 'launch').mockRejectedValueOnce(new Error('안 뜸'));
    expect((await agent('start', { config })).body).toEqual({ code: 'engine', message: '전용 브라우저를 띄우지 못했습니다' });
    expect((await agent('status')).body).toMatchObject({ state: 'ended', stopReason: 'launch_failed' });
    launch.mockRestore();
    expect((await agent('start', { config })).status).toBe(200);
    expect(engines).toHaveLength(2);
  });

  it('멈춘 주행과 마무리한 주행에서도 보고서의 자리를 돌려준다', async () => {
    const { agent, ui, engine } = await driving(plan);
    engine().checkResult = { ok: false, actual: '없음' };
    await agent('check', { caseId: '1', index: 0 });
    await agent('check', { caseId: '2', index: 0 });
    await ui('stop', {});
    const { status, body } = await agent('report');
    expect(status).toBe(200);
    expect(body).toMatchObject({ phase: 'stopped', ended: true, report: join(body.runDir, 'report.md'), notionUrl: null });
    expect(body.images.map((i: { caption: string }) => i.caption)).toEqual(['[1] 로그인 - 실패: 환영', '[2] 보기 - 사람 판단: 보기 좋음']);
    for (const { file } of body.images) expect(statSync(file).isFile()).toBe(true);
    expect(readFileSync(body.report, 'utf8')).toContain('**중단됨**');
  });

  it('승인 대기 중에 서버를 닫았다 다시 띄우면 이어서 승인할 수 있다', async () => {
    const first = await daemon();
    await first.agent('start', { config });
    await first.agent('plan', { plan });
    await first.close();
    const { agent, ui, engine } = await daemon();
    expect((await ui('state')).body.phase).toBe('awaiting_approval');
    await ui('approve', { revision: 1 });
    expect((await agent('act', { request: click })).body.ok).toBe(true);
    expect(engine().inputs).toHaveLength(1);
  });

  it('주행 중에 죽었다 뜨면 멈춘 것으로 닫히고 새로 열 수 있다', async () => {
    const first = await driving(plan);
    await first.agent('act', { request: fillSecret });
    await first.close();
    const { agent, engines } = await daemon();
    expect((await agent('status')).body).toMatchObject({ state: 'ended', phase: 'stopped', stopReason: 'restarted' });
    expect((await agent('report')).status).toBe(200);
    expect(engines[0]!.calls).toEqual([]);
    expect((await agent('start', { config })).status).toBe(200);
  });

  it('마지막 기록이 깨져 있어도 뜨고 새로 열 수 있다', async () => {
    mkdirSync(runDir('20990101-000000-abcdef'), { recursive: true });
    writeFileSync(join(runDir('20990101-000000-abcdef'), 'events.jsonl'), '깨짐\n{}\n');
    const { agent } = await daemon();
    expect((await agent('status')).body).toBeNull();
    expect((await agent('start', { config })).status).toBe(200);
  });

  it('데이터 폴더마다 데몬은 하나다', async () => {
    const { close } = await daemon();
    await expect(startDaemon({ panel: false })).rejects.toThrow(/이미/);
    await close();
    await (await daemon()).close();
    expect(readdirSync(homeDir()).filter((f) => f.startsWith('daemon'))).toEqual([]);
  });
});
