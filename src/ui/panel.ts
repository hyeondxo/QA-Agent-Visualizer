import type { ActionView, CaseChange, CaseView, PendingPlan, UiState } from '../core/state.js';
import type { Phase, PlanCase } from '../core/types.js';
import { post, stop } from './api.js';
import type { State } from './api.js';
import { changed, compare, fewerPrograms, renumbered } from './diff.js';
import { button, draft, el, fold, lines, long, memo } from './dom.js';
import type { Section } from './dom.js';
import { counts, failureText, FLAGS, FLAGS_HINT, OMITTED, PHASE, PRIOR_UNVERIFIED, STOPPED, tally, undecided, verifyText } from './labels.js';
import { app, follow, message, showProblems, top } from './page.js';
import { copyButton, dot, flagRow, inputText, legend, line, priorFailure, priorUnverified, row, said, summaryTable, tag, tags } from './rows.js';
import { flat } from './text.js';
import { scenes, timeline } from './timeline.js';

const RECENT = 5;
const sections = app();
const bar = top();
let view: State = null;
/** 사람이 처음 봤거나 마지막으로 확인했다고 누른 계획서 */
let seen: PendingPlan | undefined;
/** 화면에 띄운 계획서의 번호 */
let shown = 0;

const openRecord = (): HTMLElement => button('전체 기록 열기', () => post('record'), { key: 'record' });

const heading = (name: string, phase: Phase): Section => ({
  key: 'heading', data: [name, phase],
  build: () => el('header', {}, el('h1', { class: 'clip' }, flat(name)), tag(PHASE[phase])),
});

// ── 승인 ──────────────────────────────────────

const LOST: Record<'removed' | 'recheck', string> = { removed: '케이스가 빠져 결과에서 사라짐', recheck: '처음부터 다시 확인함' };
const NOTE: Partial<Record<CaseChange['effect'], string>> = { recheck: '. 처음부터 다시 확인', renamed: '. 결과는 이어받음' };

function changesBox(plan: PendingPlan, cases: CaseView[]): HTMLElement {
  const { changes, affectedFailures, affectedInterrupted } = plan;
  return el('section', { class: 'changes', 'aria-label': '앞의 계획과 달라진 것' },
    el('h2', {}, '앞의 계획과 달라진 것'),
    ...fewerPrograms(cases, plan.cases),
    affectedFailures.length > 0 && el('div', { class: 'lost-failures' },
      el('h3', {}, `승인하면 케이스의 결과에서 빠지는 실패 ${affectedFailures.length}건`),
      el('ul', {}, ...affectedFailures.map((f, i) => el('li', {}, tags([{ text: LOST[f.effect], tone: 'fail' }]), long(`affected-${i}`, failureText(f))))),
      el('p', { class: 'hint' }, '빠진 실패는 "앞선 계획에서의 실패"로 계속 보입니다.')),
    affectedInterrupted.length > 0 && el('div', {},
      el('h3', {}, `승인하면 케이스의 결과에서 빠지는 끊긴 액션 ${affectedInterrupted.length}건`),
      el('ul', {}, ...affectedInterrupted.map((f, i) => el('li', {}, tags([{ text: LOST[f.effect], tone: 'human' }]), long(`cut-${i}`, `[${f.caseId}] ${f.caseTitle}: ${f.text}`))))),
    changes.length > 0 && el('div', {},
      el('h3', {}, `달라진 케이스 ${changes.length}개`),
      el('ul', {}, ...changes.map((c, i) => changed(`change-${i}`, c.effect,
        cases.find((x) => x.id === c.caseId), plan.cases.find((x) => x.id === c.caseId), NOTE[c.effect], renumbered(c.caseId, cases, plan.cases))))),
    changes.length === 0 && el('p', {}, '케이스는 앞의 계획과 같습니다.'));
}

/** 읽는 사이에 바뀐 것. 첫 승인 전에도, 화면에 있던 것과 견준다 */
function swappedBox(before: PendingPlan, plan: PendingPlan): HTMLElement {
  const changes = compare('swapped', before.cases, plan.cases);
  return el('section', { class: 'changes', 'aria-label': '방금 화면에 있던 계획서와 달라진 것' },
    el('h2', {}, '방금 화면에 있던 계획서와 달라진 것'),
    before.title !== plan.title && line('새 제목', long('swapped-title', plan.title)),
    before.title !== plan.title && line('앞의 제목', long('swapped-old-title', before.title)),
    ...fewerPrograms(before.cases, plan.cases),
    changes.length > 0 ? el('ul', {}, ...changes) : el('p', {}, '케이스는 방금 화면에 있던 것과 같습니다.'));
}

