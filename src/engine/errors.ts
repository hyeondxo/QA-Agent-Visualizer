import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/** 요소 번호가 낡아 가리키는 요소를 하나로 정할 수 없음 */
export class StaleRefError extends Error {}

/** 멈춤이나 취소 때문에 입력하지 않고 그만둠 */
export class StoppedError extends Error {}

/** 사람이 일시중지해 지금은 입력할 수 없음. 재개를 기다렸다가 준비됐는지부터 다시 본다 */
export class PausedError extends Error {}

/** 어느 폴더에서 쳐도 되는 설치 명령. npx는 부른 폴더에 따라 다른 버전의 것을 설치할 수 있다 */
function installCommand(): string {
  const cli = join(dirname(createRequire(import.meta.url).resolve('playwright/package.json')), 'cli.js');
  return `"${process.execPath}" "${cli}" install chromium`;
}

/** 에이전트에게 돌려주는 문구. 브라우저의 원문은 주소나 화면의 글이 섞일 수 있어 기록에만 남긴다 */
const MESSAGES = {
  not_ready: '요소가 정해진 시간 안에 누르거나 입력할 수 있는 상태가 되지 않았습니다',
  wrong_element: '이 요소에는 할 수 없는 액션입니다',
  bad_value: '이 칸에 넣을 수 없는 값입니다',
  focus_moved: '입력하는 도중에 초점이 다른 곳으로 옮겨 가 그만뒀습니다',
  no_tab: '그 번호의 탭이 없습니다',
  outside: '대상 주소 목록 밖의 화면이라 하지 않았습니다',
  navigation: '주소로 이동하지 못했습니다',
  timeout: '브라우저가 정해진 시간 안에 답하지 않았습니다',
  no_browser: 'Chromium이 설치되어 있지 않습니다. 터미널에서 다음을 그대로 실행해 주세요:',
  closed: '브라우저의 창이나 탭이 닫혔습니다',
  unknown: '브라우저에서 오류가 났습니다',
} as const;
export type EngineErrorKind = keyof typeof MESSAGES;

/** message는 정해진 문구이고, detail에 원문이 있다 */
export class EngineError extends Error {
  constructor(
    readonly kind: EngineErrorKind,
    readonly detail?: string,
  ) {
    super(kind === 'no_browser' ? `${MESSAGES[kind]} ${installCommand()}` : MESSAGES[kind]);
    this.name = 'EngineError';
  }
}

/** 브라우저가 던진 것을 종류가 있는 오류로 바꾼다 */
export function engineError(e: unknown, fallback: EngineErrorKind = 'unknown'): Error {
  if (e instanceof StaleRefError || e instanceof StoppedError || e instanceof PausedError || e instanceof EngineError) return e;
  const detail = e instanceof Error ? e.message : String(e);
  if (/Executable doesn't exist/i.test(detail)) return new EngineError('no_browser', detail);
  if (/has been closed|Target closed|crashed|Browser closed/i.test(detail)) return new EngineError('closed', detail);
  if (/not attached|was detached|Execution context was destroyed/i.test(detail)) return new StaleRefError(detail);
  if (fallback === 'unknown' && e instanceof Error && e.name === 'TimeoutError') return new EngineError('timeout', detail);
  return new EngineError(fallback, detail);
}

/**
 * 끝나지 않을 수 있는 일을 정한 시간까지만 기다린다. signal이 오면 graceMs만큼 스스로 그만두기를 기다린 뒤 StoppedError를 던진다.
 * 남겨진 일의 결과와 오류는 버린다. extend는 시간이 다 됐을 때 불러, 더 기다릴 시간(ms)이 있으면 그만큼 늘린다.
 */
export function bounded<T>(work: Promise<T>, o: { ms: number; signal?: AbortSignal; graceMs?: number; extend?: () => number }): Promise<T> {
  return new Promise((resolve, reject) => {
    let grace: NodeJS.Timeout | undefined;
    const finish = (settle: () => void): void => {
      clearTimeout(timer);
      clearTimeout(grace);
      o.signal?.removeEventListener('abort', abort);
      settle();
    };
    const stop = (): void => finish(() => reject(new StoppedError('취소됨')));
    const abort = (): void => {
      if (o.graceMs) grace = setTimeout(stop, o.graceMs);
      else stop();
    };
    const expire = (): void => {
      const more = o.extend?.() ?? 0;
      if (more > 0) timer = setTimeout(expire, more);
      else finish(() => reject(new EngineError('timeout')));
    };
    let timer = setTimeout(expire, o.ms);
    work.then((v) => finish(() => resolve(v)), (e) => finish(() => reject(e as Error)));
    if (o.signal?.aborted) abort();
    else o.signal?.addEventListener('abort', abort, { once: true });
  });
}
