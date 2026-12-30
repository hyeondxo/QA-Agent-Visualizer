import { flat } from '../ui/text.js';

const MAX_TEXT = 1_000;
const WORDS = /[^\s|`]+/g;
/** 이것이 든 낱말은 링크나 부름, 다른 글의 번호로 바뀔 수 있다. 역슬래시로는 막지 못하므로 코드로 감싼다. 낱말로 먼저 나누지 않으면 긴 낱말에서 끝없이 느려진다 */
const LIVE = /[:：][/／]{2}|www[.。．｡]|@|#\d|\bGH-\d/i;

/**
 * 받은 글이 마크다운으로 읽히지 않고 글자로 남게 한다. 줄바꿈은 빈칸으로 바꿔 표와 목록을 깨지 않는다.
 * 주소와 @이름은 링크나 부름이 되지 않게 코드로 감싼다. 보이지 않는 글자는 표시로 바꾼다.
 * >는 줄의 맨 앞에서만 뜻이 있으므로 맨 앞일 때만 바꾼다.
 */
export function plain(text: string): string {
  const line = flat(text);
  let out = '';
  let from = 0;
  for (const m of line.matchAll(WORDS)) {
    if (!LIVE.test(m[0])) continue;
    out += `${escaped(line.slice(from, m.index))}\`${m[0]}\``;
    from = m.index + m[0].length;
  }
  return (out + escaped(line.slice(from)))
    .replace(/^(?=[-+=>])/, '\\')
    .replace(/^(\d+)(?=[.)])/, '$1\\');
}

const escaped = (s: string): string => s.replace(/[\\`*_{}[\]()#!|<~$&]/g, '\\$&');

/** 가린 뒤에만 부른다 */
export const short = (text: string): string => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…(잘림)` : text);