const planCase = (c: PlanCase, i: number): HTMLElement => el('li', { class: 'plan-case' },
  el('h3', {}, `[${c.id}] `, long(`title-${i}`, c.title)),
  c.source !== undefined && line('출처', long(`source-${i}`, c.source)),
  el('p', { class: 'name' }, '할 일'),
  el('ol', {}, ...c.steps.map((s, n) => el('li', {}, long(`step-${i}-${n}`, s)))),
  el('p', { class: 'name' }, '기대 결과'),
  el('ol', {}, ...c.expectations.map((x, n) => el('li', {}, long(`expect-${i}-${n}`, x.text), el('p', { class: 'how' }, long(`how-${i}-${n}`, verifyText(x)))))));

/** 목록이 막는 것이 창의 이동뿐임을 승인하는 사람에게 알린다 */
const FRAMES = '이 목록은 창이 갈 곳만 정합니다. 화면에 끼워진 틀은 목록 밖의 주소여도 읽고 누를 수 있으며, 글 확인이 틀 안의 글로 통과할 수 있습니다. 비밀값은 등록된 사이트의 틀에만 넣고, 목록 밖의 틀에는 파일을 올리지 않습니다. 어느 틀에서 눌렀는지는 기록에 남지 않습니다.';

function scope(view: UiState): HTMLElement {
  const { hosts, uploadDir, accounts, profile, notionUrl } = view.config;
  const list = (items: string[]): HTMLElement => el('ul', { class: 'plain' }, ...items.map((t, i) => el('li', {}, long(`${t.slice(0, 20)}-${i}`, t))));
  return el('section', { class: 'scope', 'aria-label': '승인하는 범위' },
    el('h2', {}, '승인하는 범위'),
    el('p', { class: 'name' }, '갈 수 있는 대상 주소'), list(hosts),
    el('p', { class: 'hint' }, FRAMES),
    line('올릴 파일의 폴더', uploadDir === undefined ? '없음. 파일을 올릴 수 없습니다' : long('upload', uploadDir)),
    line('보고서를 적을 노션 페이지', notionUrl === undefined ? '없음. 노션에 적지 않습니다' : long('notion', notionUrl)),
    line('브라우저 프로필', long('profile', profile)),
    el('p', { class: 'hint' }, '이 이름의 프로필로 전에 로그인한 적이 있으면 로그인된 채로 시작합니다.'),
    line('계정', accounts.length ? long('accounts', accounts.join(', ')) : '적지 않음'),
    el('p', { class: 'name' }, '쓸 수 있는 비밀값과 넣을 수 있는 사이트'),
    view.secrets === undefined ? el('p', {}, '등록된 비밀값의 목록을 읽지 못했습니다')
      : view.secrets.length === 0 ? el('p', {}, '등록된 비밀값이 없습니다')
        : list(view.secrets.map((s) => `‹${s.name}› → ${s.hosts.length ? s.hosts.join(', ') : '넣을 수 있는 사이트 없음'}`)));
}

function approval(view: UiState, plan: PendingPlan): Section[] {
  const { revision, affectedFailures: lost, affectedInterrupted: cut, changes } = plan;
  const again = view.approvedRevision > 0;
  const before = seen !== undefined && seen.revision !== revision ? seen : undefined;
  const confirm = (): void => {
    seen = plan;
    render();
  };
  return [
    ...(before ? [{ key: `swapped-${revision}`, data: before.revision, build: () => swappedBox(before, plan) }] : []),
    ...(again ? [{ key: `changes-${revision}`, data: plan, build: () => changesBox(plan, view.cases) }] : []),
    { key: `scope-${revision}`, data: [view.config, view.secrets], build: () => scope(view) },
    {
      key: `plan-${revision}`, data: plan,
      build: () => el('section', { 'aria-label': '계획서' }, el('h2', {}, long('plan-title', plan.title)), el('p', {}, `케이스 ${plan.cases.length}개`),
        el('ul', { class: 'plain' }, ...plan.cases.map(planCase))),
    },
    {
      key: `decide-${revision}`, data: before !== undefined,
      build: () => el('section', { class: 'decide', 'aria-label': '승인' },
        again && el('p', { class: 'warn' }, lost.length || changes.length
          ? `다시 낸 계획서입니다. 달라진 케이스 ${changes.length}개, 결과에서 빠지는 실패 ${lost.length}건과 끊긴 액션 ${cut.length}건을 위에서 확인해 주세요.`
          : '다시 낸 계획서입니다. 케이스는 앞의 계획과 같습니다.'),
        before && el('p', { class: 'warn swapped' }, '읽는 사이에 계획서가 바뀌었습니다. 맨 위에서 달라진 것을 확인해 주세요.'),
        before && button('바뀐 계획서를 확인했습니다', confirm, { key: `seen-${revision}`, settle: true }),
        button('승인', () => post('approve', { revision }), { key: `approve-${revision}`, class: 'approve', disabled: before !== undefined, settle: true }),
        memo(`return-${revision}`, '되돌려 보낼 때의 메모'),
        button('되돌려 보내기', () => post('return', { memo: draft(`return-${revision}`) }), { key: `return-button-${revision}` })),
    },
  ];
}

