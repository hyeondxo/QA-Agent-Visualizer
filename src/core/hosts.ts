const DEFAULT_PORTS: Record<string, number> = { 'http:': 80, 'https:': 443 };
const SOCKET_PORTS: Record<string, number> = { ...DEFAULT_PORTS, 'ws:': 80, 'wss:': 443 };

/** 주소가 이 포트들 가운데 하나로 가는지 본다. 호스트는 가리지 않는다 */
export function usesPort(url: string, ports: readonly number[]): boolean {
  try {
    const { protocol, port } = new URL(url);
    return ports.includes(port === '' ? (SOCKET_PORTS[protocol] ?? -1) : Number(port));
  } catch {
    return false;
  }
}

/**
 * 창의 주소로 허용되는지 본다. 목록에는 호스트 이름만 적고, *.example.com은 하위 이름만 뜻한다.
 * denyPorts는 도구 자신의 포트다. 다른 이름으로 돌아 들어오는 길까지 막으려고 호스트와 관계없이 거절한다.
 */
export function hostAllowed(url: string, patterns: string[], denyPorts: readonly number[] = []): boolean {
  if (url === 'about:blank') return true;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (DEFAULT_PORTS[parsed.protocol] === undefined || usesPort(url, denyPorts)) return false;
  return patterns.some((pattern) => {
    const p = pattern.toLowerCase();
    if (!p.startsWith('*.')) return parsed.hostname === p;
    const suffix = p.slice(1);
    return parsed.hostname.endsWith(suffix) && parsed.hostname.length > suffix.length;
  });
}

/** http로도 비밀값을 넣을 수 있는, 이 컴퓨터를 가리키는 이름. 넓히면 비밀값이 나갈 수 있는 곳이 늘어난다 */
const LOOPBACK = /^(127\.\d+\.\d+\.\d+|\[::1\]|(.+\.)?localhost)$/;
/** 이 컴퓨터의 서버에 닿을 수 있는 나머지 표기. 0.0.0.0과 [::], 그리고 127.x.x.x나 0.0.0.0을 품은 IPv6 */
const ALSO_HERE = /^(0\.0\.0\.0|\[::\]|\[::(ffff:)?7f[0-9a-f]{2}:[0-9a-f]{1,4}\]|\[::ffff:0:0\])$/;

/** 무인 주행이 갈 수 있는 호스트 이름인지. 비밀값과 같은 좁은 모음만 받고 와일드카드는 받지 않는다 */
export const unattendedHost = (host: string): boolean => !host.includes('*') && LOOPBACK.test(host);

/** 이 컴퓨터를 가리키는 대상 주소인지. 같은 곳을 도는 주행을 알아보는 데만 쓰고, 비밀값을 넣을지는 이것으로 정하지 않는다 */
export function pointsHere(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  return LOOPBACK.test(h) || ALSO_HERE.test(h);
}

/**
 * 비밀값을 넣어도 되는 틀의 주소인지 본다. about:blank처럼 누가 그렸는지 알 수 없는 화면에는 넣지 않는다.
 * 이 컴퓨터 밖의 사이트는 https여야 한다. 포트는 가리지 않는다.
 */
export function secretAllowed(frameUrl: string, patterns: string[], denyPorts: readonly number[]): boolean {
  if (!URL.canParse(frameUrl)) return false;
  const { protocol, hostname } = new URL(frameUrl);
  const local = LOOPBACK.test(hostname);
  return (protocol === 'https:' || (protocol === 'http:' && local)) && hostAllowed(frameUrl, patterns, denyPorts);
}

/** 대상 주소 목록에 적을 수 없는 모양이면 그 까닭을 돌려준다 */
export function hostPatternProblem(pattern: string): string | undefined {
  if (pattern === '') return '비어 있습니다';
  if (/[^\x00-\x7f]/.test(pattern)) return '영문이 아닌 이름은 xn--으로 시작하는 모양으로 적어야 합니다';
  if (/[/\s@?#\\]/.test(pattern)) return '호스트 이름만 적어야 합니다(예: app.example.com)';
  const wildcard = pattern === '*' || pattern.startsWith('*.');
  const host = (wildcard ? pattern.slice(2) : pattern).toLowerCase();
  if (host.includes('*')) return '*는 맨 앞에 한 번만 쓸 수 있습니다(예: *.example.com)';
  if (wildcard && host.split('.').filter(Boolean).length < 2) return '* 뒤에는 두 마디 이상이 있어야 합니다(예: *.example.com)';
  if (!host.startsWith('[') && host.includes(':')) {
    return host.split(':').length > 2 ? 'IPv6 주소는 괄호로 감싸야 합니다(예: [::1])' : '포트는 적지 않습니다. 모든 포트에 적용됩니다';
  }
  let normalized: string;
  try {
    const parsed = new URL(`http://${host}/`);
    if (parsed.port !== '') return '포트는 적지 않습니다. 모든 포트에 적용됩니다';
    normalized = parsed.hostname;
  } catch {
    return '호스트 이름만 적어야 합니다(예: app.example.com)';
  }
  if (wildcard && (host.startsWith('[') || /^\d+$/.test(host.split('.').at(-1)!))) return '숫자로 된 주소에는 *를 쓸 수 없습니다';
  if (normalized !== host) return '브라우저가 읽는 모양으로 적어야 합니다(예: 127.0.0.1, 소문자 이름)';
  if (!host.startsWith('[') && !/^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/.test(host)) return '호스트 이름만 적어야 합니다(예: app.example.com)';
  return undefined;
}
