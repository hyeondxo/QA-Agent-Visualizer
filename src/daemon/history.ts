import type { RunEvent } from '../core/types.js';
import { bad } from './errors.js';

export function assertRevisions(events: readonly RunEvent[]): void {
  let last = 0;
  for (const e of events) {
    if (e.type !== 'plan_submitted') continue;
    if (!Number.isInteger(e.revision) || e.revision <= last) throw bad('기록에 있는 계획서의 번호가 없거나, 겹치거나, 순서가 틀렸습니다. 어느 계획이 승인됐는지 알 수 없어 열지 않습니다');
    last = e.revision;
  }
}
