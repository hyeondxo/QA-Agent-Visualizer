import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runDir } from '../../src/core/paths.js';
import type { ActionRequest } from '../../src/core/types.js';
import { RunController } from '../../src/daemon/run.js';
import { StaleRefError } from '../../src/engine/engine.js';
import { approved, called, click, code, fillSecret, isolateHome, options, plan, recorded, SECRET, setup, shots, sleep, tempDir, sceneOf } from './helpers.js';

isolateHome();

describe('승인', () => {
  it('승인 전의 act와 snapshot은 not_approved로 거절되고 엔진에 아무것도 가지 않는다', async () => {
    const { run, engine } = setup();
    await expect(run.act(click)).rejects.toEqual(code('not_approved'));
    run.submitPlan(plan);
    await expect(run.act(click)).rejects.toEqual(code('not_approved'));
    await expect(run.snapshot()).rejects.toEqual(code('not_approved'));
    expect(engine.calls).toEqual([]);
  });

  it('옛 revision으로는 승인되지 않는다', () => {
    const { run } = setup();
    const old = run.submitPlan(plan).revision;
    run.submitPlan(plan);
    expect(() => run.approve(old)).toThrow();
    expect(run.view().phase).toBe('awaiting_approval');
  });

  it('주행 중에 다시 제출하면 새 승인 전까지 act가 거절된다', async () => {
    const { run, engine } = approved();
    run.submitPlan(plan);
    await expect(run.act(click)).rejects.toEqual(code('not_approved'));
    expect(engine.inputs).toEqual([]);
  });

  it('틀린 계획서는 틀린 자리와 함께 bad_request다', () => {
    const { run } = setup();
    expect(() => run.submitPlan({ title: 'x', cases: [] })).toThrow(/cases/);
    expect(run.view().phase).toBe('awaiting_plan');
  });

  it('waitPlan은 승인, 되돌림의 메모, 시간 초과를 알린다', async () => {
    const { run } = setup();
    run.submitPlan(plan);
    expect(await run.waitPlan(5)).toEqual({ status: 'timeout' });
    const returned = run.waitPlan(1000);
    run.returnPlan('케이스 추가');
    expect(await returned).toEqual({ status: 'returned', memo: '케이스 추가' });
    const { revision } = run.submitPlan(plan);
    const ok = run.waitPlan(1000);
    run.approve(revision);
    expect(await ok).toEqual({ status: 'approved' });
  });
});

describe('액션 하나의 순서', () => {
  it('requested → point → 입력 → 스크린샷 → done 순서다', async () => {
    const { run, engine, types } = approved();
    const atPoint: string[][] = [];
    engine.onPoint = () => void atPoint.push(types());
    expect(await run.act(click)).toEqual({ ok: true, url: engine.url });
    expect(engine.calls).toEqual(['point', 'input', 'screenshot']);
    expect(atPoint[0]!.at(-1)).toBe('action_requested');
    expect(types().slice(-2)).toEqual(['action_requested', 'action_done']);
    expect(shots()).toEqual([run.view().cases[0]!.actions[0]!.screenshot]);
  });

  it('엔진의 오류는 실패한 액션으로 남고 케이스가 실패한다', async () => {
    const { run, engine } = approved();
    engine.performError = new Error(`칸에 ${SECRET} 를 넣지 못함`);
    expect(await run.act(click)).toMatchObject({ ok: false, error: '브라우저에서 오류가 났습니다' });
    expect(run.view().cases[0]!.actions[0]!.detail).toBe('칸에 ‹qa-password› 를 넣지 못함');
    expect(run.view().cases[0]!.result).toBe('fail');
  });

  it('낡은 요소 번호는 stale로 알리고 케이스를 실패로 만들지 않는다', async () => {
    const { run, engine } = approved();
    engine.performError = new StaleRefError('낡음');
    await expect(run.act(click)).rejects.toEqual(code('stale'));
    const c = run.view().cases[0]!;
    expect(c.actions[0]).toMatchObject({ status: 'blocked', blockedReason: 'stale' });
    expect(c.result).toBe('running');
  });

  it('act가 도는 중에 또 act가 오면 busy다', async () => {
    const { run, engine } = approved(20);
    const first = run.act(click);
    await expect(run.act(click)).rejects.toEqual(code('busy'));
    await first;
    expect(engine.inputs).toHaveLength(1);
  });

  it.each<[string, Partial<ActionRequest>]>([
    ['없는 케이스', { caseId: '9' }],
    ['없는 계획 줄', { step: 2 }],
    ['정수가 아닌 계획 줄', { step: 0.5 }],
    ['이유 없는 계획 밖', { step: null }],
    ['할 일을 적지 않음', { say: ' ' }],
    ['누를 요소가 없음', { ref: undefined }],
    ['모르는 종류', { kind: 'hover' as never }],
    ['글과 비밀값을 함께 줌', { kind: 'fill', text: 'a', secretName: 'qa-password' }],
    ['등록되지 않은 비밀값', { kind: 'fill', secretName: 'none' }],
    ['입력이 아닌데 비밀값을 줌', { secretName: 'qa-password' }],
  ])('%s은 bad_request이고 기록에 남지 않는다', async (_name, patch) => {
    const { run, engine, types } = approved();
    const before = types().length;
    await expect(run.act({ ...click, ...patch })).rejects.toEqual(code('bad_request'));
    expect(engine.calls).toEqual([]);
    expect(types()).toHaveLength(before);
  });

  it('이유를 적은 계획 밖의 액션은 된다', async () => {
    const { run } = approved();
    await run.act({ ...click, step: null, unplannedReason: '접힌 메뉴 펼치기' });
    expect(run.view().cases[0]!.actions[0]!.request.unplannedReason).toBe('접힌 메뉴 펼치기');
  });
});

