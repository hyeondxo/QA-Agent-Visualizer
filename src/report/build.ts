import { join } from 'node:path';
import { breather } from '../core/breathe.js';
import type { Redactor } from '../core/redact.js';
import type { CaseView, EngineFailure, ExpectationView, RunView, Unverified } from '../core/state.js';
import type { Shot } from '../core/types.js';
import { cleanUrlsIn } from '../core/urls.js';
import { actionTags, ANSWERED, caseTags, clock, CUT_TEXT, duringTurn, engineText, failureText, FLAGS, FLAGS_HINT, JUDGE, leftUnverified, NOT_JUDGED, noShotText, OMITTED, PARTLY, passNotes, PRIOR_UNVERIFIED, readNote, RESULT, retriedTag, sceneText, sinceScene, STEPS_BY, stepsBy, STOPPED, tally, secretsRefused, UNATTENDED, UNCONFIRMED_RUN, UNDONE, undoneSteps, unverifiedText, verdictTag, verifyText, when, whyUnverified } from '../ui/labels.js';
import { flat } from '../ui/text.js';
import { plain, short } from './markdown.js';
import { withoutHome } from './paths.js';

export interface Report {
  markdown: string;
  /** 실패한 것과 사람이 판단하는 것의 그림. file은 전체 경로 */
  images: { file: string; caption: string }[];
}

const table = (cells: [string, string | number][]): string[] => {
  const row = (values: (string | number)[]): string => `| ${values.join(' | ')} |`;
  return [row(cells.map(([name]) => name)), row(cells.map(() => '---')), row(cells.map(([, value]) => value))];
};

/**
 * 사람이 읽고 다른 곳에 옮겨 적을 보고서. 받은 글은 글마다 먼저 가린 뒤에 꾸미고, 다 만든 줄을 한 번 더 가린다.
 * 꾸미며 넣은 역슬래시가 비밀값을 갈라 놓으면 뒤의 것만으로는 알아보지 못한다.
 * 큰 주행이면 오래 걸리므로 쉬어 간다. 그 사이에 비밀값이 늘었는지는 부른 쪽이 본다.
 */