// ── 주행 ──────────────────────────────────────

/** 도구가 센 수와 점. 에이전트가 쓴 글이 밀어내지 못하게 붙박이 자리에 둔다 */
function overview(view: UiState): Section {
  const { casesDone, casesTotal, percent } = view.progress;
  const n = tally(view);
  const { needs_human: waiting, unchecked } = counts(view).results;
  return {
    key: 'overview', data: [view.progress, n, view.cases.map((c) => [c.id, c.result, c.noActions, c.onlyLooked, c.expectations.map((x) => x.retried)])],
    build: () => el('section', { class: 'overview', 'aria-label': '진행률과 결과 요약' },
      el('p', { class: 'percent' }, `${percent}%`, el('span', {}, ` 케이스 ${casesTotal}개 중 ${casesDone}개 끝남. 판단 대기 케이스 ${waiting}개, 미확인 케이스 ${unchecked}개`)),
      el('progress', { max: '100', value: String(percent), 'aria-label': '진행률' }),
      summaryTable(view), el('p', { class: 'dots' }, ...view.cases.map(dot))),
  };
}

const PAUSED = [
  '일시중지했습니다. 재개할 때까지 새 입력은 나가지 않습니다.',
  '누른 순간 이미 브라우저에 보낸 클릭 한 번이나 글자 한 조각은 되돌리지 못합니다. 글자를 넣던 중이었으면 그 자리에서 멈췄다가 재개하면 이어서 넣고, 그 사이에 초점이 옮겨 갔으면 실패로 끝냅니다.',
];
const pausedHint: Section = { key: 'paused', data: 0, build: () => el('section', { 'aria-label': '일시중지' }, ...PAUSED.map((t) => el('p', { class: 'hint' }, t))) };

/** 멈춤은 끝나지 않은 모든 단계에서 언제나 같은 자리에 있고, 연결이 끊겨도 꺼지지 않게 fieldset의 밖에 둔다 */
const controls = (phase: Phase): Section => ({
  key: 'controls', data: phase,
  build: () => el('section', { class: 'controls', 'aria-label': '조작' },
    el('fieldset', {},
      phase === 'running' && button('일시중지', () => post('pause'), { key: 'pause' }),
      phase === 'paused' && button('재개', () => post('resume'), { key: 'pause', class: 'approve', settle: true }),
      phase === 'human_turn' && button('계속', () => post('human', { outcome: 'done' }), { class: 'approve', settle: true }),
      phase === 'human_turn' && button('못 함', () => post('human', { outcome: 'cannot' }), { settle: true })),
    button('멈춤', stop, { class: 'stop' })),
});

const caseOf = (view: UiState, a: ActionView): CaseView | undefined => view.cases.find((c) => c.id === a.request.caseId);

function nextAction(view: UiState): Section {
  const next = view.cases.flatMap((c) => c.actions).find((a) => a.status === 'next');
  return {
    key: 'next', data: [next, view.phase],
    build: () => {
      if (!next) return el('section', { class: 'next', 'aria-label': '다음 액션' }, el('h2', {}, '다음 액션'), el('p', {}, '에이전트가 다음에 할 일을 고르는 중입니다'));
      const c = caseOf(view, next);
      const { step, say, expect, unplannedReason } = next.request;
      return el('section', { class: 'next', 'aria-label': '다음 액션' }, el('h2', {}, '다음 액션'),
        c && line('케이스', long('next-case', `[${c.id}] ${c.title}`)),
        step !== null && line(`계획 ${step + 1}`, long('next-step', c?.steps[step] ?? '')),
        said(el('p', { class: 'say' }, long('next-say', say)),
          step === null && line('계획 밖', long('next-why', unplannedReason ?? '')),
          expect !== undefined && line('기대', long('next-expect', expect))));
    },
  };
}

