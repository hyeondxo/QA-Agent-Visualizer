import type { Page } from 'playwright';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EngineError, PausedError, StaleRefError, StoppedError } from '../../src/engine/engine.js';
import { startOutside, stopAt, useEngine } from './helpers.js';

const { s, perform, open, find } = useEngine();
const active = (): Page => (s.engine as unknown as { active(): Page }).active();
const edit = (html: string): Promise<void> => active().evaluate((h) => void (document.body.innerHTML = h), html);
const text = (): Promise<string> => s.engine.visibleText();
const kind = (k: string) => expect.objectContaining({ kind: k });

describe('입력', () => {
  beforeEach(() => open('settings.html'));

  it('fill 뒤에 좌석 수 칸의 값이 2이고, 앞의 값은 지워진다', async () => {
    await perform({ kind: 'fill', ref: (await find('textbox', '좌석 수')).ref, text: '2' });
    expect((await find('textbox', '좌석 수')).value).toBe('2');
    expect(await text()).toContain('24,000원');
  });

  it('빈 글로 채우면 지워진다', async () => {
    await perform({ kind: 'fill', ref: (await find('textbox', '좌석 수')).ref, text: '' });
    expect((await find('textbox', '좌석 수')).value).toBe('');
  });

  it('click은 beforeInput을 정확히 한 번, 누르기 전에 부르고 요소가 든 틀의 주소를 준다', async () => {
    const seen: [string, boolean][] = [];
    await perform({ kind: 'click', ref: (await find('button', '저장')).ref }, { beforeInput: (url) => void seen.push([url, s.engine.currentUrl() === url]) });
    expect(seen).toEqual([[`${s.demo.payUrl}/pay-frame.html`, false]]);
    expect(await text()).toContain('저장됨');
  });

  it('beforeInput이 던지면 화면이 바뀌지 않는다', async () => {
    const { ref } = await find('button', '결제');
    await expect(perform({ kind: 'click', ref }, stopAt(1))).rejects.toThrow(StoppedError);
    expect(await text()).not.toContain('결제 금액');
  });

  it('글자를 넣던 도중에 멈추면 그 뒤의 글자는 들어가지 않는다', async () => {
    const gate = stopAt(5);
    await expect(perform({ kind: 'fill', ref: (await find('textbox', '카드 이름')).ref, text: 'abcdefgh' }, gate)).rejects.toThrow(StoppedError);
    expect((await find('textbox', '카드 이름')).value).toBe('abc'); // 첫 관문은 칸을 고를 때다
    expect(gate.count()).toBe(5);
  });

  it('읽은 뒤 화면이 새로 그려지면 옛 번호는 StaleRefError다', async () => {
    const { ref } = await find('button', '결제');
    await active().evaluate(() => { document.body.innerHTML = String(document.body.innerHTML).replaceAll('data-qav-ref', 'data-x'); });
    await expect(perform({ kind: 'click', ref })).rejects.toThrow(StaleRefError);
  });

  it('번호가 붙은 요소가 복제돼 둘이면 StaleRefError다', async () => {
    const { ref } = await find('button', '결제');
    await active().evaluate(() => { const b = document.getElementById('pay')!; b.after(b.cloneNode(true)); });
    await expect(perform({ kind: 'click', ref })).rejects.toThrow(StaleRefError);
  });

  it('가릴 칸을 찾느라 붙인 번호로는, 옛 번호가 다른 칸을 가리키게 되지 않는다', async () => {
    await open('login.html');
    const { ref } = await find('textbox', '이메일');
    await open('settings.html');
    const refs = (await s.engine.fieldValues()).map((f) => f.ref);
    expect(refs.length).toBeGreaterThan(0);
    for (const r of refs) expect(r).toMatch(/^(f\d+)?m\d+$/);
    await expect(perform({ kind: 'fill', ref, text: '9' })).rejects.toThrow(StaleRefError);
    expect(await text()).toContain('12,000원');
  });

  it('끼워진 틀 안의 칸에 입력하고 저장하면 틀 안에 저장됨이 보인다', async () => {
    await perform({ kind: 'fill', ref: (await find('textbox', '카드 이름')).ref, text: '홍길동' });
    expect((await find('textbox', '카드 이름')).value).toBe('홍길동');
    await perform({ kind: 'click', ref: (await find('button', '저장')).ref });
    expect(await text()).toContain('저장됨');
  });

  it('새 탭으로 열리는 링크를 누르면 탭이 2개가 되고, tab 액션으로 돌아온다', async () => {
    await perform({ kind: 'click', ref: (await find('link', '도움말')).ref });
    const seen = await s.engine.snapshot();
    expect(seen.tabs.map((t) => t.active)).toEqual([false, true]);
    expect(seen.url).toMatch(/docs\.html/);
    await perform({ kind: 'tab', tabIndex: 0 });
    expect(s.engine.currentUrl()).toMatch(/settings\.html/);
    await expect(perform({ kind: 'tab', tabIndex: 9 })).rejects.toEqual(kind('no_tab'));
    await perform({ kind: 'tab', tabIndex: 1 });
    await active().close();
    expect(s.engine.currentUrl()).toMatch(/settings\.html/);
  });

  it('목록 밖의 주소에 있는 탭으로는 옮겨 가지 않는다', async () => {
    const outside = await startOutside();
    const context = active().context();
    const [stray] = await Promise.all([context.waitForEvent('page'), active().evaluate(() => void open('about:blank'))]);
    // 막지 못한 길로 밖에 나가 있는 탭을 흉내 낸다
    vi.spyOn(stray, 'url').mockReturnValue(`${outside.url}/x`);
    await perform({ kind: 'tab', tabIndex: 0 });
    await expect(perform({ kind: 'tab', tabIndex: 1 })).rejects.toEqual(kind('outside'));
    expect(s.engine.currentUrl()).toMatch(/settings\.html/);
    await stray.close();
    outside.close();
  });

  it('select는 보이는 이름이나 값으로 고른다', async () => {
    await perform({ kind: 'select', ref: (await find('combobox', '결제 주기')).ref, text: '매년' });
    expect((await find('combobox', '결제 주기')).value).toBe('매년');
    await perform({ kind: 'select', ref: (await find('combobox', '결제 주기')).ref, text: 'month' });
    expect((await find('combobox', '결제 주기')).value).toBe('매달');
  });

  it('press는 요소에 초점을 두고 누른다', async () => {
    await open('login.html');
    await perform({ kind: 'press', ref: (await find('textbox', '비밀번호')).ref, key: 'Enter' });
    expect(await text()).toContain('이메일이나 비밀번호가 맞지 않습니다');
  });

  it('날짜 칸도 채우고, 틀린 값이면 정해진 오류로 답한다', async () => {
    await edit('<input type="date" aria-label="날짜">');
    const { ref } = await find('textbox', '날짜');
    await perform({ kind: 'fill', ref, text: '2026-01-02' });
    await expect(perform({ kind: 'fill', ref, text: '틀림' })).rejects.toEqual(kind('bad_value'));
    expect((await find('textbox', '날짜')).value).toBe('2026-01-02');
  });

  it('긴 글은 묶어서 넣어도 그대로 들어간다', async () => {
    await edit('<textarea aria-label="메모"></textarea>');
    const long = '가나다 abc\n'.repeat(300);
    await perform({ kind: 'fill', ref: (await find('textbox', '메모')).ref, text: long });
    expect((await find('textbox', '메모')).value).toBe(long);
  });

  it('입력하는 도중에 초점이 다른 칸으로 옮겨 가면 그만둔다', async () => {
    await edit('<input aria-label="첫째" oninput="document.getElementById(\'b\').focus()"><input id="b" aria-label="둘째">');
    await expect(perform({ kind: 'fill', ref: (await find('textbox', '첫째')).ref, text: 'abc' })).rejects.toEqual(kind('focus_moved'));
    expect((await find('textbox', '둘째')).value).toBe('');
  });
});

