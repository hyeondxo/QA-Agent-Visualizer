import type { CoverageBoard } from '../daemon/coverage.js';
import type { BrokenState, RunSummary, UiState } from '../core/state.js';

const RETRY_MS = 1_000;
/** 신호가 이만큼 빠지면 데몬이 답하지 않는 것으로 본다 */
const MISSED_BEATS = 3;
const MIN_SILENT_MS = 1_000;
const WATCH_MS = 500;
const STOP_MS = 3_000;

export type State = UiState | BrokenState | null;

/** 데몬이 띄운 창이 아니어서 열쇠값이 붙지 않음 */
export class ForeignWindowError extends Error {}

async function call(path: string, init?: RequestInit): Promise<unknown> {
  const reply = await fetch(`/ui/${path}`, init).catch(() => {
    throw new Error('도구에 닿지 못했습니다');
  });
  if (reply.status === 401) throw new ForeignWindowError('이 창은 qav가 엽니다');
  const body = (await reply.json().catch(() => undefined)) as { message?: string } | null | undefined;
  if (!reply.ok) throw new Error(body?.message ?? '도구가 답하지 못했습니다');
  return body;
}

export const post = (path: string, body: object = {}): Promise<unknown> =>
  call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** 답이 늦어도 보낸 요청은 거두지 않고, 멈추는 다른 길을 알린다 */
export function stop(): Promise<unknown> {
  const late = new Promise((_, reject) => setTimeout(reject, STOP_MS));
  return Promise.race([post('stop'), late]).catch(() => {
    throw new Error('멈춤에 답이 없습니다. 전용 브라우저의 창을 닫으면 더 누를 수 없습니다. 도구까지 끝내려면 터미널에서 qav stop-daemon을 실행해 주세요');
  });
}

export const runs = (): Promise<RunSummary[]> => call('runs') as Promise<RunSummary[]>;
export const coverage = (): Promise<CoverageBoard> => call('coverage') as Promise<CoverageBoard>;
export const pastRun = (runId: string): Promise<UiState> => call(`state?run=${encodeURIComponent(runId)}`) as Promise<UiState>;

/** 상태를 받기 시작한다. 끊기면 다시 붙을 때까지 되풀이한다. quiet는 이어져 있지만 신호가 없는 것이다 */
export function connect(o: { state(view: State): void; lost(why: 'cut' | 'quiet'): void; foreign(): void }): void {
  let events: EventSource | undefined;
  let silentMs = Infinity;
  let heardAt = 0;
  let quiet = false;
  const again = (): void => {
    o.lost('cut');
    setTimeout(start, RETRY_MS);
  };
  const leave = (): void => {
    events?.close();
    events = undefined;
  };
  const start = (): void => {
    // 사건 흐름은 거절된 까닭을 알려 주지 않으므로 먼저 한 번 읽어 본다
    call('state').then(
      (view) => {
        o.state(view as State);
        quiet = false;
        silentMs = Infinity;
        const source = new EventSource('/ui/events');
        events = source;
        const heard = (): boolean => {
          heardAt = Date.now();
          if (!quiet) return true;
          // 조용한 사이에 놓친 것이 있을 수 있으므로 처음부터 다시 잇는다
          leave();
          start();
          return false;
        };
        source.addEventListener('beat', (e) => {
          if (heard()) silentMs = Math.max(MIN_SILENT_MS, Number(e.data) * MISSED_BEATS);
        });
        source.addEventListener('state', (e) => {
          if (heard()) o.state(JSON.parse(e.data as string) as State);
        });
        source.addEventListener('error', () => {
          if (events !== source) return;
          leave();
          again();
        });
      },
      (e: unknown) => (e instanceof ForeignWindowError ? o.foreign() : again()),
    );
  };
  let watchedAt = Date.now();
  setInterval(() => {
    const now = Date.now();
    // 컴퓨터가 잠들었거나 창이 가려져 이 화면이 쉬었던 동안은 세지 않는다
    if (now - watchedAt > WATCH_MS * 4) heardAt = now;
    watchedAt = now;
    if (!events || quiet || now - heardAt <= silentMs) return;
    quiet = true;
    o.lost('quiet');
  }, WATCH_MS);
  start();
}
