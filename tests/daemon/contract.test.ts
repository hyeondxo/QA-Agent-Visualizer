import { mkdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ActionRequest } from '../../src/core/types.js';
import { readUpload } from '../../src/daemon/uploads.js';
import { EngineError } from '../../src/engine/engine.js';
import { approved, called, click, code, fillSecret, isolateHome, recorded, SECRET, sleep, tempDir } from './helpers.js';

isolateHome();
const never = (): Promise<never> => new Promise(() => {});
/** 풀리지 않으면 시험의 제한 시간에 걸린다. 엔진의 제한 시간(가장 짧은 것이 15초)보다 짧아야 한다 */
const QUICK = 5000;

describe('비밀값은 등록한 사이트의 틀에만 들어간다', () => {
  it.each([['이름', fillSecret], ['글로 직접', { ...fillSecret, secretName: undefined, text: `앞 ${SECRET}` }]])('다른 사이트의 끼워진 틀이면 거절한다(%s)', async (_how, request) => {
    const { run, engine, events } = approved();
    engine.frameUrl = 'https://pay.example.org/frame';
    await expect(run.act(request)).rejects.toEqual(code('secret_site'));
    expect(engine.inputs).toEqual([]);
    expect(events().at(-1)).toMatchObject({ type: 'action_blocked', reason: 'secret_site' });
    expect(run.view().cases[0]!.result).not.toBe('fail');
    engine.frameUrl = 'http://127.0.0.1/frame';
    expect((await run.act(request)).ok).toBe(true);
  });

  it('비밀값이 아닌 글은 다른 사이트의 틀에도 들어간다', async () => {
    const { run, engine } = approved();
    engine.frameUrl = 'https://pay.example.org/frame';
    expect((await run.act({ ...fillSecret, secretName: undefined, text: '홍길동' })).ok).toBe(true);
  });

  it('사이트를 정하지 않은 값은 어디에도 넣을 수 없고, 글에 든 값마다 사이트를 본다', async () => {
    const { run, secrets } = approved();
    secrets.set('loose', 'NoSite99');
    await expect(run.act({ ...fillSecret, secretName: 'loose' })).rejects.toEqual(code('secret_site'));
    await expect(run.act({ ...fillSecret, secretName: undefined, text: `${SECRET} NoSite99` })).rejects.toEqual(code('secret_site'));
  });

  it('글자를 넣던 도중에 틀이 다른 사이트로 바뀌면 그 뒤의 글자는 들어가지 않는다', async () => {
    const { run, engine } = approved();
    let typed = 0;
    engine.perform = async (_req, o) => {
      for (const url of ['http://127.0.0.1/', 'http://127.0.0.1/', 'https://evil.example/']) {
        o.beforeInput(url);
        typed++;
      }
      return {};
    };
    await expect(run.act(fillSecret)).rejects.toEqual(code('secret_site'));
    expect(typed).toBe(2);
    expect(run.view().cases[0]!.actions[0]).toMatchObject({ status: 'interrupted', blockedReason: 'secret_site' });
  });
});

