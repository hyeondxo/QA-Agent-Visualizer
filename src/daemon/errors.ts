import type { BlockReason } from '../core/types.js';

export type AgentErrorCode = BlockReason | 'bad_request' | 'busy' | 'engine' | 'secret_unavailable' | 'no_run' | 'unfinished_run' | 'no_view' | 'run_full' | 'unattended';

/** 에이전트나 화면의 요청을 받아들일 수 없을 때의 오류 */
export class AgentError extends Error {
  constructor(
    public code: AgentErrorCode,
    message: string,
    /** 막힌 이동의 주소(다듬고 가린 것) */
    public blockedNavigations?: string[],
  ) {
    super(message);
    this.name = 'AgentError';
  }
}

/** 등록된 비밀값이 들어 있어 거절한 것. 맞혀 보는 횟수를 세는 데 쓴다 */
export class SecretGiven extends AgentError {}

export const bad = (message: string): AgentError => new AgentError('bad_request', message);
