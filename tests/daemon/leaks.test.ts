import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { homeDir } from '../../src/core/paths.js';
import { MemorySecretStore } from '../../src/core/secrets.js';
import type { ActionRequest } from '../../src/core/types.js';
import { RunController } from '../../src/daemon/run.js';
import { approved, click, code, isolateHome, options, plan, recorded, SECRET, setup, tempDir, unreadable } from './helpers.js';

isolateHome();
const UNKNOWN = '브라우저에서 오류가 났습니다';
const goto = (url: string): ActionRequest => ({ caseId: '1', step: 0, say: '이동', kind: 'goto', url });

describe('오류 문구는 받은 글을 되돌려 주지 않는다', () => {
  const PIN = '739154';
  /** 여섯 자리 수를 모두 담아, 가려진 자리로 값을 알아내려는 글 */
  const all = Array.from({ length: 1000 }, (_, i) => String(738700 + i)).join(',');
  const message = async (work: () => unknown): Promise<string> => {
    try {
      await work();
    } catch (e) {
      expect(e).toEqual(code('bad_request'));
      return (e as Error).message;
    }
    throw new Error('거절되지 않았다');
  };

  it.each<[string, (run: RunController) => unknown]>([
    ['check의 케이스', (run) => run.check(all, 0)],
    ['모양은 맞는 케이스', (run) => run.check(PIN, 0)],
    ['check의 번호', (run) => run.check('1', all as never)],
    ['endCase의 케이스', (run) => run.endCase(all)],
    ['judge의 케이스', (run) => run.judge(all, 0, 'pass', '')],
    ['글이 아닌 케이스', (run) => run.check([all] as never, 0)],
    ['액션의 케이스', (run) => run.act({ ...click, caseId: all })],
    ['액션의 계획 줄', (run) => run.act({ ...click, step: all as never })],
    ['액션의 종류', (run) => run.act({ ...click, kind: all as never })],
    ['비밀값의 이름', (run) => run.act({ ...click, kind: 'fill', secretName: all.slice(0, 4000) })],
    ['요소 번호', (run) => run.act({ ...click, ref: all.slice(0, 4000) })],
    ['누를 키', (run) => run.act({ ...click, kind: 'press', ref: undefined, key: all.slice(0, 4000) })],
    ['계획서의 속성 이름', (run) => run.submitPlan({ ...plan, [all]: 1 })],
    ['계획서 안쪽의 속성 이름', (run) => run.submitPlan({ title: 'x', cases: [{ [all]: 1 }] })],
  ])('%s', async (_name, work) => {
    const { run, secrets } = approved();
    secrets.set('pin', PIN);
    const said = await message(() => work(run));
    expect(said).not.toMatch(/‹|7387|7391/);
    expect(said).not.toContain('pin');
    expect(said.length).toBeLessThan(200);
  });

  it.each([{ [all]: 1 }, { hosts: [`${PIN}..x`] }, { hosts: [`0${PIN}`] }, { profile: `../${PIN}` }])('주행 설정', async (patch) => {
    const o = options(0, patch as never);
    expect(await message(() => new RunController(o))).not.toMatch(/7387|7391/);
  });

  it.each(['Enter', 'Control+A', 'Shift+Tab', 'a', '/', '+', 'Control++', 'F12', 'ArrowDown', 'Digit0'])('키 %j 는 받는다', async (key) => {
    expect((await approved().run.act({ ...click, kind: 'press', ref: undefined, key })).ok).toBe(true);
  });
});

