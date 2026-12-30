import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { homeDir } from '../../src/core/paths.js';
import type { ActionRequest } from '../../src/core/types.js';
import { RunController } from '../../src/daemon/run.js';
import {
  approved, called, click, code, fillSecret, isolateHome, options, plan, recorded, SECRET, setup, shots, sleep, tempDir, unreadable, sceneOf } from './helpers.js';

isolateHome();
const otherPlan = {
  title: '다른 계획',
  cases: [{ id: '9', title: '느슨함', steps: ['아무 일'], expectations: [{ text: 'x', verify: 'program', how: { kind: 'text', value: 'a' } }] }],
};

describe('승인되지 않은 계획', () => {
  it('다른 계획서를 제출하고 멈추면 거기까지의 결과가 그대로 남는다', async () => {
    const { run, engine } = approved();
    engine.checkResult = { ok: false, actual: '없음' };
    await run.check('1', 0);
    run.submitPlan(otherPlan);
    run.stop();
    expect(run.view().cases.map((c) => [c.id, c.result])).toEqual([['1', 'fail'], ['2', 'waiting']]);
  });

  it('기록을 쓰지 못한 제출의 케이스와 확인 방법은 쓰이지 않는다', async () => {
    const { run, engine, log } = approved();
    vi.spyOn(log, 'append').mockImplementationOnce(() => { throw new Error('디스크가 가득 참'); });
    expect(() => run.submitPlan(otherPlan)).toThrow('디스크가 가득 참');
    await expect(run.check('9', 0)).rejects.toEqual(code('bad_request'));
    await expect(run.act({ ...click, caseId: '9', step: 0 })).rejects.toEqual(code('bad_request'));
    await run.check('1', 0);
    expect(engine.checks).toEqual([{ kind: 'text', value: '환영합니다' }]);
  });

  it('일시중지 중에 다시 제출해 승인받아도 재개 전에는 액션이 나가지 않는다', async () => {
    const { run, engine } = approved();
    run.pause();
    run.approve(run.submitPlan(plan).revision);
    expect(run.view().phase).toBe('paused');
    const acting = run.act(click);
    await sleep(10);
    expect(engine.inputs).toEqual([]);
    run.resume();
    await acting;
  });

  it('비밀값이 든 계획서는 어느 자리든 거절한다', () => {
    const { run } = setup();
    const withSecret = structuredClone(plan);
    withSecret.cases[0]!.expectations[0]!.how = { kind: 'text', value: `환영 ${SECRET}` };
    expect(() => run.submitPlan(withSecret)).toThrow(/이름으로만/);
    expect(recorded()).not.toContain(SECRET);
    expect(run.view().phase).toBe('awaiting_plan');
  });

  it('너무 복잡해 거절한 계획서도 제출로 센다', () => {
    const { run, types, secrets } = setup();
    for (let i = 0; i < 30; i++) secrets.set(`more-${i}`, `made-up-value-${i}`, []);
    const steps = Array.from({ length: 200 }, () => '%'.repeat(2000));
    expect(() => run.submitPlan({ ...plan, cases: [{ ...plan.cases[0]!, steps }] })).toThrow(/너무 복잡/);
    expect(types()).toContain('plan_rejected');
  });

  it('제출은 거절된 것을 포함해 30번까지이고, 다시 떠도 이어서 센다', () => {
    const { run } = setup();
    for (let i = 0; i < 15; i++) {
      run.submitPlan(plan);
      expect(() => run.submitPlan({ title: '' })).toThrow(/title/);
    }
    expect(() => run.submitPlan(plan)).toThrow(/30번/);
    expect(() => RunController.restore(options()).submitPlan(plan)).toThrow(/30번/);
  });

  it('1MB를 넘는 계획서를 거절한다', () => {
    const big = { ...plan, cases: Array.from({ length: 200 }, (_, i) => ({ ...plan.cases[1]!, id: `${i}`, steps: Array(3).fill('a'.repeat(3000)) })) };
    expect(() => setup().run.submitPlan(big)).toThrow(/1MB/);
  });
});

