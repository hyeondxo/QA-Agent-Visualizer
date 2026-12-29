import { homedir } from 'node:os';

/** 빗금. 주소에 인코딩되거나 여러 번 이스케이프된 것도 있다 */
const SEP = String.raw`(?:/|%2F)`;
const NAME = String.raw`[^\s/\\"'\`<>()[\]{},;:|?*%&#]+`;
/** 다른 이름으로 같은 디스크에 닿는 길 */
const MOUNT = String.raw`(?:/System/Volumes/Data|/mnt/[a-z]|/[a-z])?`;
/** 앞에 다른 글자가 붙은 것은 src/home/page 같은 경로나 사이트의 주소다. 소문자 /users는 주소의 경로로 흔해 보지 않는다 */
const UNIX = new RegExp(String.raw`(?<![\w.~*/%-])${MOUNT}${SEP}(?:Users|home)${SEP}${NAME}`, 'g');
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
