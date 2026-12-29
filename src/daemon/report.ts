import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { RunView } from '../core/state.js';
import type { Phase, StopReason } from '../core/types.js';

export interface ReportInfo {
  runId: string;
  name: string;
  phase: Phase;
  stopReason?: StopReason;
  /** 마무리했거나 멈춰서 더 바뀌지 않음 */
  ended: boolean;
  /** 주행의 기록과 그림이 든 폴더 */
  runDir: string;
  /** 보고서 파일의 전체 경로. 아직 없으면 null */
  report: string | null;
  /** 실패한 것과 사람이 판단하는 것의 그림. file은 전체 경로 */
  images: { file: string; caption: string }[];
  notionUrl: string | null;
}

export const ended = (phase: Phase): boolean => phase === 'finalized' || phase === 'stopped';

/** view는 이미 가린 것이어야 한다 */
export function reportInfo(view: RunView, dir: string): ReportInfo {
  const images: ReportInfo['images'] = [];
  const add = (screenshot: string | undefined, caption: string): void => {
    if (screenshot) images.push({ file: join(dir, screenshot), caption });
  };
  for (const c of view.cases) {
    for (const a of c.actions) if (a.status === 'failed') add(a.screenshot, `[${c.id}] ${c.title} - 실패한 액션: ${a.request.say}`);
    for (const x of c.expectations) {
      if (x.verify === 'human') add(x.screenshot, `[${c.id}] ${c.title} - 사람 판단: ${x.text}`);
      else if (x.verdict === 'fail') add(x.screenshot, `[${c.id}] ${c.title} - 실패: ${x.text}`);
    }
  }
  const report = join(dir, 'report.md');
  return {
    runId: view.runId,
    name: view.config.name,
    phase: view.phase,
    ...(view.stopReason ? { stopReason: view.stopReason } : {}),
    ended: ended(view.phase),
    runDir: dir,
    report: existsSync(report) ? report : null,
    images,
    notionUrl: view.config.notionUrl ?? null,
  };
}
