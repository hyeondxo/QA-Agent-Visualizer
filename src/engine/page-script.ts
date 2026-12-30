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
  | { op: 'lines'; lines: string[]; want: string }
  | { op: 'layout'; minArea?: number }
  | { op: 'find'; role: string; name: string };
export interface PageResults {
  snapshot: { elements: PageElement[]; truncated: boolean };
  text: string;
  fields: { ref: string; value: string }[];
  /** 준 줄을 화면에서 찾은 것. spaced는 떨어져 보이는 곳을 띄운 첫째 줄이고, whole과 clipped는 want가 온전히 보이는 곳과 줄임표로 잘린 곳의 수다 */
  lines: { spaced?: string; whole: number; clipped: number };
  /** 페이지의 크기, 보이는 넓이, 안에서 따로 스크롤해 가려진 부분이 있는 가장 큰 칸이 minArea(없으면 화면의 1/4)보다 큰지. minArea를 주면 끼워진 틀로 보고 틀 자신의 스크롤도 센다 */
  layout: { width: number; height: number; area: number; inner?: 'large' | 'small' };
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

  if (r.op === 'layout') {
    const root = document.documentElement;
    const { body } = document;
    const size = (key: 'Width' | 'Height'): number =>
      Math.max(...[root, body].filter(Boolean).flatMap((el) => [el[`scroll${key}`], el[`offset${key}`], el[`client${key}`]]));
    const area = innerWidth * innerHeight;
    const min = r.minArea ?? area / 4;
    const moves = (overflow: string): boolean => overflow === 'auto' || overflow === 'scroll';
    const hides = (el: Element, more: (overflow: string) => boolean): boolean => {
      const style = getComputedStyle(el);
      return (more(style.overflowY) && el.scrollHeight - el.clientHeight > 10) || (more(style.overflowX) && el.scrollWidth - el.clientWidth > 10);
    };
    const rootStyle = getComputedStyle(root);
    // html이 정하지 않으면 body의 overflow는 창의 스크롤이 된다
    const bodyIsWindow = rootStyle.overflowX === 'visible' && rootStyle.overflowY === 'visible';
    let inner: 'large' | 'small' | undefined;
    const note = (large: boolean): void => void (inner = large || inner === 'large' ? 'large' : 'small');
    if (r.minArea !== undefined && hides(root, (o) => o !== 'hidden' && o !== 'clip')) note(area >= min);
    all((el) => {
      if (inner === 'large' || el.tagName === 'INPUT' || (el === body && bodyIsWindow)) return;
      const large = el.clientWidth * el.clientHeight >= min;
      if ((large || inner === undefined) && (el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth) && visible(el) && hides(el, moves)) note(large);
    });
    return { width: size('Width'), height: size('Height'), area, ...(inner ? { inner } : {}) };
  }

