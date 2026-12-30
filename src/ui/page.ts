import { connect } from './api.js';
import type { State } from './api.js';
import { button, el, forget, onProblem, Sections } from './dom.js';
import type { Section } from './dom.js';

const byId = (id: string): HTMLElement => document.getElementById(id)!;

function banner(id: string, text: string): void {
  const node = byId(id);
  if (node.textContent !== text) node.textContent = text;
  node.hidden = text === '';
}

/** 스크롤하는 부분 */
export const app = (): Sections => new Sections(byId('app'));
/** 스크롤과 관계없이 언제나 보이는 부분 */
export const top = (): Sections => new Sections(byId('top'));

/** 버튼을 눌러 난 오류를 보인다 */
export function showProblems(): void {
  onProblem((message) => banner('problem', message));
}

/** 전체 기록 창의 두 자리 */
export const pages = (here: 'record' | 'coverage'): Section => ({
  key: 'pages', data: here,
  build: () => el('nav', { class: 'pages', 'aria-label': '화면' },
    button('전체 기록', () => location.assign('/record.html'), { key: 'page-record', current: here === 'record' }),
    button('모아 보기', () => location.assign('/coverage.html'), { key: 'page-coverage', current: here === 'coverage' })),
});

/** 그 주행의 전체 기록으로 간다. 도구가 들고 있는 주행이면 살아 있는 화면을 연다 */
export function goRecord(runId?: string, caseId?: string): void {
  const query = new URLSearchParams({ ...(runId === undefined ? {} : { run: runId }), ...(caseId === undefined ? {} : { case: caseId }) }).toString();
  location.assign(`/record.html${query && `?${query}`}`);
}

export function message(text: string): HTMLElement {
  return el('p', { class: 'empty' }, text);
}

const LOST = { cut: '연결이 끊겼습니다. 다시 잇는 중입니다', quiet: '도구가 응답하지 않습니다. 답을 기다리는 중입니다' };

/** 지금 주행을 따라간다. 끊긴 동안에는 마지막 화면을 남기고 fieldset 안의 버튼을 끈다. 멈춤은 그 밖에 있어 언제나 눌린다 */
export function follow(sections: Sections, render: (view: State) => void): void {
  let runId: string | undefined;
  const enable = (on: boolean): void => {
    for (const f of document.querySelectorAll('fieldset')) f.disabled = !on;
  };
  connect({
    state: (view) => {
      if (runId !== view?.runId) forget();
      runId = view?.runId;
      banner('lost', '');
      render(view);
      enable(true);
    },
    lost: (why) => {
      banner('lost', LOST[why]);
      enable(false);
    },
    foreign: () => {
      banner('lost', '');
      enable(false);
      sections.show([{ key: 'foreign', data: 0, build: () => message('이 창은 qav가 엽니다. 터미널에서 qav start나 qav panel로 열어 주세요.') }]);
    },
  });
}
