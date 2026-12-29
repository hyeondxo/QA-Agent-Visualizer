import type { SnapElement, Snapshot } from '../engine/engine.js';

const MAX_TEXT = 1_000;
const MAX_URL = 2_000;
const MAX_TOTAL = 200_000;
const MAX_TABS = 50;

/** 가린 뒤에만 부른다. 먼저 자르면 비밀값의 앞부분이 가려지지 않은 채 남는다 */
export function cut(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}…(잘림)` : s;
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