  if (r.op === 'lines') {
    // 빈칸을 뺀 글끼리 견준다. innerText가 넣거나 뺀 빈칸은 글 노드와 다르기 때문이다
    const same = (c: string): string => (c.toLowerCase().length === c.length ? c.toLowerCase() : c);
    const compact = (s: string): string => [...s.replace(/\s+/g, '')].map(same).join('');
    const nodes: { node: Text; start: number; at: number[] }[] = [];
    let page = '';
    const walk = (node: Node): void => {
      if (node.nodeType === Node.TEXT_NODE) {
        const raw = node.nodeValue ?? '';
        const at: number[] = [];
        for (let i = 0; i < raw.length; i++) if (!/\s/.test(raw[i]!)) at.push(i);
        if (at.length === 0) return;
        nodes.push({ node: node as Text, start: page.length, at });
        page += compact(raw);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE || SKIP.has((node as Element).tagName) || isField(node as Element)) return;
      (node as Element).shadowRoot?.childNodes.forEach(walk);
      node.childNodes.forEach(walk);
    };
    if (document.body) walk(document.body);

    interface Piece { node: Text; from: number; to: number; rects: DOMRect[]; start: number }
    const rectsOf = (node: Node, from: number, to: number): DOMRect[] => {
      const range = document.createRange();
      range.setStart(node, from);
      range.setEnd(node, to);
      return [...range.getClientRects()].filter((b) => b.width > 0 && b.height > 0);
    };
    /** page의 [start, end)에 놓인 글 조각. 하나라도 그려지지 않았으면 없다 */
    const pieces = (start: number, end: number): Piece[] | undefined => {
      let lo = 0;
      for (let hi = nodes.length - 1; lo < hi;) {
        const mid = (lo + hi + 1) >> 1;
        if (nodes[mid]!.start <= start) lo = mid;
        else hi = mid - 1;
      }
      const out: Piece[] = [];
      for (let i = lo; i < nodes.length && nodes[i]!.start < end; i++) {
        const { node, start: own, at } = nodes[i]!;
        const from = at[Math.max(0, start - own)]!;
        const to = at[Math.min(at.length, end - own) - 1]! + 1;
        const rects = node.parentElement?.checkVisibility({ checkVisibilityCSS: true }) === false ? [] : rectsOf(node, from, to);
        if (rects.length === 0) return undefined;
        out.push({ node, from, to, rects, start: Math.max(own, start) });
      }
      return out;
    };
    const sameLine = (a: DOMRect, b: DOMRect): boolean => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > Math.min(a.height, b.height) / 2;
    /** 두 조각 사이가 화면에서 떨어져 보이는지 */
    const apart = (a: Piece, b: Piece): boolean => {
      const last = rectsOf(a.node, a.to - 1, a.to).at(-1) ?? a.rects.at(-1)!;
      const first = rectsOf(b.node, b.from, b.from + 1)[0] ?? b.rects[0]!;
      return !sameLine(last, first) || Math.max(first.left - last.right, last.left - first.right) > 2;
    };
    const hostOf = (node: Node): Element | null => node.parentElement ?? (node.getRootNode() as ShadowRoot).host ?? null;
    const rtl = getComputedStyle(document.documentElement).direction === 'rtl';
    /** 그려졌지만 사람 눈에는 보이지 않는 글(투명, 1픽셀 칸, 잘라 숨김, 화면 왼쪽이나 위쪽 밖) */
    const unseen = (p: Piece): boolean => {
      const own = hostOf(p.node);
      if (own && !own.checkVisibility({ checkOpacity: true })) return true;
      let [x, y] = [scrollX, scrollY]; // 안쪽 칸을 되돌려 스크롤하면 보이는 글은 밖에 있는 것이 아니다
      let fixed = false; // 창에 고정된 글은 바깥 칸이 자르지 않는다
      for (let el = own; el; el = hostOf(el)) {
        const style = getComputedStyle(el);
        const clips = !fixed && (style.overflowX !== 'visible' || style.overflowY !== 'visible');
        if (clips && el instanceof HTMLElement && el !== document.body && el !== document.documentElement && style.display !== 'inline' && style.display !== 'contents' && (el.clientWidth <= 1 || el.clientHeight <= 1)) return true;
        const [top, right, bottom, left] = (/^rect\((.+)\)$/.exec(style.clip)?.[1] ?? '').split(/[\s,]+/).map(parseFloat);
        if (right! - left! <= 1 || bottom! - top! <= 1) return true;
        if (/^inset\((?:50|[5-9]\d|100)(?:\.\d+)?%|^circle\(0(?:px|%)?[ )]/.test(style.clipPath)) return true;
        if (!fixed && el !== document.scrollingElement) [x, y] = [x + el.scrollLeft, y + el.scrollTop];
        fixed ||= style.position === 'fixed';
      }
      // 오른쪽에서 왼쪽으로 쓰는 페이지는 왼쪽 밖도 스크롤해 갈 수 있다
      return p.rects.every((b) => (!rtl && b.right + x <= 0) || b.bottom + y <= 0);
    };
    const drawnIn = new Map<Element, DOMRect[]>();
    const canvas = document.createElement('canvas').getContext('2d');
    const cutOff = (p: Piece): boolean => {
      let inline = true; // 줄을 만드는 칸까지만 text-overflow가 듣는다
      for (let el = p.node.parentElement ?? (p.node.getRootNode() as ShadowRoot).host; el; el = el.parentElement ?? (el.getRootNode() as ShadowRoot).host) {
        const style = getComputedStyle(el);
        const flows = style.display.startsWith('inline') || style.display === 'contents';
        const hidden = style.overflowX === 'hidden' || style.overflowX === 'clip';
        const clamp = style.webkitLineClamp !== 'none' && style.webkitLineClamp !== '' && style.overflowY !== 'visible' && el.scrollHeight > el.clientHeight + 1;
        const ellipsis = inline && hidden && style.textOverflow.includes('ellipsis') && el.scrollWidth > el.clientWidth;
        if (clamp || ellipsis) {
          const box = el.getBoundingClientRect();
          const left = box.left + el.clientLeft + parseFloat(style.paddingLeft);
          const right = box.left + el.clientLeft + el.clientWidth - parseFloat(style.paddingRight);
          const bottom = box.top + el.clientTop + el.clientHeight;
          if (canvas) canvas.font = style.font;
          const mark = canvas?.measureText('…').width ?? parseFloat(style.fontSize);
          let drawn = drawnIn.get(el);
          if (!drawn) {
            const range = document.createRange();
            range.selectNodeContents(el);
            drawnIn.set(el, (drawn = [...range.getClientRects()]));
          }
          for (const b of p.rects) {
            if (clamp && b.bottom > bottom + 1) return true;
            const line = drawn.filter((d) => sameLine(d, b));
            if (style.direction === 'rtl' ? line.some((d) => d.left < left - 1) && b.left < left + mark - 1 : line.some((d) => d.right > right + 1) && b.right > right - mark + 1) return true;
          }
        }
        if (!flows) inline = false;
      }
      return false;
    };

    const want = compact(r.want);
    let spaced: string | undefined;
    let whole = 0;
    let clipped = 0;
    let left = 300; // 같은 글이 수천 번 있어도 화면을 오래 붙들지 않게 살피는 자리의 수
    for (const line of r.lines) {
      const target = compact(line);
      if (!target) continue;
      let tries = 0;
      for (let at = page.indexOf(target); at >= 0 && tries < 200; at = page.indexOf(target, at + target.length), tries++) {
        const parts = pieces(at, at + target.length);
        if (!parts) continue;
        if (spaced === undefined) {
          const gaps = new Set(parts.flatMap((p, i) => (i > 0 && apart(parts[i - 1]!, p) ? [p.start - at] : [])));
          let n = 0;
          spaced = '';
          for (const c of line) {
            if (/\s/.test(c)) {
              if (!spaced.endsWith(' ')) spaced += ' ';
              continue;
            }
            if (gaps.has(n) && !spaced.endsWith(' ')) spaced += ' ';
            spaced += c;
            n += c.length;
          }
        }
        // 온전히 보이는 곳이 하나라도 있으면 더 볼 것이 없다
        for (let i = target.indexOf(want); want && i >= 0 && whole === 0 && left > 0; i = target.indexOf(want, i + want.length), left--) {
          const found = pieces(at + i, at + i + want.length)!;
          if (found.some(unseen)) continue;
          if (found.some(cutOff)) clipped++;
          else whole++;
        }
      }
    }
    return { ...(spaced === undefined ? {} : { spaced }), whole, clipped };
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