describe('가리기를 거치지 않는 길', () => {
  it('엔진 오류의 원문은 에이전트에게 주지 않고, 가려서 기록에만 남긴다', async () => {
    const { run, engine, events } = approved();
    engine.snapshotError = new Error(`읽기 실패 ${SECRET}`);
    engine.checkError = new Error(`확인 실패 ${SECRET}`);
    await expect(run.snapshot()).rejects.toMatchObject({ code: 'engine', message: '브라우저에서 오류가 났습니다' });
    await expect(run.check('1', 0)).rejects.toMatchObject({ code: 'engine', message: '브라우저에서 오류가 났습니다' });
    expect(events().filter((e) => e.type === 'engine_failed')).toMatchObject([
      { during: 'snapshot', detail: '읽기 실패 ‹qa-password›' },
      { during: 'check', detail: '확인 실패 ‹qa-password›' },
    ]);
  });

  it.each([SECRET, 'e', 'e1 ', 'x1', 'f1', '"]'])('요소 번호 %j 를 거절하고 기록하지 않는다', async (ref) => {
    const { run } = approved();
    await expect(run.act({ ...click, ref })).rejects.toEqual(code('bad_request'));
    expect(recorded()).not.toContain('action_requested');
  });

  it('끼워진 틀의 요소 번호를 받는다', async () => {
    expect((await approved().run.act({ ...click, ref: 'f1e3' })).ok).toBe(true);
  });

  it.each(['__proto__', '0', -1, 0.5, NaN])('기대 결과의 번호 %j 를 거절한다', async (index) => {
    const { run } = approved();
    await expect(run.check('1', index as number)).rejects.toEqual(code('bad_request'));
    expect(() => run.judge('2', index as number, 'pass', '')).toThrow();
    expect(([] as { verdict?: string }).verdict).toBeUndefined();
  });

  it('화면에서 온 모르는 판정과 답을 거절한다', async () => {
    const { run } = approved();
    expect(() => run.judge('2', 0, 'maybe' as never, '')).toThrow();
    await run.requestHuman('캡차');
    expect(() => run.humanAnswer('maybe' as never)).toThrow();
    expect(run.view().phase).toBe('human_turn');
  });

  it('메모는 가린 뒤의 길이로 보고, 넘치면 자르지 않고 거절한다', () => {
    const { run, types } = approved();
    // 가리면 8글자가 13글자로 늘어난다
    expect(() => run.agentDone(`${'가'.repeat(3990)}${SECRET}`)).toThrow(/4000자/);
    expect(types()).not.toContain('agent_done');
    run.agentDone(`끝 ${SECRET}`);
    expect(run.view().agentNote).toBe('끝 ‹qa-password›');
  });

  it('비밀값을 읽지 못하면 기록도 촬영도 입력도 하지 않지만 멈춤은 된다', async () => {
    const { run, engine, secrets } = approved();
    unreadable(secrets);
    await expect(run.act(click)).rejects.toThrow(/열쇠 보관함/);
    expect(engine.calls).toEqual([]);
    run.stop();
    expect(run.view().phase).toBe('stopped');
  });
});

describe('스크린샷', () => {
  it('도구가 채우지 않은 칸에 든 비밀값도 가린다', async () => {
    const { run, engine } = approved();
    engine.fields = [{ ref: 'e7', value: SECRET }, { ref: 'e8', value: '보통 글' }];
    await run.act(click);
    expect(engine.masks).toEqual([['e7']]);
  });

  it('여러 칸에 나눠 든 카드 번호는 그 칸들을 모두 가린다', async () => {
    const { run, engine, secrets } = approved();
    secrets.set('card', '4111222233334444');
    engine.fields = ['4111', '2222', '3333', '4444', '이름'].map((value, i) => ({ ref: `e${i}`, value }));
    await run.act(click);
    expect(engine.masks).toEqual([['e0', 'e1', 'e2', 'e3']]);
  });

  it('select로 넘긴 비밀값도 fill과 같게 다룬다', async () => {
    const { run, engine } = approved();
    await run.act({ ...fillSecret, kind: 'select' });
    await run.act({ ...fillSecret, kind: 'select', secretName: undefined, text: SECRET });
    expect(engine.secrets).toEqual([SECRET, SECRET]);
    expect(engine.masks).toEqual([['e1'], ['e1']]);
    expect(recorded()).not.toContain(SECRET);
  });

  it.each(['text', 'fields'] as const)('찍는 사이에 비밀값이 나타나면(%s) 파일을 남기지 않는다', async (where) => {
    const { run, engine } = approved();
    engine.onScreenshot = () => {
      if (where === 'text') engine.text = SECRET;
      else engine.fields = [{ ref: 'e7', value: SECRET }];
    };
    await run.act(click);
    expect(shots()).toEqual([]);
    expect(run.view().cases[0]!.actions[0]!.screenshotSkipped).toBe('secret_visible');
  });

  it('찍지 못하면 까닭이 남고, 비어 있는 사람 판단 장면은 케이스를 끝낼 때 다시 찍는다', async () => {
    const { run, engine } = approved();
    engine.screenshotError = new Error('찍지 못함');
    await run.act(click);
    expect(run.view().cases[0]!.actions[0]).toMatchObject({ status: 'done', screenshotSkipped: 'failed' });
    await run.check('2', 0);
    expect(run.view().cases[1]!.expectations[0]!.screenshotSkipped).toBe('failed');
    expect(shots()).toEqual([]);
    engine.screenshotError = undefined;
    await run.endCase('2');
    expect(shots()).toHaveLength(1);
    const scene = run.view().cases[1]!.expectations[0]!;
    expect(scene.screenshot).toBe(shots()[0]);
    expect(scene.screenshotSkipped).toBeUndefined();
  });
});

