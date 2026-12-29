const MASK = '‹가림›';
/** 이름의 어디에든 들어 있으면 로그인에 쓰이는 값으로 본다 */
const SENSITIVE = ['auth', 'key', 'code', 'jwt', 'saml', 'ticket', 'token', 'secret', 'pass', 'pwd', 'credential', 'sess', 'sig'];
/** 짧아서 shipping, laptop 같은 말에도 들어 있으므로, 따로 떨어진 낱말일 때만 본다 */
const SENSITIVE_WORD = /^(?:pin|otp)s?$/;
const WEB = new Set(['http', 'https', 'ws', 'wss']);
const MAX_NESTING = 3;

/** 겹쳐 인코딩한 것까지 푼다. 이름을 알아보는 데만 쓰므로 영문이 아닌 글자는 깨져도 된다 */
function decode(s: string): string {
  let out = s;
  for (let i = 0; i < MAX_NESTING && out.includes('%'); i++) {
    out = out.replace(/%([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  }
  return out;
}

function sensitive(name: string): boolean {
  const plain = decode(name);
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
  const scheme = /^([a-z][a-z0-9+.-]*):(?!\d)/i.exec(s)?.[1];
  if (scheme?.toLowerCase() === 'about') return s;
  if (scheme && !WEB.has(scheme.toLowerCase())) return `${scheme.toLowerCase()}:…`;

  let rest = scheme ? s.slice(scheme.length + 1).replace(/^[\\/]+/, '') : s;
  const hash = rest.indexOf('#');
  if (hash >= 0) rest = rest.slice(0, hash);
  const question = rest.indexOf('?');
  let path = question < 0 ? rest : rest.slice(0, question);
  if (scheme) {
    const slash = path.search(/[\\/]/);
    const authority = slash < 0 ? path : path.slice(0, slash);
    path = path.slice(authority.lastIndexOf('@') + 1);
  }
  const query = question < 0 ? '' : `?${eachPair(rest.slice(question + 1), /([&;])/)}`;
  return `${scheme ? `${scheme}://` : ''}${eachPair(path, /([;/\\])/)}${query}`;
}

/** 글에 섞인 주소를 모두 정리한다 */
export function cleanUrlsIn(text: string): string {
  // 작은따옴표는 주소에도 쓰이므로 맨 끝의 하나만 주소가 아닌 것으로 본다
  return text.replace(/(?:https?|wss?):[\\/]{2}[^\s"<>]+/gi, (url) => (url.endsWith("'") ? `${cleanUrl(url.slice(0, -1))}'` : cleanUrl(url)));
}