describe('일시중지와 멈춤', () => {
  it('일시중지 중의 act는 재개해야 실행된다', async () => {
    const { run, engine } = approved();
    run.pause();
    const acting = run.act(click);
    await sleep(20);
    expect(engine.calls).toEqual([]);
    run.resume();
    expect((await acting).ok).toBe(true);
    expect(engine.inputs).toHaveLength(1);
  });

  it('일시중지에서 기다리던 act는 멈춤을 누르면 거절된다', async () => {
    const { run, engine } = approved();
    run.pause();
    const acting = expect(run.act(click)).rejects.toEqual(code('stopped'));
    run.stop();
    await acting;
    expect(engine.calls).toEqual([]);
  });

  it('멈춤 뒤의 act는 stopped로 거절된다', async () => {
    const { run, engine } = approved();
    run.stop();
    await expect(run.act(click)).rejects.toEqual(code('stopped'));
    expect(engine.calls).toEqual([]);
  });

  it('커서가 움직이는 틈에 멈춤을 누르면 그 액션의 입력이 나가지 않는다', async () => {
    const { run, engine, events } = approved(50);
    const pointing = called(engine, 'point');
    const acting = expect(run.act(click)).rejects.toEqual(code('stopped'));
    await pointing();
    run.stop();
    await acting;
    expect(engine.inputs).toEqual([]);
    expect(events().at(-1)).toMatchObject({ type: 'action_blocked', reason: 'stopped' });
  });

  it('엔진이 요소를 찾는 사이에 멈춤을 눌러도 입력이 나가지 않는다', async () => {
    const { run, engine } = approved();
    engine.beforeGate = () => run.stop();
    await expect(run.act(click)).rejects.toEqual(code('stopped'));
    expect(engine.inputs).toEqual([]);
  });

  it('멈춤과 act를 100번 섞어도 멈춤 뒤의 입력이 0개다', async () => {
    let before = 0;
    let after = 0;
    for (let i = 0; i < 100; i++) {
      vi.stubEnv('QAV_HOME', tempDir());
      const { run, engine } = approved();
      let stopped = false;
      engine.onInput = () => void (stopped ? after++ : before++);
      const stop = (): void => {
        run.stop();
        stopped = true;
      };
      if (i % 10 === 8) engine.beforeGate = stop; // 입력 직전에 멈추는 경우
      const acting = run.act(click).catch(() => {});
      if (i % 10 === 9) await acting; // 입력이 나간 뒤에 멈추는 경우
      for (let tick = 0; tick < i % 20; tick++) await (tick % 4 === 3 ? new Promise((r) => setImmediate(r)) : Promise.resolve());
      if (i % 10 === 8) await acting;
      stop();
      await acting;
    }
    expect(after).toBe(0);
    // 멈춤이 입력보다 앞선 경우와 뒤진 경우가 모두 있어야 섞은 것이다
    expect(before).toBeGreaterThan(0);
    expect(before).toBeLessThan(100);
  });

  it('기록을 쓰지 못해도 멈춤은 된다', async () => {
    const { run, engine, log } = approved();
    vi.spyOn(log, 'append').mockImplementation(() => {
      throw new Error('디스크가 가득 참');
    });
    expect(() => run.stop()).toThrow('디스크가 가득 참');
    vi.restoreAllMocks();
    await expect(run.act(click)).rejects.toEqual(code('stopped'));
    expect(engine.inputs).toEqual([]);
  });
});

