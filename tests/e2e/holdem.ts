/** 내 차례의 버튼. 차례가 아닐 때 미리 골라 두는 버튼(폴드, 콜 (25))에는 F1, F2가 없다 */
export const CALL = /^F2 콜(?: \(올인\))? [\d,]+$/;
export const FOLD = /^F1 폴드$/;
export const CHECK = /^F2 체크$/;
/** 게임이 대신 한 행동에 붙는 말 */
export const AUTO = /\((?:시간 초과|자리 비움)\)/;

/** 방의 주소에는 자리의 열쇠가 들어 있을 수 있어 첫 화면의 주소만 받는다. 거절하는 말에 받은 주소를 넣지 않는다 */
export function firstScreen(url: string): URL {
  const parsed = URL.canParse(url) ? new URL(url) : undefined;
  if (!parsed || !/^https?:$/.test(parsed.protocol) || parsed.pathname !== '/' || parsed.username || parsed.password || /[?#]/.test(url)) {
    throw new Error('QAV_HOLDEM_URL에는 게임의 첫 화면 주소만 적습니다(경로, ?, # 없이)');
  }
  return parsed;
}
