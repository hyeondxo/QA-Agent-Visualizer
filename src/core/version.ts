import { readFileSync } from 'node:fs';

/** 지금 도는 코드의 판 */
export function version(): string {
  return (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;
}
