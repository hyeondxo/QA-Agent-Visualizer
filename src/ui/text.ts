// 받은 글이 화면과 보고서를 속이지 못하게 다듬는다. 화면과 보고서가 함께 쓴다.

const NEWLINES = /\r\n|[\r\v\f\u0085\u2028\u2029]/g;
/** 폭이 없거나 방향을 바꾸는 글자, 보통이 아닌 빈칸, 탭과 줄바꿈이 아닌 제어 문자. 줄을 나누지 않는 빈칸(U+00A0)은 사이트가 흔히 쓰고 보통의 빈칸처럼 보여 그대로 둔다 */
const UNSEEN = /\p{Default_Ignorable_Code_Point}|\p{Cf}|(?![ \u00a0])\p{Zs}|\u2800|[\0-\x08\x0e-\x1f\x7f-\x9f]/gu;
/** 앞 글자의 모양을 고르는 글자(이모지) */
const VARIATION = /[\ufe00-\ufe0f]/;
const BEFORE_JOINER = /(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\ufe0f)$/u;
const AFTER_JOINER = /^\p{Extended_Pictographic}/u;

/** 보이지 않는 글자를 보이는 표시로 바꾼다. 줄바꿈은 모두 \n이 된다 */
export function visible(s: string): string {
  return s.replace(NEWLINES, '\n').replace(UNSEEN, (c: string, at: number, all: string) => {
    if (VARIATION.test(c)) return c;
    if (c === '\u200d' && BEFORE_JOINER.test(all.slice(Math.max(0, at - 2), at)) && AFTER_JOINER.test(all.slice(at + 1, at + 3))) return c;
    return `[U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`;
  });
}

/** 한 줄 자리에 넣을 글. 줄바꿈과 이어진 빈칸을 빈칸 하나로 바꾼다 */
export const flat = (s: string): string => visible(s).replace(/\s+/g, ' ').trim();
