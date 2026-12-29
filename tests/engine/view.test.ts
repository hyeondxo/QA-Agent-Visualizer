import { inflateSync } from 'node:zlib';
import type { Page } from 'playwright';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ProgramCheck } from '../../src/core/types.js';
import { StoppedError } from '../../src/engine/engine.js';
import { useEngine } from './helpers.js';

const { s, signal, perform, open, find } = useEngine();
const active = (): Page => (s.engine as unknown as { active(): Page }).active();
const edit = (html: string): Promise<void> => active().evaluate((h) => void (document.body.innerHTML = h), html);
const text = (): Promise<string> => s.engine.visibleText();

describe('표시와 스크린샷', () => {
  beforeEach(() => open('settings.html'));

  it('point 뒤에 커서와 말풍선이 있고, 말풍선의 글은 글로만 들어간다', async () => {
    await s.engine.point((await find('button', '결제')).ref, '<b>x</b>', 30, signal);
    const seen = await active().evaluate(async () => {
      const root = document.querySelector('qav-overlay')!.shadowRoot!;
      const mark = root.getElementById('cursor')!;
      // 바쁜 컴퓨터에서는 움직임이 늦게 시작한다. 도착한 자리를 재려면 끝나기를 기다려야 한다
      await Promise.all(mark.getAnimations().map((a) => a.finished));
      const cursor = mark.getBoundingClientRect();
      const pay = document.getElementById('pay')!.getBoundingClientRect();
      return { bubble: root.getElementById('bubble')!.textContent, tags: root.querySelectorAll('b').length, dx: Math.abs(cursor.x - (pay.x + pay.width / 2)) };
    });
    expect(seen).toMatchObject({ bubble: '<b>x</b>', tags: 0 });
    expect(seen.dx).toBeLessThan(2);
  });

  it('말풍선의 글은 화면 읽기와 확인에 잡히지 않고, 누르는 것을 가리지 않는다', async () => {
    const { ref } = await find('button', '결제');
    await s.engine.point(ref, '아무도모르는말', 0, signal);
    expect(await text()).not.toContain('아무도모르는말');
    expect(await s.engine.check({ kind: 'text', value: '아무도모르는말' })).toMatchObject({ ok: false });
    await perform({ kind: 'click', ref });
    expect(await text()).toContain('결제 금액: 12,012원');
  });

  it('기다리는 도중에 멈추면 바로 그만둔다', async () => {
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 50);
    await expect(s.engine.point(null, '기다림', 60_000, abort.signal)).rejects.toThrow(StoppedError);
  });

  /** 칸 안쪽의 픽셀이 모두 한 색인지 */
  const flat = async (selector: string, maskRefs: string[], frame = 0, hideMarks = false): Promise<boolean> => {
    const box = (await active().frames()[frame]!.locator(selector).boundingBox())!;
    const { width, pixel } = decode(await s.engine.screenshot({ maskRefs, hideMarks }));
    const scale = width / (await active().evaluate(() => innerWidth));
    const colors = new Set<string>();
    for (let y = box.y + 4; y < box.y + box.height - 4; y++) {
      for (let x = box.x + 4; x < box.x + box.width - 4; x++) colors.add(pixel(Math.round(x * scale), Math.round(y * scale)));
    }
    return colors.size === 1;
  };

  it('hideMarks면 스타일 태그를 막는 화면에서도 말풍선 없이 찍고, 찍은 뒤에는 표시가 그대로 있다', async () => {
    await active().evaluate(() => {
      document.body.innerHTML = '<div id="empty" style="position:fixed;left:0;top:0;width:100vw;height:200px;background:#fff"></div>';
      const csp = document.createElement('meta');
      csp.httpEquiv = 'content-security-policy';
      csp.content = "style-src 'none'";
      document.head.append(csp);
    });
    await s.engine.point(null, '가리는 말', 0, signal);
    expect(await flat('#empty', [])).toBe(false);
    expect(await flat('#empty', [], 0, true)).toBe(true);
    expect(await flat('#empty', [])).toBe(false);
  });

  it('maskRefs로 준 칸은 스크린샷에서 가려지고, 없어진 번호는 건너뛴다', async () => {
    const { ref } = await find('textbox', '좌석 수');
    expect(await flat('#seats', [])).toBe(false);
    expect(await flat('#seats', [ref, 'e999', 'f7e1'])).toBe(true);
  });

  it('비밀값을 넣은 칸은 화면을 다시 읽어 번호가 바뀐 뒤에도 가려진다', async () => {
    await perform({ kind: 'fill', ref: (await find('textbox', '좌석 수')).ref, secretName: 'x' }, { secret: '123456' });
    await s.engine.snapshot();
    expect(await flat('#seats', [])).toBe(true);
  });

  it('카드 칸과, 글자로 바뀐 비밀번호 칸은 언제나 가려진다', async () => {
    await perform({ kind: 'fill', ref: (await find('textbox', '카드 번호')).ref, text: '1234' });
    expect(await flat('#number', [], 1)).toBe(true);
    await active().evaluate(() => {
      const seats = document.getElementById('seats') as HTMLInputElement;
      seats.setAttribute('autocomplete', 'billing\tcc-csc'); // 탭 문자로도 나눌 수 있다
    });
    expect(await flat('#seats', [])).toBe(true);
    await open('login.html');
    await perform({ kind: 'fill', ref: (await find('textbox', '비밀번호')).ref, text: 'made-up-value' });
    await perform({ kind: 'click', ref: (await find('button', '비밀번호 보기')).ref });
    expect(await flat('#password', [])).toBe(true);
  });
});

