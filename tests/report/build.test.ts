import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runDir } from '../../src/core/paths.js';
import { Redactor, SecretUnavailableError } from '../../src/core/redact.js';
import { buildReport } from '../../src/report/build.js';
import { plain } from '../../src/report/markdown.js';
import { counts } from '../../src/ui/labels.js';
import { EngineError } from '../../src/engine/engine.js';
import type { RunController } from '../../src/daemon/run.js';
import { approved as drive, cells, click, isolateHome, plan, SECRET, sceneOf, setup as prepare, tempDir } from '../daemon/helpers.js';

isolateHome();

let current: RunController;
const approved = (...o: Parameters<typeof drive>) => {
  const s = drive(...o);
  current = s.run;
  return s;
};
const setup = (...o: Parameters<typeof prepare>) => {
  const s = prepare(...o);
  current = s.run;
  return s;
};
/** 보고서는 멈춤과 마무리에 답한 뒤에 쓴다 */
const read = async (): Promise<string> => {
  await current.settled();
  return readFileSync(join(runDir('r1'), 'report.md'), 'utf8');
};
/** 실패 하나, 판단 대기 하나가 있는 주행 */
async function driven() {
  const s = approved();
  await s.run.act(click);
  s.engine.checkResult = { ok: false, actual: '오류 화면' };
  await s.run.check('1', 0);
  await s.run.check('1', 1, { verdict: 'pass', reason: '맞음' });
  await s.run.act({ caseId: '2', step: 0, say: '보기', kind: 'click', ref: 'e1' });
  await s.run.check('2', 0);
  return s;
}