describe('판정의 이력', () => {
  it('실패를 통과로 바꿔도 사람이 알 수 있다', async () => {
    const { run } = approved();
    await run.check('1', 1, { verdict: 'fail', reason: '틀림' });
    await run.check('1', 1, { verdict: 'pass', reason: '다시 보니 맞음' });
    expect(run.view().cases[0]!.expectations[1]).toMatchObject({ verdict: 'pass', retried: true, attempts: [{ reason: '틀림' }, {}] });
  });

  it('사람이 판정한 항목에는 새 장면을 남길 수 없다', async () => {
    const { run, engine } = approved();
    await run.check('2', 0);
    run.judge('2', 0, 'pass', '', sceneOf(run));
    await expect(run.check('2', 0)).rejects.toEqual(code('bad_request'));
    expect(engine.masks).toHaveLength(1);
  });

  it('장면을 찍는 사이에 사람이 판정하면 그 장면을 쓰지 않는다', async () => {
    const { run, engine } = approved();
    await run.check('2', 0);
    const seen = run.view().cases[1]!.expectations[0]!.screenshot;
    const scene = sceneOf(run);
    engine.onScreenshot = () => run.judge('2', 0, 'pass', '', scene);
    await expect(run.check('2', 0)).rejects.toEqual(code('bad_request'));
    expect(run.view().cases[1]!.expectations[0]!.screenshot).toBe(seen);
  });
});

describe('막힌 이동', () => {
  const launched = async () => {
    const s = approved();
    await s.run.launch({ profileDir: '/tmp/none', headless: true });
    return s;
  };

  it('액션이 끝난 뒤에 막힌 이동도 기록되고 다음 응답에 한 번 실린다', async () => {
    const { run, engine } = await launched();
    await run.act(click);
    engine.block(`https://example.org/?token=abc&p=${SECRET}#x`);
    const url = 'https://example.org/?token=‹가림›&p=‹qa-password›';
    expect(run.view().blockedNavigations).toMatchObject([{ url }]);
    expect((await run.snapshot()).blockedNavigations).toEqual([url]);
    expect((await run.snapshot()).blockedNavigations).toBeUndefined();
    engine.block('https://example.org/2');
    expect((await run.act(click)).blockedNavigations).toEqual(['https://example.org/2']);
  });

  it('오류로 실패한 액션은 이동이 함께 막혀도 실패로 남는다', async () => {
    const { run, engine } = await launched();
    engine.onPerform = () => engine.block('https://example.org/');
    engine.performError = new Error('요소를 찾지 못함');
    expect(await run.act(click)).toMatchObject({ ok: false, blockedNavigations: ['https://example.org/'] });
    expect(run.view().cases[0]!.result).toBe('fail');
  });

  it('긴 주소는 자르고 한 주행에 200건까지만 남긴다', async () => {
    const { run, engine } = await launched();
    for (let i = 0; i < 210; i++) engine.block(`https://example.org/${'a'.repeat(5000)}`);
    const { blockedNavigations } = run.view();
    expect(blockedNavigations).toHaveLength(200);
    expect(blockedNavigations[0]!.url.length).toBeLessThanOrEqual(500);
  });

  it('남기는 상한을 넘은 뒤에 막힌 이동도 액션의 결과로 알린다', async () => {
    const { run, engine } = await launched();
    for (let i = 0; i < 200; i++) engine.block('https://example.org/');
    engine.onInput = () => engine.block('https://example.org/201');
    await expect(run.act(click)).rejects.toEqual(code('host'));
  });

  it('도구 자신의 포트를 엔진에 알리고, 목록에 호스트가 있어도 goto를 거절한다', async () => {
    const o = options();
    const run = new RunController({ ...o, ownPorts: [4555] });
    run.approve(run.submitPlan(plan).revision);
    await run.launch({ profileDir: '/tmp/none' });
    expect(o.engine.denyPorts).toEqual([4555]);
    const goto: ActionRequest = { caseId: '1', step: 0, say: '이동', kind: 'goto', url: 'http://127.0.0.1:4555/panel.html' };
    await expect(run.act(goto)).rejects.toEqual(code('host'));
    expect(o.engine.inputs).toEqual([]);
  });
});