describe('확인', () => {
  beforeEach(() => open('settings.html'));

  it.each<[ProgramCheck, boolean, string]>([
    [{ kind: 'text', value: '예상 결제' }, true, '예상 결제: 12,000원'],
    [{ kind: 'text', value: '숨긴 안내' }, false, '화면에 이 글자가 없음'],
    [{ kind: 'text', value: '카드 이름' }, true, '카드 이름'],
    [{ kind: 'url', pattern: '*/settings.html' }, true, '/settings.html'],
    [{ kind: 'url', pattern: '*/settings' }, false, '/settings.html'],
    [{ kind: 'state', role: 'textbox', name: '좌석 수', state: 'value=1' }, true, 'value=1'],
    [{ kind: 'state', role: 'textbox', name: '좌석 수', state: 'value=2' }, false, 'value=1'],
    [{ kind: 'state', role: 'button', name: '결제', state: 'enabled' }, true, 'enabled'],
    [{ kind: 'state', role: 'button', name: '결제', state: 'disabled' }, false, 'enabled'],
    [{ kind: 'state', role: 'button', name: '결제', state: 'hidden' }, false, 'visible'],
    [{ kind: 'state', role: 'button', name: '없는 버튼', state: 'visible' }, false, '0개'],
    [{ kind: 'state', role: 'button', name: '없는 버튼', state: 'hidden' }, true, '화면에 없음'],
  ])('%j → %s', async (c, ok, actual) => {
    const seen = await s.engine.check(c);
    expect(seen.ok).toBe(ok);
    expect(seen.actual).toContain(actual);
  });

  it('같은 역할과 이름의 요소가 둘이면 확인하지 못한다', async () => {
    await edit('<button>저장</button><button>저장</button>');
    expect(await s.engine.check({ kind: 'state', role: 'button', name: '저장', state: 'visible' })).toEqual({ ok: false, actual: '맞는 요소가 2개' });
  });

  it('비밀번호 칸의 값은 맞는지도 알려 주지 않는다', async () => {
    await open('login.html');
    await perform({ kind: 'fill', ref: (await find('textbox', '비밀번호')).ref, text: 'made-up-value' });
    const seen = await s.engine.check({ kind: 'state', role: 'textbox', name: '비밀번호', state: 'value=made-up-value' });
    expect(seen).toEqual({ ok: false, actual: '비밀번호나 카드 칸의 값은 확인하지 않음' });
  });

  it('조금 늦게 나타나는 글자는 기다려 확인한다', async () => {
    await open('slow.html?ms=500');
    expect(await s.engine.check({ kind: 'text', value: '준비됨' })).toMatchObject({ ok: true });
  });

  it('기다리는 도중에 멈추면 바로 그만둔다', async () => {
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 50);
    await expect(s.engine.check({ kind: 'text', value: '없는 글' }, abort.signal)).rejects.toThrow(StoppedError);
  });
});

/** 8비트 RGB, RGBA PNG의 픽셀을 읽는다 */
function decode(png: Buffer): { width: number; pixel(x: number, y: number): string } {
  const width = png.readUInt32BE(16);
  const channels = png[25] === 6 ? 4 : 3;
  const parts: Buffer[] = [];
  for (let p = 8; p < png.length; p += png.readUInt32BE(p) + 12) {
    if (png.toString('latin1', p + 4, p + 8) === 'IDAT') parts.push(png.subarray(p + 8, p + 8 + png.readUInt32BE(p)));
  }
  const data = inflateSync(Buffer.concat(parts));
  const stride = width * channels;
  const out = Buffer.alloc((data.length / (stride + 1)) * stride);
  for (let y = 0; y * (stride + 1) < data.length; y++) {
    const filter = data[y * (stride + 1)]!;
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? out[y * stride + i - channels]! : 0;
      const b = y > 0 ? out[(y - 1) * stride + i]! : 0;
      const c = i >= channels && y > 0 ? out[(y - 1) * stride + i - channels]! : 0;
      const p = a + b - c;
      const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      out[y * stride + i] = data[y * (stride + 1) + 1 + i]! + [0, a, b, (a + b) >> 1, paeth][filter]!;
    }
  }
  return { width, pixel: (x, y) => out.subarray(y * stride + x * channels, y * stride + x * channels + 3).toString('hex') };
}
