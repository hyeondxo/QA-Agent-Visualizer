const CONTROLS: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
const ENTITY = /(?:#(?:[xX]0{0,8}([0-9a-fA-F]{1,6})|0{0,8}([0-9]{1,7}))|(amp|lt|gt|quot|apos|nbsp));/y;
/** 겹쳐 이스케이프한 것을 따라가는 깊이. 상한이 있어야 걸리는 시간이 글의 길이에 비례한다 */
const MAX_NESTING = 8;
/** 역슬래시 하나가 겹쳐 이스케이프돼 늘어나는 수의 상한(네 겹) */
const MAX_BACKSLASHES = 16;

/** 글의 어느 자리에서, 이스케이프를 풀면 무슨 글자가 되는지 읽는다 */
export class EscapedText {
  /** 이스케이프가 시작될 수 있는 자리 */
  readonly special: number[] = [];
  /** 역슬래시가 이어지는 자리마다, 그 줄이 끝나는 자리 */
  private readonly runEnd: Int32Array;

  constructor(readonly text: string) {
    for (const m of text.matchAll(/[\\%&+\u00a0]/g)) this.special.push(m.index);
    this.runEnd = new Int32Array(text.includes('\\') ? text.length + 1 : 0);
    for (let i = this.special.length - 1; i >= 0; i--) {
      const p = this.special[i]!;
      if (text[p] === '\\') this.runEnd[p] = text[p + 1] === '\\' ? this.runEnd[p + 1]! : p + 1;
    }
  }

  /**
   * p에서 시작하는 글자 하나의 모든 해석을, 그 글자와 끝나는 자리로 알린다.
   * follows면 바로 앞자리를 먼저 읽었고 그때 알린 것을 되풀이하지 않아도 된다는 뜻이다. 이어진 역슬래시에서만 쓴다.
   */
  read(p: number, emit: (char: string, end: number) => void, follows = false): void {
    let char = this.text[p];
    if (char === undefined) return;
    if (char >= '\ud800' && char <= '\udbff') char = String.fromCodePoint(this.text.codePointAt(p)!);
    emit(char, p + char.length);
    if (char === '+' || char === '\u00a0') emit(' ', p + 1);
    else if (char === '\\') this.readBackslash(p, emit, follows && this.text[p - 1] === '\\');
    else if (char === '%') this.readPercent(p + 1, emit);
    else if (char === '&') this.readEntity(p + 1, emit);
  }

  private readBackslash(p: number, emit: (char: string, end: number) => void, follows: boolean): void {
    const end = this.runEnd[p]!;
    const last = Math.min(end, p + MAX_BACKSLASHES);
    // 앞자리는 p + MAX_BACKSLASHES - 1까지 이미 알렸다
    for (let q = follows ? p + MAX_BACKSLASHES : p + 2; q <= last; q++) emit('\\', q);
    const next = this.text[end];
    if (next === undefined) return;
    if (next === '"' || next === '/') emit(next, end + 1);
    if (CONTROLS[next]) emit(CONTROLS[next], end + 1);
    if (next !== 'u') return;
    const unit = this.hex(end + 1, 4);
    if (unit < 0) return;
    emit(String.fromCharCode(unit), end + 5);
    // 짝을 이루는 두 단위로 적힌 글자
    const low = this.text[end + 5] === '\\' ? this.runEnd[end + 5]! : -1;
    if (low < 0 || this.text[low] !== 'u') return;
    const second = this.hex(low + 1, 4);
    if (second >= 0) emit(String.fromCharCode(unit, second), low + 5);
  }

  /** q는 % 바로 뒤의 자리다 */
  private readPercent(q: number, emit: (char: string, end: number) => void): void {
    for (let depth = 0; depth <= MAX_NESTING; depth++, q += 2) {
      const byte = this.hex(q, 2);
      if (byte < 0) return;
      if (byte >= 0x80) return this.readUtf8(byte, q + 2, emit);
      emit(String.fromCharCode(byte), q + 2);
      if (byte === 0x2b) emit(' ', q + 2); // 공백이 +로 바뀐 뒤 한 번 더 인코딩됨
      if (byte !== 0x25) return;
    }
  }

  private readUtf8(first: number, q: number, emit: (char: string, end: number) => void): void {
    const more = first >= 0xf0 ? 3 : first >= 0xe0 ? 2 : first >= 0xc0 ? 1 : 0;
    const bytes = [first];
    for (let i = 0; i < more; i++) {
      if (this.text[q] !== '%') return;
      q++;
      for (let depth = 0; depth < MAX_NESTING && this.text.startsWith('25', q); depth++) q += 2;
      const byte = this.hex(q, 2);
      if (byte < 0) return;
      bytes.push(byte);
      q += 2;
    }
    emit(Buffer.from(bytes).toString('utf8'), q);
  }

  /** q는 & 바로 뒤의 자리다 */
  private readEntity(q: number, emit: (char: string, end: number) => void): void {
    for (let depth = 0; depth <= MAX_NESTING; depth++, q += 4) {
      // 되풀이되는 &amp;는 정규식 없이 읽는다
      if (this.text.startsWith('amp;', q)) {
        emit('&', q + 4);
        continue;
      }
      ENTITY.lastIndex = q;
      const m = ENTITY.exec(this.text);
      if (m) {
        const code = m[1] ? parseInt(m[1], 16) : Number(m[2]);
        const char = m[3] ? ENTITIES[m[3]]! : code <= 0x10ffff ? String.fromCodePoint(code) : '';
        if (char) emit(char, ENTITY.lastIndex);
        if (char === '\u00a0') emit(' ', ENTITY.lastIndex);
      }
      return;
    }
  }

  private hex(p: number, width: number): number {
    let value = 0;
    for (let i = p; i < p + width; i++) {
      const c = this.text.charCodeAt(i); // 글의 끝을 넘으면 NaN이라 아래의 어느 것에도 들지 않는다
      if (c >= 48 && c <= 57) value = value * 16 + c - 48;
      else if ((c >= 65 && c <= 70) || (c >= 97 && c <= 102)) value = value * 16 + (c | 32) - 87;
      else return -1;
    }
    return value;
  }
}

/** 한 겹을 푼 글과, 글자마다 원래 글에서 시작하고 끝나는 자리 */
export interface Decoded {
  text: string;
  from: Int32Array;
  to: Int32Array;
}

const ESCAPE = /%[0-9a-f]{2}|\\(?:u[0-9a-f]{4}|["\\/nrtbf])|&(?:#x0{0,8}[0-9a-f]{1,6}|#0{0,8}[0-9]{1,7}|amp|lt|gt|quot|apos|nbsp);/gi;
const HIGH_BYTES = /(?:%[89a-f][0-9a-f]){2,4}/iy;

/** 이스케이프 하나를 푼다. 풀 수 없으면 undefined */
function decodeEscape(text: string, at: number, escape: string): { char: string; length: number } | undefined {
  const { length } = escape;
  if (escape[0] === '\\') {
    const kind = escape[1]!;
    if (length > 2) return { char: String.fromCharCode(parseInt(escape.slice(2), 16)), length };
    return { char: CONTROLS[kind.toLowerCase()] ?? kind, length };
  }
  if (escape[0] === '&') {
    const name = escape.slice(1, -1).toLowerCase();
    if (name[0] !== '#') return { char: ENTITIES[name]!, length };
    const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code <= 0x10ffff ? { char: String.fromCodePoint(code), length } : undefined;
  }
  const byte = parseInt(escape.slice(1), 16);
  if (byte < 0x80) return { char: String.fromCharCode(byte), length };
  HIGH_BYTES.lastIndex = at;
  const bytes = HIGH_BYTES.exec(text)?.[0];
  const size = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : 2;
  if (!bytes || bytes.length < size * 3) return undefined;
  const char = Buffer.from(bytes.slice(0, size * 3).replaceAll('%', ''), 'hex').toString('utf8');
  return char.includes('\ufffd') ? undefined : { char, length: size * 3 };
}

/** 글 전체에서 URL, JSON, HTML 이스케이프를 한 겹만 푼다. 풀 것이 없으면 undefined */
export function decodeLayer(text: string): Decoded | undefined {
  const parts: string[] = [];
  // 푼 글은 원래 글보다 길어지지 않는다
  let from = new Int32Array(0);
  let to = from;
  let size = 0;
  let copied = 0;
  const copyUntil = (end: number): void => {
    parts.push(text.slice(copied, end));
    for (; copied < end; copied++, size++) {
      from[size] = copied;
      to[size] = copied + 1;
    }
  };
  ESCAPE.lastIndex = 0;
  for (let m = ESCAPE.exec(text); m; m = ESCAPE.exec(text)) {
    const at = m.index;
    const decoded = decodeEscape(text, at, m[0]);
    if (!decoded) {
      ESCAPE.lastIndex = at + 1;
      continue;
    }
    if (from.length === 0) {
      from = new Int32Array(text.length);
      to = new Int32Array(text.length);
    }
    copyUntil(at);
    copied = at + decoded.length;
    ESCAPE.lastIndex = copied;
    parts.push(decoded.char);
    for (let i = 0; i < decoded.char.length; i++, size++) {
      from[size] = at;
      to[size] = copied;
    }
  }
  if (parts.length === 0) return undefined;
  copyUntil(text.length);
  return { text: parts.join(''), from, to };
}
