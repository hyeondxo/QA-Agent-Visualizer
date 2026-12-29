import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

export const AGENT_HEADER = 'x-qav-agent';
/** 화면용 열쇠값은 데몬이 패널 창의 요청에 붙이는 머리말로만 받는다. 주소나 쿠키로는 받지 않는다 */
export const UI_HEADER = 'x-qav-ui';

export function newToken(): string {
  return randomBytes(32).toString('hex');
}

const digest = (s: string): Buffer => createHash('sha256').update(s).digest();
/** 길이가 달라도 같은 시간이 걸리게 견준다 */
const same = (a: string, b: string): boolean => timingSafeEqual(digest(a), digest(b));

/** 이 도구의 화면이나 명령이 보낸 요청인지. 다른 사이트가 이름이나 틀로 돌아 들어오는 길을 막는다 */
export function trustedOrigin(req: IncomingMessage, port: number): boolean {
  const { host, origin } = req.headers;
  const site = req.headers['sec-fetch-site'];
  if (host !== `127.0.0.1:${port}`) return false;
  if (origin !== undefined && origin !== `http://127.0.0.1:${port}`) return false;
  return site === undefined || site === 'same-origin' || site === 'none';
}

export function agentAllowed(req: IncomingMessage, token: string): boolean {
  const given = req.headers[AGENT_HEADER];
  return typeof given === 'string' && same(given, token);
}

export function uiAllowed(req: IncomingMessage, token: string): boolean {
  const given = req.headers[UI_HEADER];
  return typeof given === 'string' && same(given, token);
}
