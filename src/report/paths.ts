import { homedir } from 'node:os';

/** 겹쳐 인코딩한 것까지 본 % */
const PERCENT = String.raw`%(?:25){0,3}`;
/** 빗금. 주소에 인코딩되거나 JSON에서 이스케이프된 것도 있다 */
const SEP = String.raw`(?:\\{0,16}/|${PERCENT}2[Ff])`;
/** 인코딩한 글자도 이름에 든다. 빗금이나 따옴표처럼 이름을 끝내는 글자를 인코딩한 것은 뺀다 */
const NAME = String.raw`(?:[^\s/\\"'\`<>()[\]{},;:|?*%&#]|${PERCENT}(?!0|2[2356789ACFacf]|3[A-CEFa-cef]|5[B-Db-d]|60|7[B-Db-d])[0-9A-Fa-f]{2})+`;
/** 다른 이름으로 같은 디스크에 닿는 길 */
const MOUNT = String.raw`(?:${SEP}(?:System${SEP}Volumes${SEP}Data|mnt${SEP}[a-z]|[a-z]))?`;
/** 앞에 다른 글자가 붙은 것은 src/home/page 같은 경로나 사이트의 주소다. 인코딩한 =나 따옴표의 뒤와 file://의 뒤는 경로의 시작이다 */
const BEFORE = String.raw`(?:(?<![\w.~*/%-]\\{0,16})|(?<=${PERCENT}(?:0[9ADad]|2[02678Cc]|3[ABDabd]|5[Bb]|7[Bb]))|(?<=file(?::|${PERCENT}3[Aa])${SEP}{2}))`;
/** 빈칸이 든 이름은 대문자로 시작하는 낱말이 이어지고 그 뒤에 경로가 있을 때만 본다. 넓히면 이름 뒤의 글까지 지운다 */
const MORE = String.raw`(?:(?: [A-Z][\w.-]*){1,2}(?=${SEP}))?`;
/** 소문자 /users는 주소의 경로로 흔해 보지 않는다 */
const UNIX = new RegExp(`${BEFORE}${MOUNT}${SEP}(?:Users|home)${SEP}${NAME}${MORE}`, 'g');
/** 윈도의 이름에는 빈칸이 있을 수 있다. 뒤에 경로가 이어질 때만 두 낱말을 더 본다 */
const WINDOWS = new RegExp(String.raw`(?<![a-z0-9])[a-z]:[\\/]{1,4}Users[\\/]{1,4}${NAME}(?:(?: ${NAME}){1,2}(?=[\\/]))?`, 'gi');

/** 이 컴퓨터의 홈 폴더. 다른 곳에 두었을 수도 있다 */
function ownHome(): RegExp | undefined {
  const home = homedir();
  return home.length > 1 ? new RegExp(`${home.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}(?![\\w-])`, 'gi') : undefined;
}

/** 사용자 폴더의 이름은 사람의 이름일 때가 많다. 보고서는 밖으로 옮겨지므로 그 앞부분을 ~로 바꾼다 */
export function withoutHome(text: string): string {
  const own = ownHome();
  return (own ? text.replace(own, '~') : text).replace(WINDOWS, '~').replace(UNIX, '~');
}
