import type { CaseView, ExpectationView, RunSummary, UiState } from '../core/state.js';
import type { SceneShot, Shot, Verdict } from '../core/types.js';
import { pastRun, post, runs } from './api.js';
import type { State } from './api.js';
import { button, draft, el, focusOn, fold, lines, long, memo } from './dom.js';
import type { Child, Section } from './dom.js';
import { caseTags, clock, cutShort, engineText, FLAGS, FLAGS_HINT, JUDGE, NOT_JUDGED, noShotText, OMITTED, PARTLY, passNotes, PHASE, PRIOR_UNVERIFIED, readNote, retriedTag, sceneText, sinceScene, STEPS_BY, stepsBy, STOPPED, tally, undecided, UNDONE, undoneSteps, verdictTag, verifyText, when } from './labels.js';
import { app, follow, goRecord as go, message, pages, showProblems, top } from './page.js';
import { dot, flagRow, legend, line, priorFailure, priorUnverified, row, said, summaryTable, tag, tags, unattendedNote } from './rows.js';
import { flat } from './text.js';
import { splitActions, timeline, turnCase } from './timeline.js';

const query = new URLSearchParams(location.search);
const past = query.get('run');
/** 모아 보기에서 고르고 온 케이스 */
const asked = query.get('case') ?? undefined;
const sections = app();
const bar = top();
let view: State = null;
let known: RunSummary[] = [];
let chosen: string | undefined;
/** 고르고 온 케이스를 아직 열지 않았음 */
let arriving = asked !== undefined;
/** 찾지 못했을 때 다른 케이스를 대신 열면 그 케이스의 결과로 읽힌다 */
const LOST = 'lost';
/** 사람이 크게 본 장면과, 읽지 못한 그림 */
const seen = new Set<string>();
const broken = new Set<string>();

const shotUrl = (name: string): string => `/ui/shot/${name}${past === null ? '' : `?run=${past}`}`;

/** 그림을 크게 연다. 그림이 실제로 보인 뒤에만 본 것으로 친다 */
function enlarge(name: string, what: string): void {
  const viewer = document.getElementById('viewer') as HTMLDialogElement;
  const img = el('img', { src: shotUrl(name), alt: what });
  img.addEventListener('load', () => {
    if (!viewer.open) return;
    seen.add(name);
    render();
  });
  viewer.replaceChildren(button('닫기', () => viewer.close(), { key: 'close-viewer' }), img);
  viewer.addEventListener('close', () => focusOn(`shot-${name}`), { once: true });
  viewer.showModal();
}

function picture(s: Shot, what: string): HTMLElement {
  const name = s.screenshot;
  if (name === undefined) return el('p', { class: 'no-shot' }, noShotText(s));
  if (broken.has(name)) {
    const again = (): void => {
      broken.delete(name);
      render();
    };
    return el('p', { class: 'no-shot' }, '스크린샷 파일을 읽지 못했습니다 ', button('그림 다시 읽기', again, { key: `shot-${name}`, class: 'small' }));
  }
  const img = el('img', { src: shotUrl(name), alt: '' });
  img.addEventListener('error', () => {
    broken.add(name);
    render();
  });
  return button([img, el('span', {}, '크게 보기')], () => enlarge(name, what), { key: `shot-${name}`, class: 'shot' });
}

/** 확인하지 않은 채 남은 기대 결과. 미확인으로 남긴 것은 까닭과 함께 시간 순서에 보이므로 되풀이하지 않는다 */
const unverified = (x: ExpectationView, i: number, errors: string[]): HTMLElement => el('li', { class: 'row' }, tags([{ text: '확인하지 않음', tone: 'unchecked' }]),
  el('span', { class: 'what' }, `기대 결과 ${i + 1}. `, long(`left-${i}`, x.text)), line('확인 방법', long(`left-how-${i}`, verifyText(x))), ...errors.map((e) => line('도구 오류', e)));