describe('비밀값', () => {
  it('엔진에는 값이, 기록에는 이름만 가고 그 칸을 가린다', async () => {
    const { run, engine } = approved();
    await run.act(fillSecret);
    expect(engine.secrets).toEqual([SECRET]);
    expect(engine.masks).toEqual([['e1']]);
    expect(recorded()).not.toContain(SECRET);
    expect(recorded()).toContain('"secretName":"qa-password"');
  });

  it('값을 글로 직접 넣어도 기록에서 가리고 그 칸을 가린다', async () => {
    const { run, engine } = approved();
    await run.act({ ...fillSecret, secretName: undefined, text: SECRET, say: `${SECRET} 입력` });
    expect(engine.inputs[0]!.text).toBe(SECRET);
    expect(engine.masks).toEqual([['e1']]);
    expect(recorded()).not.toContain(SECRET);
  });

  it('비밀값이 화면의 글자로 보이면 스크린샷을 찍지 않고 까닭을 남긴다', async () => {
    const { run, engine } = approved();
    engine.text = `비밀번호: ${SECRET}`;
    await run.act(click);
    expect(engine.calls).not.toContain('screenshot');
    expect(shots()).toEqual([]);
    expect(run.view().cases[0]!.actions[0]).toMatchObject({ status: 'done', screenshotSkipped: 'secret_visible' });
  });

  it('에이전트에게 돌려주는 화면 읽기와 확인의 실제 값도 가린다', async () => {
    const { run, engine } = approved();
    engine.elements = [{ ref: 'e1', role: 'text', name: `값은 ${SECRET}`, states: [] }];
    engine.checkResult = { ok: false, actual: `화면: ${SECRET}` };
    expect(JSON.stringify(await run.snapshot())).not.toContain(SECRET);
    expect(await run.check('1', 0)).toMatchObject({ actual: '화면: ‹qa-password›' });
  });

  it('비밀값이 기록의 정해진 낱말과 같아도 상태가 망가지지 않는다', async () => {
    const { run, secrets } = approved();
    secrets.set('odd', 'program');
    secrets.set('odd2', 'stopped');
    await run.check('1', 0);
    run.stop();
    expect(run.view()).toMatchObject({ phase: 'stopped', cases: [{ expectations: [{ verdict: 'pass', judge: 'program' }, {}, {}] }, {}] });
  });
});

describe('대상 주소', () => {
  it('목록 밖으로의 goto는 host로 거절되고 엔진에 가지 않는다', async () => {
    const { run, engine } = approved();
    await expect(run.act({ caseId: '1', step: 0, say: '이동', kind: 'goto', url: 'https://example.org/' })).rejects.toEqual(code('host'));
    expect(engine.calls).toEqual([]);
    expect(run.view().cases[0]!.actions[0]).toMatchObject({ status: 'blocked', blockedReason: 'host' });
  });

  it('누른 결과의 이동이 목록 밖이라 막히면 host로 알린다', async () => {
    const { run, engine } = approved();
    await run.launch({ profileDir: '/tmp/none', headless: true });
    engine.onInput = () => engine.block('https://example.org/');
    await expect(run.act(click)).rejects.toEqual(code('host'));
    engine.onInput = undefined;
    expect((await run.act(click)).ok).toBe(true);
  });
});

describe('확인', () => {
  it('program 기대 결과는 계획서의 how로만 판정하고 에이전트의 판정을 무시한다', async () => {
    const { run, engine } = approved();
    engine.checkResult = { ok: false, actual: '없음' };
    expect(await run.check('1', 0, { verdict: 'pass', reason: '보였음' })).toEqual({ verdict: 'fail', judge: 'program', actual: '없음' });
    expect(engine.checks).toEqual([{ kind: 'text', value: '환영합니다' }]);
  });

  it('agent 기대 결과는 판정과 이유가 있어야 한다', async () => {
    const { run } = approved();
    await expect(run.check('1', 1)).rejects.toEqual(code('bad_request'));
    await expect(run.check('1', 1, { verdict: 'pass', reason: '' })).rejects.toEqual(code('bad_request'));
    expect(await run.check('1', 1, { verdict: 'pass', reason: '뜻이 맞음' })).toEqual({ verdict: 'pass', judge: 'agent' });
  });

  it('human 기대 결과에 판정을 주면 bad_request, 판정 없이 부르면 장면만 남는다', async () => {
    const { run } = approved();
    await expect(run.check('1', 2, { verdict: 'pass', reason: '좋음' })).rejects.toEqual(code('bad_request'));
    expect(await run.check('1', 2)).toEqual({ scene: true, page: { width: 1200, height: 900 } });
    const x = run.view().cases[0]!.expectations[2]!;
    expect(x.verdict).toBeUndefined();
    expect(shots()).toEqual([x.screenshot]);
  });

  it('액션의 스크린샷에는 도구의 표시가 있고, 확인과 판단의 장면에는 없다', async () => {
    const { run, engine } = approved();
    await run.act(click);
    await run.check('1', 0);
    await run.check('2', 0);
    expect(engine.hidden).toEqual([false, true, true]);
  });

  it('장면이 없는 사람 판단 항목은 케이스를 끝낼 때 한 장 남긴다', async () => {
    const { run } = approved();
    await run.check('1', 2);
    await run.endCase('1');
    expect(shots()).toHaveLength(1);
    await run.endCase('2');
    expect(shots()).toHaveLength(2);
    expect(run.view().cases[1]).toMatchObject({ result: 'needs_human', expectations: [{ screenshot: expect.any(String) }] });
  });

  it('없는 케이스와 기대 결과는 bad_request다', async () => {
    const { run } = approved();
    await expect(run.check('9', 0)).rejects.toEqual(code('bad_request'));
    await expect(run.check('1', 3)).rejects.toEqual(code('bad_request'));
    await expect(run.endCase('9')).rejects.toEqual(code('bad_request'));
  });

  it('멈춘 뒤에는 확인도 거절된다', async () => {
    const { run, engine } = approved();
    run.stop();
    await expect(run.check('1', 0)).rejects.toEqual(code('stopped'));
    expect(engine.calls).toEqual([]);
  });
});