describe('주소와 비밀값이 섞인 글', () => {
  it('#이 든 비밀값의 앞부분이 남지 않는다', async () => {
    const { run, engine, secrets } = approved();
    secrets.set('hash', 'Summer#2026x');
    engine.url = 'http://127.0.0.1/?p=Summer#2026x';
    expect((await run.act(click)).url).toBe('http://127.0.0.1/?p=‹hash›');
    engine.checkResult = { ok: false, actual: `주소는 ${engine.url}` };
    expect(await run.check('1', 0)).toMatchObject({ actual: '주소는 http://127.0.0.1/?p=‹hash›' });
    engine.performError = new Error(`${engine.url} 로 가지 못함`);
    expect((await run.act(click)).error).toBe(UNKNOWN);
    expect(run.view().cases[0]!.actions.at(-1)!.detail).toBe('http://127.0.0.1/?p=‹hash› 로 가지 못함');
    expect(recorded()).not.toContain('Summer');
  });

  const dirty = 'wss://u:p@a.example/cb?auth_token=LOGIN1&x=1#LOGIN2';
  const clean = 'wss://a.example/cb?auth_token=‹가림›&x=1';

  it('에이전트가 적는 모든 글의 주소를 정리해 기록한다', async () => {
    const { run, engine } = approved();
    const labels: string[] = [];
    const point = engine.point.bind(engine);
    engine.point = (ref, label, ms, signal) => (labels.push(label), point(ref, label, ms, signal));
    await run.act({ ...click, step: null, say: `누름 ${dirty}`, expect: `이동 ${dirty}`, unplannedReason: `까닭 ${dirty}` });
    await run.act({ ...click, kind: 'fill', text: dirty });
    await run.check('1', 1, { verdict: 'pass', reason: `주소가 ${dirty}` });
    run.judge('1', 2, 'pass', `메모 ${dirty}`);
    await run.requestHuman(`열어 주세요 ${dirty}`);
    await run.requestHuman(`열어 주세요 ${dirty}`); // 같은 청이면 새로 청하지 않는다
    run.humanAnswer('done');
    run.agentDone(`끝 ${dirty}`);
    expect(run.view().humanTurns).toHaveLength(1);
    expect(run.view().agentNote).toBe(`끝 ${clean}`);
    expect(labels[0]).toBe(`누름 ${clean}`);
    expect(engine.inputs[1]!.text).toBe(dirty);
    expect(recorded()).not.toMatch(/LOGIN|u:p@/);
  });

  it('되돌려 보내는 메모와 화면 읽기의 주소도 정리한다', async () => {
    const { run, engine } = setup();
    run.submitPlan(plan);
    run.returnPlan(`여기 ${dirty}`);
    expect(await run.waitPlan(0)).toEqual({ status: 'returned', memo: `여기 ${clean}` });
    run.approve(run.submitPlan(plan).revision);
    engine.url = 'http://u:p@127.0.0.1/?code=LOGIN1#LOGIN2';
    engine.elements = [{ ref: 'e1', role: 'link', name: `링크 ${dirty}`, value: dirty, states: [] }];
    const seen = await run.snapshot();
    expect(seen).toMatchObject({ url: 'http://127.0.0.1/?code=‹가림›', elements: [{ name: `링크 ${clean}`, value: clean }] });
    expect(JSON.stringify(seen)).not.toMatch(/LOGIN|u:p@/);
  });

  it('계획서의 주소 모양은 바꾸지 않는다', async () => {
    const p = structuredClone(plan) as { cases: { expectations: object[] }[] };
    const how = { kind: 'url', pattern: 'http://127.0.0.1/cb?code=*' };
    p.cases[0]!.expectations[0] = { text: '주소', verify: 'program', how };
    const { run, engine } = setup();
    run.approve(run.submitPlan(p).revision);
    await run.check('1', 0);
    expect(engine.checks).toEqual([how]);
  });
});

describe('비밀값을 읽지 못할 때', () => {
  const padded = `${SECRET}\n`;

  it('앞뒤에 공백이 붙은 채 저장된 값이 있으면 기록하지 않는다', async () => {
    const { run, engine, secrets } = approved();
    unreadable(secrets, padded);
    await expect(run.act(click)).rejects.toThrow(/열쇠 보관함/);
    await expect(run.act({ ...click, kind: 'fill', secretName: 'qa-password' })).rejects.toThrow(/열쇠 보관함/);
    expect(engine.calls).toEqual([]);
  });

  it.each(['오류', '없음'])('하나를 읽지 못해도(%s) 나머지는 화면에서 가린다', (how) => {
    setup().run.submitPlan({ ...plan, title: 'LateSecret1' });
    const secrets = {
      list: () => ['locked', 'late'].map((name) => ({ name, hosts: [], stamp: '1' })),
      get: (name: string) => {
        if (name === 'late') return 'LateSecret1';
        if (how === '오류') throw new Error('잠김');
        return undefined;
      },
      set() {}, remove() {},
    };
    const run = RunController.restore({ ...options(), secrets });
    expect(run.view().pendingPlan!.title).toBe('‹late›');
  });

  it('되돌려 보낸 메모는 가리지 못한 채 에이전트에게 주지 않는다', async () => {
    const { run } = setup();
    run.submitPlan(plan);
    run.returnPlan('값은 LateSecret1');
    const locked = { list: () => [{ name: 'late', hosts: [], stamp: '1' }], get: () => undefined, set() {}, remove() {} };
    await expect(RunController.restore({ ...options(), secrets: locked }).waitPlan(0)).rejects.toThrow(/열쇠 보관함/);
    const late = new MemorySecretStore();
    late.set('late', 'LateSecret1');
    expect(await RunController.restore({ ...options(), secrets: late }).waitPlan(0)).toEqual({ status: 'returned', memo: '값은 ‹late›' });
  });

  it('되돌려 보내는 메모도 가린 뒤의 길이로 본다', () => {
    const { run } = setup();
    run.submitPlan(plan);
    expect(() => run.returnPlan(`${'가'.repeat(3990)}${SECRET}`)).toThrow(/4000자/);
    expect(run.view().phase).toBe('awaiting_approval');
  });
});