/** 장면에 얼마나 담겼는지. 크게 빠진 것이 있으면 눈에 띄게 한다 */
const sceneNote = (s: SceneShot): HTMLElement | undefined => {
  const text = sceneText(s);
  return text === undefined ? undefined : el('p', { class: cutShort(s) ? 'warn' : 'hint' }, text);
};

function judging(c: CaseView, x: ExpectationView, index: number, v: UiState): Section {
  const key = `judge-${c.id}-${index}`;
  const note = `memo-${key}-${c.sinceRevision}`; // 계획이 바뀐 케이스에는 쓰던 메모를 이어 쓰지 않는다
  const name = x.screenshot;
  const missing = name === undefined || broken.has(name);
  const looked = missing || seen.has(name);
  const editable = past === null && v.phase !== 'finalized';
  const judge = (verdict: Verdict) => () => post('judge', { caseId: c.id, index, verdict, memo: draft(note), ...(x.scene === undefined ? {} : { scene: x.scene }) });
  const history = (x.attempts ?? []).slice(0, -1);
  const earlier = x.earlierScenes ?? [];
  const since = sinceScene(x);
  return {
    key, data: [x, v.config.unattended, looked, missing, editable, note, earlier.map((s) => broken.has(s.screenshot ?? ''))],
    build: () => el('section', { class: 'row judge', 'aria-label': `사람이 판단할 항목 ${index + 1}` },
      tags([x.verdict ? verdictTag(x.verdict) : { text: '판단 대기', tone: 'human' }, { text: `판정: ${JUDGE.human}`, tone: 'wait' }, retriedTag(x)]),
      el('p', { class: 'what' }, `기대 결과 ${index + 1}. `, long(`${key}-text`, x.text)),
      picture(x, x.text),
      sceneNote(x),
      x.sceneAt !== undefined && line('찍은 시각', clock(x.sceneAt)),
      since !== undefined && el('p', { class: 'warn' }, `${since}. 지금의 화면은 이 장면과 다를 수 있습니다.`),
      earlier.length > 0 && fold(`${key}-earlier`, `앞서 찍은 장면 ${earlier.length}개`, () => earlier.map((s) => el('div', {}, line('찍은 시각', clock(s.at)), picture(s, x.text), sceneNote(s)))),
      v.config.unattended && !x.verdict && el('p', { class: 'warn' }, NOT_JUDGED),
      x.reason !== undefined && line('메모', lines(`${key}-reason`, x.reason)),
      history.length > 0 && line('앞의 판단', history.map((a) => `${clock(a.at)} ${verdictTag(a.verdict).text}`).join(', ')),
      editable && missing && el('p', { class: 'warn' }, '이 항목에는 판단할 장면이 없습니다. 전용 브라우저에서 직접 본 것이 아니면 통과로 하지 말아 주세요.'),
      editable && !looked && el('p', { class: 'hint' }, '장면을 크게 본 뒤에 판단할 수 있습니다.'),
      editable && memo(note, '메모'),
      editable && el('p', { class: 'buttons' },
        button(missing ? '장면 없이 통과' : '통과', judge('pass'), { key: `${key}-pass`, class: 'approve', settle: true, disabled: !looked, pressed: x.verdict === 'pass' }),
        button('실패', judge('fail'), { key: `${key}-fail`, class: 'stop', settle: true, disabled: !looked, pressed: x.verdict === 'fail' }))),
  };
}