describe('복원', () => {
  it('기록과 다른 설정이나 번호로는 되살리지 않는다', () => {
    setup();
    expect(() => RunController.restore(options(0, { hosts: ['127.0.0.1', '*.example.com'] }))).toThrow(/기록과 다릅니다/);
    expect(() => RunController.restore({ ...options(), runId: 'r2' })).toThrow(/기록과 다릅니다/);
    expect(RunController.restore(options()).view().config.hosts).toEqual(['127.0.0.1']);
  });

  it('액션 도중 죽었다 뜨면 그 액션이 다음 액션으로 남지 않는다', () => {
    void approved(1000).run.act(click);
    expect(RunController.restore(options()).view().cases[0]!.actions[0]!.status).toBe('interrupted');
  });
});

describe('주행을 열 때의 검사', () => {
  it('대상 주소 목록의 모양이 틀리면 열지 않는다', () => {
    expect(() => setup(0, { hosts: ['127.0.0.1:4010'] })).toThrow(/포트/);
    expect(() => recorded()).toThrow();
  });

  it('설정에 비밀값이 들어 있으면 열지 않는다', () => {
    expect(() => setup(0, { name: SECRET })).toThrow(/이름으로만/);
  });
});

describe('상한', () => {
  const long = 'a'.repeat(4001);
  it.each<[string, Partial<ActionRequest>]>([
    ['say', { say: long }],
    ['expect', { expect: long }],
    ['unplannedReason', { step: null, unplannedReason: long }],
    ['text', { kind: 'fill', text: long }],
    ['url', { kind: 'goto', ref: undefined, url: `http://127.0.0.1/${long}` }],
    ['key', { kind: 'press', key: long }],
    ['file', { kind: 'upload', file: long }],
  ])('액션의 %s 는 4000자까지다', async (_name, patch) => {
    await expect(approved().run.act({ ...click, ...patch })).rejects.toThrow(/4000자/);
  });

  it('판정의 이유는 4000자까지다', async () => {
    await expect(approved().run.check('1', 1, { verdict: 'pass', reason: long })).rejects.toThrow(/4000자/);
  });

  it.each([NaN, Infinity, -1, '5' as never])('기다리는 시간 %j 를 거절한다', async (ms) => {
    const { run } = setup();
    run.submitPlan(plan);
    await expect(run.waitPlan(ms)).rejects.toEqual(code('bad_request'));
  });

  it('아주 긴 기다림이 곧바로 시간 초과가 되지 않는다', async () => {
    const { run } = setup();
    const { revision } = run.submitPlan(plan);
    const waiting = run.waitPlan(1e12);
    await sleep(20);
    run.approve(revision);
    expect(await waiting).toEqual({ status: 'approved' });
  });
});

