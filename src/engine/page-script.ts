import type { SnapElement } from './engine.js';

export interface PageElement extends Omit<SnapElement, 'ref' | 'frame'> {
  ref: string;
}
export interface FoundElement {
  visible: boolean;
  enabled: boolean;
  checked: boolean;
  /** 비밀번호나 카드 칸이면 없다 */
  value?: string;
  withheld: boolean;
}
export type PageRequest =
  | { op: 'snapshot'; prefix: string; maxElements: number; maxChars: number }
  | { op: 'text' }
  | { op: 'fields'; prefix: string }
  | { op: 'find'; role: string; name: string };
export interface PageResults {
  snapshot: { elements: PageElement[]; truncated: boolean };
  text: string;
  fields: { ref: string; value: string }[];
  /** receiving은 찾던 때에 화면을 아직 받는 중이었는지. 따로 물으면 그 사이에 다 와서 옛 결과와 섞인다 */
  find: { found: FoundElement[]; receiving: boolean };
}

/** 비밀값을 넣은 칸 */
export const SECRET_ATTR = 'data-qav-secret';
/** 한 번이라도 비밀번호 칸이었던 칸. "비밀번호 보기"로 모양이 바뀌어도 계속 가린다 */
export const PASSWORD_ATTR = 'data-qav-password';
export const REF_ATTR = 'data-qav-ref';

export const PAGE_ATTRS = { REF: REF_ATTR, PASSWORD: PASSWORD_ATTR };