function caseSections(c: CaseView, v: UiState): Section[] {
  const { current, earlier } = splitActions(c);
  const items = timeline(v, current, c.expectations, c.id);
  const undone = undoneSteps(c);
  const by = (['read', 'human'] as const).map((how) => ({ how, steps: stepsBy(c, how) })).filter(({ steps }) => steps.length > 0);
  const listed = (name: string, key: string, steps: { step: number; partly?: boolean }[]): HTMLElement =>
    line(name, ...steps.flatMap(({ step, partly }) => [`${step + 1}. `, long(`${key}-${c.id}-${step}`, c.steps[step]!), partly ? ` (${PARTLY}) ` : ' ']));
  const errorsOf = (i: number): string[] => v.engineFailures.filter((f) => f.caseId === c.id && f.index === i).map(engineText);
  const left = c.expectations.flatMap((x, i) => (x.verify !== 'human' && !x.verdict && !x.unverified ? [{ x, i, errors: errorsOf(i) }] : []));
  const options = { view: v, steps: c.steps, prefix: `case-${c.id}`, shot: picture };
  return [
    {
      key: `case-${c.id}`, data: [c.title, c.source, c.steps, caseTags(c), undone, by],
      build: () => el('section', {}, el('h2', {}, `[${c.id}] `, long(`title-${c.id}`, c.title)), tags(caseTags(c)),
        c.source !== undefined && line('출처', long(`source-${c.id}`, c.source)),
        fold(`steps-${c.id}`, `계획 ${c.steps.length}줄`, () => [el('ol', {}, ...c.steps.map((s, i) => el('li', {}, long(`steps-${c.id}-${i}`, s))))]),
        ...by.map(({ how, steps }) => listed(STEPS_BY[how], how, steps)),
        undone.length > 0 && listed(UNDONE, 'undone', undone.map((step) => ({ step })))),
    },
    ...(items.length === 0 ? [{ key: `empty-${c.id}`, data: 0, build: () => message('아직 한 일이 없습니다') }] : []),
    ...items.map((item): Section => ({
      key: `${c.id}-${item.key}`,
      data: [item, [v.dialogs, v.blockedNavigations].map((l) => l.filter((d) => (item.kind === 'action' ? d.actionId === item.action.actionId : item.kind === 'human' && d.turn === item.index))), [...broken]],
      build: () => row(item, { ...options, as: 'article' }),
    })),
    ...(left.length === 0 ? [] : [{ key: `left-${c.id}`, data: left, build: () => el('ul', { class: 'rows' }, ...left.map(({ x, i, errors }) => unverified(x, i, errors))) }]),
    ...c.expectations.flatMap((x, i) => (x.verify === 'human' ? [judging(c, x, i, v)] : [])),
    ...(earlier.length === 0 ? [] : [{
      key: `earlier-${c.id}`, data: [earlier, [...broken]],
      build: () => el('section', { class: 'earlier' }, fold(`earlier-${c.id}`, `앞선 계획의 액션 ${earlier.length}개`, () => [
        el('ul', { class: 'rows' }, ...timeline(v, earlier).map((item) => row(item, { ...options, steps: undefined, prefix: `earlier-${c.id}` }))),
      ])),
    }]),
  ];
}

/** 케이스가 아닌 묶음 */
const GROUPS = { flags: FLAGS, prior: '앞선 계획에서의 실패', unverified: PRIOR_UNVERIFIED, removed: '빠진 케이스의 액션', other: '첫 액션 전의 일' } as const;

function groups(v: UiState): Partial<Record<keyof typeof GROUPS, () => Child[]>> {
  const early = [
    ...v.humanTurns.flatMap((t, index) => (t.actionId || turnCase(v, t) !== undefined ? [] : [row({ kind: 'human', at: t.startedAt, key: `early-${index}`, turn: t, index, planned: false }, { view: v, prefix: 'early' })])),
    ...v.dialogs.filter((d) => !d.actionId && d.turn === undefined).map((d, i) => el('li', { class: 'row' }, tags([{ text: '대화 상자', tone: 'human' }]), lines(`early-dialog-${i}`, d.message))),
    ...v.blockedNavigations.filter((b) => !b.actionId && b.turn === undefined).map((b, i) => el('li', { class: 'row' }, tags([{ text: '막힌 이동', tone: 'unchecked' }]), long(`early-blocked-${i}`, b.url))),
    ...v.engineFailures.filter((f) => !f.actionId && f.caseId === undefined).map((f, i) => row({ kind: 'engine', at: f.at, key: `early-engine-${i}`, failure: f }, { view: v, prefix: 'early' })),
  ];
  return {
    ...(v.flags.length ? { flags: () => [el('p', { class: 'hint' }, FLAGS_HINT), el('ul', { class: 'rows' }, ...v.flags.map((f, i) => flagRow(f, `flags-${i}`)))] } : {}),
    ...(v.priorFailures.length ? { prior: () => [el('ul', { class: 'rows' }, ...v.priorFailures.map((f, i) => priorFailure(f, `prior-${i}`)))] } : {}),
    ...(v.priorUnverified.length ? { unverified: () => [el('ul', { class: 'rows' }, ...v.priorUnverified.map((u, i) => priorUnverified(u, `prior-unverified-${i}`)))] } : {}),
    ...(v.removedCases.length ? {
      removed: () => v.removedCases.map((c) => fold(`removed-${c.id}`, `앞선 계획: [${c.id}] ${flat(c.title).slice(0, 200)} (액션 ${c.actions.length}개)`, () => [
        el('ul', { class: 'rows' }, ...timeline(v, c.actions, [], c.id).map((item) => row(item, { view: v, prefix: `removed-${c.id}`, shot: picture }))),
      ])),
    } : {}),
    ...(early.length ? { other: () => early } : {}),
  };
}

