import { breather } from './breathe.js';
import { decodeLayer, EscapedText } from './escapes.js';
import { secretProblem } from './secrets.js';
import type { SecretInfo, SecretStore } from './secrets.js';

/** 등록된 비밀값을 읽지 못해 무엇을 가려야 할지 알 수 없음 */
export class SecretUnavailableError extends Error {
  readonly code = 'secret_unavailable';

  constructor() {
    super('등록된 비밀값을 읽지 못해 기록할 수 없습니다. 열쇠 보관함이 잠겨 있는지, 값의 앞뒤에 공백이 붙어 있거나 값이 너무 길지 않은지 확인해 주세요');
    this.name = 'SecretUnavailableError';
  }
}

/** 한 번에 가릴 수 있는 글의 길이. 가리는 동안에는 멈춤도 듣지 못하므로 상한을 둔다 */
const MAX_LENGTH = 1_000_000;
/** 한 번에 맞춰 보는 자리의 수. 넘으면 다 살피지 못한 것이므로 내보내지 않고 거절한다 */
const MAX_STEPS = 12_000_000;
/** 종류가 다른 이스케이프가 겹친 것을 풀어 보는 횟수 */
const MAX_LAYERS = 4;
/** 카드 번호처럼 나눠 적는 숫자의 사이에 올 수 있는 것 */
const SEPARATOR = /^[\s\-‐‑–]$/;
const MAX_SEPARATORS = 4;
const isSeparator = (c: string): boolean => c === ' ' || ((c < '0' || c > '9') && SEPARATOR.test(c));

interface Pattern {
  name: string;
  chars: string[];
  /** 숫자 사이가 벌어져 있어도 찾는다 */
  spaced: boolean;
}

function patternOf(name: string, value: string): Pattern {
  const digits = value.replace(/[\s-]/g, '');
  const spaced = /^\d{8,}$/.test(digits);
  return { name, chars: [...(spaced ? digits : value)], spaced };
}

/** 비밀값을 앞에서부터 읽어 온 자리의 모음. 자리마다 가장 앞선 시작을 기억한다 */
class Frontier {
  positions: number[] = [];
  readonly start: Int32Array;

  constructor(length: number) {
    this.start = new Int32Array(length + 1).fill(-1);
  }

  /** again이면 이미 있던 자리의 시작이 당겨졌을 때 그 자리를 다시 처리하게 한다 */
  add(position: number, start: number, again = false): void {
    const known = this.start[position]!;
    if (known >= 0 && known <= start) return;
    if (known < 0 || again) this.positions.push(position);
    this.start[position] = start;
  }

  clear(): void {
    for (const p of this.positions) this.start[p] = -1;
    this.positions = [];
  }
}

/** 가리기 한 번에 쓸 수 있는 일의 양. 여러 글로 나뉘어 있어도 함께 센다 */
class Budget {
  private left = MAX_STEPS;

  spend(steps: number): void {
    this.left -= steps;
    if (this.left < 0) throw new Error('글이 너무 복잡합니다');
  }
}

export interface SecretSpan {
  start: number;
  end: number;
  names: string[];
}

/**
 * 등록된 비밀값을 ‹이름›으로 바꾼다. 나중에 등록한 값도 바로 반영되고,
 * 한 번이라도 본 값은 바꾸거나 지운 뒤에도 계속 가린다.
 */
export class Redactor {
  /** 값 → 이름과 찾는 모양 */
  private readonly seen = new Map<string, Pattern>();
  /** 보관함에서 이미 읽은 값. 바뀌지 않았으면 다시 읽지 않는다 */
  private known = new Map<string, SecretInfo & { value: string }>();

  /** 이미 가려 본 글. 아는 비밀값이 늘면 버린다 */
  private done = new Map<string, string>();
  /** 아는 비밀값이 늘 때마다 커진다 */
  private version = 0;

  constructor(private readonly store: SecretStore) {}

  /** 등록된 비밀값과, 넣어도 되는 사이트. 등록되지 않은 이름이면 undefined */
  secret(name: string): { value: string; hosts: string[] } | undefined {
    this.refresh();
    return this.known.get(name);
  }