/** 틀 안에서 도는 코드. 글로 바뀌어 브라우저로 넘어가므로 바깥의 것을 쓸 수 없다 */
export function inPage({ request: r, attrs: { REF, PASSWORD } }: { request: PageRequest; attrs: typeof PAGE_ATTRS }): unknown {
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'QAV-OVERLAY', 'IFRAME', 'FRAME']);
  /** 묶기만 하는 역할은 요소로 적지 않고 안을 읽는다 */
  const CONTAINERS = new Set([
    'none', 'presentation', 'generic', 'group', 'main', 'navigation', 'banner', 'contentinfo', 'complementary', 'region', 'form', 'search',
    'article', 'list', 'listitem', 'table', 'rowgroup', 'row', 'cell', 'columnheader', 'rowheader', 'grid', 'gridcell', 'dialog', 'alertdialog',
    'document', 'application', 'tablist', 'tabpanel', 'toolbar', 'menu', 'menubar', 'radiogroup', 'tree', 'feed', 'figure', 'directory',
    'alert', 'status', 'log', 'paragraph', 'text',
  ]);
  /** 그 밖에 아는 역할. 목록에 없는 역할은 사이트가 지어낸 글이라 내보내지 않는다 */
  const ROLES = new Set([
    ...CONTAINERS, 'button', 'checkbox', 'combobox', 'definition', 'heading', 'image', 'img', 'link', 'listbox', 'marquee', 'math', 'menuitem',
    'menuitemcheckbox', 'menuitemradio', 'meter', 'note', 'option', 'progressbar', 'radio', 'scrollbar', 'searchbox', 'separator', 'slider',
    'spinbutton', 'switch', 'tab', 'term', 'textbox', 'time', 'timer', 'tooltip', 'treegrid', 'treeitem',
  ]);
  const INPUT_ROLES: Record<string, string> = {
    button: 'button', submit: 'button', reset: 'button', image: 'button', checkbox: 'checkbox', radio: 'radio', range: 'slider',
    number: 'spinbutton', search: 'searchbox', file: 'file', color: 'color',
  };
  const squash = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();
  const childrenOf = (el: Element): Element[] => (el.shadowRoot ? [...el.shadowRoot.children, ...el.children] : [...el.children]);
  const all = (visit: (el: Element) => void): void => {
    const stack: Element[] = document.body ? [document.body] : [];
    for (let el = stack.pop(); el; el = stack.pop()) {
      if (SKIP.has(el.tagName)) continue;
      visit(el);
      stack.push(...childrenOf(el).reverse());
    }
  };
  const rendered = (el: Element): boolean => el.checkVisibility();
  const visible = (el: Element): boolean => {
    if (!el.checkVisibility({ checkVisibilityCSS: true })) return false;
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0;
  };
  const isField = (el: Element): el is HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement => /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
  const inputType = (el: Element): string => (el.tagName === 'INPUT' ? (el as HTMLInputElement).type : '');
  const withheld = (el: Element): boolean => {
    if (inputType(el) === 'password') el.setAttribute(PASSWORD, '');
    return el.hasAttribute(PASSWORD) || (el.getAttribute('autocomplete') ?? '').toLowerCase().split(/\s+/).some((t) => t.startsWith('cc-'));
  };
  const roleOf = (el: Element): string | undefined => {
    const role = el.getAttribute('role')?.trim().split(/\s+/)[0]?.toLowerCase();
    if (role && ROLES.has(role)) return role;
    const tag = el.tagName;
    if (tag === 'A') return el.hasAttribute('href') ? 'link' : undefined;
    if (tag === 'BUTTON' || tag === 'SUMMARY') return 'button';
    if (tag === 'SELECT') return (el as HTMLSelectElement).multiple ? 'listbox' : 'combobox';
    if (tag === 'TEXTAREA') return 'textbox';
    if (tag === 'INPUT') return inputType(el) === 'hidden' ? undefined : (INPUT_ROLES[inputType(el)] ?? 'textbox');
    if (/^H[1-6]$/.test(tag)) return 'heading';
    const editable = el.getAttribute('contenteditable');
    return editable !== null && editable !== 'false' ? 'textbox' : undefined;
  };
  const selectable = (el: Element): boolean => {
    const role = roleOf(el);
    return role !== undefined && !CONTAINERS.has(role);
  };
  /** 입력 칸의 선택지나 값을 뺀 글 */
  const labelText = (el: Element): string => {
    let out = '';
    const walk = (node: Node): void => {
      if (node.nodeType === Node.TEXT_NODE) out += ` ${node.nodeValue ?? ''}`;
      else if (node.nodeType === Node.ELEMENT_NODE && !isField(node as Element) && (node as Element).tagName !== 'BUTTON') node.childNodes.forEach(walk);
    };
    walk(el);
    return squash(out);
  };
  const pressable = (el: Element): boolean => /^(button|submit|reset)$/.test(inputType(el));
  const nameOf = (el: Element): string => {
    const labelled = (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean)
      .map((id) => (el.getRootNode() as Document | ShadowRoot).getElementById(id)).map((x) => (x ? labelText(x) : '')).join(' ');
    const labels = isField(el) ? [...(el.labels ?? [])].map(labelText).join(' ') : '';
    // 값을 이름으로 쓰는 것은 진짜 버튼뿐이다. 역할은 사이트가 정하므로 믿지 않는다
    const inner = isField(el) ? (pressable(el) && !withheld(el) ? el.value : '') : (el as HTMLElement).innerText;
    const image = isField(el) ? el.getAttribute('alt') : (el.querySelector('img[alt]')?.getAttribute('alt') ?? el.querySelector('svg title')?.textContent);
    for (const candidate of [el.getAttribute('aria-label'), labelled, labels, inner, image, el.getAttribute('placeholder'), el.getAttribute('title')]) {
      if (squash(candidate)) return squash(candidate);
    }
    return '';
  };
  const checkedOf = (el: Element): boolean | undefined => {
    if (/^(checkbox|radio)$/.test(inputType(el))) return (el as HTMLInputElement).checked;
    const aria = el.getAttribute('aria-checked');
    return aria === null ? undefined : aria === 'true';
  };
  const enabledOf = (el: Element): boolean => !el.matches(':disabled') && el.getAttribute('aria-disabled') !== 'true';
  const valueOf = (el: Element): string | undefined => {
    if (el.tagName === 'SELECT') return [...(el as HTMLSelectElement).selectedOptions].map((o) => squash(o.label)).join(', ');
    if (el.tagName === 'TEXTAREA') return (el as HTMLTextAreaElement).value;
    if (el.tagName !== 'INPUT' || /^(checkbox|radio|button|submit|reset|image|hidden)$/.test(inputType(el))) return undefined;
    const input = el as HTMLInputElement;
    return input.type === 'file' ? [...(input.files ?? [])].map((f) => f.name).join(', ') : input.value;
  };
  let last = 0;
  /** 에이전트가 받는 번호는 e, 가리는 데만 쓰는 번호는 m으로 시작한다. 읽지 않은 화면의 칸을 옛 번호로 고르지 못하게 한다 */
  const number = (el: Element, kind: 'e' | 'm'): string => {
    const ref = `${(r as { prefix: string }).prefix}${kind}${++last}`;
    el.setAttribute(REF, ref);
    return ref;
  };

  if (r.op === 'snapshot') {
    all((el) => el.removeAttribute(REF));
    const elements: PageElement[] = [];
    let chars = 0;
    let truncated = false;
    const push = (el: Element, item: Omit<PageElement, 'ref'>): void => {
      chars += item.name.length + (item.value?.length ?? 0) + (item.options?.join('').length ?? 0);
      // 글을 도중에 자르면 비밀값의 앞부분이 남을 수 있어 요소째 뺀다
      if (truncated || elements.length >= r.maxElements || chars > r.maxChars) truncated = true;
      else elements.push({ ref: number(el, 'e'), ...item });
    };
    const describe = (el: Element): Omit<PageElement, 'ref'> => {
      const states: string[] = [];
      const hidden = withheld(el);
      const value = valueOf(el);
      if (!enabledOf(el)) states.push('disabled');
      const checked = checkedOf(el);
      if (checked !== undefined) states.push(checked ? 'checked' : 'unchecked');
      const expanded = el.getAttribute('aria-expanded');
      if (expanded !== null) states.push(expanded === 'true' ? 'expanded' : 'collapsed');
      for (const key of ['selected', 'pressed', 'current']) {
        const v = el.getAttribute(`aria-${key}`);
        if (v !== null && v !== 'false') states.push(key);
      }
      if (isField(el) && 'readOnly' in el && el.readOnly) states.push('readonly');
      if ((el.getRootNode() as Document | ShadowRoot).activeElement === el) states.push('focused');
      if (hidden && value) states.push('filled');
      const options = el.tagName === 'SELECT' ? [...(el as HTMLSelectElement).options].slice(0, 100).map((o) => squash(o.label)) : undefined;
      return { role: roleOf(el)!, name: nameOf(el), ...(value === undefined || hidden ? {} : { value }), ...(options ? { options } : {}), states };
    };
    const hasSelectable = (el: Element): boolean => childrenOf(el).some((c) => !SKIP.has(c.tagName) && (selectable(c) || c.shadowRoot !== null || hasSelectable(c)));
    const ownText = (el: Element): string => squash([...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.nodeValue).join(' '));
    const collect = (el: Element, inside: boolean): void => {
      if (truncated || SKIP.has(el.tagName) || !(rendered(el) || getComputedStyle(el).display === 'contents')) return;
      let within = inside;
      if (selectable(el)) {
        if (visible(el)) push(el, describe(el));
        if (el.tagName === 'SELECT') return;
        within = true;
      } else if (!inside && visible(el) && (ownText(el) || [...(el.shadowRoot?.childNodes ?? [])].some((n) => n.nodeType === Node.TEXT_NODE && squash(n.nodeValue)))) {
        const whole = !hasSelectable(el) && !el.shadowRoot;
        const name = whole ? squash((el as HTMLElement).innerText) : ownText(el) || squash([...el.shadowRoot!.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.nodeValue).join(' '));
        if (name) push(el, { role: 'text', name, states: [] });
        if (whole) return;
      }
      for (const child of childrenOf(el)) collect(child, within);
    };
    if (document.body) collect(document.body, false);
    return { elements, truncated: truncated || document.readyState === 'loading' };
  }

  if (r.op === 'text') {
    const parts = [document.body?.innerText ?? ''];
    all((el) => {
      if (!el.shadowRoot || !rendered(el)) return;
      for (const node of el.shadowRoot.childNodes) {
        if (node.nodeType === Node.TEXT_NODE) parts.push(node.nodeValue ?? '');
        else if (node.nodeType === Node.ELEMENT_NODE && !SKIP.has((node as Element).tagName)) parts.push((node as HTMLElement).innerText ?? '');
      }
    });
    return parts.join('\n');
  }

  if (r.op === 'fields') {
    const fields: { el: Element; value: string }[] = [];
    all((el) => {
      const own = Number(/m(\d+)$/.exec(el.getAttribute(REF) ?? '')?.[1] ?? 0);
      last = Math.max(last, own);
      if (!isField(el)) return;
      withheld(el);
      const value = pressable(el) ? (el as HTMLInputElement).value : valueOf(el);
      if (value) fields.push({ el, value });
    });
    return fields.map(({ el, value }) => ({ ref: el.getAttribute(REF) ?? number(el, 'm'), value }));
  }

  const found: FoundElement[] = [];
  all((el) => {
    if (roleOf(el) !== r.role || nameOf(el) !== squash(r.name)) return;
    const secret = withheld(el);
    const value = secret ? undefined : valueOf(el);
    found.push({ visible: visible(el), enabled: enabledOf(el), checked: checkedOf(el) === true, ...(value === undefined ? {} : { value }), withheld: secret });
  });
  return { found, receiving: document.readyState === 'loading' };
}
