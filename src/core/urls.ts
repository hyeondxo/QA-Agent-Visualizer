const MASK = '‹가림›';
/** 이름의 어디에든 들어 있으면 로그인에 쓰이는 값으로 본다 */
const SENSITIVE = ['auth', 'key', 'code', 'jwt', 'saml', 'ticket', 'token', 'secret', 'pass', 'pwd', 'credential', 'sess', 'sig'];
/** 짧아서 shipping, laptop 같은 말에도 들어 있으므로, 따로 떨어진 낱말일 때만 본다 */
const SENSITIVE_WORD = /^(?:pin|otp)s?$/;
const WEB = new Set(['http', 'https', 'ws', 'wss']);
const MAX_NESTING = 3;
/** 이름 사이에 끼워 못 알아보게 하는, 보이지 않는 글자. 뒤의 것들은 인코딩한 것을 decode가 바이트로 푼 모양이다 */
const HIDDEN = /\p{Default_Ignorable_Code_Point}|\p{Cf}|\xe2\x80[\x8b-\x8f\xaa-\xae]|\xe2\x81[\xa0-\xaf]|\xef\xbb\xbf|\xc2\xad/gu;

/** 겹쳐 인코딩한 것까지 푼다. 이름을 알아보는 데만 쓰므로 영문이 아닌 글자는 깨져도 된다 */
function decode(s: string): string {
  let out = s;
  for (let i = 0; i < MAX_NESTING && out.includes('%'); i++) {
    out = out.replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  }
  return out;
}

function sensitive(name: string): boolean {
  const plain = decode(name).replace(HIDDEN, '');
  const lower = plain.toLowerCase();
  if (SENSITIVE.some((word) => lower.includes(word))) return true;
  return plain
    .replace(/([a-z])(?=[A-Z])|([A-Z])(?=[A-Z][a-z])/g, '$1$2 ')
    .split(/[^A-Za-z]+/)
    .some((word) => SENSITIVE_WORD.test(word.toLowerCase()));
}

/** 값 안에 또 다른 주소나 쿼리가 들어 있고 거기에 가릴 이름이 있는지 */
function carriesSensitive(value: string): boolean {
  return decode(value)
    .split(/[?&;#]/)
    .some((part) => part.includes('=') && sensitive(part.slice(0, part.indexOf('='))));
}

function cleanPair(pair: string): string {
  const at = pair.indexOf('=');
  if (at < 0) return pair;
  const name = pair.slice(0, at);
  return sensitive(name) || carriesSensitive(pair.slice(at + 1)) ? `${name}=${MASK}` : pair;
}

/** 나누는 글자는 그대로 두고 조각마다 바꾼다 */
const eachPair = (s: string, separators: RegExp): string => s.split(separators).map(cleanPair).join('');

/**
 * 기록에 남길 주소. # 뒤와 사용자 정보를 빼고, 로그인에 쓰이는 이름의 값을 가린다.
 * 모양이 틀린 주소도 가려야 하고 이미 가린 ‹이름›을 바꾸면 안 되므로, 주소로 풀지 않고 글로 다룬다.
 */
export function cleanUrl(url: string): string {
  const s = url.replace(/[\t\r\n]/g, '').trim();
  const scheme = /^([a-z][a-z0-9+.-]*)[:：](?!\d)/i.exec(s)?.[1];
  if (scheme?.toLowerCase() === 'about') return s;
  if (scheme && !WEB.has(scheme.toLowerCase())) return `${scheme.toLowerCase()}:…`;

  const start = scheme ? `${scheme}://` : /^\/\//.test(s) ? '//' : ''; // 이름 없이 //로 시작하는 주소도 있다
  let rest = scheme ? s.slice(scheme.length + 1).replace(/^[\\/／]+/, '') : s.slice(start.length);
  const hash = rest.indexOf('#');
  if (hash >= 0) rest = rest.slice(0, hash);
  const question = rest.indexOf('?');
  let path = question < 0 ? rest : rest.slice(0, question);
  if (start) {
    const slash = path.search(/[\\/]/);
    const authority = slash < 0 ? path : path.slice(0, slash);
    const at = authority.lastIndexOf('@') + 1;
    // 따옴표가 끼면 주소의 어디까지가 사용자 정보인지 알 수 없으므로, 뺐다는 것을 남긴다
    path = (/["<>]/.test(authority.slice(0, at)) ? `${MASK}@` : '') + path.slice(at);
  }
  const query = question < 0 ? '' : `?${eachPair(rest.slice(question + 1), /([&;])/)}`;
  return `${start}${eachPair(path, /([;/\\])/)}${query}`;
}

/** 주소의 시작. 낱말의 경계를 보지 않는다. _www.나 1www.도 다른 도구에서는 주소로 읽힌다 */
const START = String.raw`(?:[a-z][a-z0-9+.-]{0,30}:[\\/]{2}|(?:https?|wss?):[\\/]|www\.)`;
/** 이름 없는 //와, 쿼리가 붙은 mailto와 xmpp. https:의 뒤에 있는 //는 새 시작이 아니지만, 1:처럼 프로토콜의 이름이 될 수 없는 것의 뒤는 새 시작이다 */
const NAMELESS = String.raw`(?:(?<![a-z][a-z0-9+.-]{0,30}[:：][\\/／]{0,3})//(?=[^\s/?#"<>]{1,250}\.[a-z0-9])|(?:mailto|xmpp):(?=[^\s?]{1,250}\?))`;
/** 전각 글자가 섞인 시작 */
const WIDE = String.raw`(?:[a-z][a-z0-9+.-]{0,30}(?:：[\\/／]{2}|:／[\\/／]|:[\\/]／)|(?:https?|wss?)(?:：[\\/／]|:／)|www[。．｡])`;
/** 따옴표나 <>가 끼어도 빈칸까지는 주소로 본다. 그 바로 뒤에서 다른 주소가 시작하면 거기서 나눈다 */
const urlsFrom = (start: string, next: string): RegExp => new RegExp(String.raw`${start}(?:(?!["<>]${next})\S)+`, 'gi');
const ANY = `(?:${START}|${NAMELESS}|${WIDE})`;
/** 보통 주소를 먼저 본다. 한꺼번에 보면 //가 뒤의 https 주소를 삼키거나, 가릴 값 안의 "//에서 주소를 나눠 그 뒤의 값이 남는다 */
const PASSES = [urlsFrom(START, START), urlsFrom(`(?:${NAMELESS}|${WIDE})`, ANY)];
/** 주소를 감싼 것. 작은따옴표는 주소에도 쓰이므로 맨 끝의 하나만 본다 */
const CLOSING = /(?:'|["<>]["'<>)\]},.;:]{0,10})$/;

/** 글에 섞인 주소를 모두 정리한다 */
export function cleanUrlsIn(text: string): string {
  return PASSES.reduce((out, urls) => out.replace(urls, (url) => {
    const closing = CLOSING.exec(url)?.[0] ?? '';
    return cleanUrl(url.slice(0, url.length - closing.length)) + closing;
  }), text);
}