describe('답하지 않는 브라우저', () => {
  it.each(['멈춤', '취소'])('화면 읽기와 확인이 끝나지 않아도 %s으로 바로 풀린다', async (how) => {
    for (const what of ['snapshot', 'check'] as const) {
      const { run, engine } = approved();
      engine[what] = never;
      const reached = called(engine, what);
      const agent = new AbortController();
      const work = what === 'snapshot' ? run.snapshot({ signal: agent.signal }) : run.check('1', 0, undefined, { signal: agent.signal });
      const refused = expect(work).rejects.toEqual(code(how === '멈춤' ? 'stopped' : 'cancelled'));
      await reached();
      if (how === '멈춤') run.stop();
      else agent.abort();
      await refused;
      vi.unstubAllEnvs();
      vi.stubEnv('QAV_HOME', tempDir());
    }
  }, QUICK);

  it.each(['visibleText', 'fieldValues', 'screenshot'] as const)('촬영(%s)이 끝나지 않아도 멈춤으로 풀리고, 이미 한 액션의 결과는 남는다', async (what) => {
    const { run, engine } = approved();
    engine[what] = never;
    const reached = called(engine, what);
    const acting = run.act(click);
    await reached();
    run.stop();
    await expect(acting).resolves.toMatchObject({ ok: true });
    expect(run.view().cases[0]!.actions[0]).toMatchObject({ screenshotSkipped: 'failed' });
  }, QUICK);

  it('신호를 듣지 않는 엔진의 입력도 멈춤으로 풀리고, 늦게 관문에 와도 입력하지 못한다', async () => {
    const { run, engine } = approved();
    let late: (() => void) | undefined;
    engine.perform = (_req, o) => new Promise(() => void (late = () => o.beforeInput('')));
    const refused = expect(run.act(click)).rejects.toEqual(code('stopped'));
    await vi.waitFor(() => expect(late).toBeDefined(), { interval: 1 });
    run.stop();
    await refused;
    expect(late).toThrow();
  }, QUICK);

  it('정해진 시간이 지나면 정해진 문구로 답하고 다음 명령을 받는다', async () => {
    const { run, engine } = approved();
    const read = engine.snapshot.bind(engine);
    engine.snapshot = never;
    vi.useFakeTimers();
    try {
      const refused = expect(run.snapshot()).rejects.toMatchObject({ code: 'engine', message: '브라우저가 정해진 시간 안에 답하지 않았습니다' });
      await vi.advanceTimersByTimeAsync(60_000);
      await refused;
    } finally {
      vi.useRealTimers();
    }
    engine.snapshot = read;
    await run.snapshot();
  });
});

describe('사람이 창을 닫음', () => {
  it('주행이 멈춘 것으로 닫히고, 기다리던 에이전트가 까닭을 안다', async () => {
    const { run, engine, events } = approved();
    await run.launch({ profileDir: '/tmp/none' });
    await run.requestHuman('캡차');
    const waiting = expect(run.waitHuman(5000)).rejects.toThrow(/창이 닫혀/);
    engine.closeWindow();
    await waiting;
    expect(run.view()).toMatchObject({ phase: 'stopped', stopReason: 'browser_closed' });
    expect(events().at(-1)).toMatchObject({ type: 'stopped', reason: 'browser_closed' });
  });

  it('다 돈 뒤에 닫으면 마무리할 수 있다', async () => {
    const { run, engine } = approved();
    await run.launch({ profileDir: '/tmp/none' });
    run.agentDone();
    engine.closeWindow();
    run.finalize();
    expect(run.view().phase).toBe('finalized');
  });

  it('탭이 닫혀 엔진이 던진 것은 오류로 답하고 죽지 않는다', async () => {
    const { run, engine } = approved();
    engine.performError = new EngineError('closed', `page.click: Target closed ${SECRET}`);
    expect(await run.act(click)).toMatchObject({ ok: false, error: '브라우저의 창이나 탭이 닫혔습니다' });
    expect(recorded()).toContain('Target closed ‹qa-password›');
  });
});

describe('화면 읽기의 크기', () => {
  it('가린 뒤에 자르므로, 잘린 자리에 비밀값의 앞부분이 남지 않는다', async () => {
    const { run, engine } = approved();
    engine.elements = [{ ref: 'e1', role: 'text', name: `${'가'.repeat(996)}${SECRET}`, value: 'x'.repeat(5000), options: ['y'.repeat(900)], states: [] }];
    const seen = await run.snapshot();
    expect(seen.truncated).toBe(true);
    expect(JSON.stringify(seen)).not.toContain('S3c');
    expect(seen.elements[0]!.name).toMatch(/^가{996}‹qa-…\(잘림\)$/);
    expect(JSON.stringify(seen).length).toBeLessThan(3000);
  });

  it('전체 크기에 상한이 있고, 작은 화면에는 표시가 없다', async () => {
    const { run, engine } = approved();
    expect((await run.snapshot()).truncated).toBeUndefined();
    engine.elements = Array.from({ length: 3000 }, (_, i) => ({ ref: `e${i}`, role: 'button', name: '긴 이름 '.repeat(100), states: [] }));
    const seen = await run.snapshot();
    expect(seen.truncated).toBe(true);
    expect(JSON.stringify(seen).length).toBeLessThan(210_000);
    expect(seen.elements.length).toBeGreaterThan(100);
  });

  it('확인의 실제 값도 가린 뒤에 자른다', async () => {
    const { run, engine } = approved();
    engine.checkResult = { ok: false, actual: `${'a'.repeat(3997)}${SECRET}${'b'.repeat(9000)}` };
    const seen = (await run.check('1', 0)) as { actual: string };
    expect(seen.actual.length).toBeLessThan(4100);
    expect(seen.actual).not.toContain('S3');
  });
});