describe('늦게 준비되는 요소', () => {
  it('준비될 때까지 기다린 뒤에 관문을 지난다', async () => {
    await open('slow.html?ms=400');
    let status = '';
    const { ref } = await find('button', '늦은 버튼');
    const at = Date.now();
    await perform({ kind: 'click', ref }, { beforeInput: () => void (status = `${Date.now() - at}`) });
    expect(Number(status)).toBeGreaterThan(200);
    expect(await text()).toContain('눌림');
  });

  it.each(['click', 'fill'] as const)('기다리는 사이에 멈추면 관문을 부르지도 입력하지도 않고 바로 끝난다(%s)', async (what) => {
    await open('slow.html?ms=1500');
    const abort = new AbortController();
    const gate = stopAt(1);
    const ref = what === 'click' ? (await find('button', '늦은 버튼')).ref : (await find('textbox', '늦은 칸')).ref;
    const working = perform({ kind: what, ref, ...(what === 'fill' ? { text: 'x' } : {}) }, { ...gate, signal: abort.signal });
    setTimeout(() => abort.abort(), 100);
    await expect(working).rejects.toThrow(StoppedError);
    expect(await text()).not.toContain('준비됨'); // 준비되기를 기다리지 않고 끝났다
    await expect.poll(text).toContain('준비됨');
    expect(gate.count()).toBe(0);
    expect(await text()).not.toContain('눌림');
    expect((await find('textbox', '늦은 칸')).value).toBe('');
  });

  it('다른 것에 가려진 버튼은 준비되지 않은 것으로 본다', async () => {
    await edit('<button onclick="this.textContent=\'눌림\'">가려짐</button><div style="position:fixed;inset:0;background:#fff"></div>');
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 500);
    await expect(perform({ kind: 'click', ref: (await find('button', '가려짐')).ref }, { signal: abort.signal })).rejects.toThrow(StoppedError);
    await find('button', '가려짐');
  });
});

