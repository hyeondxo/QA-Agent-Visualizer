// 모아 보기. 도구가 기록에서 계산한 결과를 케이스별로 보인다. 읽기만 하고, 까닭과 그림은 전체 기록에서 본다.
import type { BoardResult, BoardRow, CoverageBoard, RunRef, Scope } from '../daemon/coverage.js';
import { coverage } from './api.js';
import { button, el, fold, long } from './dom.js';
import type { Child, Section } from './dom.js';
import { BOARD, UNCONFIRMED_LIST, when } from './labels.js';
import { app, follow, goRecord, message, pages, showProblems, top } from './page.js';
import { flat } from './text.js';

const DAY_MS = 86_400_000;
const PERIODS = [7, 14, 30] as const;
const RESULTS = Object.keys(BOARD) as BoardResult[];

const sections = app();
const bar = top();
let board: CoverageBoard | undefined;
let readAt = '';
let problem: string | undefined;
let chosen: string | undefined;
let days: (typeof PERIODS)[number] | undefined;
let onlyIdle = false;
let only: BoardResult | undefined;

/** 새로 읽어도 고른 범위가 그대로 남게 하는 표 */
const keyOf = (s: Scope): string => JSON.stringify(s.name ?? s.hosts);
const nameOf = (s: Scope): string => s.name ?? `범위 이름 없이 돌린 주행: ${(s.hosts ?? []).join(', ')}`;

const spot = (r: BoardResult, flagged = false): HTMLElement =>
  el('span', { class: `dot ${BOARD[r].tone}${flagged ? ' flag' : ''}`, 'aria-hidden': 'true' }, BOARD[r].mark);

/** 고른 기간보다 오래된 결과인지. 돌린 적이 없으면 아니다 */
const aged = (r: BoardRow): boolean => r.last !== undefined && days !== undefined && Date.parse(r.last.startedAt) < Date.now() - days * DAY_MS;
const idle = (r: BoardRow): boolean => !r.last || aged(r);
/** 사람 주행의 실패는 무인 주행이 통과시켜도 실패로 센다 */
const failures = (s: Scope): number => [...s.areas.flatMap((a) => a.rows), ...s.extra].filter((r) => r.result === 'fail' || r.failedByPerson).length;
const passes = (r: BoardRow): boolean => (!onlyIdle || idle(r)) && (only === undefined || r.result === only);

function rowOf(r: BoardRow, key: string): HTMLElement {
  const openRun = (to: RunRef) => () => goRecord(to.current ? undefined : to.runId, r.id);
  const { last } = r;
  return el('tr', aged(r) ? { class: 'aged' } : {},
    el('td', {}, el('span', { class: 'verdict' }, spot(r.result, r.flagged), BOARD[r.result].text), ...r.notes.map((n) => el('p', { class: 'hint' }, n))),
    el('td', {}, `[${r.id}] `, long(`${key}-title`, r.title),
      r.dropped && el('p', { class: 'hint' }, '목록에서 빠짐'),
      r.runTitle !== undefined && fold(`${key}-run-title`, '주행에서의 제목이 다름', () => [long(`${key}-run-title-text`, r.runTitle!)])),
    el('td', {}, last ? el('span', { class: 'time' }, when(last.startedAt)) : '없음', aged(r) && el('p', {}, `${days}일보다 오래됨`), last?.unattended && el('p', { class: 'alone' }, '무인 주행'), last && el('p', {}, long(`${key}-run`, last.name))),
    el('td', {}, el('span', { class: 'history' }, ...r.history.flatMap((h, i): Child[] => {
      const name = `${when(h.startedAt)} ${BOARD[h.result].text}${h.unattended ? ', 무인 주행' : ''}${h.failedWithin ? ', 그 주행의 앞선 계획에서 실패함' : ''}${h.changed ? ', 계획이 바뀜' : ''}`;
      const go = button([h.failedWithin && spot('fail'), spot(h.result)], openRun(h), { key: `${key}-history-${i}`, name });
      return [h.changed && el('span', { class: 'changed', role: 'img', 'aria-label': '계획이 바뀜' }), go];
    }))),
    el('td', {}, last && button('기록 열기', openRun(last), { key: `${key}-open`, class: 'small' })));
}