describe('보고서', () => {
  it('요약의 수가 화면 상태와 같고, 끊김·막힘·앞선 계획의 실패를 따로 센다', async () => {
    const s = await driven();
    s.engine.performError = new EngineError('wrong_element');
    await s.run.act(click).catch(() => {});
    s.engine.performError = undefined;
    s.run.approve(s.run.submitPlan({ ...plan, cases: [{ ...plan.cases[0]!, steps: ['바뀜', '둘'] }, plan.cases[1]!] }).revision);
    await s.run.act(click);
    s.run.agentDone();
    s.run.finalize();
    const n = counts(s.run.view());
    expect(n).toMatchObject({ total: 2, blocked: 1, prior: 1, interrupted: 0, results: { unchecked: 1, needs_human: 1 } });
    expect(cells((await read()))).toMatchObject({
      '전체 케이스': '2', 통과: String(n.results.pass), 실패: String(n.results.fail), 미확인: '1', '판단 대기 케이스': '1', '끊긴 액션': '0', '막힌 액션': '1', '앞선 계획의 실패': '1',
    });
    expect((await read())).toMatch(/## 앞선 계획에서의 실패\n\n- 계획 1의 \\\[1\\\] 로그인: 환영\n {2}- 실제: 오류 화면/);
    expect((await read())).toContain('조작 실수: 그 요소에 할 수 없는 액션** (앞선 계획 1)');
  });

  it('실패한 확인에 기대와 실제가 함께 적히고, 판정한 쪽이 적힌다', async () => {
    const { run } = await driven();
    run.stop();
    expect((await read())).toMatch(/- \*\*실패\*\* \(판정: 프로그램\) 환영\n {2}- 기대: 프로그램이 확인. 화면에 이 글이 보이는지: 환영합니다\n {2}- 실제: 오류 화면/);
    expect((await read())).toMatch(/- \*\*통과\*\* \(판정: 에이전트\) 안내\n {2}- 이유: 맞음/);
  });

  it('중단된 주행은 중단됨이 적히고 거기까지의 케이스가 들어 있다. 멈춘 뒤의 판단도 반영된다', async () => {
    const { run } = await driven();
    expect(await run.report()).toMatchObject({ report: null, ended: false, phase: 'running', images: [] });
    run.stop();
    expect((await read())).toContain('**중단됨**: 사람이 멈췄습니다');
    expect(cells((await read()))).toMatchObject({ 상태: '중단됨', '판단 대기 케이스': '1' });
    expect((await read())).toContain('\\[1\\] 로그인');
    run.judge('2', 0, 'pass', '좋음', sceneOf(run));
    expect(cells((await read()))).toMatchObject({ '판단 대기 케이스': '0', 통과: '1' });
    expect((await run.report()).report).toBe(join(runDir('r1'), 'report.md'));
    expect(statSync(join(runDir('r1'), 'report.md')).mode & 0o777).toBe(0o600);
  });

  it('보고서를 쓰지 못했거나 지워졌으면 report를 부를 때 다시 쓴다', async () => {
    const { run, secrets } = await driven();
    const file = join(runDir('r1'), 'report.md');
    const locked = vi.spyOn(secrets, 'list').mockImplementation(() => {
      throw new Error('잠김');
    });
    run.stop(); // 보고서를 못 써도 멈춤은 된다
    expect(run.view().phase).toBe('stopped');
    expect(existsSync(file)).toBe(false);
    await run.settled();
    await expect(run.report()).rejects.toThrow(SecretUnavailableError);
    locked.mockRestore();
    expect((await run.report()).report).toBe(file);
    rmSync(file);
    await run.report();
    expect(existsSync(file)).toBe(true);
  });

  it('images에는 실패와 사람 판단의 스크린샷만 전체 경로로 있고, 보고서에도 같은 그림이 있다', async () => {
    const { run } = await driven();
    run.stop();
    const { images } = await run.report();
    expect(images.map((i) => i.caption)).toEqual(['[1] 로그인 - 실패: 환영', '[2] 보기 - 사람 판단: 보기 좋음']);
    for (const { file } of images) {
      expect(existsSync(file)).toBe(true);
      expect((await read())).toContain(`](${file.slice(runDir('r1').length + 1)})`);
    }
  });

  it('찍지 못한 그림은 까닭이 적힌다', async () => {
    const { run, engine } = approved();
    engine.text = SECRET;
    await run.check('2', 0);
    run.stop();
    expect((await read())).toContain('그림: 화면에 비밀값이 글자로 보여 스크린샷을 찍지 않았습니다');
  });
});

describe('보고서의 비밀값', () => {
  it('에이전트가 이유에 적은 비밀값과 주소의 쿼리에 든 비밀값이 보고서에 없다', async () => {
    const { run, engine } = approved();
    engine.url = `http://127.0.0.1/a?q=${encodeURIComponent(SECRET)}&token=abcdef#x`;
    engine.performError = new EngineError('timeout', `안쪽 ${SECRET}`);
    await run.act(click);
    engine.performError = undefined;
    await run.check('1', 1, { verdict: 'fail', reason: `${SECRET} 로 로그인함` });
    run.agentDone(`메모 ${SECRET}`);
    run.finalize();
    expect((await read())).not.toContain(SECRET);
    expect((await read())).not.toMatch(/S3cret|abcdef|#x/);
    expect((await read())).toContain('‹qa-password› 로 로그인함');
  });

  it('기록한 뒤에 등록한, 마크다운 기호가 든 비밀값도 꾸미기 전에 가린다', async () => {
    const { run, secrets } = approved();
    await run.check('1', 1, { verdict: 'fail', reason: '값은 a_b*c[d] 임' });
    run.stop();
    expect((await read())).toContain('a\\_b\\*c\\[d\\]');
    secrets.set('late', 'a_b*c[d]', []);
    await run.report();
    expect((await read())).toContain('값은 ‹late› 임');
    expect((await read())).not.toMatch(/a\\?_b/);
    // 화면에서 가린 상태를 넘기지 않아도 보고서가 스스로 가린다
    const raw = { ...run.view(), agentNote: '값은 a_b*c[d] 임' };
    expect((await buildReport(raw, new Redactor(secrets), '/tmp/x')).markdown).not.toMatch(/a\\?_b/);
  });
});

describe('글을 글자로 남기기', () => {
  it.each([
    ['<img src=x onerror=1>', '\\<img src=x onerror=1>'], ['a|b', 'a\\|b'], ['한\n줄\r\n더', '한 줄 더'], ['`코드`', '\\`코드\\`'],
    ['# 제목', '\\# 제목'], ['- 목록', '\\- 목록'], ['1. 목록', '1\\. 목록'], ['> 인용', '\\> 인용'], ['**굵게** _기울임_', '\\*\\*굵게\\*\\* \\_기울임\\_'],
    ['[글](http://a.test)', '`[글](http://a.test)`'], ['가 https://a.test/x|y 나', '가 `https://a.test/x`\\|y 나'],
    ['www.a.test 와 @kim, a@b.test', '`www.a.test` 와 `@kim,` `a@b.test`'], ['#12 와 a/b#3', '`#12` 와 `a/b#3`'], ['가 `@kim` 나', '가 \\``@kim`\\` 나'], ['가\u202e나', '가\\[U+202E\\]나'],
    ['![x](y)', '\\!\\[x\\]\\(y\\)'], ['&lt;b&gt;', '\\&lt;b\\&gt;'], ['_www.a.test/x', '`_www.a.test/x`'], ['a\\|b', 'a\\\\\\|b'], ['$x$ ~~y~~', '\\$x\\$ \\~\\~y\\~\\~'],
  ])('%s', (given, expected) => expect(plain(given)).toBe(expected));

  it('케이스 제목의 |, 줄바꿈, 태그, 제목 표시가 표와 표기를 깨지 않는다', async () => {
    const s = approved();
    const title = 'a|b\n## <b>제목</b> `x`';
    s.run.approve(s.run.submitPlan({ title: 't', cases: [{ ...plan.cases[1]!, title }] }).revision);
    s.run.stop();
    const lines = (await read()).split('\n');
    const row = lines.find((l) => l.startsWith('| 2 |'))!;
    expect(row).toBe('| 2 | a\\|b \\#\\# \\<b>제목\\</b> \\`x\\` | 대기 |');
    expect(row.split(/(?<!\\)\|/)).toHaveLength(5);
    expect(lines.filter((l) => l.startsWith('## '))).toEqual(['## \\[2\\] a\\|b \\#\\# \\<b>제목\\</b> \\`x\\`']);
    expect((await read())).not.toMatch(/(?<!\\)<b>/);
  });
});

describe('보고서에 빠지는 것이 없다', () => {
  it('도구의 오류로 확인하지 못한 항목은 까닭이 그 케이스에 적힌다', async () => {
    const { run, engine } = approved();
    await run.act({ caseId: '2', step: 0, say: '보기', kind: 'click', ref: 'e1' });
    engine.checkError = new EngineError('timeout');
    await run.check('1', 0).catch(() => {});
    engine.snapshotError = new EngineError('closed');
    await run.snapshot().catch(() => {});
    run.agentDone();
    run.finalize();
    const [, first, second] = (await read()).split('\n## ');
    expect(first).toMatch(/\*\*미확인\*\*.* 환영\n {2}- 도구 오류: 확인을 하지 못함. 브라우저가 정해진 시간 안에 답하지 않았습니다/);
    expect(second).toContain('도구 오류: 화면 읽기를 하지 못함');
    expect(second).not.toContain('확인을 하지 못함');
  });

  it('계획서와 주행 이름에 든 주소의 토큰이 보고서와 그림의 설명에 없다', async () => {
    const url = 'https://app.example.test/a?token=abc123&x=1';
    const { run } = approved(0, { name: `연습 ${url}` });
    const c = { ...plan.cases[1]!, title: `보기 ${url}`, source: `www.example.test/b?token=abc123`, expectations: [{ text: `맞음 ${url}`, verify: 'human' }] };
    run.approve(run.submitPlan({ title: 't', cases: [c] }).revision);
    await run.check('2', 0);
    run.stop();
    expect((await read())).not.toContain('abc123');
    expect(JSON.stringify((await run.report()).images)).not.toContain('abc123');
    expect((await read())).toContain('`https://app.example.test/a?token=‹가림›&x=1`');
  });

  it('바로 막힌 goto의 주소, 적지 않은 대화 상자가 있다는 것, 사람 차례의 일이 적힌다', async () => {
    const { run, engine } = approved();
    await run.launch({ profileDir: 'x' });
    await run.act({ caseId: '1', step: 0, say: '바깥으로', kind: 'goto', url: 'https://outside.test/a?token=abc123' }).catch(() => {});
    await run.requestHuman('로그인');
    engine.dialog({ type: 'alert', message: '비밀 안내', handled: 'accepted' });
    run.humanAnswer('done');
    await run.act(click);
    for (let i = 0; i < 201; i++) engine.dialog({ type: 'alert', message: '알림', handled: 'accepted' });
    run.stop();
    expect((await read())).toContain('막힌 주소: `https://outside.test/a?token=‹가림›`');
    expect((await read())).toContain('대화 상자가 너무 많아 일부는 적지 않았습니다');
    expect((await read())).toMatch(/로그인\n {2}- 알림 창을 수락함 1번/);
    expect((await read())).not.toContain('비밀 안내');
  });

  it('케이스의 표에서 다시 확인해 통과한 것과 액션 없이 통과한 것이 통과와 구분된다', async () => {
    const { run, engine } = approved();
    const c = (id: string) => ({ id, title: `케이스 ${id}`, steps: ['보기'], expectations: [plan.cases[0]!.expectations[0]!] });
    run.approve(run.submitPlan({ title: 't', cases: ['1', '2', '3'].map(c) }).revision);
    for (const caseId of ['1', '2']) await run.act({ caseId, step: 0, say: '보기', kind: 'click', ref: 'e1' });
    engine.checkResult = { ok: false, actual: '없음' };
    await run.check('2', 0);
    engine.checkResult = { ok: true, actual: '있음' };
    for (const id of ['1', '2', '3']) await run.check(id, 0);
    run.stop();
    expect((await read()).split('\n').filter((l) => /^\| \d \| 케이스/.test(l))).toEqual([
      '| 1 | 케이스 1 | 통과 |', '| 2 | 케이스 2 | 다시 확인해 통과 |', '| 3 | 케이스 3 | 액션 없이 통과 |',
    ]);
  });

  it('사건과 비밀값이 그대로면 다시 만들지 않고, 바뀌면 다시 만든다', async () => {
    const { run, secrets } = approved();
    await run.check('1', 1, { verdict: 'pass', reason: 'late-value 임' });
    run.stop();
    const texts = vi.spyOn(Redactor.prototype, 'again');
    await Promise.all(Array.from({ length: 5 }, () => run.report()));
    const once = texts.mock.calls.length;
    await run.report();
    expect(texts.mock.calls.length).toBe(once);
    expect(await read()).toContain('late-value');
    secrets.set('late', 'late-value', []);
    await run.report();
    expect(await read()).not.toContain('late-value');
  });

  it('멈춤을 기록하지 못한 주행도 표의 합이 전체와 같다', async () => {
    const { run, log } = approved();
    await run.act(click);
    vi.spyOn(log, 'append').mockImplementation(() => {
      throw new Error('디스크가 가득 참');
    });
    expect(() => run.stop()).toThrow();
    await run.report();
    const t = cells((await read()));
    expect(t['진행 중']).toBe('1');
    expect(['통과', '실패', '미확인', '판단 대기 케이스', '대기', '진행 중'].reduce((sum, k) => sum + Number(t[k] ?? 0), 0)).toBe(Number(t['전체 케이스']));
  });

  it('하지 않은 계획 줄과, 장면 뒤에 한 액션의 수가 적힌다', async () => {
    const { run } = approved();
    await run.check('2', 0);
    await run.act({ caseId: '2', step: 0, say: '보기', kind: 'click', ref: 'e1' });
    await run.act({ ...click, step: 1 });
    run.stop();
    expect((await read())).toMatch(/액션이 없는 계획 줄\n\n- 1번: 비밀번호 입력\n/);
    expect((await read())).toContain('이 장면 뒤의 액션 1개');
  });

  it.each([['역슬래시', '\\'.repeat(1000)], ['폭 없는 글자', '\u200b'.repeat(1000)]])('하지 않은 계획 줄이 많고 %s가 가득해도 보고서를 만든다', async (_name, filler) => {
    const { run } = setup();
    run.approve(run.submitPlan({ title: '연습', cases: [{ ...plan.cases[1]!, steps: Array.from({ length: 200 }, (_, i) => `${i}${filler}`) }] }).revision);
    await run.act({ caseId: '2', step: 0, say: '보기', kind: 'click', ref: 'e1' });
    await run.endCase('2');
    run.stop();
    expect((await run.report()).report).toBe(join(runDir('r1'), 'report.md'));
    const markdown = await read();
    expect(markdown.match(/^- \d+번: /gm)).toHaveLength(199);
    expect(markdown.length).toBeGreaterThan(300_000);
  });

  it('계획서와 판정에 적힌 사용자 폴더는 보고서와 그림의 설명에서 ~로 바뀐다', async () => {
    const { run } = setup();
    const [users, linux] = ['Users', 'home'].map((d) => ['', d, 'someone'].join('/'));
    const human = { text: `${users}/shots/a.png와 같음`, verify: 'human' as const };
    run.approve(run.submitPlan({ title: '연습', cases: [{ ...plan.cases[0]!, source: `${users}/qa/cases.md`, title: `${linux}/b 확인`, expectations: [plan.cases[0]!.expectations[1]!, human] }] }).revision);
    await run.check('1', 0, { verdict: 'fail', reason: `${users}/out.txt와 ${homedir()}/x에서 확인` });
    await run.check('1', 1);
    run.stop();
    const { images } = await run.report();
    const markdown = await read();
    for (const text of [markdown, ...images.map((i) => i.caption)]) expect(text).not.toMatch(/someone|Users|home/);
    expect(markdown).not.toContain(homedir());
    expect(markdown).toContain('출처: \\~/qa/cases.md');
    expect(markdown).toContain('이유: \\~/out.txt와 \\~/x에서 확인');
    expect(images.at(-1)!.caption).toBe('[1] ~/b 확인 - 사람 판단: ~/shots/a.png와 같음');
  });

  it('보고서와 그림의 설명에 이 컴퓨터의 경로가 없다. 기록의 자리는 report의 답으로만 알린다', async () => {
    const files = tempDir();
    writeFileSync(join(files, 'a.txt'), '올릴 것');
    const s = approved(0, { uploadDir: files, notionUrl: 'https://notes.example/p' });
    const upload = { caseId: '1', step: 0, say: '올리기', kind: 'upload' as const, ref: 'e1', file: join(files, 'a.txt') };
    await s.run.act(upload);
    s.engine.performError = new Error(`ENOENT: ${join(files, 'a.txt')} ${homedir()}`);
    await s.run.act(upload);
    s.engine.performError = undefined;
    s.engine.checkError = new Error(join(homedir(), 'x'));
    await s.run.check('1', 0).catch(() => {});
    await s.run.check('2', 0);
    s.run.stop();
    const { images, runDir: dir } = await s.run.report();
    expect(dir).toBe(runDir('r1'));
    expect(images).toHaveLength(2);
    const markdown = await read();
    for (const text of [markdown, ...images.map((i) => i.caption)]) {
      for (const path of [dir, files, homedir(), tmpdir(), process.cwd(), process.execPath]) expect(text).not.toContain(path);
    }
    expect(markdown).toMatch(/\n주행 번호: r1\n$/);
    expect(markdown.match(/!\[.*?\]\((.*?)\)/g)).toHaveLength(2);
    for (const [, link] of markdown.matchAll(/!\[.*?\]\((.*?)\)/g)) expect(link).toMatch(/^[as]\d+\.png$/);
  });
});