it('열쇠 보관함은 값이 바뀌지 않았으면 다시 읽지 않는다', async () => {
  const { run, secrets } = approved();
  const get = vi.spyOn(secrets, 'get');
  await run.act(fillSecret);
  await run.snapshot();
  await run.check('1', 0);
  expect(get).not.toHaveBeenCalled();
  secrets.set('qa-password', 'N3wvalue!', ['127.0.0.1']);
  await run.act(fillSecret);
  expect(get).toHaveBeenCalledTimes(1);
  expect(recorded()).not.toMatch(/S3cret|N3wvalue/);
});

it('보여 주는 틈에 일시중지하면 재개할 때까지 입력하지 않는다', async () => {
  const { run, engine } = approved(30);
  const pointing = called(engine, 'point');
  const acting = run.act(click);
  await pointing();
  run.pause();
  await sleep(60);
  expect(engine.inputs).toEqual([]);
  run.resume();
  expect((await acting).ok).toBe(true);
});

describe('올릴 파일', () => {
  const upload: ActionRequest = { caseId: '1', step: 0, say: '올리기', kind: 'upload', ref: 'e1', file: 'a.txt' };
  function folder() {
    const base = tempDir();
    const uploadDir = join(base, 'files');
    mkdirSync(join(uploadDir, 'in'), { recursive: true });
    mkdirSync(join(base, 'out'));
    writeFileSync(join(uploadDir, 'a.txt'), '올릴 것');
    writeFileSync(join(uploadDir, 'in', 'b.txt'), '올릴 것');
    writeFileSync(join(base, 'out', 'b.txt'), '올리면 안 되는 것');
    return { base, uploadDir };
  }

  it('검사한 내용을 넘기므로, 그 뒤에 파일을 바꿔치기해도 다른 것이 올라가지 않는다', async () => {
    const { base, uploadDir } = folder();
    const { run, engine } = approved(0, { uploadDir });
    engine.onPerform = () => {
      renameSync(join(uploadDir, 'a.txt'), join(uploadDir, 'old.txt'));
      symlinkSync(join(base, 'out', 'b.txt'), join(uploadDir, 'a.txt'));
    };
    await run.act(upload);
    expect(engine.files.map((f) => [f.name, f.content.toString()])).toEqual([['a.txt', '올릴 것']]);
  });

  it('보여 주는 틈에 링크로 바뀌면 올리지 않는다', async () => {
    const { base, uploadDir } = folder();
    const { run, engine } = approved(0, { uploadDir });
    engine.onPoint = () => {
      renameSync(join(uploadDir, 'a.txt'), join(uploadDir, 'old.txt'));
      symlinkSync(join(base, 'out', 'b.txt'), join(uploadDir, 'a.txt'));
    };
    expect(await run.act(upload)).toMatchObject({ ok: false, error: '올릴 파일의 폴더 안에 있는 파일이 아닙니다' });
    expect(engine.files).toEqual([]);
  });

  it('앞의 폴더가 밖을 가리키는 링크로 바뀌어도 읽지 않는다', () => {
    const { base, uploadDir } = folder();
    expect(readUpload('in/b.txt', uploadDir, join(base, 'home'))).toMatchObject({ name: 'b.txt' });
    renameSync(join(uploadDir, 'in'), join(uploadDir, 'old'));
    symlinkSync(join(base, 'out'), join(uploadDir, 'in'));
    expect(readUpload('in/b.txt', uploadDir, join(base, 'home'))).toBeUndefined();
  });
});
