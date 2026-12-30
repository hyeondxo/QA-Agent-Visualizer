import type { CaseView, Failure, PastUnverified, RunView, ScreenFlag, Unverified } from '../core/state.js';
import type { ActionRequest, Shot } from '../core/types.js';
import { button, el, lines, long } from './dom.js';
import type { Child } from './dom.js';
import { actionTags, ANSWERED, clock, CUT_TEXT, cutShort, dialogText, duringTurn, engineText, failureText, FLAGS, howText, JUDGE, noShotText, PARTLY, passNotes, RESULT, retriedTag, sceneText, STEPS_BY, tally, secretsRefused, UNATTENDED, UNCONFIRMED_RUN, unverifiedTags, verdictTag, verifyText, whyUnverified } from './labels.js';
import type { Tag } from './labels.js';
import type { Item } from './timeline.js';

export const tag = (t: Tag): HTMLElement => el('span', { class: `tag ${t.tone}` }, t.text);
/** 시각이 있으면 딱지 앞에 둔다 */
export const tags = (list: (Tag | undefined)[], time?: HTMLElement): HTMLElement => el('span', { class: 'tags' }, time, ...list.map((t) => t && tag(t)));

/** 이름과 글을 한 줄로 */
export const line = (name: string, ...content: Child[]): HTMLElement => el('p', { class: 'line' }, el('span', { class: 'name' }, name), ' ', ...content);

/** 에이전트가 쓴 글. 도구가 계산한 것과 섞이지 않게 테두리와 딱지 안에 넣는다. 넣을 것이 없으면 없다 */
export function said(...content: Child[]): HTMLElement | false {
  const given = content.filter((c) => c !== undefined && c !== false);
  return given.length > 0 && el('div', { class: 'said' }, el('span', { class: 'who' }, '에이전트의 말'), ...given);
}

/** 케이스의 번호와 결과. 색 말고도 기호와 읽어 주는 글이 있고, 깨끗하지 않은 통과에는 테두리가 있다 */
export function dot(c: CaseView): HTMLElement {
  const { tone, mark, text } = RESULT[c.result];
  const notes = passNotes(c);
  return el('span', { class: `dot ${tone}${notes.length ? ' flag' : ''}`, role: 'img', 'aria-label': [`${c.id}번 ${text}`, ...notes].join(', ') }, mark);
}

export function legend(): HTMLElement {
  return el('p', { class: 'legend' }, ...Object.values(RESULT).map((r) => el('span', {}, el('span', { class: `dot ${r.tone}`, 'aria-hidden': 'true' }, r.mark), r.text)),
    el('span', {}, el('span', { class: 'dot pass flag', 'aria-hidden': 'true' }, RESULT.pass.mark), '다시 확인했거나, 액션 없이, 또는 읽기나 사람 차례로만 통과'));
}

/** 비밀값은 이름으로만 보인다 */
export function inputText(r: ActionRequest): string | undefined {
  if (r.secretName !== undefined) return `‹${r.secretName}›`;
  return r.text ?? r.url ?? r.key ?? r.file ?? (r.tabIndex === undefined ? undefined : `탭 ${r.tabIndex}`);
}

export function summaryTable(view: RunView): HTMLElement {
  const { results, apart } = tally(view);
  return el('dl', { class: 'counts' }, ...[...results, ...apart].map(([name, value]) => el('div', {}, el('dt', {}, name), el('dd', {}, String(value)))));
}

export function priorFailure(f: Failure, key: string): HTMLElement {
  return el('li', { class: 'prior' },
    tags([{ text: '앞선 계획의 실패', tone: 'fail' }, f.passedLater ? { text: '뒤에 통과로 바뀜', tone: 'human' } : undefined]),
    long(`${key}-text`, failureText(f)),
    f.detail !== undefined && line('실제', lines(`${key}-detail`, f.detail)));
}

/** 까닭을 쓴 쪽이 드러나게 한다 */
function why(u: Unverified, key: string): HTMLElement | false {
  const { by, text } = whyUnverified(u);
  const content = line(by, long(`${key}-reason`, text));
  return u.cause ? content : said(content);
}