/** 고르고 온 케이스의 결과를 볼 수 있는 자리. 앞선 계획의 것이 결과면 그것을 연다 */
function landing(v: UiState, id: string): string {
  const own = (x: { caseId: string }): boolean => x.caseId === id;
  const c = v.cases.find((x) => x.id === id);
  if ((!c || c.result === 'waiting') && v.priorFailures.some(own)) return 'prior';
  if (c) return `case:${id}`;
  if (v.removedCases.some((x) => x.id === id)) return 'removed';
  return v.priorUnverified.some(own) ? 'unverified' : LOST;
}

/** 붙박이 자리에 둘 것. 도구가 센 수와 마무리 버튼이 있다 */
function pinned(v: UiState): Section {
  const left = undecided(v);
  const live = past === null;
  return {
    key: 'pinned', data: [v.runId, v.config.name, v.phase, left, tally(v), v.secretsRefused],
    build: () => el('header', {},
      unattendedNote(v),
      el('p', { class: 'head' }, el('span', { class: 'clip title' }, flat(v.config.name)), tag(PHASE[v.phase]), el('span', { class: 'time' }, when(v.startedAt))),
      !live && el('p', { class: 'warn' }, '지난 주행입니다. 읽기만 할 수 있습니다.'),
      summaryTable(v),
      live && v.phase === 'agent_done' && el('div', { class: 'finalize' },
        button('마무리', () => post('finalize'), { class: 'approve', settle: true }),
        left > 0 && el('p', { class: 'warn' }, `사람이 판단할 기대 결과 ${left}건이 판단하지 않은 채로 남습니다. 마무리한 뒤에는 판단을 바꿀 수 없습니다.`))),
  };
}

const header = (v: UiState): Section => ({
  key: 'header', data: [v.runId, v.config.name, v.phase, v.stopReason, v.agentNote, v.dialogsOmitted],
  build: () => el('header', {},
    el('h1', {}, long('name', v.config.name)),
    v.phase === 'stopped' && el('p', {}, `멈춘 주행입니다. ${STOPPED[v.stopReason ?? 'person']}`),
    v.dialogsOmitted && el('p', { class: 'warn' }, OMITTED),
    v.agentNote !== undefined && said(long('note', v.agentNote)),
    legend()),
});

function runList(): Section {
  const here = past ?? view?.runId;
  return {
    key: 'runs', data: [known, here],
    build: () => el('nav', { class: 'runs', 'aria-label': '지난 주행' }, fold('runs', `주행 목록 ${known.length}개`, () => [
      past !== null && button('지금 주행으로 돌아가기', () => go(), { key: 'runs-now' }),
      known.length === 0 ? message('남은 기록이 없습니다') : el('ul', { class: 'plain' }, ...known.map((r) => el('li', {},
        button(`${when(r.startedAt)} ${flat(r.name).slice(0, 100)} (${r.unattended ? '무인, ' : ''}${PHASE[r.phase].text})`, () => go(r.current ? undefined : r.runId), { key: `run-${r.runId}`, current: r.runId === here })))),
    ])),
  };
}