describe('기다리는 호출', () => {
  it('끊겼다 다시 불러도 같은 일을 또 청하지 않고 답을 잃지 않는다', async () => {
    const { run, types } = approved();
    await run.requestHuman('캡차 풀기');
    expect(await run.waitHuman(5)).toEqual({ status: 'waiting' });
    await run.requestHuman('캡차 풀기');
    run.humanAnswer('cannot'); // 에이전트가 끊긴 사이의 답
    await run.requestHuman('캡차 풀기');
    expect(await run.waitHuman(5)).toEqual({ status: 'answered', outcome: 'cannot' });
    expect(types().filter((t) => t === 'human_requested')).toHaveLength(1);
  });

  it('답을 받은 뒤에 같은 일을 청하면 새로 청한다', async () => {
    const { run } = approved();
    for (let i = 0; i < 2; i++) {
      await run.requestHuman('캡차 풀기');
      run.humanAnswer('done');
      await run.waitHuman(5);
      run.humanDelivered();
    }
    expect(run.view().humanTurns).toHaveLength(2);
  });

  it('사람 차례에 다른 일을 청하면 busy다', async () => {
    const { run } = approved();
    await run.requestHuman('캡차 풀기');
    await expect(run.requestHuman('다른 일')).rejects.toEqual(code('busy'));
  });

  it('일시중지에서 기다리던 액션을 취소하면 재개해도 실행되지 않는다', async () => {
    const { run, engine, events } = approved();
    run.pause();
    const agent = new AbortController();
    const acting = expect(run.act(click, { signal: agent.signal })).rejects.toEqual(code('cancelled'));
    agent.abort();
    await acting;
    run.resume();
    await sleep(5);
    expect(engine.calls).toEqual([]);
    expect(events().find((e) => e.type === 'action_blocked')).toMatchObject({ reason: 'cancelled' });
    expect((await run.act(click)).ok).toBe(true);
  });

  it('일시중지에서 기다리던 확인도 취소할 수 있다', async () => {
    const { run, engine } = approved();
    run.pause();
    const agent = new AbortController();
    const checking = expect(run.check('1', 0, undefined, { signal: agent.signal })).rejects.toEqual(code('cancelled'));
    agent.abort();
    await checking;
    run.resume();
    expect((await run.act(click)).ok).toBe(true);
    expect(engine.checks).toEqual([]);
  });
});

it('대화 상자가 상한을 넘으면 글은 남기지 않아도, 넘었다는 것은 응답과 기록에 남는다', async () => {
  const { run, engine, events } = setup();
  await run.launch({ profileDir: tempDir(), headless: true });
  run.approve(run.submitPlan(plan).revision);
  const alert = { type: 'alert', message: '또', handled: 'dismissed' } as const;
  engine.onInput = () => { for (let i = 0; i < 203; i++) engine.dialog(alert); };
  const first = await run.act(click);
  expect(first.dialogs).toHaveLength(200);
  expect(first.dialogsOmitted).toBe(3);
  engine.onInput = () => engine.dialog(alert);
  const second = await run.act(click);
  expect(second).toMatchObject({ dialogsOmitted: 1 });
  expect(second).not.toHaveProperty('dialogs');
  expect(await run.snapshot()).not.toHaveProperty('dialogsOmitted');
  expect(run.view()).toMatchObject({ dialogsOmitted: true });
  expect(events().filter((e) => e.type === 'dialogs_omitted')).toHaveLength(1);
});

describe('엔진 계약', () => {
  it('관문 뒤에 지연이 있는 엔진도 멈춤 신호로 취소되어 입력이 나가지 않는다', async () => {
    const { run, engine, events } = approved();
    engine.delayAfterGateMs = 60_000;
    const gate = vi.fn();
    engine.beforeGate = gate; // 부른 바로 뒤에 관문을 지난다
    const acting = expect(run.act(click)).rejects.toEqual(code('stopped'));
    await vi.waitFor(() => expect(gate).toHaveBeenCalled(), { interval: 1 });
    run.stop();
    await acting;
    expect(engine.inputs).toEqual([]);
    expect(events().at(-1)).toMatchObject({ type: 'action_interrupted', reason: 'stopped' });
  });

  it('커서를 보여 주는 틈도 멈춤 신호로 바로 끝난다', async () => {
    const { run, engine } = approved(60_000);
    const pointing = called(engine, 'point');
    const acting = expect(run.act(click)).rejects.toEqual(code('stopped'));
    await pointing();
    run.stop();
    await acting;
  });
});

