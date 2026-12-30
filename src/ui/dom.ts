// 화면의 요소는 모두 여기의 el로만 만든다. 계획서, 에이전트, 시험 대상 화면에서 온 글이 요소나 스크립트가 되지 않게 하는 자리다.

import { flat, visible } from './text.js';

const ATTRIBUTE = /^(class|type|role|value|max|rows|maxlength|alt|tabindex|colspan|data-[a-z-]+|aria-[a-z-]+)$/;
const SHOT = /^\/ui\/shot\/[as]\d+\.png(\?run=[0-9a-f-]+)?$/;

export type Child = Node | string | undefined | false;

/** 글은 언제나 텍스트 노드로 넣고, 보이지 않는 글자는 표시로 바꾼다. 주소를 담는 속성은 이 도구의 스크린샷만 된다 */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (!(name === 'src' ? tag === 'img' && SHOT.test(value) : ATTRIBUTE.test(name))) throw new Error(`쓸 수 없는 속성: ${name}`);
    node.setAttribute(name, visible(value));
  }
  for (const child of children) if (child !== undefined && child !== false) node.append(typeof child === 'string' ? document.createTextNode(visible(child)) : child);
  return node;
}

/** 다시 그려도 같은 자리로 돌아오게 하는 표 */
const keyOf = (e: Element | null): string | undefined => (e instanceof HTMLElement ? e.dataset.key : undefined);

/** 다시 그려진 뒤에도 같은 자리에 초점을 둔다 */
export function focusOn(key: string, root: ParentNode = document): void {
  [...root.querySelectorAll<HTMLElement>('[data-key]')].find((e) => keyOf(e) === key)?.focus({ preventScroll: true });
}

let report: (message: string) => void = () => {};
/** 버튼을 눌러 난 오류를 보일 곳 */
export function onProblem(show: (message: string) => void): void {
  report = show;
}

export interface ButtonOptions {
  key?: string;
  class?: string;
  /** 그림뿐인 버튼을 읽어 줄 글 */
  name?: string;
  disabled?: boolean;
  pressed?: boolean;
  current?: boolean;
  /** 나타난 뒤 잠깐은 눌러도 받지 않는다. 같은 자리의 다른 버튼을 누르려던 것이 이 버튼을 누르지 않게 한다 */
  settle?: boolean;
}

const SETTLE_MS = 1_000;

/** 누른 일이 끝날 때까지 다시 눌리지 않는다. 이름은 언제나 글이다 */
export function button(label: string | Child[], press: () => unknown, o: ButtonOptions = {}): HTMLButtonElement {
  const children = typeof label === 'string' ? [label] : label;
  const node = el('button', {
    type: 'button',
    'data-key': o.key ?? String(label),
    ...(o.class ? { class: o.class } : {}),
    ...(o.name === undefined ? {} : { 'aria-label': o.name }),
    ...(o.pressed === undefined ? {} : { 'aria-pressed': String(o.pressed) }),
    ...(o.current ? { 'aria-current': 'true' } : {}),
  }, ...children);
  node.disabled = o.disabled ?? false;
  // disabled로 막으면 초점을 잃는다
  let busy = false;
  let settling = o.settle === true && !node.disabled;
  if (settling) {
    node.setAttribute('aria-disabled', 'true');
    setTimeout(() => {
      settling = false;
      node.removeAttribute('aria-disabled');
    }, SETTLE_MS);
  }
  // 키를 누른 채로 있으면 누름이 되풀이된다
  node.addEventListener('keydown', (e) => {
    if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault();
  });
  node.addEventListener('click', () => {
    if (busy || settling) return;
    busy = true;
    report('');
    Promise.resolve()
      .then(press)
      .catch((e: unknown) => report(e instanceof Error ? e.message : '하지 못했습니다'))
      .finally(() => (busy = false));
  });
  return node;
}

/** 쓰다 만 글. 상태가 바뀌어 다시 그려도 남는다 */
const drafts = new Map<string, string>();
export const draft = (key: string): string => drafts.get(key) ?? '';

export function memo(key: string, label: string): HTMLLabelElement {
  const input = el('textarea', { rows: '2', maxlength: '4000', 'data-key': key });
  input.value = draft(key);
  input.addEventListener('input', () => drafts.set(key, input.value));
  return el('label', { class: 'memo' }, label, input);
}

const opened = new Map<string, boolean>();

/** 접었다 펴는 묶음. 편 것은 다시 그려도 펴져 있다 */
export function fold(key: string, summary: string, build: () => Child[], open = false): HTMLDetailsElement {
  const node = el('details', {}, el('summary', { 'data-key': key }, summary));
  const fill = (): void => {
    if (node.childElementCount === 1) node.append(...build().filter((c): c is Node | string => c !== undefined && c !== false));
  };
  node.open = opened.get(key) ?? open;
  if (node.open) fill();
  node.addEventListener('toggle', () => {
    opened.set(key, node.open);
    if (node.open) fill();
  });
  return node;
}

/** 다른 주행으로 바뀌면 쓰다 만 글과 펴 둔 것을 버린다. 케이스의 번호가 같아도 다른 것이다 */
export function forget(): void {
  drafts.clear();
  opened.clear();
}

const LONG = 300;
const MANY_LINES = 4;
/** 글자나 줄이 많은 글은 앞부분만 보이고 눌러서 편다. 줄바꿈은 그대로 둔다 */
export function lines(key: string, text: string): HTMLElement {
  const shown = visible(text);
  const count = shown.split('\n').length;
  if (shown.length <= LONG && count <= MANY_LINES) return el('span', { class: 'text' }, shown);
  const size = `${shown.length.toLocaleString('ko-KR')}자${count > MANY_LINES ? ` ${count}줄` : ''}`;
  return fold(key, `${flat(shown.slice(0, 160))}… (모두 ${size}, 눌러서 펴기)`, () => [el('p', { class: 'text' }, shown)]);
}

/** 한 줄 자리에 넣는 글. 줄바꿈으로 뒤의 것을 밀어내지 못한다 */
export const long = (key: string, text: string): HTMLElement => lines(key, flat(text));

export interface Section {
  key: string;
  /** 이 값이 바뀌었을 때만 다시 그린다 */
  data: unknown;
  build(): HTMLElement;
}

/** 바뀐 부분만 다시 그린다. 쓰던 칸과 초점, 스크롤이 그대로 남는다 */
export class Sections {
  private shown = new Map<string, { data: string; node: HTMLElement }>();

  constructor(private readonly root: HTMLElement) {}

  show(sections: Section[]): void {
    const focused = this.root.contains(document.activeElement) ? keyOf(document.activeElement) : undefined;
    const keys = new Set(sections.map((s) => s.key));
    for (const [key, { node }] of this.shown) if (!keys.has(key)) node.remove();
    const next = new Map<string, { data: string; node: HTMLElement }>();
    let at: Element | null = this.root.firstElementChild;
    for (const { key, data, build } of sections) {
      const now = JSON.stringify(data) ?? '';
      const before = this.shown.get(key);
      const node = before?.data === now ? before.node : build();
      if (before && before.node !== node) {
        if (at === before.node) at = at.nextElementSibling;
        before.node.remove();
      }
      if (node === at) at = at.nextElementSibling;
      else this.root.insertBefore(node, at);
      next.set(key, { data: now, node });
    }
    this.shown = next;
    if (focused === undefined || keyOf(document.activeElement) === focused) return;
    focusOn(focused, this.root);
  }
}
