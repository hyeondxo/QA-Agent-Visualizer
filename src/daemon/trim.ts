import type { SnapElement, Snapshot } from '../engine/engine.js';

const MAX_TEXT = 1_000;
const MAX_URL = 2_000;
const MAX_TOTAL = 200_000;
const MAX_TABS = 50;

/** 가린 뒤에만 부른다. 먼저 자르면 비밀값의 앞부분이 가려지지 않은 채 남는다 */
export function cut(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}…(잘림)` : s;
}

/**
 * 찾는 글이 없을 때 사람이 견줄 수 있게, 앞부분이 가장 길게 같은 줄을 고른다. 절반도 같지 않으면 없다.
 * text는 이미 가린 것이어야 하고, 줄은 자르지 않고 돌려준다.
 */
export function closestLine(want: string, text: string): string | undefined {
  const target = want.replace(/\s+/g, ' ').trim();
  let best: { line: string; same: number } | undefined;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+/g, ' ').trim();
    let same = best?.same ?? Math.ceil(target.length / 2) - 1;
    const before = same;
    while (same < target.length && line.includes(target.slice(0, same + 1))) same++;
    if (same > before) best = { line, same };
  }
  return best?.line;
}

/** 이미 가린 화면 읽기를 에이전트에게 돌려줄 크기로 줄인다. 하나라도 줄였으면 truncated를 붙인다 */
export function trimSnapshot<T extends Snapshot>(seen: T): T {
  let truncated = seen.truncated ?? false;
  const short = (s: string, max = MAX_TEXT): string => {
    if (s.length > max) truncated = true;
    return cut(s, max);
  };
  const elements: SnapElement[] = [];
  let total = 0;
  for (const e of seen.elements) {
    const item: SnapElement = {
      ...e,
      name: short(e.name),
      ...(e.value === undefined ? {} : { value: short(e.value) }),
      ...(e.options === undefined ? {} : { options: e.options.map((o) => short(o, 200)) }),
      ...(e.frame === undefined ? {} : { frame: short(e.frame, MAX_URL) }),
    };
    total += JSON.stringify(item).length;
    if (total > MAX_TOTAL) {
      truncated = true;
      break;
    }
    elements.push(item);
  }
  // 활성 탭은 뒤에 있어도 남긴다
  const tabs = seen.tabs.filter((t, i) => i < MAX_TABS || t.active).map((t) => ({ ...t, url: short(t.url, MAX_URL) }));
  if (tabs.length < seen.tabs.length) truncated = true;
  return { ...seen, url: short(seen.url, MAX_URL), title: short(seen.title), tabs, elements, ...(truncated ? { truncated: true } : {}) };
}