function area(title: string, rows: BoardRow[], key: string): Section[] {
  const left = rows.filter(passes);
  if (left.length === 0) return [];
  return [{
    key, data: [left, left.map(aged), days],
    build: () => el('section', { class: 'board' }, fold(key, `${flat(title)} (${left.length === rows.length ? rows.length : `${rows.length}개 가운데 ${left.length}`})`, () => [
      el('table', {}, el('thead', {}, el('tr', {}, ...['결과', '케이스', '마지막으로 돌린 때', '지난 결과', ''].map((t) => el('th', {}, t)))),
        el('tbody', {}, ...left.map((r) => rowOf(r, `${key}-${r.id}`))))], true)),
  }];
}

function summary(s: Scope, b: CoverageBoard): Section {
  const failed = s.extra.filter((r) => r.result === 'fail').length;
  const rows = s.areas.flatMap((a) => a.rows);
  const doubtful = rows.filter((r) => r.result === 'pass' && r.flagged).length;
  const old = rows.filter(aged).length;
  const byPerson = [...rows, ...s.extra].filter((r) => r.failedByPerson).length;
  return {
    key: 'summary', data: [keyOf(s), s.title, s.source, s.approved, s.runs, s.total, s.counts, s.unattended, s.unconfirmed, s.ignoredList, b.older, failed, doubtful, byPerson, days, old, readAt],
    build: () => el('section', { 'aria-label': '요약' },
      s.unattended > 0 && el('p', { class: 'warn' }, `무인 주행의 결과 ${s.unattended}개. 사람이 계획서를 승인하지 않은 주행에서 나왔습니다`),
      s.unconfirmed && el('p', { class: 'warn' }, `${UNCONFIRMED_LIST}입니다. 무인 주행에서만 썼습니다`),
      s.ignoredList && el('p', { class: 'warn' }, '사람이 승인한 목록 뒤에 무인 주행이 다른 목록을 냈습니다. 여기서는 사람이 승인한 목록으로 셉니다'),
      el('h1', {}, s.name === undefined ? '범위 이름 없이 돌린 주행' : long('scope-title', s.title!)),
      s.name === undefined && el('p', {}, '대상 주소: ', long('scope-hosts', (s.hosts ?? []).join(', '))),
      s.source !== undefined && el('p', { class: 'hint' }, '목록이 온 곳: ', long('scope-source', s.source)),
      s.approved ? el('p', {}, `범위 목록의 케이스 ${s.total}개 (${when(s.approved.startedAt)}에 연 ${s.unconfirmed ? '무인 주행의' : '주행에서 승인한'} 목록)`) : el('p', {}, `돌린 케이스 ${s.total}개`),
      s.name === undefined && el('p', { class: 'warn' }, '대상 주소가 같은 주행을 묶었습니다. 다른 프로젝트가 섞였을 수 있습니다'),
      s.name === undefined && el('p', { class: 'warn' }, '범위 목록이 없어, 한 번도 돌리지 않은 케이스는 보이지 않습니다'),
      el('p', { class: 'hint' }, `본 주행 ${s.runs}개 · 더 오래되어 보지 않은 주행 ${b.older}개 · ${readAt}에 읽음`),
      el('dl', { class: 'counts' }, ...[...RESULTS.filter((r) => r !== 'none' || s.name !== undefined).map((r) => [BOARD[r].text, s.counts[r]] as const), ['합', s.total] as const]
        .map(([name, n]) => el('div', {}, el('dt', {}, name), el('dd', {}, String(n))))),
      doubtful > 0 && el('p', { class: 'warn' }, `통과 가운데 살펴볼 것 ${doubtful}개. 점에 테두리가 있고 까닭이 적혀 있습니다`),
      byPerson > 0 && el('p', { class: 'warn' }, `사람 주행에서는 실패했고 그 뒤 무인 주행만 돈 케이스 ${byPerson}개. 위의 결과는 무인 주행의 것이고, 범위 버튼의 실패 수에는 실패로 셉니다`),
      days !== undefined && el('p', old > 0 ? { class: 'warn' } : {}, `${days}일보다 오래된 결과 ${old}개${old > 0 ? '. 위의 수에 들어 있습니다' : ''}`),
      failed > 0 && el('p', { class: 'warn' }, `범위 목록에 없는 케이스 ${failed}개가 실패했습니다. 위의 수에는 들지 않습니다`)),
  };
}