export async function buildReport(view: RunView, redactor: Redactor, runDir: string): Promise<Report> {
  redactor.sync();
  const breathe = breather();
  // 계획서와 주행 이름은 승인한 그대로 기록하므로, 거기에 든 주소도 여기서 정리한다
  const safe = (s: string): string => withoutHome(redactor.again(cleanUrlsIn(redactor.again(s))));
  const text = (s: string): string => plain(short(safe(s)));
  const images: Report['images'] = [];
  const picture = (s: Shot, caption: string): string => {
    if (s.screenshot === undefined) return `  - 그림: ${noShotText(s)}`;
    images.push({ file: join(runDir, s.screenshot), caption: flat(safe(caption)) });
    return `  - 그림: ![${text(caption)}](${s.screenshot})`;
  };

  const trouble = (list: EngineFailure[]): string[] => list.map((f) => `도구 오류: ${text(engineText(f))}`);

  const why = (u: Unverified): string => `${whyUnverified(u).by}: ${text(whyUnverified(u).text)}`;

  const expectation = (c: CaseView, x: ExpectationView, index: number): string[] => {
    const tags = [x.verdict ? verdictTag(x.verdict).text : x.verify === 'human' ? RESULT.needs_human.text : RESULT.unchecked.text, retriedTag(x)?.text].filter((t) => t !== undefined);
    return [
      `- **${tags.join(', ')}** (${x.verdict || x.verify === 'human' ? `판정: ${JUDGE[x.judge ?? x.verify]}` : unverifiedText(x)}) ${text(x.text)}`,
      ...(x.verdict === 'fail' && x.verify !== 'human' ? [`  - 기대: ${text(verifyText(x))}`] : []),
      ...(x.verdict === 'fail' && x.actual !== undefined ? [`  - 실제: ${text(x.actual)}`] : []),
      ...(x.verdict ? [] : trouble(view.engineFailures.filter((f) => f.caseId === c.id && f.index === index)).map((t) => `  - ${t}`)),
      ...(view.config.unattended && x.verify === 'human' && !x.verdict ? [`  - ${NOT_JUDGED}`] : []),
      ...(x.textClipped ? [`  - ${CUT_TEXT}. 맞은 글: ${text(x.actual ?? '')}`] : []),
      ...(x.unverified ?? []).map((u, i, all) => `  - ${leftUnverified(x) && i === all.length - 1 ? '' : u.cause ? '도구가 확인하지 못한 적이 있음. ' : '미확인으로 남긴 적이 있음. '}${why(u)}`),
      ...(x.reason !== undefined ? [`  - ${x.judge === 'human' ? '메모' : '이유'}: ${text(x.reason)}`] : []),
      ...(x.verify === 'human' ? [picture(x, `[${c.id}] ${c.title} - 사람 판단: ${x.text}`), ...(sceneText(x) ? [`  - ${text(sceneText(x)!)}`] : []), ...(sinceScene(x) ? [`  - ${sinceScene(x)}`] : [])]
        : x.verdict === 'fail' ? [picture(x, `[${c.id}] ${c.title} - 실패: ${x.text}`)] : []),
    ];
  };

  /** 하나씩 줄로 바꿔 이어 붙인다 */
  const gather = async <T>(items: T[], toLines: (item: T, i: number) => string[]): Promise<string[]> => {
    const out: string[] = [];
    for (const [i, item] of items.entries()) {
      out.push(...toLines(item, i));
      await breathe();
    }
    return out;
  };

  /** 그대로 끝난 액션은 빼고, 사람이 알아야 할 딱지가 붙은 것만 적는다 */
  const notable = (c: Pick<CaseView, 'id' | 'title' | 'actions'>, since: number) => gather(c.actions, (a) => {
    const tags = actionTags(a, view).map((t) => t.text);
    if (a.status === 'done' && tags.length === 1) return [];
    const { say, expect, unplannedReason } = a.request;
    return [
      `- ${clock(a.at)} **${tags.join(', ')}**${a.revision < since ? ` (앞선 계획 ${a.revision})` : ''} ${text(say)}`,
      ...(unplannedReason !== undefined ? [`  - 계획 밖의 이유: ${text(unplannedReason)}`] : []),
      ...(a.status === 'failed' && expect !== undefined ? [`  - 기대: ${text(expect)}`] : []),
      ...(a.error !== undefined ? [`  - 실제: ${text(a.error)}`] : []),
      ...(a.url !== undefined && a.status === 'failed' ? [`  - 주소: ${text(a.url)}`] : []),
      ...(a.request.kind === 'goto' && a.request.url !== undefined && a.blockedReason === 'host' && !a.inputSent ? [`  - 막힌 주소: ${text(a.request.url)}`] : []),
      ...view.blockedNavigations.filter((b) => b.actionId === a.actionId).map((b) => `  - 막힌 주소: ${text(b.url)}`),
      ...(a.status === 'failed' ? [picture(a, `[${c.id}] ${c.title} - 실패한 액션: ${say}`)] : []),
    ];
  });

  const n = tally(view);
  const stopped = view.phase === 'stopped';
  const lines = [
    `# ${text(view.config.name)} (${when(view.startedAt)})`,
    '',
    ...(view.config.unattended ? [`**${UNATTENDED}**`, '', ...(view.unconfirmedList ? [`${UNCONFIRMED_RUN}.`, ''] : []), ...(view.secretsRefused === undefined ? [] : [`${secretsRefused(view.secretsRefused)}.`, ''])] : []),
    ...(stopped ? [`**중단됨**: ${STOPPED[view.stopReason ?? 'person']}. 여기까지의 결과입니다.`, ''] : []),
    ...table([
      ...n.results,
      ...(stopped ? [['상태', '중단됨'] as [string, string]] : []),
    ]),
    '',
    '따로 센 것',
    '',
    ...table(n.apart),
    ...(view.dialogsOmitted ? ['', `${OMITTED}.`] : []),
    ...(view.agentNote !== undefined ? ['', `에이전트의 메모: ${text(view.agentNote)}`] : []),
  ];

  if (view.cases.length) {
    lines.push('', '| 번호 | 케이스 | 결과 |', '| --- | --- | --- |', ...await gather(view.cases, (c) => [`| ${text(c.id)} | ${text(c.title)} | ${[passNotes(c).join(', ') || RESULT[c.result].text, readNote(c)].filter(Boolean).join(', ')} |`]));
  }

  for (const c of view.cases) {
    const actions = await notable(c, c.sinceRevision);
    lines.push('', `## ${text(`[${c.id}] ${c.title}`)}`, '', `결과: ${caseTags(c).map((t) => t.text).join(', ')}`);
    if (c.source !== undefined) lines.push('', `출처: ${text(c.source)}`);
    lines.push('', ...await gather(c.expectations, (x, i) => expectation(c, x, i)));
    const undone = undoneSteps(c);
    for (const by of ['read', 'human'] as const) {
      const steps = stepsBy(c, by);
      if (steps.length) lines.push('', STEPS_BY[by], '', ...await gather(steps, ({ step, partly }) => [`- ${step + 1}번: ${text(c.steps[step]!)}${partly ? ` (${PARTLY})` : ''}`]));
    }
    if (undone.length) lines.push('', UNDONE, '', ...await gather(undone, (i) => [`- ${i + 1}번: ${text(c.steps[i]!)}`]));
    const mine = new Set(c.actions.map((a) => a.actionId));
    const unread = trouble(view.engineFailures.filter((f) => f.caseId === undefined && f.actionId !== undefined && mine.has(f.actionId)));
    if (unread.length) lines.push('', ...unread.map((t) => `- ${t}`));
    if (actions.length) lines.push('', '눈여겨볼 액션', '', ...actions);
  }

  if (view.flags.length) {
    lines.push('', `## ${FLAGS}`, '', FLAGS_HINT, '', ...await gather(view.flags, (f) => [
      `- ${clock(f.at)} ${text(`[${f.caseId}] ${f.caseTitle}`)}: ${text(f.text)}`,
      `  - ${f.typed ? '에이전트가 적은 글' : '도구가 화면에서 옮긴 글'}. 주소: ${text(f.url)}`,
      ...(f.frame === undefined ? [] : [`  - 끼워진 틀: ${text(f.frame)}`]),
    ]));
  }
  if (view.priorFailures.length) {
    lines.push('', '## 앞선 계획에서의 실패', '');
    lines.push(...await gather(view.priorFailures, (f) =>
      [`- ${f.passedLater ? '**뒤에 통과로 바뀜** ' : ''}${text(failureText(f))}`, ...(f.detail === undefined ? [] : [`  - 실제: ${text(f.detail)}`])]));
  }
  if (view.priorUnverified.length) {
    lines.push('', `## ${PRIOR_UNVERIFIED}`, '');
    lines.push(...await gather(view.priorUnverified, (u) => [`- ${text(failureText(u))}${u.judgedLater ? ' (그 계획에서 판정도 함)' : ''}`, `  - ${why(u)}`]));
  }
  const removed: string[] = [];
  for (const c of view.removedCases) removed.push(...await notable(c, Infinity));
  if (removed.length) lines.push('', '## 빠진 케이스의 액션', '', ...removed);
  if (view.humanTurns.length) {
    lines.push('', '## 사람 차례', '', ...await gather(view.humanTurns, (t, i) => [`- ${clock(t.startedAt)}~${t.endedAt ? clock(t.endedAt) : ''} ${text(t.ask)}`, ...(t.caseId === undefined ? [] : [`  - ${text(`[${t.caseId}]`)}의 계획 ${t.step! + 1}번: ${t.outcome === undefined ? '답하지 않음' : ANSWERED[t.outcome]}`]), ...(t.outcome === 'absent' && t.caseId === undefined ? [`  - ${ANSWERED.absent}`] : []), ...duringTurn(view, i).map((d) => `  - ${text(d)}`)]));
  }
  // 보고서는 다른 곳에 옮겨 적는 글이므로 이 컴퓨터의 경로를 적지 않는다
  lines.push('', '---', '', `주행 번호: ${view.runId}`, '');
  return { markdown: (await gather(lines, (l) => [redactor.again(l)])).join('\n'), images };
}