export function priorUnverified(u: PastUnverified, key: string): HTMLElement {
  return el('li', { class: 'row' }, tags([...unverifiedTags(u), u.judgedLater ? { text: '그 계획에서 판정도 함', tone: 'wait' } : undefined]), long(`${key}-text`, failureText(u)), why(u, key));
}

/** 에이전트가 지시처럼 보인다고 알린 글. 도구가 옮긴 것과 에이전트가 적은 것을 구분한다 */
export function flagRow(f: ScreenFlag, key: string, as: 'li' | 'article' = 'li'): HTMLElement {
  return el(as, { class: 'row human' },
    tags([{ text: FLAGS, tone: 'human' }], el('span', { class: 'time' }, clock(f.at))),
    line('케이스', long(`${key}-case`, `[${f.caseId}] ${f.caseTitle}`)),
    f.typed ? said(lines(`${key}-text`, f.text)) : line('도구가 화면에서 옮김', lines(`${key}-text`, f.text)),
    line('주소', long(`${key}-url`, f.url)),
    f.frame !== undefined && line('끼워진 틀', long(`${key}-frame`, f.frame)));
}

export interface RowOptions {
  view: RunView;
  /** 계획 줄을 찾을 케이스. 앞선 계획의 액션이면 줄이 달라졌을 수 있어 없다 */
  steps?: string[];
  /** 접은 글을 구분하는 앞머리 */
  prefix: string;
  /** 목록 안에 있지 않으면 article */
  as?: 'article';
  /** 그림을 보인다. 없으면 짧게 보인다 */
  shot?: (s: Shot, what: string) => HTMLElement;
}