describe('주행 설정', () => {
  it.each(['처음 연 주행', '되살린 주행'])('%s: 검사 뒤에 호출한 쪽이 바꿔도 목록이 넓어지지 않는다', async (how) => {
    const o = options();
    if (how === '되살린 주행') setup();
    const ownPorts = [4555];
    const run = how === '되살린 주행' ? RunController.restore({ ...o, ownPorts }) : new RunController({ ...o, ownPorts });
    run.approve(run.submitPlan(plan).revision);
    o.config.hosts.push('evil.example');
    ownPorts.pop();
    await expect(run.act(goto('http://evil.example/'))).rejects.toEqual(code('host'));
    await expect(run.act(goto('http://127.0.0.1:4555/'))).rejects.toEqual(code('host'));
    await run.launch({ profileDir: '/tmp/none' });
    expect(o.engine.denyPorts).toEqual([4555]);
    expect(() => o.engine.hosts.push('evil.example')).toThrow();
    expect(run.view().config.hosts).toEqual(['127.0.0.1']);
  });

  it.each([[undefined], [[0]], [['4555']], [[70000]]])('자기 포트가 %j 이면 열지 않는다', (ownPorts) => {
    expect(() => new RunController({ ...options(), ownPorts: ownPorts as never })).toThrow(/ownPorts/);
  });

  it('노션 주소는 https 주소의 모양만 받고, 주행을 연 뒤에는 바뀌지 않는다', async () => {
    for (const notionUrl of ['http://notes.example/p', 'notes.example/p', 'file:///etc/hosts', 'https://', 'https://notes', 'https://u:p@notes.example/p', 'https://notes.example/가 나', ' https://notes.example/p', 'https://notes.example/p\u200b', 'https:\\\\notes.example/p']) {
      expect(() => setup(0, { notionUrl }), notionUrl).toThrow(/notionUrl/);
    }
    const notionUrl = 'https://www.notion.so/팀/Report-1?v=2';
    const given = { notionUrl };
    const { run } = setup(0, given);
    given.notionUrl = 'https://evil.example/p';
    expect(() => run.submitPlan({ ...plan, notionUrl: 'https://evil.example/p' })).toThrow();
    (run.view().config as { notionUrl?: string }).notionUrl = 'https://evil.example/p';
    run.approve(run.submitPlan(plan).revision);
    run.agentDone('https://evil.example/p');
    run.finalize();
    expect(run.view().config.notionUrl).toBe(notionUrl);
    expect((await run.report()).notionUrl).toBe(notionUrl);
  });

  it('올릴 폴더가 뿌리, 홈, 홈을 품는 폴더이면 거절한다', () => {
    for (const uploadDir of ['/', homedir(), dirname(homedir())]) expect(() => setup(0, { uploadDir })).toThrow(/uploadDir/);
  });

  it('올릴 폴더가 도구의 데이터 폴더와 겹치면, 아직 없는 폴더여도 거절한다', () => {
    const base = tempDir();
    vi.stubEnv('QAV_HOME', join(base, 'data', 'qav'));
    expect(() => setup(0, { uploadDir: base })).toThrow(/uploadDir/);
    mkdirSync(join(homeDir(), 'runs'), { recursive: true });
    for (const uploadDir of [base, join(base, 'data'), homeDir(), join(homeDir(), 'runs')]) {
      expect(() => setup(0, { uploadDir })).toThrow(/uploadDir/);
    }
  });
});