function recent(view: UiState): Section {
  const items = view.cases
    .flatMap((c) => [...timeline(view, c.actions, c.expectations, c.id), ...scenes(c)].map((item) => ({ item, c })))
    .filter(({ item }) => !(item.kind === 'action' && item.action.status === 'next'))
    .sort((a, b) => (a.item.at < b.item.at ? 1 : a.item.at > b.item.at ? -1 : 0))
    .slice(0, RECENT);
  return {
    key: 'recent', data: [items.map(({ item }) => item), view.dialogs.length, view.blockedNavigations.length],
    build: () => el('section', { 'aria-label': '방금 한 것' }, el('h2', {}, '방금 한 것'),
      items.length === 0 ? el('p', {}, '아직 없습니다')
        : el('ul', { class: 'rows' }, ...items.map(({ item, c }) => row(item, { view, steps: c.steps, prefix: `recent-${c.id}` })))),
  };
}

const INPUTS = ['fill', 'select', 'press', 'upload'];

/** 사람이 같은 화면을 직접 따라 해 볼 때 쓸 것 */
function byHand(view: UiState): Section {
  const actions = [...view.cases, ...view.removedCases].flatMap((c) => c.actions).sort((a, b) => (a.at < b.at ? -1 : 1));
  // 사람 차례에 옮겨 갔을 수 있으므로, 액션과 사람 차례 가운데 늦은 쪽의 주소다
  const last = actions.findLast((a) => a.url !== undefined);
  const turn = view.humanTurns.findLast((t) => t.url !== undefined);
  const url = turn && (!last || turn.endedAt! > last.at) ? turn.url : last?.url;
  const input = actions.findLast((a) => INPUTS.includes(a.request.kind) && a.status !== 'next' && (a.status !== 'blocked' || a.inputSent));
  const value = input && inputText(input.request);
  const { accounts } = view.config;
  return {
    key: 'by-hand', data: [url, input?.actionId, value, accounts],
    build: () => el('section', { 'aria-label': '직접 해 보려면' }, fold('by-hand', '직접 해 보려면', () => [
      line('지금 주소', url === undefined ? '아직 없음' : long('hand-url', url)),
      url !== undefined && copyButton('주소 복사', url, 'copy-url'),
      line('계정', accounts.length ? long('hand-accounts', accounts.join(', ')) : '적지 않음'),
      input && value !== undefined && line('마지막 입력', long('hand-say', input.request.say), ': ', long('hand-value', value)),
      input && value !== undefined && (input.request.secretName === undefined
        ? copyButton('입력값 복사', value, 'copy-input')
        : el('p', { class: 'hint' }, '비밀값은 이름만 보입니다')),
    ])),
  };
}

const leftBefore = (view: UiState): Section[] => (view.priorUnverified.length === 0 ? [] : [{
  key: 'prior-unverified', data: view.priorUnverified,
  build: () => el('section', { class: 'priors', 'aria-label': PRIOR_UNVERIFIED },
    fold('prior-unverified', `${PRIOR_UNVERIFIED} ${view.priorUnverified.length}개`,
      () => [el('ul', { class: 'rows' }, ...view.priorUnverified.map((u, i) => priorUnverified(u, `prior-unverified-${i}`)))])),
}]);

const priors = (view: UiState): Section[] => [...failedBefore(view), ...leftBefore(view)];

const failedBefore = (view: UiState): Section[] => (view.priorFailures.length === 0 ? [] : [{
  key: 'prior', data: view.priorFailures,
  build: () => {
    const passed = view.priorFailures.filter((f) => f.passedLater).length;
    return el('section', { class: 'priors', 'aria-label': '앞선 계획에서의 실패' },
      fold('prior', `앞선 계획에서의 실패 ${view.priorFailures.length}건${passed ? ` (뒤에 통과로 바뀐 것 ${passed}건)` : ''}`,
        () => [el('ul', { class: 'rows' }, ...view.priorFailures.map((f, i) => priorFailure(f, `prior-${i}`)))]));
  },
}]);

const flags = (view: UiState): Section[] => (view.flags.length === 0 ? [] : [{
  key: 'flags', data: view.flags,
  build: () => el('section', { class: 'flags', 'aria-label': FLAGS }, fold('flags', `${FLAGS} ${view.flags.length}개`, () => [
    el('p', { class: 'hint' }, FLAGS_HINT),
    el('ul', { class: 'rows' }, ...view.flags.map((f, i) => flagRow(f, `flag-${i}`)))])),
}]);

const recordLink: Section = { key: 'record', data: 0, build: () => el('section', { 'aria-label': '전체 기록' }, openRecord()) };

const omitted = (view: UiState): Section[] => (view.dialogsOmitted ? [{ key: 'omitted', data: 0, build: () => el('section', {}, el('p', { class: 'warn' }, OMITTED)) }] : []);

