// 떨어진 프로세스로 도는 데몬의 시작점. qav 명령이 띄운다.
import './clean-env.js'; // 맨 먼저 있어야 한다
import { DaemonError, startDaemon } from './main.js';
import type { Daemon } from './main.js';

let daemon: Daemon | undefined;
let leaving = false;

/** 도구가 스스로 낸 오류는 문구째 남긴다. 그 밖의 글에는 주소나 화면의 글이 섞일 수 있어 종류와 자리만 남긴다 */
const place = (e: unknown): string =>
  e instanceof DaemonError ? e.message : e instanceof Error ? `${e.name} ${(e.stack ?? '').split('\n').filter((l) => l.startsWith('    at ')).slice(0, 5).join('')}` : typeof e;

async function leave(code: number): Promise<void> {
  if (leaving) return;
  leaving = true;
  setTimeout(() => process.exit(code), 5000).unref();
  await daemon?.close().catch(() => {});
  process.exit(code);
}

for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, () => void leave(0));
// 닫힌 탭에 남아 있던 일의 오류로 죽지 않는다
process.on('unhandledRejection', (e) => console.error(`처리하지 못한 오류: ${place(e)}`));
process.on('uncaughtException', (e) => {
  console.error(`죽음: ${place(e)}`);
  void leave(1);
});

startDaemon({ headless: process.env.QAV_HEADLESS === '1' }).then(
  (d) => void (daemon = d),
  (e: unknown) => {
    console.error(`띄우지 못함: ${place(e)}`);
    process.exit(1);
  },
);