function filters(s: Scope): Section {
  const set = (change: () => void) => (): void => {
    change();
    render();
  };
  return {
    key: 'filters', data: [days, onlyIdle, only, s.name === undefined],
    build: () => el('section', { class: 'filters', 'aria-label': '추리기' },
      el('p', {}, el('span', { class: 'name' }, '기간'),
        ...[...PERIODS, undefined].map((d) => button(d === undefined ? '전체' : `${d}일`, set(() => (days = d)), { key: `days-${d}`, class: 'small', pressed: days === d })),
        button('이 기간에 돌리지 않은 케이스만', set(() => (onlyIdle = !onlyIdle)), { key: 'idle', class: 'small', pressed: onlyIdle })),
      el('p', {}, el('span', { class: 'name' }, '결과'),
        ...RESULTS.filter((r) => r !== 'none' || s.name !== undefined).map((r) => button(BOARD[r].text, set(() => (only = only === r ? undefined : r)), { key: `only-${r}`, class: 'small', pressed: only === r }))),
      el('p', { class: 'hint' }, '돌린 때는 주행을 연 시각입니다.')),
  };
}

function render(): void {
  bar.show([pages('coverage')]);
  const again: Section = {
    key: 'again', data: problem,
    build: () => el('section', {}, button('새로 고침', load), problem !== undefined && el('p', { class: 'warn', role: 'alert' }, problem)),
  };
  if (!board) return sections.show([again, { key: 'reading', data: problem, build: () => message(problem === undefined ? '지난 주행의 기록을 읽는 중입니다' : '모아 보기를 읽지 못했습니다') }]);
  const b = board;
  const { scopes } = b;
  const s = scopes.find((x) => keyOf(x) === chosen) ?? scopes[0];
  const outside = scopes.filter((x) => x !== s).reduce((n, x) => n + failures(x), 0);
  const notes = [
    b.unread > 0 && `읽지 못한 주행 ${b.unread}개가 있습니다. 더 최근의 결과가 빠졌을 수 있습니다`,
    outside > 0 && `지금 보는 범위 밖에 실패한 케이스가 ${outside}개 있습니다. 아래의 범위 버튼에 수가 있습니다`,
    b.running && '지금 도는 주행이 있습니다. 끝나면 여기에 들어옵니다',
    b.unfinished > 0 && `끝나지 않은 채 남은 주행 ${b.unfinished}개는 세지 않았습니다`,
    !s && b.older > 0 && `더 오래되어 보지 않은 주행 ${b.older}개`,
  ].filter((t) => t !== false);
  sections.show([
    again,
    ...(notes.length ? [{ key: 'notes', data: notes, build: () => el('section', {}, ...notes.map((t) => el('p', { class: 'warn' }, t))) }] : []),
    ...(!s ? [{ key: 'none', data: 0, build: () => message('모아 볼 주행이 아직 없습니다. 끝난 주행이 생기면 여기에 보입니다.') }] : [
      {
        key: 'scopes', data: [scopes.map((x) => [keyOf(x), failures(x)]), keyOf(s)],
        build: () => el('nav', { class: 'scopes', 'aria-label': '범위' }, el('span', { class: 'name' }, '범위'), ...scopes.map((x, i) => button(`${flat(nameOf(x)).slice(0, 120)} (실패 ${failures(x)})`, () => {
          chosen = keyOf(x);
          only = undefined;
          render();
        }, { key: `scope-${i}`, class: 'small', current: x === s }))),
      },
      summary(s, b),
      filters(s),
      ...s.areas.flatMap((a, i) => area(a.title, a.rows, `area-${i}`)),
      ...area('범위 목록에 없는 케이스', s.extra, 'extra'),
      ...([...s.areas.flatMap((a) => a.rows), ...s.extra].some(passes) ? [] : [{ key: 'empty', data: 0, build: () => message('추린 조건에 맞는 케이스가 없습니다') }]),
    ]),
  ]);
}

let asked = 0;
/** 늦게 온 앞의 답이 새 답을 덮지 않게 한다. 읽지 못하면 앞의 화면을 남기고 알린다 */
async function load(): Promise<void> {
  const mine = ++asked;
  const got = await coverage().then((b) => ({ b }), (e: unknown) => ({ e }));
  if (mine !== asked) return;
  problem = 'e' in got ? `새로 읽지 못했습니다. ${got.e instanceof Error ? got.e.message : ''}` : undefined;
  if ('b' in got) {
    board = got.b;
    readAt = when(new Date().toISOString());
  }
  render();
}

showProblems();
let followed: string | undefined;
follow(sections, (now) => {
  const state = `${now?.runId} ${now?.phase}`;
  if (followed !== state) void load();
  followed = state;
  render();
});