describe('올리기', () => {
  const file = { name: '메모.txt', content: Buffer.from('첫 줄 내용\n둘째 줄') };
  beforeEach(() => open('upload.html'));

  it.each([['파일 칸', 'file', '첨부 파일'], ['파일 고르는 창을 여는 버튼', 'button', '파일 고르기']])('%s에 내용을 넘겨 올린다', async (_name, role, name) => {
    await perform({ kind: 'upload', ref: (await find(role, name)).ref, file: '메모.txt' }, { file });
    await expect.poll(text).toContain('첫 줄: 첫 줄 내용');
    expect(await text()).toContain('올린 파일: 메모.txt');
  });

  // 켜자마자 누르면 브라우저가 창의 신호를 가끔 잃어, 올리기가 까닭 없이 실패한다
  it('파일 고르는 창은 누르기 전에 먼저 가로채 두고, 일시중지한 동안과 끝난 뒤에는 놓아준다', async () => {
    const listening = (): number => (active() as unknown as { listenerCount(event: string): number }).listenerCount('filechooser');
    const seen: [string, number][] = [];
    let paused = false;
    await perform({ kind: 'upload', ref: (await find('button', '파일 고르기')).ref, file: '메모.txt' }, {
      file,
      beforeInput: () => {
        seen.push(['누르기 전', listening()]);
        if (paused) return;
        paused = true;
        throw new PausedError('일시중지');
      },
      resumed: async () => void seen.push(['일시중지', listening()]),
    });
    expect(seen.slice(0, 3)).toEqual([['누르기 전', 1], ['일시중지', 0], ['누르기 전', 1]]);
    expect(listening()).toBe(0);
    await expect.poll(text).toContain('첫 줄: 첫 줄 내용');
  });

  it('고르는 창을 기다리는 사이에 멈추면, 할 수 없는 액션이 아니라 멈춘 것으로 끝난다', async () => {
    await edit('<button onclick="document.title = \'눌림\'">늦음</button>');
    const abort = new AbortController();
    const working = perform({ kind: 'upload', ref: (await find('button', '늦음')).ref, file: 'x' }, { file, signal: abort.signal });
    await Promise.all([expect(working).rejects.toThrow(StoppedError), expect.poll(() => active().title(), { interval: 10 }).toBe('눌림').then(() => abort.abort())]);
  });

  it('목록 안의 틀에만 입력하라고 하면, 목록 밖의 틀은 누르지도 넣지도 못하고 초점이 거기 있으면 글쇠도 보내지 않는다', async () => {
    const outside = await startOutside();
    await edit(`<input aria-label="바깥 아닌 칸"><iframe src="${outside.url}/x"></iframe>`);
    await expect.poll(text).toContain('바깥 화면');
    const frame = active().frames()[1]!;
    await frame.evaluate(() => {
      document.body.innerHTML = '<input aria-label="틀 안의 칸"><button>틀 안의 버튼</button>';
      document.querySelector('button')!.onclick = () => void (document.title = '눌림');
      document.onkeydown = () => void (document.title = '글쇠');
    });
    const listedFramesOnly = true as const;
    const field = (await find('textbox', '틀 안의 칸')).ref;
    for (const req of [{ kind: 'click', ref: (await find('button', '틀 안의 버튼')).ref }, { kind: 'fill', ref: field, text: '글' }, { kind: 'press', ref: field, key: 'a' }] as const) {
      await expect(perform(req, { listedFramesOnly }), req.kind).rejects.toEqual(kind('outside'));
    }
    await frame.locator('input').focus();
    await expect(perform({ kind: 'press', key: 'a' }, { listedFramesOnly })).rejects.toEqual(kind('outside'));
    expect([await frame.title(), await frame.locator('input').inputValue()]).toEqual(['', '']);
    // 목록 안의 칸은 되고, 그런 말이 없으면 틀 안도 지금처럼 된다
    const own = (await find('textbox', '바깥 아닌 칸')).ref;
    await perform({ kind: 'fill', ref: own, text: '글' }, { listedFramesOnly });
    await perform({ kind: 'press', key: 'a' }, { listedFramesOnly });
    expect(await active().locator('input').inputValue()).toBe('글a');
    await perform({ kind: 'click', ref: (await find('button', '틀 안의 버튼')).ref });
    expect(await frame.title()).toBe('눌림');
    outside.close();
  });

  it('목록 밖의 틀이 연 고르는 창에는 파일을 넘기지 않는다', async () => {
    const outside = await startOutside();
    await edit(`<button>파일</button><iframe src="${outside.url}/x"></iframe>`);
    await expect.poll(text).toContain('바깥 화면');
    await active().frames()[1]!.evaluate(() => {
      document.body.innerHTML = '<input type="file">';
      const input = document.querySelector('input')!;
      input.onchange = () => void (document.title = input.files![0]!.name);
      onmessage = () => input.click();
    });
    // 누르면 바깥 틀이 제 파일 칸을 연다
    await active().evaluate(() => { document.querySelector('button')!.onclick = () => (document.querySelector('iframe')!.contentWindow!.focus(), frames[0]!.postMessage(0, '*')); });
    await expect(perform({ kind: 'upload', ref: (await find('button', '파일')).ref, file: 'x' }, { file })).rejects.toEqual(kind('outside'));
    expect(await active().frames()[1]!.title()).toBe('');
    outside.close();
  });

  describe('주소가 없는 틀', () => {
    const FIELD = '<input type="file" aria-label="안쪽 칸">';
    const inner = (html: string) => `const f = document.createElement('iframe'); document.body.append(f); f.contentDocument.body.innerHTML = ${JSON.stringify(html)}`;
    const holding = (): Promise<string[]> => Promise.all(active().frames().slice(1).map((f) => f.evaluate(() => [...document.querySelectorAll('input')].map((i) => i.files?.[0]?.name ?? '빈 칸').join())));
    const upload = async (role: string, name: string) => perform({ kind: 'upload', ref: (await find(role, name)).ref, file: 'x' }, { file });
    const outsideFrames = async (count: number): Promise<() => void> => {
      const outside = await startOutside();
      await edit(`<button>파일</button>${`<iframe src="${outside.url}/x"></iframe>`.repeat(count)}`);
      await expect.poll(async () => (await text()).split('바깥 화면').length - 1).toBe(count);
      return outside.close;
    };

    it.each(['about:blank', 'about:srcdoc'])('목록 밖의 틀이 그 안에 만든 %s의 칸에는 올리지 않는다', async (kindOf) => {
      const close = await outsideFrames(1);
      await active().frames()[1]!.evaluate(kindOf === 'about:blank' ? inner(FIELD) : `document.body.innerHTML = ${JSON.stringify(`<iframe srcdoc='${FIELD}'></iframe>`)}`);
      await expect.poll(async () => (await s.engine.snapshot()).elements.some((e) => e.name === '안쪽 칸')).toBe(true);
      expect(active().frames()[2]!.url()).toBe(kindOf);
      await expect(upload('file', '안쪽 칸')).rejects.toEqual(kind('outside'));
      expect(await holding()).toEqual(['', '빈 칸']);
      close();
    });

    it('목록 밖의 틀 안의 빈 틀이 연 고르는 창에도 넘기지 않는다', async () => {
      const close = await outsideFrames(1);
      await active().frames()[1]!.evaluate(`${inner(FIELD)}; onmessage = () => { f.contentWindow.focus(); f.contentDocument.querySelector('input').click(); }`);
      await active().evaluate(() => { document.querySelector('button')!.onclick = () => (document.querySelector('iframe')!.contentWindow!.focus(), frames[0]!.postMessage(0, '*')); });
      await expect(upload('button', '파일')).rejects.toEqual(kind('outside'));
      expect(await holding()).toEqual(['', '빈 칸']);
      close();
    });

    // 부모는 허용된 화면이지만 안은 목록 밖의 사이트가 그린다
    it('목록 밖의 틀이 스스로 빈 화면으로 옮겨 가도 올리지 않는다', async () => {
      const close = await outsideFrames(2);
      await active().frames()[1]!.evaluate(() => void setTimeout(() => (location.href = 'about:blank')));
      await expect.poll(() => active().frames()[1]!.url()).toBe('about:blank');
      await active().frames()[2]!.evaluate((html) => { (parent.frames[0] as Window).document.body.innerHTML = html; }, FIELD);
      await expect(upload('file', '안쪽 칸')).rejects.toEqual(kind('outside'));
      expect(await holding()).toEqual(['빈 칸', '']);
      close();
    });

    it.each([
      ['about:blank', inner(FIELD)],
      ['빈 틀 안의 빈 틀', `${inner('<iframe></iframe>')}; f.contentDocument.querySelector('iframe').contentDocument.body.innerHTML = ${JSON.stringify(FIELD)}`],
      ['about:srcdoc', `document.body.innerHTML = ${JSON.stringify(`<iframe srcdoc='${FIELD}'></iframe>`)}`],
    ])('허용된 사이트가 스스로 만든 틀의 칸에는 올린다: %s', async (_name, script) => {
      await edit('');
      await active().evaluate(script);
      await expect.poll(async () => (await s.engine.snapshot()).elements.some((e) => e.name === '안쪽 칸')).toBe(true);
      await upload('file', '안쪽 칸');
      expect((await holding()).at(-1)).toBe('메모.txt');
    });

    it('창 전체가 빈 화면이면 누가 그렸는지 알 수 없어 올리지 않는다', async () => {
      await active().goto('about:blank');
      await edit(FIELD);
      await expect(upload('file', '안쪽 칸')).rejects.toEqual(kind('outside'));
    });
  });

  it('파일과 관계없는 버튼이면 정해진 오류로 답한다', async () => {
    await edit('<button>아님</button>');
    await expect(perform({ kind: 'upload', ref: (await find('button', '아님')).ref, file: 'x' }, { file })).rejects.toEqual(kind('wrong_element'));
  });
});

it('갈 수 없는 주소는 원문이 아니라 정해진 문구로 답한다', async () => {
  const error = await perform({ kind: 'goto', url: 'http://127.0.0.1:1/?q=비밀' }).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(EngineError);
  expect(error).toMatchObject({ kind: 'navigation', message: '주소로 이동하지 못했습니다' });
  expect((error as EngineError).detail).toMatch(/net::ERR/);
});