it('기록을 쓰지 못한 멈춤도 멈춘 것으로 보이고, 다시 누르면 기록된다', () => {
  const { run, log, types } = approved();
  vi.spyOn(log, 'append').mockImplementationOnce(() => { throw new Error('디스크가 가득 참'); });
  expect(() => run.stop()).toThrow('디스크가 가득 참');
  expect(run.view().phase).toBe('stopped');
  run.stop();
  expect(types().at(-1)).toBe('stopped');
});

describe('파일 올리기', () => {
  const upload = (file: string): ActionRequest => ({ caseId: '1', step: 0, say: '올리기', kind: 'upload', ref: 'e1', file });

  function folders() {
    const base = tempDir();
    const uploadDir = join(base, 'files');
    mkdirSync(uploadDir);
    writeFileSync(join(uploadDir, 'a.txt'), '올릴 것');
    writeFileSync(join(base, 'private.txt'), '올리면 안 되는 것');
    symlinkSync(join(base, 'private.txt'), join(uploadDir, 'link.txt'));
    mkdirSync(join(base, 'files-2'));
    writeFileSync(join(base, 'files-2', 'b.txt'), '이름이 비슷한 폴더');
    return { base, uploadDir };
  }

  it('폴더 안의 파일은 실제 경로로 엔진에 간다', async () => {
    const { uploadDir } = folders();
    const { run, engine } = approved(0, { uploadDir });
    await run.act(upload(join(uploadDir, 'a.txt')));
    await run.act(upload('a.txt'));
    expect(engine.inputs.map((r) => r.file)).toEqual([join(uploadDir, 'a.txt'), join(uploadDir, 'a.txt')]);
  });

  it.each(['../private.txt', 'link.txt', '../files-2/b.txt', '.', 'none.txt'])('폴더 밖이거나 파일이 아닌 %s 는 거절한다', async (file) => {
    const { uploadDir } = folders();
    const { run, engine } = approved(0, { uploadDir });
    await expect(run.act(upload(file))).rejects.toEqual(code('bad_request'));
    expect(engine.calls).toEqual([]);
  });

  it('폴더를 정하지 않은 주행에서는 올릴 수 없다', async () => {
    const { uploadDir } = folders();
    await expect(approved().run.act(upload(join(uploadDir, 'a.txt')))).rejects.toEqual(code('bad_request'));
  });

  it('주행을 연 뒤에 데이터 폴더가 올릴 폴더 안으로 옮겨져도 그 아래는 거절한다', async () => {
    const { uploadDir } = folders();
    const { run } = approved(0, { uploadDir });
    vi.stubEnv('QAV_HOME', join(uploadDir, 'data'));
    mkdirSync(homeDir());
    writeFileSync(join(homeDir(), 'secret-names.json'), '[]');
    await expect(run.act(upload('data/secret-names.json'))).rejects.toEqual(code('bad_request'));
  });

  it('올릴 폴더는 있는 폴더의 실제 경로여야 한다', () => {
    const { base, uploadDir } = folders();
    symlinkSync(uploadDir, join(base, 'alias'));
    expect(() => setup(0, { uploadDir: join(base, 'alias') })).toThrow(/실제 경로/);
    expect(() => setup(0, { uploadDir: join(base, 'none') })).toThrow(/uploadDir/);
  });
});

describe('기록하는 주소', () => {
  const token = 'http://user:pw@127.0.0.1/cb?code=abc123&x=1#access_token=def456';
  const clean = 'http://127.0.0.1/cb?code=‹가림›&x=1';

  it('이동, 액션 결과, 사람 차례, 오류 문구, 확인의 실제 값에서 로그인에 쓰이는 값을 뺀다', async () => {
    const { run, engine } = approved();
    engine.url = token;
    engine.checkResult = { ok: false, actual: token };
    const goto: ActionRequest = { caseId: '1', step: 0, say: '이동', kind: 'goto', url: token };
    expect((await run.act(goto)).url).toBe(clean);
    expect(engine.inputs[0]!.url).toBe(token);
    engine.performError = new Error(`실패: ${token}`);
    expect((await run.act(click)).error).toBe('브라우저에서 오류가 났습니다');
    expect(run.view().cases[0]!.actions[1]!.detail).toBe(`실패: ${clean}`);
    await run.check('1', 0);
    await run.requestHuman('로그인');
    run.humanAnswer('done');
    expect(run.view().humanTurns[0]!.url).toBe(clean);
    expect(recorded()).not.toMatch(/abc123|def456|user:pw/);
  });
});
