import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { homeDir, runDir } from '../../src/core/paths.js';
import { Redactor } from '../../src/core/redact.js';
import { MemorySecretStore } from '../../src/core/secrets.js';
import type { RunConfig, RunEvent, RunEventBody } from '../../src/core/types.js';
import { setUnattended, unattendedSince } from '../../src/core/unattended.js';
import { previousList, reviewOf, withoutListOf } from '../../src/daemon/coverage.js';
import type { BoardRow, CoverageChange, Scope } from '../../src/daemon/coverage.js';
import { RunHost } from '../../src/daemon/host.js';
import { listRuns, MAX_READ, MAX_SEEN, readBoard, readDigests } from '../../src/daemon/past.js';
import { RunController } from '../../src/daemon/run.js';
import { EngineError } from '../../src/engine/engine.js';
import { FakeEngine } from '../../src/engine/fake.js';
import { buildReport } from '../../src/report/build.js';
import { approved, click, code, fillSecret, isolateHome, options, plan, SECRET, setup, sleep, tempDir } from './helpers.js';
import { act, approve, check, did, DONE, HUMAN, kase, listOf, planOf, writeRun } from './runs.js';
import { config, daemon } from './server-helpers.js';

isolateHome();
beforeEach(() => setUnattended(true));
const ALONE = { unattended: true } as const;
const alone = (over: Partial<RunConfig> = {}) => setup(0, { ...ALONE, ...over });
/** 계획서까지 낸 무인 주행 */
const going = (over: Partial<RunConfig> = {}) => {
  const s = alone(over);
  s.run.submitPlan(plan);
  return s;
};
const eventsOf = (runId: string): RunEvent[] => readFileSync(join(runDir(runId), 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as RunEvent);

describe('울타리 1: 이 컴퓨터의 주소만', () => {
  it.each(['127.0.0.1', '127.8.9.1', '[::1]', 'localhost', 'app.localhost'])('%s는 된다', (host) => {
    expect(() => alone({ hosts: [host] })).not.toThrow();
  });

  it.each([
    'app.example.com', '*.example.com', '*.localhost', '*.app.localhost', '0.0.0.0', '[::]', '[::ffff:7f00:1]', '[::7f00:1]', '10.0.0.1', '192.168.0.2', '[::2]',
    'localhost.example.com', '127.0.0.1.example.com', 'notlocalhost', 'LOCALHOST',
  ])('%s는 안 된다', (host) => {
    for (const hosts of [[host], ['127.0.0.1', host]]) expect(() => alone({ hosts })).toThrow(/주행 설정이 틀렸습니다/);
    expect(existsSync(runDir('r1'))).toBe(false);
  });

  it('데몬에 바로 보내도 거절하고, 아무것도 남기지 않는다', async () => {
    const s = await daemon();
    const r = await s.agent('start', { config: { ...config, hosts: ['app.example.com'], unattended: true } });
    expect(r).toMatchObject({ status: 409, body: { code: 'bad_request' } });
    expect(existsSync(join(homeDir(), 'runs'))).toBe(false);
    expect((await s.agent('status')).body).toBeNull();
  });

  it('이 컴퓨터의 화면에 끼워진 목록 밖의 틀에는 입력하지 않는다', async () => {
    const { run, engine, events } = going();
    engine.frameUrl = 'https://pay.example.org/frame';
    await expect(run.act(click)).rejects.toEqual(code('host'));
    expect(engine.inputs).toEqual([]);
    expect(events().at(-1)).toMatchObject({ type: 'action_blocked', reason: 'host' });
    engine.frameUrl = 'http://127.0.0.1/frame';
    expect((await run.act(click)).ok).toBe(true);
  });

  it('엔진에게 목록 밖의 틀을 쓰지 말라고 알린다', async () => {
    const { run, engine } = going();
    const perform = vi.spyOn(engine, 'perform');
    await run.act(click);
    expect(perform.mock.calls[0]![1]).toMatchObject({ listedFramesOnly: true });
  });
});

describe('울타리 2: 비밀값', () => {
  it('이름으로도, 글에 등록된 값이 들어 있어도 넣지 않는다. 실패로 남지 않는다', async () => {
    const { run, engine, events } = going();
    for (const request of [fillSecret, { ...fillSecret, secretName: undefined, text: `앞 ${SECRET}` }, { ...fillSecret, secretName: '없는-이름' }]) {
      await expect(run.act(request)).rejects.toEqual(code('unattended'));
    }
    expect(engine.inputs).toEqual([]);
    expect(events().some((e) => e.type === 'action_requested')).toBe(false);
    expect((await run.act({ ...fillSecret, secretName: undefined, text: '홍길동' })).ok).toBe(true);
  });
});

describe('울타리 3과 옵션', () => {
  it('파일 올리기 폴더를 받지 않는다', () => {
    const uploadDir = tempDir();
    expect(() => alone({ uploadDir })).toThrow(/uploadDir/);
  });

  it('창 없이 띄우는 것은 무인 주행에서만 되고, 두 값은 true만 받는다', () => {
    expect(() => setup(0, { headless: true })).toThrow(/headless/);
    expect(() => alone({ headless: true })).not.toThrow();
    for (const over of [{ unattended: false }, { unattended: 'yes' }, { unattended: null }, { unattended: true, headless: false }]) {
      expect(() => setup(0, over as unknown as Partial<RunConfig>), JSON.stringify(over)).toThrow(/true/);
    }
  });
});

/** 데몬에 무인 주행을 청한다 */
const ask = (s: Awaited<ReturnType<typeof daemon>>, over: object = {}) => s.agent('start', { config: { ...config, ...ALONE, ...over } });
const REFUSED = { status: 409, body: { code: 'unattended' } };

describe('울타리 4: 사람이 켜는 것', () => {
  it('처음에는 꺼져 있어 거절하고, 사람에게 켜 달라고 청하라고 알린다. 켜면 열리고 끄면 다시 거절한다. 사람이 승인하는 주행은 꺼도 열린다', async () => {
    vi.stubEnv('QAV_HOME', tempDir());
    expect(unattendedSince()).toBeUndefined();
    const s = await daemon();
    const refused = await ask(s);
    expect(refused).toMatchObject(REFUSED);
    expect(refused.body.message).toContain('qav unattended on');
    expect(existsSync(join(homeDir(), 'runs'))).toBe(false);
    setUnattended(true);
    setUnattended(true); // 두 번 켜도 된다
    expect((await ask(s)).status).toBe(200);
    await s.agent('done', {});
    setUnattended(false);
    setUnattended(false);
    expect(await ask(s)).toMatchObject(REFUSED);
    expect((await s.agent('start', { config })).status).toBe(200);
  });

  it('켠 표시는 보통 파일일 때만 본다. 링크, 폴더, 볼 수 없는 자리는 꺼진 것이다', () => {
    const mark = join(homeDir(), 'unattended-on');
    const file = join(tempDir(), 'x');
    writeFileSync(file, '');
    expect(unattendedSince()).toBeTypeOf('number');
    rmSync(mark);
    symlinkSync(file, mark);
    expect(unattendedSince()).toBeUndefined();
    rmSync(mark);
    mkdirSync(mark);
    expect(unattendedSince()).toBeUndefined();
    vi.stubEnv('QAV_HOME', file); // 폴더가 아니라 볼 수 없다
    expect(unattendedSince()).toBeUndefined();
  });

  it('에이전트의 길로는 바꿀 수 없다', async () => {
    const s = await daemon();
    setUnattended(false);
    for (const path of ['unattended', 'unattended/on', 'unattended-on', 'approve', 'finalize']) expect((await s.agent(path, {})).status, path).toBe(404);
    expect((await s.agent('start', { config: { ...config, ...ALONE }, unattended: true })).status).toBe(409);
    expect(unattendedSince()).toBeUndefined();
  });
});

describe('사람이 멈춘 뒤에는 무인 주행으로 이어 가지 못한다', () => {
  /** 사람이 승인하는 주행을 열어 승인까지 한다 */
  const attended = async (s: Awaited<ReturnType<typeof daemon>>) => {
    await s.agent('start', { config });
    await s.agent('plan', { plan });
    await s.ui('approve', { revision: 1 });
  };
  const turnOnAgain = async () => (await sleep(5), setUnattended(true));

  it.each([
    ['사람이 승인한 주행', attended],
    ['승인하기 전의 주행', async (s) => void (await s.agent('start', { config }))],
    ['무인 주행', async (s) => void (await ask(s))],
  ] as [string, typeof attended][])('%s을 사람이 멈췄으면, 도구를 다시 띄워도 거절하고 다른 주행을 열어 비켜 가지도 못한다. 사람이 다시 켜면 열린다', async (_what, begin) => {
    const s = await daemon();
    await begin(s);
    await s.ui('stop', {});
    const refused = await ask(s);
    expect(refused).toMatchObject(REFUSED);
    expect(refused.body.message).toMatch(/사람이 마지막 주행을 멈췄습니다.*qav unattended on/);
    await s.close();
    const again = await daemon();
    expect(await ask(again)).toMatchObject(REFUSED);
    // 승인받지 않은 주행이 사이에 끼어도 풀리지 않는다
    await again.agent('start', { config });
    again.engine().closeWindow();
    expect((await again.agent('status')).body).toMatchObject({ phase: 'stopped', stopReason: 'browser_closed' });
    expect(await ask(again)).toMatchObject(REFUSED);
    await turnOnAgain();
    expect((await ask(again)).status).toBe(200);
  });

  it('사람이 승인한 주행을 한 번 돌면 열린다', async () => {
    const s = await daemon();
    await attended(s);
    await s.ui('stop', {});
    await attended(s);
    s.engine().closeWindow();
    expect((await ask(s)).status).toBe(200);
  });

  it('브라우저가 닫히거나 도구가 다시 떠서 멈춘 것은 막지 않는다', async () => {
    const s = await daemon();
    await ask(s);
    s.engine().closeWindow();
    expect((await ask(s)).status).toBe(200);
    await s.close();
    const again = await daemon();
    expect((await again.agent('status')).body).toMatchObject({ stopReason: 'restarted' });
    expect((await ask(again)).status).toBe(200);
  });

  it('마지막 기록을 읽을 수 없으면 사람이 멈췄을 수 있으므로 거절한다. 그 뒤에 사람이 켰으면 연다', async () => {
    const s = await daemon();
    const { runId } = (await ask(s)).body as { runId: string };
    await s.agent('done', {});
    await s.close();
    await sleep(5);
    writeFileSync(join(runDir(runId), 'events.jsonl'), '깨진 줄\n{}\n');
    const again = await daemon();
    expect((await ask(again)).body.message).toContain('읽지 못해');
    await turnOnAgain();
    expect((await ask(again)).status).toBe(200);
  });

  it('멈춘 것을 기록하지 못했어도 거절한다', async () => {
    const s = await daemon();
    await ask(s);
    const run = s.d.host.current()! as unknown as { o: { log: { append(): void } }; book: { log: { append(): void } } };
    vi.spyOn(run.book.log, 'append').mockImplementation(() => { throw new Error('디스크가 참'); });
    await s.ui('stop', {});
    expect(await ask(s)).toMatchObject(REFUSED);
  });
});

describe('울타리 5: 비밀값을 맞혀 보는 길', () => {
  const guess = { ...fillSecret, secretName: undefined, text: `앞 ${SECRET}` };

  it('거절할 때마다 값 없이 남기고, 글에 든 것이 30번이면 주행을 닫는다. 이름으로 시킨 것은 맞히는 것이 아니라 세지 않는다', async () => {
    const { run, events, engine } = going();
    for (let i = 0; i < 40; i++) await expect(run.act(fillSecret)).rejects.toEqual(code('unattended'));
    for (let i = 0; i < 28; i++) await expect(run.act(guess)).rejects.toEqual(code('unattended'));
    expect(run.view().phase).toBe('running');
    await expect(run.act(guess)).rejects.toEqual(code('stopped')); // 낸 계획서 한 번과 합쳐 서른 번째
    await expect(run.act(guess)).rejects.toEqual(code('stopped'));
    expect(run.view()).toMatchObject({ phase: 'stopped', stopReason: 'secret_refused', secretsRefused: 69 });
    expect(events().filter((e) => e.type === 'secret_refused').slice(-2)).toEqual([{ at: expect.any(String), type: 'secret_refused', caseId: '1' }, { at: expect.any(String), type: 'secret_refused', caseId: '1' }]);
    expect(readFileSync(join(runDir('r1'), 'events.jsonl'), 'utf8')).not.toContain(SECRET);
    expect(engine.inputs).toEqual([]);
  });

  it('비밀값 거절로 닫힌 뒤에는, 거절만 센 수가 서른 번이 안 돼도 사람이 다시 켜기 전에는 열지 않는다', async () => {
    const s = await daemon();
    await ask(s);
    for (let i = 0; i < 10; i++) await s.agent('plan', { plan: { title: 'x' } });
    await s.agent('plan', { plan });
    for (let i = 0; i < 19; i++) await s.agent('act', { request: guess });
    expect((await s.agent('status')).body).toMatchObject({ phase: 'stopped', stopReason: 'secret_refused' });
    expect(await ask(s)).toMatchObject({ status: 409, body: { code: 'unattended', message: expect.stringMatching(/비밀값이 든 글을 거듭 거절/) } });
    await sleep(100); // 한꺼번에 쌓은 사건의 시각은 1ms씩 밀려 지금보다 앞서 있을 수 있다
    setUnattended(true);
    expect((await ask(s)).status).toBe(200);
  });

  it('주행을 나눠 맞혀도 이어서 세고, 서른 번이면 사람이 다시 켜기 전에는 열지 않는다. 계획서에 든 것도 센다', async () => {
    const s = await daemon();
    const secretPlan = { ...plan, title: SECRET };
    for (let i = 0; i < 2; i++) {
      expect((await ask(s)).status).toBe(200);
      for (let j = 0; j < 10; j++) expect((await s.agent('plan', { plan: secretPlan })).status).toBe(409);
      await s.agent('plan', { plan });
      for (let j = 0; j < 5; j++) await s.agent('act', { request: guess });
      await s.agent('done', {});
    }
    expect((await ask(s)).body.message).toMatch(/비밀값이 든 글을 거듭 거절/);
    await sleep(100); // 한꺼번에 쌓은 사건의 시각은 1ms씩 밀려 지금보다 앞서 있을 수 있다
    setUnattended(true);
    expect((await ask(s)).status).toBe(200);
  });
});

describe('울타리 6: 프로필', () => {
  it('이름이 같아도 사람의 프로필 폴더를 쓰지 않는다', async () => {
    const s = await daemon();
    const dirs: string[] = [];
    vi.spyOn(FakeEngine.prototype, 'launch').mockImplementation(async (o) => void dirs.push(o.profileDir));
    await ask(s);
    await s.agent('done', {});
    await s.agent('start', { config });
    expect(dirs).toEqual([join(homeDir(), 'profiles-unattended', 'default'), join(homeDir(), 'profiles', 'default')]);
    vi.restoreAllMocks();
  });

  it('엔진에게 무인 주행임을 알려 폼을 더 막게 한다. 사람이 보는 주행이면 알리지 않는다', async () => {
    for (const make of [alone, setup]) {
      const s = make();
      const launch = vi.spyOn(s.engine, 'launch');
      await s.run.launch({ profileDir: tempDir(), headless: true });
      expect(launch.mock.calls[0]![0].unattended).toBe(s.config.unattended);
      rmSync(runDir('r1'), { recursive: true });
    }
  });
});

describe('승인된 계획 없이 닫는 것', () => {
  it('계획서가 서른 번 거절돼도 qav done으로 닫고 새 주행을 열 수 있다. 마무리가 아니라 멈춤으로 남는다', async () => {
    const s = await daemon();
    const { runId } = (await ask(s)).body as { runId: string };
    for (let i = 0; i < 30; i++) await s.agent('plan', { plan: { title: 'x' } });
    expect((await s.agent('plan', { plan })).body.message).toMatch(/30번.*qav done/);
    expect((await s.agent('act', { request: click })).body).toMatchObject({ code: 'not_approved', message: expect.not.stringContaining('사람이') });
    expect((await ask(s)).body).toMatchObject({ code: 'unfinished_run', message: expect.stringContaining('qav done') });
    for (let i = 0; i < 2; i++) expect((await s.agent('done', { note: '계획서를 고치지 못함' })).body).toMatchObject({ status: 'closed', phase: 'stopped', stopReason: 'no_plan', unattended: true, report: expect.any(String) });
    expect(eventsOf(runId).at(-1)).toMatchObject({ type: 'stopped', reason: 'no_plan', note: '계획서를 고치지 못함' });
    expect(s.d.host.current()!.view().agentNote).toBe('계획서를 고치지 못함');
    expect(eventsOf(runId).filter((e) => e.type === 'stopped')).toHaveLength(1);
    expect((await ask(s)).status).toBe(200);
  });

  it('사람이 승인하는 주행은 승인 전에 에이전트가 닫지 못한다', () => {
    const { run } = setup();
    expect(() => run.agentDone()).toThrow(/사람이 계획서를 승인해야/);
    run.submitPlan(plan);
    expect(() => run.agentDone()).toThrow(/사람이 계획서를 승인해야/);
    expect(run.view().phase).toBe('awaiting_approval');
  });
});

describe('무인 주행의 흐름', () => {
  it('낸 계획서를 도구가 바로 승인하고 그렇게 적는다. 다시 내도 같고 횟수의 상한도 같다', async () => {
    const { run, events } = alone({ coverage: listOf('maple', ['1']) });
    expect(run.submitPlan(plan)).toEqual({ revision: 1 });
    expect(await run.waitPlan(0)).toEqual({ status: 'approved' });
    expect(events().at(-1)).toMatchObject({ type: 'plan_approved', revision: 1, by: 'tool', listUnconfirmed: true });
    for (let i = 2; i <= 30; i++) run.submitPlan(plan);
    expect(run.view().approvedRevision).toBe(30);
    expect(() => run.submitPlan(plan)).toThrow(/30번/);
    expect(() => run.submitPlan(plan)).toThrow(/30번/);
  });

  it('사람이 승인한 주행의 승인 사건에는 그런 표시가 없고, 스스로 승인하거나 마무리하지 않는다', async () => {
    const s = setup();
    s.run.submitPlan(plan);
    expect(await s.run.waitPlan(0)).toEqual({ status: 'timeout' });
    s.run.approve(1);
    expect(s.events().at(-1)).toEqual({ at: expect.any(String), type: 'plan_approved', revision: 1 });
    s.run.agentDone();
    expect(await s.run.waitFinalized(0)).toEqual({ finalized: false });
    expect(s.run.status()).not.toHaveProperty('unattended');
    expect(await s.run.report()).not.toHaveProperty('unattended');
  });

  it('틀린 계획서는 승인하지 않는다', () => {
    const { run } = alone();
    expect(() => run.submitPlan({ title: 'x' })).toThrow();
    expect(run.view()).toMatchObject({ phase: 'awaiting_plan', approvedRevision: 0 });
  });

  it('사람 차례는 기다리지 않고 사람이 없다고 답한다. 한 것으로 치지 않고 청한 것은 남는다', async () => {
    const { run, engine } = going();
    await run.launch({ profileDir: tempDir(), headless: true });
    const ask = async () => {
      expect(await run.requestHuman('눌러 주세요', { caseId: '1', step: 0 })).toBe(true);
      return run.waitHuman(60_000);
    };
    expect(await ask()).toEqual({ status: 'answered', outcome: 'absent' });
    expect(await ask()).toEqual({ status: 'answered', outcome: 'absent' });
    const view = run.view();
    expect(view.phase).toBe('running');
    expect(view.humanTurns).toMatchObject([{ ask: '눌러 주세요', outcome: 'absent', caseId: '1', step: 0, endedAt: expect.any(String) }]);
    expect(view.cases[0]!.marks).toEqual([]);
    // 사람이 만진 것이 아니므로, 그 뒤의 일은 가리지 않고 남긴다
    engine.dialog({ type: 'alert', message: '화면이 띄운 글', handled: 'dismissed' });
    expect(run.view().dialogs[0]).toMatchObject({ message: '화면이 띄운 글' });
    expect(run.view().dialogs[0]).not.toHaveProperty('turn');
    expect((await run.act(click)).ok).toBe(true);
  });

  it('사람이 없다고 답한 것은 판단할 장면을 낡게 하지 않는다', async () => {
    const { run } = going();
    await run.check('2', 0);
    await new Promise((r) => setTimeout(r, 5));
    await run.requestHuman('봐 주세요');
    expect(run.view().cases[1]!.expectations[0]).not.toHaveProperty('turnsSince');
  });

  it('끝냈다고 하면 도구가 바로 마무리한다. 사람이 판단할 것은 판단 대기로 남고 통과로 세지 않는다', async () => {
    const { run, events } = going();
    await run.act({ ...click, caseId: '2', step: 0 });
    await run.check('2', 0);
    await run.endCase('2');
    run.agentDone('메모');
    expect(await run.waitFinalized(0)).toEqual({ finalized: true });
    expect(events().slice(-2)).toMatchObject([{ type: 'agent_done' }, { type: 'finalized', by: 'tool' }]);
    expect(run.view().cases[1]).toMatchObject({ result: 'needs_human' });
    run.agentDone(); // 다시 불러도 된다
    const { markdown } = await buildReport(run.view(), new Redactor(new MemorySecretStore()), runDir('r1'));
    expect(markdown.split('\n').slice(1, 4).join('\n')).toContain('**무인 주행: 사람이 계획서를 승인하지 않았습니다**');
    expect(markdown).toContain('무인 주행이라 판단하지 않음');
    expect(await run.report()).toMatchObject({ unattended: true });
    expect(run.status()).toMatchObject({ unattended: true });
  });

  it('사람이 패널에서 일시중지하고 멈출 수 있다', async () => {
    const { run, engine } = going();
    run.pause();
    const waiting = run.act(click);
    await new Promise((r) => setTimeout(r, 20));
    expect(engine.inputs).toEqual([]);
    run.resume();
    expect((await waiting).ok).toBe(true);
    run.stop();
    await expect(run.act(click)).rejects.toEqual(code('stopped'));
    expect(() => run.submitPlan(plan)).toThrow(/멈췄습니다/);
    expect(() => run.agentDone()).toThrow(/멈췄습니다/);
    expect(run.view().phase).toBe('stopped');
  });

  it('도구가 다시 떠서 되살릴 때, 어느 단계였든 새 주행을 열 수 있게 끝난다', () => {
    const o = options(0, ALONE);
    new RunController(o);
    expect(RunController.restore(o).glance.phase).toBe('stopped');
    const again = options(0, ALONE);
    const write = (runId: string, events: RunEventBody[]) => {
      mkdirSync(runDir(runId), { recursive: true });
      const first: RunEventBody = { type: 'run_started', runId, config: again.config };
      writeFileSync(join(runDir(runId), 'events.jsonl'), [first, ...events].map((e, i) => `${JSON.stringify({ at: new Date(i * 1000).toISOString(), ...e })}\n`).join(''));
    };
    const restored = (runId: string, events: RunEventBody[]) => {
      write(runId, events);
      return RunController.restore({ ...again, runId, log: new (o.log.constructor as typeof import('../../src/core/events.js').EventLog)(join(runDir(runId), 'events.jsonl')) }).glance.phase;
    };
    // 낸 것과 승인한 것 사이에 꺼졌으면 승인하지 않는다
    expect(restored('r2', [{ type: 'plan_submitted', plan: planOf(kase('1')), revision: 1 }])).toBe('stopped');
    expect(restored('r3', [...approve(planOf(kase('1'))), { type: 'agent_done' }])).toBe('finalized');
  });
});

describe('데몬에서', () => {
  it('계획서부터 끝까지 화면의 버튼 없이 돌고, 다음 주행을 바로 연다', async () => {
    const s = await daemon();
    for (let i = 0; i < 2; i++) {
      const { runId } = (await s.agent('start', { config: { ...config, ...ALONE } })).body as { runId: string };
      expect((await s.agent('status')).body).toMatchObject({ state: 'active', unattended: true });
      await s.agent('plan', { plan });
      expect((await s.agent('plan/wait', {})).body).toEqual({ status: 'approved' });
      expect((await s.agent('human', { ask: '눌러 주세요' })).body).toEqual({ status: 'answered', outcome: 'absent' });
      expect((await s.agent('done', {})).body).toMatchObject({ status: 'finalized', unattended: true, report: expect.stringContaining('report.md') });
      expect(eventsOf(runId).map((e) => e.type)).toEqual(['run_started', 'plan_submitted', 'plan_approved', 'human_absent', 'agent_done', 'finalized']);
    }
  });

  it('headless면 창 없이 띄우고 패널을 열지 않는다. 아니면 둘 다 연다', async () => {
    const launched: (boolean | undefined)[] = [];
    let panels = 0;
    const host = new RunHost({
      port: 1, secrets: new MemorySecretStore(), dwellMs: 0, headless: false,
      engineFor: () => {
        const engine = new FakeEngine();
        const launch = engine.launch.bind(engine);
        engine.launch = async (o) => (launched.push(o.headless), launch(o));
        return engine;
      },
      openPanel: async () => void panels++, openRecord: async () => {},
    });
    const run = await host.start({ ...config, ...ALONE, headless: true });
    expect([launched, panels]).toEqual([[true], 0]);
    run.stop('browser_closed');
    (await host.start({ ...config, ...ALONE })).stop();
    expect([launched, panels]).toEqual([[true, false], 1]);
    await host.start(config);
    expect([launched, panels]).toEqual([[true, false, false], 2]);
  });
});

const D = (day: number): string => `2026-01-${String(day).padStart(2, '0')}T01:00:00.000Z`;
const board = () => readBoard(new MemorySecretStore());
const maple = (...ids: string[]) => ({ coverage: listOf('maple', ids) });
const done = (day: number, id: string, verdict: 'pass' | 'fail', over: Partial<RunConfig>) => writeRun(D(day), [...approve(planOf(kase(id))), ...did(id, verdict), ...DONE], over);
const rows = (s: Scope): BoardRow[] => [...s.areas.flatMap((a) => a.rows), ...s.extra];

describe('모아 보기', () => {
  it('무인 주행에서 나온 결과와 지난 결과에 표시가 있고, 그 수를 센다. 사람의 주행이 덮으면 없어진다', async () => {
    done(1, '1', 'pass', { ...maple('1', '2'), ...ALONE });
    done(2, '2', 'pass', { ...maple('1', '2'), ...ALONE });
    done(3, '2', 'pass', maple('1', '2'));
    done(4, '9', 'fail', { ...maple('1', '2'), ...ALONE });
    const [s] = (await board()).scopes;
    const of = (id: string) => rows(s!).find((r) => r.id === id)!;
    expect([of('1'), of('2'), of('9')].map((r) => r.last!.unattended ?? false)).toEqual([true, false, true]);
    expect(of('2').history.map((h) => h.unattended ?? false)).toEqual([true, false]);
    expect(s).toMatchObject({ unattended: 2 });
  });

  it('무인 주행의 판단 대기에는 판단하지 않은 까닭을 적는다', async () => {
    writeRun(D(1), [...approve(planOf(kase('1', { expectations: [HUMAN] }))), { type: 'scene_captured', caseId: '1', index: 0 }, { type: 'case_ended', caseId: '1' }, ...DONE], { ...maple('1'), ...ALONE });
    expect(rows((await board()).scopes[0]!)[0]).toMatchObject({ result: 'needs_human', notes: ['무인 주행이라 판단하지 않음'] });
  });

  it('범위는 사람이 승인한 목록으로 센다. 무인 주행이 줄인 목록은 쓰지 않고 알린다. 사람이 승인한 것이 없을 때만 쓰고 그렇다고 적는다', async () => {
    done(1, '1', 'pass', { ...maple('1', '2'), ...ALONE });
    expect((await board()).scopes[0]).toMatchObject({ total: 2, unconfirmed: true });
    done(2, '1', 'pass', maple('1', '2', '3'));
    let [s] = (await board()).scopes;
    expect(s).toMatchObject({ total: 3, approved: { startedAt: D(2) } });
    expect(s).not.toHaveProperty('unconfirmed');
    expect(s).not.toHaveProperty('ignoredList');
    done(3, '4', 'pass', { ...maple('1', '4'), ...ALONE });
    [s] = (await board()).scopes;
    expect(s).toMatchObject({ total: 3, approved: { startedAt: D(2) }, ignoredList: true });
    // 사람이 승인한 적 없는 케이스는 "목록에서 빠짐"이 아니다
    expect(s!.extra).toMatchObject([{ id: '4' }]);
    expect(s!.extra[0]).not.toHaveProperty('dropped');
  });

  it('같은 목록을 쓴 무인 주행이면 다르다고 알리지 않는다', async () => {
    done(1, '1', 'pass', maple('1', '2'));
    done(2, '1', 'pass', { ...maple('1', '2'), ...ALONE });
    expect((await board()).scopes[0]).not.toHaveProperty('ignoredList');
  });

  it('무인 주행을 아무리 많이 열어도 사람이 승인한 주행이 밀려나지 않는다', async () => {
    done(1, '1', 'fail', maple('1'));
    for (let i = 0; i <= MAX_SEEN; i++) writeRun(new Date(Date.parse(D(2)) + i * 60_000).toISOString(), [...approve(planOf(kase('1'))), ...DONE], { coverage: listOf('oak', ['1']), ...ALONE });
    for (let again = 0; again < 2; again++) {
      const b = await board();
      expect(b.scopes.map((s) => s.name)).toContain('maple');
      expect(b).toMatchObject({ older: 1, unread: 0 });
      expect(b.scopes.find((s) => s.name === 'oak')!.runs).toBe(MAX_SEEN);
    }
  });

  const asks = kase('1', { expectations: [HUMAN] });
  const scene = [{ type: 'scene_captured', caseId: '1', index: 0 }, { type: 'case_ended', caseId: '1' }] as const;
  const judged = (verdict: 'pass' | 'fail') => ({ type: 'check_done', caseId: '1', index: 0, verdict, judge: 'human' }) as const;
  const LATER = '그 뒤 무인으로 돎. 판단하지 않아 사람이 판단한 결과를 둠';

  it.each(['pass', 'fail'] as const)('무인 주행의 판단 대기는, 같은 계획을 사람이 판단한 결과(%s)를 덮지 않고 그 뒤에 돌았다고 적는다', async (verdict) => {
    writeRun(D(1), [...approve(planOf(asks)), ...act('1'), ...scene, judged(verdict), ...DONE], maple('1'));
    for (const day of [2, 3]) writeRun(D(day), [...approve(planOf(asks)), ...scene, ...DONE], { ...maple('1'), ...ALONE });
    const [s] = (await board()).scopes;
    const [r] = rows(s!);
    expect(r).toMatchObject({ result: verdict, last: { startedAt: D(1) }, notes: [LATER] });
    expect(r!.history.map((h) => h.result)).toEqual([verdict, 'needs_human', 'needs_human']);
    expect(s).toMatchObject({ unattended: 0, counts: { [verdict]: 1, needs_human: 0 } });
  });

  it('계획이 다르거나, 무인 주행이 실패했거나, 사람의 결과가 판단한 것이 아니면 새 결과를 쓴다', async () => {
    writeRun(D(1), [...approve(planOf(asks)), ...scene, judged('pass'), ...DONE], maple('1'));
    writeRun(D(2), [...approve(planOf({ ...asks, steps: ['다른 줄'] })), ...scene, ...DONE], { ...maple('1'), ...ALONE });
    expect(rows((await board()).scopes[0]!)[0]).toMatchObject({ result: 'needs_human', last: { startedAt: D(2) } });
    writeRun(D(3), [...approve(planOf(asks)), ...act('1'), check('1', 'fail'), ...DONE], { ...maple('1'), ...ALONE });
    expect(rows((await board()).scopes[0]!)[0]).toMatchObject({ result: 'fail', last: { startedAt: D(3) } });
    writeRun(D(4), [...approve(planOf(asks)), ...scene, ...DONE], maple('1'));
    writeRun(D(5), [...approve(planOf(asks)), ...scene, ...DONE], { ...maple('1'), ...ALONE });
    expect(rows((await board()).scopes[0]!)[0]).toMatchObject({ result: 'needs_human', last: { startedAt: D(5) } });
  });

  it('사람 주행의 실패는 무인 주행이 통과시켜도 표시가 남고, 사람이 다시 돌려 통과해야 없어진다', async () => {
    done(1, '1', 'fail', maple('1'));
    done(2, '1', 'pass', { ...maple('1'), ...ALONE });
    expect(rows((await board()).scopes[0]!)[0]).toMatchObject({ result: 'pass', flagged: true, failedByPerson: true, notes: ['사람 주행에서는 실패'] });
    done(3, '1', 'pass', maple('1'));
    done(4, '1', 'pass', { ...maple('1'), ...ALONE });
    const [r] = rows((await board()).scopes[0]!);
    expect(r).toMatchObject({ result: 'pass', flagged: false });
    expect(r).not.toHaveProperty('failedByPerson');
  });

  it('주행 목록은 무인 주행과 사람의 주행을 따로 50개씩 싣는다', async () => {
    for (let i = 0; i < 52; i++) writeRun(new Date(Date.parse(D(1)) + i * 60_000).toISOString(), []);
    for (let i = 0; i < 60; i++) writeRun(new Date(Date.parse(D(2)) + i * 60_000).toISOString(), [], ALONE);
    const list = await listRuns(new MemorySecretStore());
    expect([list.filter((r) => r.unattended).length, list.filter((r) => !r.unattended).length]).toEqual([50, 50]);
    expect(list.map((r) => r.runId)).toEqual(list.map((r) => r.runId).sort().reverse());
  });

  it('읽는 수의 상한도 따로 세어, 승인되지 않은 무인 주행이 사람의 주행을 밀어내지 못한다', async () => {
    done(1, '1', 'fail', maple('1'));
    for (let i = 0; i <= MAX_READ; i++) writeRun(new Date(Date.parse(D(2)) + i * 1000).toISOString(), [], ALONE);
    const b = await board();
    expect(b.scopes.map((s) => s.name)).toEqual(['maple']);
    expect(b).toMatchObject({ older: 1, unread: 0 });
  });

  it('주행 목록에도 무인 주행임이 있다', async () => {
    done(1, '1', 'pass', maple('1'));
    done(2, '1', 'pass', { ...maple('1'), ...ALONE });
    expect((await listRuns(new MemorySecretStore())).map((r) => r.unattended ?? false)).toEqual([true, false]);
  });
});

describe('사람이 여는 주행의 승인 화면', () => {
  const look = async (name: string | undefined, ids = ['1']) => {
    const previous = previousList(await readDigests(), { name, hosts: ['127.0.0.1'] }, 'now');
    const { change } = name === undefined ? withoutListOf(previous, String) : reviewOf(listOf(name, ids), planOf(kase('1')), previous, String);
    return change as CoverageChange;
  };

  it('무인 주행으로 목록을 줄여 두어도, 사람이 마지막으로 승인한 목록과 견주어 빠진 것을 묻는다', async () => {
    done(1, '1', 'pass', maple('1', '2'));
    done(2, '1', 'pass', { ...maple('1'), ...ALONE });
    expect(await look('maple')).toMatchObject({ since: D(1), removed: [{ id: '2' }], confirm: true, unattended: true });
  });

  it('무인 주행에서만 쓴 이름이면 처음 쓰는 이름이고, 무인 주행이 썼다고 알린다', async () => {
    done(1, '1', 'fail', { ...maple('1', '2'), ...ALONE });
    const change = await look('maple');
    expect(change).toMatchObject({ unattended: true, removed: [] });
    expect(change).not.toHaveProperty('since');
    expect(change.confirm).toBe(true);
  });

  it('다른 목록의 실패 수에, 사람 주행에서 실패하고 무인 주행이 통과시킨 케이스도 든다', async () => {
    done(1, '1', 'fail', { coverage: listOf('oak', ['1', '2']) });
    done(2, '1', 'pass', { coverage: listOf('oak', ['1', '2']), ...ALONE });
    done(3, '2', 'fail', { coverage: listOf('oak', ['1', '2']), ...ALONE });
    expect((await look('maple')).others).toMatchObject([{ name: 'oak', failed: 2 }]);
  });

  it('사람이 승인한 뒤로 무인 주행이 그 이름을 쓰지 않았으면 알리지 않는다', async () => {
    done(1, '1', 'pass', { ...maple('1'), ...ALONE });
    done(2, '1', 'pass', maple('1'));
    const change = await look('maple');
    expect(change).not.toHaveProperty('unattended');
    expect(change.confirm).toBe(false);
  });

  it('다른 이름의 목록이 무인 주행에서만 쓴 것이면 그렇다고 적고 묻는다. 목록 없는 무인 주행을 기준으로 삼지 않는다', async () => {
    done(1, '1', 'fail', { coverage: listOf('oak', ['1']), ...ALONE });
    done(2, '1', 'pass', ALONE);
    for (const name of ['maple', undefined]) {
      const change = await look(name);
      expect(change.others).toMatchObject([{ name: 'oak', failed: 1, fresh: true, unattended: true }]);
      expect(change.confirm).toBe(true);
      expect(change).not.toHaveProperty('since');
    }
    done(3, '1', 'pass', { coverage: listOf('oak', ['1', '2', '3']) });
    done(4, '1', 'pass', { coverage: listOf('oak', ['1']), ...ALONE });
    const [oak] = (await look('maple')).others;
    expect(oak).toMatchObject({ total: 3 });
    expect(oak).not.toHaveProperty('unattended');
  });
});

it('사람이 보는 주행의 액션은 목록 밖의 틀에도 그대로 된다', async () => {
  const { run, engine } = approved();
  const perform = vi.spyOn(engine, 'perform');
  engine.frameUrl = 'https://pay.example.org/frame';
  expect((await run.act(click)).ok).toBe(true);
  expect(perform.mock.calls[0]![1]).not.toHaveProperty('listedFramesOnly');
});

it('엔진이 목록 밖의 틀이라고 하면 막힌 것으로 남고 실패가 아니다', async () => {
  const { run, engine } = going();
  engine.performError = new EngineError('outside');
  await expect(run.act(click)).rejects.toEqual(code('host'));
  expect(run.view().cases[0]!.result).not.toBe('fail');
});