  private remember(name: string, value: string): void {
    if (value === '' || this.seen.has(value)) return;
    this.seen.set(value, patternOf(name, value));
    this.done.clear();
    this.version++;
  }

  text(s: string): string {
    this.refresh();
    return this.replace(s, new Budget());
  }

  /** 비밀값이 나타난 자리. 겹친 것은 하나로 합친다 */
  spans(s: string): SecretSpan[] {
    this.refresh();
    return this.find(s, new Budget());
  }

  /**
   * 객체와 목록 안의 모든 글을 바꾼 새 값을 돌려준다. 속성 이름과, keep에 든 속성의 값은 그대로 둔다.
   * clean이 있으면 가린 글을 한 번 더 다듬고 다시 가린다.
   * lenient면 읽지 못한 비밀값이 있어도 이미 아는 값만 가리고 돌려준다(이미 가려서 기록한 것을 다시 보일 때만 쓴다).
   * remember면 글마다 일의 양을 따로 세고 결과를 기억한다. 이미 기록한 것을 되풀이해 보일 때 쓴다. 쌓인 양이 많아도 하나씩은 이미 가릴 수 있었던 글이다.
   */
  deep<T>(v: T, keep?: ReadonlySet<string>, o: { lenient?: boolean; clean?: (s: string) => string; remember?: boolean } = {}): T {
    let ready = false;
    const budget = new Budget();
    const walk = (x: unknown): unknown => {
      if (typeof x === 'string') {
        if (!ready) this.refresh(o.lenient);
        ready = true;
        if (o.remember) return this.remembered(x);
        const safe = this.replace(x, budget);
        return o.clean ? this.replace(o.clean(safe), budget) : safe;
      }
      if (Array.isArray(x)) return x.map(walk);
      if (x !== null && typeof x === 'object') {
        return Object.fromEntries(Object.entries(x).map(([k, inner]) => [k, keep?.has(k) ? inner : walk(inner)]));
      }
      return x;
    };
    return walk(v) as T;
  }

  /** 보관함의 지금 값을 익힌다. 돌려주는 번호가 앞과 같으면 가린 결과도 같다 */
  sync(lenient = false): number {
    this.refresh(lenient);
    return this.version;
  }

  /** 되풀이해 가릴 글. 보관함을 다시 읽지 않으므로 sync를 먼저 부르고, 다 쓴 뒤에 번호가 그대로인지 본다 */
  again(s: string): string {
    return this.remembered(s);
  }

  /** remember로 가릴 것을 쉬어 가며 미리 가려 둔다. 이 뒤의 deep은 오래 걸리지 않는다 */
  async warm(v: unknown, keep: ReadonlySet<string>, lenient = false): Promise<void> {
    this.refresh(lenient);
    const breathe = breather();
    const walk = async (x: unknown): Promise<void> => {
      if (typeof x === 'string') {
        this.remembered(x);
        await breathe();
      } else if (Array.isArray(x)) {
        for (const inner of x) await walk(inner);
      } else if (x !== null && typeof x === 'object') {
        for (const [k, inner] of Object.entries(x)) if (!keep.has(k)) await walk(inner);
      }
    };
    await walk(v);
  }

  private remembered(s: string): string {
    let safe = this.done.get(s);
    if (safe === undefined) this.done.set(s, (safe = this.replace(s, new Budget())));
    return safe;
  }

  /** 보관함의 지금 값을 익힌다. 하나라도 읽지 못하면, 읽을 수 있는 것을 모두 익힌 뒤에 오류를 낸다 */
  private refresh(lenient = false): void {
    let complete = true;
    const attempt = <T>(read: () => T): T | undefined => {
      try {
        return read();
      } catch {
        complete = false;
        return undefined;
      }
    };
    const known = new Map<string, SecretInfo & { value: string }>();
    for (const info of attempt(() => this.store.list()) ?? []) {
      const { name, stamp } = info;
      const before = this.known.get(name);
      if (before && stamp !== '' && before.stamp === stamp) {
        known.set(name, before);
        continue;
      }
      const value = attempt(() => this.store.get(name));
      // 등록할 수 없는 모양으로 저장된 값으로는 실제로 쓰이는 값을 가리지 못한다
      if (stamp === '' || value === undefined || secretProblem(value)) complete = false;
      else known.set(name, { ...info, value });
      const usable = value?.trim();
      if (usable !== undefined && !secretProblem(usable)) this.remember(name, usable);
    }
    this.known = known;
    if (!complete && !lenient) throw new SecretUnavailableError();
  }