describe('사람', () => {
  it('사람 차례 동안은 화면 읽기도 스크린샷도 없고, 답한 뒤에 이어진다', async () => {
    const { run, engine } = approved();
    await run.requestHuman('캡차 풀기');
    const waiting = run.waitHuman(1000);
    expect(run.view()).toMatchObject({ phase: 'human_turn', humanAsk: '캡차 풀기' });
    await expect(run.act(click)).rejects.toEqual(code('busy'));
    await expect(run.snapshot()).rejects.toEqual(code('busy'));
    await expect(run.check('1', 0)).rejects.toEqual(code('busy'));
    expect(engine.calls).toEqual([]);
    run.humanAnswer('done');
    expect(await waiting).toEqual({ status: 'answered', outcome: 'done' });
    expect((await run.act(click)).ok).toBe(true);
  });

  it('사람 차례에 멈춤을 누르면 기다리던 에이전트에게 stopped로 알린다', async () => {
    const { run } = approved();
    await run.requestHuman('캡차 풀기');
    const waiting = expect(run.waitHuman(1000)).rejects.toEqual(code('stopped'));
    run.stop();
    await waiting;
  });

  it('waitFinalized는 finalize를 부를 때까지 끝나지 않는다', async () => {
    const { run } = approved();
    run.agentDone('결제창이 열리지 않음');
    expect(await run.waitFinalized(5)).toEqual({ finalized: false });
    expect(run.view()).toMatchObject({ phase: 'agent_done', agentNote: '결제창이 열리지 않음' });
    const waiting = run.waitFinalized(1000);
    run.finalize();
    expect(await waiting).toEqual({ finalized: true });
  });

  it('judge는 human 기대 결과에만 된다', async () => {
    const { run } = approved();
    expect(() => run.judge('1', 0, 'pass', '')).toThrow();
    await run.endCase('2');
    run.judge('2', 0, 'pass', '좋음', sceneOf(run));
    expect(run.view().cases[1]).toMatchObject({ result: 'pass', expectations: [{ judge: 'human', reason: '좋음' }] });
  });

  it('단계에 맞지 않는 화면의 버튼은 거절된다', () => {
    const { run } = approved();
    expect(() => run.finalize()).toThrow();
    expect(() => run.resume()).toThrow();
    expect(() => run.humanAnswer('done')).toThrow();
    expect(() => run.returnPlan('늦음')).toThrow();
    expect(run.view().phase).toBe('running');
  });
});

describe('restore', () => {
  const restored = () => RunController.restore(options()).view().phase;

  it('승인 대기 중에 죽었다 뜨면 여전히 승인 대기다', async () => {
    setup().run.submitPlan(plan);
    const run = RunController.restore(options());
    expect(run.view().phase).toBe('awaiting_approval');
    await expect(run.act(click)).rejects.toEqual(code('not_approved'));
  });

  it('주행 중, 일시중지, 사람 차례에 죽었다 뜨면 stopped다', async () => {
    approved();
    expect(restored()).toBe('stopped');
    vi.stubEnv('QAV_HOME', tempDir());
    approved().run.pause();
    expect(restored()).toBe('stopped');
    vi.stubEnv('QAV_HOME', tempDir());
    await approved().run.requestHuman('캡차');
    expect(restored()).toBe('stopped');
  });

  it('마무리만 남았으면 그대로 두어 마무리할 수 있다', () => {
    approved().run.agentDone();
    const run = RunController.restore(options());
    run.finalize();
    expect(run.view().phase).toBe('finalized');
  });
});

it('사건이 하나 기록될 때마다 onChange를 부른다', () => {
  const o = options();
  const onChange = vi.fn();
  const run = new RunController({ ...o, onChange });
  run.submitPlan(plan);
  expect(onChange).toHaveBeenCalledTimes(2);
  expect(existsSync(join(runDir('r1'), 'events.jsonl'))).toBe(true);
});