export function row(item: Item, o: RowOptions): HTMLElement {
  const key = `${o.prefix}-${item.key}`;
  const time = el('span', { class: 'time' }, clock(item.at));
  const planLine = (step: number): HTMLElement | false => o.steps?.[step] !== undefined && line(`계획 ${step + 1}`, long(`${key}-step`, o.steps[step]));
  if (item.kind === 'flag') return flagRow(item.flag, key, o.as);
  if (item.kind === 'read') {
    return el(o.as ?? 'li', { class: 'row' }, tags([{ text: '화면을 읽음', tone: 'wait' }, item.mark.truncated ? { text: PARTLY, tone: 'human' } : undefined], time), said(planLine(item.mark.step)));
  }
  if (item.kind === 'unverified') {
    return el(o.as ?? 'li', { class: 'row' }, tags(unverifiedTags(item.left), time),
      el('span', { class: 'what' }, `기대 결과 ${item.index + 1}. `, long(`${key}-text`, item.expectation.text)),
      o.shot && line('확인 방법', long(`${key}-how`, verifyText(item.expectation))), why(item.left, key));
  }
  if (item.kind === 'scene') {
    return el(o.as ?? 'li', { class: 'row' }, tags([{ text: '판단할 장면을 찍음', tone: 'wait' }, cutShort(item.shot) ? { text: '잘림', tone: 'human' } : undefined], time),
      el('span', { class: 'what' }, `기대 결과 ${item.index + 1}. `, long(`${key}-text`, item.expectation.text)),
      el('span', {}, sceneText(item.shot) ?? noShotText(item.shot)));
  }
  if (item.kind === 'human') {
    const { turn, index } = item;
    const answer = turn.outcome === undefined ? '' : turn.outcome === 'done' ? ' 계속' : ` ${ANSWERED[turn.outcome]}`;
    return el(o.as ?? 'li', { class: 'row human' }, tags([{ text: '사람 차례', tone: 'human' }, item.planned && turn.outcome === 'done' ? { text: STEPS_BY.human, tone: 'wait' } : undefined]),
      el('span', {}, `사람 차례: ${clock(turn.startedAt)}~${turn.endedAt ? clock(turn.endedAt) : ''}${answer}`),
      ...duringTurn(o.view, index).map((t, i) => long(`${key}-during-${i}`, t)), said(lines(`${key}-ask`, turn.ask), item.planned && planLine(turn.step!)));
  }
  if (item.kind === 'engine') {
    const { failure } = item;
    return el(o.as ?? 'li', { class: 'row' }, tags([{ text: '도구 오류', tone: 'unchecked' }], time),
      el('span', {}, engineText(failure)));
  }
  if (item.kind === 'check') {
    const { attempt: a, expectation: x, index } = item;
    const failed = a.verdict === 'fail';
    return el(o.as ?? 'li', { class: `row check ${failed ? 'fail' : ''}` },
      tags([verdictTag(a.verdict), { text: `판정: ${JUDGE[a.judge]}`, tone: 'wait' }, item.latest ? retriedTag(x) : { text: '뒤에 다시 확인함', tone: 'wait' }, a.textClipped ? { text: CUT_TEXT, tone: 'human' } : undefined], time),
      el('span', { class: 'what' }, `기대 결과 ${index + 1}. `, long(`${key}-text`, x.text)),
      failed && x.how && line('기대', long(`${key}-how`, howText(x.how))),
      a.actual !== undefined && (failed || a.textClipped || o.shot) && line('실제', lines(`${key}-actual`, a.actual)),
      a.reason !== undefined && said(line('이유', long(`${key}-reason`, a.reason))),
      o.shot?.(a, x.text));
  }
  const { action: a } = item;
  const { request: r } = a;
  const step = r.step === null ? undefined : o.steps?.[r.step];
  const full = o.shot !== undefined;
  const input = inputText(r);
  const blocked = o.view.blockedNavigations.filter((b) => b.actionId === a.actionId).map((b) => b.url);
  if (r.kind === 'goto' && r.url !== undefined && a.blockedReason === 'host' && !a.inputSent) blocked.push(r.url); // 가기 전에 막은 것
  const dialogs = o.view.dialogs.filter((d) => d.actionId === a.actionId);
  return el(o.as ?? 'li', { class: `row action ${a.status === 'failed' ? 'fail' : ''}` }, tags(actionTags(a, o.view), time),
    said(long(`${key}-say`, r.say),
      r.unplannedReason !== undefined && line('계획 밖의 이유', long(`${key}-why`, r.unplannedReason)),
      (full || a.status === 'failed') && r.expect !== undefined && line('기대', long(`${key}-expect`, r.expect))),
    full && step !== undefined && line(`계획 ${r.step! + 1}`, long(`${key}-step`, step)),
    a.error !== undefined && line('실제', a.error),
    full && a.detail !== undefined && line('원문', lines(`${key}-detail`, a.detail)),
    full && input !== undefined && line('값', long(`${key}-input`, input)),
    full && a.url !== undefined && line('주소', long(`${key}-url`, a.url)),
    ...(full ? blocked.map((b, i) => line('막힌 주소', long(`${key}-blocked-${i}`, b))) : []),
    ...(full ? dialogs.map((d, i) => line(dialogText(d), lines(`${key}-dialog-${i}`, d.message))) : []),
    (a.status === 'done' || a.status === 'failed') && o.shot?.(a, r.say));
}

/** 누르면 글을 클립보드에 넣는다 */
export function copyButton(label: string, text: string, key: string): HTMLElement {
  const said = el('span', { class: 'copied', role: 'status' });
  return el('span', { class: 'copy' }, button(label, async () => {
    await navigator.clipboard.writeText(text).catch(() => {
      throw new Error('복사하지 못했습니다. 글을 직접 골라 복사해 주세요');
    });
    said.textContent = '복사됨';
  }, { key, class: 'small' }), said);
}

/** 무인 주행이면 화면의 맨 위에 두는 알림 */
export const unattendedNote = (view: RunView): HTMLElement | false => view.config.unattended === true && el('div', { class: 'unattended' },
  el('p', { class: 'warn' }, UNATTENDED), view.unconfirmedList && el('p', { class: 'warn' }, UNCONFIRMED_RUN),
  view.secretsRefused !== undefined && el('p', { class: 'warn' }, secretsRefused(view.secretsRefused)));