  private find(s: string, budget: Budget): SecretSpan[] {
    if (s.length > MAX_LENGTH) throw new Error('글이 너무 깁니다');
    if (s === '' || this.seen.size === 0) return [];
    const buffers: [Frontier, Frontier] = [new Frontier(s.length), new Frontier(s.length)];
    const hits: SecretSpan[] = [];
    // 종류가 다른 이스케이프가 겹쳤을 수 있어, 한 겹씩 풀어 가며 다시 찾고 원래 자리로 옮긴다
    let text = s;
    let origin = (start: number, end: number): [number, number] => [start, end];
    for (let layer = 0; layer <= MAX_LAYERS; layer++) {
      const source = new EscapedText(text);
      for (const pattern of this.seen.values()) {
        for (const hit of search(source, pattern, buffers, budget)) {
          const [start, end] = origin(hit.start, hit.end);
          hits.push({ ...hit, start, end });
        }
      }
      const decoded = layer < MAX_LAYERS ? decodeLayer(text) : undefined;
      if (!decoded) break;
      const outer = origin;
      origin = (start, end) => outer(decoded.from[start]!, decoded.to[end - 1]!);
      text = decoded.text;
    }
    hits.sort((a, b) => a.start - b.start || b.end - a.end);
    const merged: SecretSpan[] = [];
    for (const hit of hits) {
      const last = merged.at(-1);
      if (!last || hit.start >= last.end) {
        merged.push(hit);
      } else if (hit.end > last.end) {
        // 앞의 것이 통째로 덮지 못할 때만 이름을 더한다
        merged[merged.length - 1] = { start: last.start, end: hit.end, names: [...new Set([...last.names, ...hit.names])] };
      }
    }
    return merged;
  }

  private replace(s: string, budget: Budget): string {
    let out = '';
    let from = 0;
    for (const { start, end, names } of this.find(s, budget)) {
      out += s.slice(from, start) + names.map((n) => `‹${n}›`).join('');
      from = end;
    }
    return out + s.slice(from);
  }
}

/**
 * 비밀값이 어떤 모양으로든 나타난 자리를 모두 찾는다. 글자를 하나씩 맞춰 가며 도달한 자리만 들고 있어서,
 * 걸리는 시간이 글의 길이와 비밀값의 길이를 곱한 것을 넘지 않는다. 정규식은 이어진 역슬래시에서 끝나지 않을 수 있다.
 */
function search(source: EscapedText, { name, chars, spaced }: Pattern, buffers: [Frontier, Frontier], budget: Budget): SecretSpan[] {
  let [current, next] = buffers;
  const { text } = source;
  for (let p = text.indexOf(chars[0]!); p >= 0; p = text.indexOf(chars[0]!, p + 1)) current.add(p, p);
  for (const p of source.special) current.add(p, p);

  chars.forEach((char, i) => {
    let start = 0;
    const match = (c: string, end: number): void => {
      if (c === char) next.add(end, start);
    };
    budget.spend(current.positions.length);
    let before = -2;
    let earlier = 0;
    for (const p of current.positions) {
      start = current.start[p]!;
      // 앞자리가 같거나 더 앞선 시작으로 이미 더한 자리는 다시 더해도 달라지지 않는다
      source.read(p, match, p === before + 1 && earlier <= start);
      before = p;
      earlier = start;
    }
    current.clear();
    [current, next] = [next, current];
    if (!spaced || i === chars.length - 1) return;
    const skip = (c: string, end: number): void => {
      if (isSeparator(c)) current.add(end, start, true);
    };
    for (let round = 0, from = 0; round < MAX_SEPARATORS; round++) {
      const to = current.positions.length;
      budget.spend(to - from);
      for (; from < to; from++) {
        const p = current.positions[from]!;
        start = current.start[p]!;
        source.read(p, skip);
      }
    }
  });
  const hits = current.positions.map((end) => ({ start: current.start[end]!, end, names: [name] }));
  current.clear();
  return hits;
}