const legends: Section = { key: 'legend', data: 0, build: () => el('section', { 'aria-label': '점의 뜻' }, legend()) };

function humanTurn(view: UiState): Section {
  return {
    key: 'human', data: view.humanAsk,
    build: () => el('section', { class: 'human-turn', 'aria-label': '사람 차례' },
      el('h2', {}, '사람 차례입니다'),
      said(el('p', { class: 'say' }, lines('ask', view.humanAsk ?? ''))),
      el('p', { class: 'hint' }, '전용 브라우저의 창에서 직접 한 뒤 위의 [계속]이나 [못 함]을 눌러 주세요. 끝날 때까지 에이전트는 기다리고, 그동안의 화면은 남기지 않습니다.')),
  };
}

function ending(view: UiState): Section {
  const left = undecided(view);
  const { phase, stopReason, agentNote, reportPath } = view;
  return {
    key: 'ending', data: [phase, stopReason, agentNote, left, reportPath],
    build: () => el('section', { class: `ending ${phase}`, 'aria-label': '끝' },
      ...(phase === 'agent_done' ? [
        el('p', {}, '에이전트가 다 돌았습니다. 전체 기록에서 판단을 마치고 마무리해 주세요.'),
        left > 0 && el('p', { class: 'warn' }, `사람이 판단하지 않은 기대 결과가 ${left}건 남아 있습니다`),
      ] : phase === 'stopped' ? [
        el('p', { class: 'say' }, '멈췄습니다. 이 주행은 다시 이어 갈 수 없습니다'),
        stopReason && el('p', {}, STOPPED[stopReason]),
      ] : [el('p', {}, '마무리했습니다.')]),
      reportPath !== undefined && line('보고서', long('report', reportPath)),
      agentNote !== undefined && said(long('note', agentNote)),
      openRecord()),
  };
}

/** 붙박이 자리에 둘 것 */
function pinnedOf(view: UiState): Section[] {
  const { phase } = view;
  const planning = phase === 'awaiting_plan' || phase === 'awaiting_approval';
  return [heading(view.config.name, phase), ...(phase === 'finalized' || phase === 'stopped' ? [] : [controls(phase)]), ...(planning ? [] : [overview(view)])];
}

function sectionsOf(view: UiState): Section[] {
  switch (view.phase) {
    case 'awaiting_plan':
      return [{ key: 'waiting', data: view.returnMemo, build: () => el('section', { 'aria-label': '계획서' }, el('p', {}, '에이전트가 계획서를 쓰는 중입니다'),
        view.returnMemo !== undefined && line('되돌려 보낸 메모', lines('returned', view.returnMemo || '(메모 없음)'))) }, ...priors(view), recordLink];
    case 'awaiting_approval': {
      const parts = approval(view, view.pendingPlan!);
      return [...parts.slice(0, -1), ...flags(view), ...priors(view), recordLink, ...parts.slice(-1)];
    }
    case 'human_turn':
      return [humanTurn(view), recent(view), ...flags(view), ...omitted(view), ...priors(view), recordLink, legends];
    case 'running':
    case 'paused':
      return [...(view.phase === 'paused' ? [pausedHint] : []), nextAction(view), recent(view), ...flags(view), ...omitted(view), ...priors(view), byHand(view), recordLink, legends];
    default:
      return [ending(view), ...flags(view), ...omitted(view), ...priors(view), legends];
  }
}

function render(): void {
  document.body.dataset.phase = view?.phase ?? 'none';
  if (!view) {
    bar.show([]);
    return sections.show([{
      key: 'none', data: 0, build: () => el('section', {}, message('열린 주행이 없습니다. 에이전트가 qav start로 주행을 열면 여기에 보입니다.'), openRecord()),
    }]);
  }
  if ('broken' in view) {
    const { phase, broken } = view;
    bar.show([heading('상태를 볼 수 없는 주행', phase), ...(phase === 'stopped' || phase === 'finalized' ? [] : [controls('agent_done')])]);
    return sections.show([{ key: 'broken', data: broken, build: () => el('section', { role: 'alert' }, el('p', { class: 'warn' }, broken)) }]);
  }
  const plan = view.pendingPlan;
  seen = plan && (seen ?? plan);
  bar.show(pinnedOf(view));
  sections.show(sectionsOf(view));
  // 새 계획서는 달라진 것이 보이는 맨 위부터 읽게 한다
  if (plan && plan.revision !== shown) scrollTo(0, 0);
  shown = plan?.revision ?? 0;
}

showProblems();
follow(sections, (now) => {
  if (now?.runId !== view?.runId) {
    seen = undefined;
    shown = 0;
  }
  view = now;
  render();
});