function render(): void {
  document.body.dataset.phase = view?.phase ?? 'none';
  bar.show([pages('record'), ...(view && !('broken' in view) ? [pinned(view)] : [])]);
  if (view && 'broken' in view) {
    const { broken } = view;
    return sections.show([runList(), { key: 'broken', data: broken, build: () => message(broken) }]);
  }
  if (!view) return sections.show([runList(), { key: 'none', data: 0, build: () => message('열린 주행이 없습니다. 위의 목록에서 지난 주행을 고를 수 있습니다.') }]);
  const v = view;
  const extra = groups(v);
  const names = Object.keys(extra) as (keyof typeof GROUPS)[];
  const keys = [...v.cases.map((c) => `case:${c.id}`), ...names];
  if (arriving) chosen = landing(v, asked!);
  arriving = false;
  if (chosen !== LOST && (chosen === undefined || !keys.includes(chosen))) chosen = keys[0];
  const choose = (key: string) => () => {
    chosen = key;
    render();
  };
  const c = v.cases.find((x) => `case:${x.id}` === chosen);
  const group = names.find((n) => n === chosen);
  sections.show([
    runList(),
    header(v),
    {
      key: 'cases', data: [v.cases.map((x) => [x.id, x.title, x.result, passNotes(x), readNote(x)]), names, chosen],
      build: () => el('nav', { class: 'cases', 'aria-label': '케이스' }, el('ul', { class: 'plain' },
        ...v.cases.map((x) => el('li', {}, button([dot(x), el('span', {}, el('span', { class: 'case-title' }, `[${x.id}] ${flat(x.title)}`), readNote(x) && el('span', { class: 'case-note' }, readNote(x)!))], choose(`case:${x.id}`), { key: `case:${x.id}`, current: x === c }))),
        ...names.map((n) => el('li', {}, button(GROUPS[n], choose(n), { key: n, current: n === group }))))),
    },
    ...(c ? caseSections(c, v) : []),
    ...(group ? [{ key: `group-${group}`, data: v, build: () => el('section', {}, el('h2', {}, GROUPS[group]), ...extra[group]!()) }] : []),
    ...(chosen === LOST ? [{ key: LOST, data: 0, build: () => el('section', { role: 'alert' }, el('p', { class: 'warn' }, '그 케이스를 찾지 못했습니다. 목록에서 골라 주세요.')) }] : []),
    ...(!c && !group && chosen !== LOST ? [{ key: 'no-cases', data: 0, build: () => message('승인된 계획서가 아직 없습니다') }] : []),
  ]);
}

/** 읽지 못하면 까닭만 보인다. 받은 번호는 화면에 넣지 않는다 */
function failed(e: unknown): void {
  sections.show([runList(), { key: 'failed', data: 0, build: () => el('section', { class: 'failed', role: 'alert' }, el('h1', {}, '주행을 열 수 없습니다'), el('p', {}, e instanceof Error ? e.message : '')) }]);
}

async function list(): Promise<void> {
  known = await runs().catch(() => known);
  // 지금 주행은 언제나 살아 있는 화면으로 본다
  if (past !== null && known.some((r) => r.current && r.runId === past)) go(undefined, asked);
}

showProblems();
if (past !== null) document.body.dataset.past = 'yes';
if (past === null) {
  let listed: string | undefined;
  follow(sections, (now) => {
    if (view?.runId !== now?.runId) {
      // 그림의 이름은 주행마다 처음부터 다시 매겨진다
      seen.clear();
      broken.clear();
      if (view) chosen = undefined;
    }
    view = now;
    render();
    // 주행이 바뀌거나 끝났을 때만 목록을 다시 읽는다
    const state = `${now?.runId} ${now?.phase}`;
    if (listed === state) return;
    listed = state;
    void list().then(render);
  });
} else {
  void list().then(() => pastRun(past)).then((v) => {
    view = v;
    render();
  }).catch(failed);
}
