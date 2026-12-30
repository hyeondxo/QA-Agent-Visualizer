import type { Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { holdResize, setHold } from '../../src/engine/hold.js';
import { useEngine } from './helpers.js';
import { decode } from './png.js';

const { s, signal, open, find } = useEngine();
const active = (): Page => (s.engine as unknown as { active(): Page }).active();
const edit = (html: string): Promise<void> => active().evaluate((h) => void (document.body.innerHTML = h), html);
const scene = (maskRefs: string[] = []) => s.engine.scene({ maskRefs });
/** 화면의 (x, y)에 있는 픽셀. y는 페이지 맨 위에서 잰다 */
const pixelAt = async (png: Buffer, x: number, y: number): Promise<string> => {
  const image = decode(png);
  const scale = image.width / (await active().evaluate(() => innerWidth));
  return image.pixel(Math.round(x * scale), Math.round(y * scale));
};
const BLUE = '0000ff';
const MASK = '333333';

describe('사람이 판단할 장면', () => {
  beforeEach(() => open('settings.html'));

  it('창 밖까지 페이지 전체를 담고, 크기를 알려 준다. 창의 크기와 스크롤 자리는 그대로다', async () => {
    await edit('<div style="height:4000px"></div><div id="end" style="height:40px;background:#00f"></div>');
    await active().evaluate(() => scrollTo(0, 500));
    const where = (): Promise<number[]> => active().evaluate(() => [innerWidth, innerHeight, scrollX, scrollY]);
    const before = await where();
    const { png, page, clipped } = await scene();
    expect(clipped).toBeUndefined();
    expect(page.height).toBeGreaterThan(4000);
    const end = await active().evaluate(() => document.getElementById('end')!.getBoundingClientRect().top + scrollY + 20);
    expect(await pixelAt(png, 600, end)).toBe(BLUE);
    expect(decode(png).height / decode(png).width).toBeCloseTo(page.height / page.width, 2);
    expect(await where()).toEqual(before);
  });

  it.each([['높이', 'height:15100px'], ['너비', 'width:15100px;height:10px']])('한 변이 상한을 넘으면 보이는 부분만 담고 잘렸다고 알린다: %s', async (_name, style) => {
    await edit(`<div style="${style}"></div>`);
    const { png, page, clipped } = await scene();
    expect(clipped).toBe('page_size');
    expect(Math.max(page.width, page.height)).toBeGreaterThan(15_000);
    const { width, height } = decode(png);
    const [w, h] = await active().evaluate(() => [innerWidth, innerHeight]);
    expect(height / width).toBeCloseTo(h! / w!, 1);
  });

  it('한 변은 상한 안이어도 그림의 넓이가 너무 크면 보이는 부분만 담는다', async () => {
    await edit('<div style="width:12000px;height:9000px"></div>');
    const { page, clipped } = await scene();
    expect(clipped).toBe('page_size');
    expect(Math.max(page.width, page.height)).toBeLessThan(15_000);
  });

  it('안에서 따로 스크롤하는 칸이 있으면 크든 작든 알리고, 넘치지 않는 칸은 알리지 않는다', async () => {
    const box = (style: string, inner: number): string => `<div style="overflow:auto;${style}"><div style="height:${inner}px">안</div></div>`;
    const seen = async (html: string) => (await edit(html), (await scene()).clipped);
    expect(await seen(box('height:600px', 3000))).toBe('inner_scroll');
    expect(await seen(box('height:60px', 3000) + box('height:600px', 3000))).toBe('inner_scroll');
    expect(await seen(box('height:60px', 3000) + box('height:600px', 500))).toBe('small_scroll');
    expect(await seen(box('height:60px;width:300px', 200))).toBe('small_scroll'); // 창 안의 약관 칸
    expect(await seen('<div style="overflow-x:auto;width:500px"><div style="width:2000px">가로로 긴 표</div></div>')).toBe('small_scroll');
    expect(await seen(box('height:600px', 500))).toBeUndefined();
  });

  it('내용이 넘치는 글상자도 알린다', async () => {
    const lines = (style: string, n: number): Promise<void> => edit(`<textarea style="${style}">${'줄\n'.repeat(n)}</textarea>`);
    await lines('width:600px;height:600px', 500);
    expect((await scene()).clipped).toBe('inner_scroll');
    await lines('width:200px;height:60px', 50);
    expect((await scene()).clipped).toBe('small_scroll');
    await lines('width:200px;height:60px', 1);
    expect((await scene()).clipped).toBeUndefined();
  });

  it('끼워진 틀 안의 작은 칸도 알린다', async () => {
    await edit(`<iframe srcdoc="<div style='height:60px;overflow:auto'><div style='height:900px'>안</div></div>" style="width:400px;height:200px"></iframe>`);
    await active().waitForFunction(() => document.querySelector('iframe')!.contentDocument!.body?.innerText === '안');
    expect((await scene()).clipped).toBe('small_scroll');
  });

  it('body가 스스로 스크롤하는 화면과, 큰 틀 안의 스크롤도 알린다', async () => {
    await edit('<div style="height:4000px"></div>');
    await active().evaluate(() => {
      document.documentElement.style.cssText = 'height:100%;overflow:hidden';
      document.body.style.cssText = 'height:100%;margin:0;overflow:auto';
    });
    expect((await scene()).clipped).toBe('inner_scroll');
    await open('settings.html');
    await edit(`<iframe srcdoc="<div style='height:3000px'>안</div>" style="width:100%;height:700px"></iframe>`);
    await active().waitForFunction(() => document.querySelector('iframe')!.contentDocument!.body?.innerText === '안');
    expect((await scene()).clipped).toBe('inner_scroll');
  });

  describe('찍는 동안의 창 크기 사건', () => {
    const MENU = '<div style="height:4000px"></div><div id="menu" style="position:absolute;left:0;top:100px;width:400px;height:200px;background:#00f">펼친 메뉴</div>';

    it('resize에 닫히는 메뉴가 그림과 화면에 남고, 앞서 맞던 글 확인도 그대로 통과한다', async () => {
      await edit(MENU);
      await active().evaluate(() => {
        const close = (): void => document.getElementById('menu')?.remove();
        addEventListener('resize', close);
        addEventListener('resize', close, true);
        window.onresize = close;
        visualViewport!.addEventListener('resize', close);
      });
      const text = { kind: 'text', value: '펼친 메뉴' } as const;
      expect((await s.engine.check(text)).ok).toBe(true);
      const { png } = await scene();
      expect(await pixelAt(png, 200, 250)).toBe(BLUE);
      await active().waitForTimeout(200);
      expect((await s.engine.check(text)).ok).toBe(true);
    });

    it('끼워진 틀 안의 화면도 받지 않는다', async () => {
      await edit('<div style="height:4000px"></div><iframe src="settings.html" style="width:80%;height:50vh"></iframe>');
      await vi.waitFor(async () => expect((await active().frames()[1]?.evaluate(() => document.readyState))).toBe('complete'));
      const frame = active().frames()[1]!;
      await frame.evaluate(() => {
        const count = (): void => void (document.body.dataset.sizes = 'changed');
        addEventListener('resize', count);
        visualViewport!.addEventListener('resize', count);
      });
      await scene();
      await active().waitForTimeout(200);
      expect(await frame.evaluate(() => document.body.dataset.sizes)).toBeUndefined();
    });

    it.each([
      ['addEventListener', "list.addEventListener('change', close)"],
      ['캡처 단계', "list.addEventListener('change', close, true)"],
      ['onchange', 'list.onchange = close'],
      ['addListener', 'list.addListener(close)'],
    ])('matchMedia의 change에 닫히는 메뉴도 그림과 화면에 남는다: %s', async (_name, listen) => {
      await edit(MENU);
      await active().evaluate(`for (const query of ['(orientation: portrait)', '(max-width: 600px)', '(max-width: 1px)']) {
        const list = matchMedia(query);
        const close = () => document.getElementById('menu')?.remove();
        ${listen};
      }`);
      for (let i = 0; i < 3; i++) {
        const { png } = await scene();
        expect(await pixelAt(png, 200, 250)).toBe(BLUE);
        await active().waitForTimeout(100);
        expect(await active().evaluate(() => document.getElementById('menu') !== null)).toBe(true);
      }
    });

    it('끼워진 틀 안의 matchMedia도 막고, 리스너를 다는 함수의 모양과 하는 일은 그대로다', async () => {
      await edit('<div style="height:4000px"></div><iframe src="settings.html" style="width:80%;height:50vh"></iframe>');
      await vi.waitFor(async () => expect((await active().frames()[1]?.evaluate(() => document.readyState))).toBe('complete'));
      const frame = active().frames()[1]!;
      await frame.evaluate(() => {
        for (const query of ['(orientation: portrait)', '(max-width: 600px)', '(max-width: 1px)']) matchMedia(query).addEventListener('change', () => void (document.body.dataset.sizes = 'changed'));
      });
      await scene();
      await active().waitForTimeout(200);
      expect(await frame.evaluate(() => document.body.dataset.sizes)).toBeUndefined();
      expect(await frame.evaluate(() => {
        const list = matchMedia('(min-width: 1px)');
        const { addEventListener: add, addListener: old } = list;
        const seen: string[] = [];
        const once = (e: Event): void => void seen.push(`${e.type} ${e.currentTarget === list}`);
        list.addEventListener('change', once, { once: true });
        list.dispatchEvent(new Event('change'));
        list.dispatchEvent(new Event('change'));
        list.onchange = once;
        const same = list.onchange === once;
        list.dispatchEvent(new Event('change'));
        list.onchange = null;
        list.addListener(once);
        list.removeListener(once);
        list.dispatchEvent(new Event('change'));
        return [add.name, add.length, old.name, [add, old].every((f) => String(f).includes('[native code]')), same, ...seen];
      })).toEqual(['addEventListener', 2, 'addListener', true, true, 'change true', 'change true']);
    });

    it('화면이 나중에 바꿔 둔 EventTarget의 addEventListener도 그대로 불린다', async () => {
      expect(await active().evaluate(() => {
        const real = EventTarget.prototype.addEventListener;
        let calls = 0;
        EventTarget.prototype.addEventListener = function (this: EventTarget, ...args: Parameters<typeof real>) {
          calls++;
          return real.apply(this, args);
        };
        matchMedia('(min-width: 1px)').addEventListener('change', () => {});
        return calls;
      })).toBe(1);
    });

    it.each([
      ['시계를 멈춤', 'window.requestAnimationFrame = () => 0; window.setTimeout = () => 0;'],
      ['Promise를 없앰', 'delete window.Promise;'],
    ])('화면이 %s 채여도 찍은 뒤의 resize가 닿는다', async (_name, broken) => {
      await edit(MENU);
      await active().evaluate(`addEventListener('resize', () => void (document.body.dataset.sizes = 'changed')); ${broken}`);
      await scene();
      expect(await active().evaluate(() => document.body.dataset.sizes)).toBeUndefined();
      await active().evaluate(() => void dispatchEvent(new Event('resize')));
      expect(await active().evaluate(() => document.body.dataset.sizes)).toBe('changed');
    });

    it('찍은 뒤에 생긴 진짜 resize는 화면이 그대로 받는다', async () => {
      await edit(MENU);
      await scene();
      await active().evaluate(() => {
        addEventListener('resize', () => void (document.body.dataset.sizes = 'changed'));
        dispatchEvent(new Event('resize'));
      });
      expect(await active().evaluate(() => document.body.dataset.sizes)).toBe('changed');
    });
  });

  it('막는 사이에 창의 크기가 정말 바뀌었으면 풀 때 화면에 알린다', async () => {
    await edit('');
    const page = active();
    await page.evaluate(holdResize, 'hold-test');
    await page.evaluate(() => addEventListener('resize', () => void (document.body.dataset.sizes = 'changed')));
    const sizes = () => page.evaluate(() => document.body.dataset.sizes);
    await page.evaluate(setHold, { event: 'hold-test', on: true, limit: 60_000 });
    await page.evaluate(() => dispatchEvent(new Event('resize')));
    await page.evaluate(setHold, { event: 'hold-test', on: false, limit: 0 });
    expect(await sizes()).toBeUndefined();
    await page.evaluate(setHold, { event: 'hold-test', on: true, limit: 60_000 });
    await page.evaluate(() => void Object.defineProperty(window, 'innerHeight', { value: innerHeight + 100 }));
    await page.evaluate(setHold, { event: 'hold-test', on: false, limit: 0 });
    expect(await sizes()).toBe('changed');
  });

  it('막는 사이에 matchMedia의 값이 정말 바뀌었으면 풀 때 한 번 알린다', async () => {
    await edit('');
    const page = active();
    await page.evaluate(holdResize, 'hold-media');
    await page.evaluate(() => {
      const seen: boolean[] = [];
      Object.assign(window, { seen });
      matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => void seen.push(e.matches));
      matchMedia('(min-width: 1px)').addEventListener('change', (e) => void seen.push(e.matches));
    });
    const seen = () => page.evaluate(() => (window as unknown as { seen: boolean[] }).seen);
    const drawn = () => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.evaluate(setHold, { event: 'hold-media', on: true, limit: 60_000 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await drawn();
    expect(await seen()).toEqual([]);
    await page.evaluate(setHold, { event: 'hold-media', on: false, limit: 0 });
    expect(await seen()).toEqual([true]);
    await page.emulateMedia({ colorScheme: 'light' });
    await drawn();
    expect(await seen()).toEqual([true, false]); // 푼 뒤에는 브라우저의 것이 그대로 간다
  });

  it('풀라는 말이 오지 않아도 정한 시간이 지나면 스스로 풀린다', async () => {
    await edit('');
    const page = active();
    await page.evaluate(holdResize, 'hold-limit');
    await page.evaluate(() => addEventListener('resize', () => void (document.body.dataset.sizes = 'changed')));
    const resized = () => page.evaluate(() => (dispatchEvent(new Event('resize')), document.body.dataset.sizes));
    await page.evaluate(setHold, { event: 'hold-limit', on: true, limit: 500 });
    expect(await resized()).toBeUndefined();
    await page.waitForTimeout(700);
    expect(await resized()).toBe('changed');
  });

  it('풀라고 한 뒤의 다음 그리기에서 늦게 온 사건까지 막는다', async () => {
    await edit('');
    const page = active();
    await page.evaluate(holdResize, 'hold-late');
    await page.evaluate(setHold, { event: 'hold-late', on: true, limit: 60_000 });
    await page.evaluate(`(async () => {
      addEventListener('resize', () => void (document.body.dataset.sizes = 'changed'));
      const released = (${setHold.toString()})({ event: 'hold-late', on: false, limit: 0 });
      await new Promise((r) => requestAnimationFrame(() => r(dispatchEvent(new Event('resize')))));
      await released;
    })()`);
    expect(await page.evaluate(() => document.body.dataset.sizes)).toBeUndefined();
  });

  describe('전체를 찍지 못했을 때', () => {
    afterEach(() => void vi.restoreAllMocks());

    it('보이는 부분이라도 찍고 까닭을 알린다', async () => {
      await edit('<div style="height:4000px;background:#00f"></div>');
      const page = active();
      const shoot = page.screenshot.bind(page);
      vi.spyOn(page, 'screenshot').mockImplementation(async (o) => {
        if (o?.fullPage) throw new Error('찍지 못함');
        return shoot(o);
      });
      const { png, clipped, page: size } = await scene();
      expect(clipped).toBe('capture_failed');
      expect(size.height).toBeGreaterThan(4000);
      const [w, h] = await page.evaluate(() => [innerWidth, innerHeight]);
      expect(decode(png).height / decode(png).width).toBeCloseTo(h! / w!, 1);
    });

    it('보이는 부분도 찍지 못하면 오류다', async () => {
      await edit('<div style="height:4000px"></div>');
      vi.spyOn(active(), 'screenshot').mockRejectedValue(new Error('찍지 못함'));
      await expect(scene()).rejects.toMatchObject({ kind: 'unknown' });
    });
  });

  it('이 도구의 말풍선은 담지 않고, 찍은 뒤에는 그대로 있다', async () => {
    await edit('<div style="position:fixed;left:0;top:0;width:100vw;height:200px;background:#00f"></div>');
    await s.engine.point(null, '가리는 말', 0, signal);
    const { png } = await scene();
    const [w] = await active().evaluate(() => [innerWidth]);
    expect(await pixelAt(png, w! / 2, 30)).toBe(BLUE);
    expect(await active().evaluate(() => document.querySelector<HTMLElement>('qav-overlay')!.style.visibility)).toBe('visible');
  });

  it('창 밖에 있는 비밀값의 칸, 글자로 바뀐 비밀번호 칸, 카드 칸도 가린다', async () => {
    const field = (id: string, more: string): string => `<input id="${id}" aria-label="${id}" style="display:block;width:300px;height:40px;border:0;background:#00f" ${more}>`;
    await edit(`<div style="height:3000px"></div>${field('given', 'value="비밀"')}${field('pass', 'type="password" value="비밀"')}${field('card', 'autocomplete="cc-number" value="4111"')}${field('plain', '')}`);
    const { ref } = await find('textbox', 'given');
    await active().evaluate(() => void ((document.getElementById('pass') as HTMLInputElement).type = 'text')); // 비밀번호 보기
    await active().evaluate(() => scrollTo(0, 0));
    const { png } = await scene([ref]);
    const colors: string[] = [];
    for (const id of ['given', 'pass', 'card', 'plain']) {
      const [x, y] = await active().evaluate((i) => { const b = document.getElementById(i)!.getBoundingClientRect(); return [b.right - 20, b.top + scrollY + 20]; }, id);
      colors.push(await pixelAt(png, x!, y!));
    }
    expect(colors).toEqual([MASK, MASK, MASK, BLUE]);
  });
});

describe('맞은 글이 보이는 모양', () => {
  beforeEach(() => open('settings.html'));
  const check = (value: string) => s.engine.check({ kind: 'text', value });
  const cut = 'width:120px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis';
  const LONG = '아주아주 긴 이름을 가진 어떤 사람의 메모';

  it('붙어 읽히지만 화면에서는 떨어져 보이는 글을 띄운다. 판정과 붙은 글은 그대로다', async () => {
    await edit('<p><span>좌석</span><span style="margin-left:12px">3개</span><b>째</b></p>');
    expect(await check('좌석3개')).toEqual({ ok: true, actual: '좌석3개째', spaced: '좌석 3개째' });
    expect(await s.engine.spaced('좌석3개째')).toBe('좌석 3개째');
    expect(await s.engine.spaced('없는 줄')).toBeUndefined();
  });

  it('이미 띄어 읽히거나 붙어 보이는 글은 더하지 않는다', async () => {
    await edit('<p><span>좌석</span> <span>3개</span><span>째</span></p>');
    expect(await check('좌석 3개째')).toEqual({ ok: true, actual: '좌석 3개째' });
  });

  it('글이 바뀌어 보이는 꾸밈과 shadow root 안의 글도 찾는다', async () => {
    await edit('<p style="text-transform:uppercase"><i>ab</i><i style="margin-left:9px">cd</i></p><div id="h"></div>');
    await active().evaluate(() => void (document.getElementById('h')!.attachShadow({ mode: 'open' }).innerHTML = '<p><i>가</i><i style="margin-left:9px">나</i></p>'));
    expect(await check('ABCD')).toMatchObject({ actual: 'ABCD', spaced: 'AB CD' });
    expect(await check('가나')).toMatchObject({ spaced: '가 나' });
  });

  it('맞은 글이 줄임표로 잘려 보이면 통과는 그대로 두고 알린다', async () => {
    await edit(`<div style="${cut}">${LONG}</div>`);
    expect(await check(LONG)).toEqual({ ok: true, actual: LONG, clipped: true });
    await edit(`<div style="${cut}"><span>${LONG}</span></div>`);
    expect(await check('사람의 메모')).toMatchObject({ ok: true, clipped: true });
    await edit(`<div style="width:120px;overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2">${LONG} ${LONG}</div>`);
    expect(await check(`${LONG} ${LONG}`)).toMatchObject({ ok: true, clipped: true });
  });

  it.each([
    ['잘린 줄의 보이는 앞부분', `<div style="${cut}">${LONG}</div>`, '아주아주'],
    ['잘리지 않은 줄', `<div style="${cut}">짧음</div>`, '짧음'],
    ['다른 곳에 온전히 보임', `<div style="${cut}">${LONG}</div><p>${LONG}</p>`, LONG],
    ['줄임표 없이 잘림', `<div style="width:120px;overflow:hidden;white-space:nowrap">${LONG}</div>`, LONG],
    ['창 밖', `<div style="height:3000px"></div><p>${LONG}</p>`, LONG],
  ])('알리지 않는다: %s', async (_name, html, value) => {
    await edit(html);
    const seen = await check(value);
    expect(seen.ok).toBe(true);
    expect(seen.clipped).toBeUndefined();
  });

  it.each([
    ['1픽셀 칸', 'position:absolute;width:1px;height:1px;overflow:hidden'],
    ['clip', 'position:absolute;clip:rect(0,0,0,0)'],
    ['clip-path', 'position:absolute;clip-path:inset(50%)'],
    ['투명', 'opacity:0'],
    ['화면 왼쪽 밖', 'position:absolute;left:-9999px'],
  ])('숨은 사본은 온전히 보이는 곳으로 치지 않는다: %s', async (_name, style) => {
    await edit(`<div style="${cut}">${LONG}</div><div style="${style}"><span>${LONG}</span></div>`);
    expect(await check(LONG)).toMatchObject({ ok: true, clipped: true });
    await edit(`<div style="${style}">${LONG}</div>`);
    expect(await check(LONG)).toEqual({ ok: true, actual: LONG }); // 숨은 글만 있으면 통과하고, 잘렸다고도 하지 않는다
  });

  it.each([
    ['스크롤한 안쪽 칸에서 창 위로 올라간 글', `<div id="box" style="position:absolute;top:0;height:100px;width:600px;overflow:auto"><p>${LONG}</p><div style="height:3000px"></div></div>`],
    ['높이가 0인 부모 안의 창에 고정된 글', `<div style="height:0;overflow:hidden"><div style="position:fixed;top:200px;left:0">${LONG}</div></div>`],
  ])('볼 수 있는 사본이 있으면 알리지 않는다: %s', async (_name, copy) => {
    await edit(`<div style="${cut};margin-top:300px">${LONG}</div>${copy}`);
    await active().evaluate(() => void document.getElementById('box')?.scrollTo(0, 2000));
    expect(await check(LONG)).toEqual({ ok: true, actual: LONG });
  });

  it('오른쪽에서 왼쪽으로 쓰는 페이지에서 스크롤해 갈 수 있는 왼쪽 밖의 글은 숨은 글이 아니다', async () => {
    await edit(`<div style="${cut}">${LONG}</div><div style="position:absolute;right:3000px">${LONG}</div>`);
    await active().evaluate(() => void (document.documentElement.dir = 'rtl'));
    expect(await check(LONG)).toEqual({ ok: true, actual: LONG });
  });

  it('한 줄로 줄인 칸에 같은 글이 아주 많아도 앞의 300곳까지만 살피고 알린다', async () => {
    const places = 2_000;
    await edit(`<div style="${cut}"><b>${'처음'.repeat(40)}</b>${'<i> 되풀이</i>'.repeat(places)}</div>`);
    // 걸린 시간은 컴퓨터마다 다르므로, 잘려 보이는지 살핀 자리를 센다. 살필 때마다 그 글을 담은 요소의 모양을 묻는다
    await active().evaluate(() => {
      const seen = new Set<Element>();
      const real = window.getComputedStyle;
      window.getComputedStyle = (el, pseudo) => (el.tagName === 'I' && seen.add(el), real(el, pseudo));
      Object.assign(window, { looked: () => seen.size });
    });
    const looked = () => active().evaluate(() => (window as unknown as { looked(): number }).looked());
    await s.engine.visibleText();
    expect(await looked()).toBe(0); // 글을 읽는 것만으로는 세지 않는다
    expect(await check('되풀이')).toMatchObject({ ok: true, clipped: true });
    expect(await looked()).toBeGreaterThan(0);
    expect(await looked()).toBeLessThanOrEqual(300);
  });

  it('끼워진 틀 안의 글도 본다', async () => {
    await edit(`<iframe srcdoc="<div style='${cut}'>${LONG}</div>" style="width:100%;height:200px"></iframe>`);
    expect(await check(LONG)).toMatchObject({ ok: true, clipped: true });
  });
});

describe('견줄 수 없었던 확인', () => {
  beforeEach(() => open('settings.html'));
  afterEach(() => void vi.restoreAllMocks());
  const state = (role: string, name: string, how: string) => s.engine.check({ kind: 'state', role, name, state: how });
  const text = (value: string) => s.engine.check({ kind: 'text', value });
  /** 답하지 않는 틀이 있는 화면을 흉내 낸다 */
  const silent = (): void => {
    const engine = s.engine as unknown as { visibleFrames(page: Page): Promise<{ frames: unknown[]; missing: boolean }> };
    const real = engine.visibleFrames.bind(engine);
    vi.spyOn(engine, 'visibleFrames').mockImplementation(async (page) => ({ ...(await real(page)), missing: true }));
  };

  it('답하지 않는 틀이 있어 답이 달라질 수 있으면 보지 못한 것이다', async () => {
    await edit('<button>저장</button><p>환영합니다</p>');
    silent();
    for (const seen of [await state('button', '저장', 'visible'), await state('button', '없음', 'visible'), await state('button', '없음', 'hidden'), await text('없는 글')]) {
      expect(seen).toMatchObject({ ok: false, unseen: 'frame' });
    }
  });

  it('답하지 않는 틀이 있어도 이미 어긋난 것은 실패이고, 이미 보인 글은 통과다', async () => {
    await edit('<button>저장</button><button>둘</button><button>둘</button><p>환영합니다</p>');
    silent();
    for (const seen of [await state('button', '저장', 'hidden'), await state('button', '저장', 'disabled'), await state('button', '둘', 'visible')]) {
      expect(seen.ok).toBe(false);
      expect(seen.unseen).toBeUndefined();
    }
    expect(await text('환영합니다')).toMatchObject({ ok: true });
  });

  it('화면을 받는 중이라 없다고 할 수 없으면 보지 못한 것이고, 글이나 요소가 없는 것은 그대로 실패다', async () => {
    await edit('<p>환영합니다</p>');
    await active().evaluate(() => void Object.defineProperty(document, 'readyState', { get: () => 'loading', configurable: true }));
    expect(await state('button', '저장', 'hidden')).toMatchObject({ ok: false, unseen: 'loading' });
    for (const seen of [await state('button', '저장', 'visible'), await text('없는 글')]) expect(seen.unseen).toBeUndefined();
  });

  it('비밀번호나 카드 칸의 값은 보지 못한 것이고, 값이 다르거나 없는 것은 실패다', async () => {
    await edit('<input type="password" aria-label="비밀번호" value="x"><input aria-label="이름" value="kim"><button>저장</button>');
    expect(await state('textbox', '비밀번호', 'value=x')).toMatchObject({ ok: false, unseen: 'withheld' });
    for (const seen of [await state('textbox', '이름', 'value=someone'), await state('button', '저장', 'value=x')]) {
      expect(seen.ok).toBe(false);
      expect(seen.unseen).toBeUndefined();
    }
  });
});
