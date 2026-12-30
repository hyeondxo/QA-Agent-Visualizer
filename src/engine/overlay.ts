/** 찍는 동안 표시를 숨기거나 다시 보인다. 화면의 규칙(CSP)이 막지 않도록 style 태그를 쓰지 않는다 */
export function showOverlay(shown: boolean): void {
  const host = document.querySelector<HTMLElement>('qav-overlay');
  if (host) host.style.visibility = shown ? 'visible' : 'hidden';
}

/** 화면 맨 위 층에 커서, 테두리, 말풍선을 그린다. 글로 바뀌어 브라우저로 넘어가므로 바깥의 것을 쓸 수 없다 */
export function drawOverlay(o: { box: { x: number; y: number; width: number; height: number } | null; label: string; moveMs: number }): void {
  let host = document.querySelector<HTMLElement>('qav-overlay');
  if (!host) {
    host = document.createElement('qav-overlay');
    host.setAttribute('popover', 'manual');
    host.setAttribute('aria-hidden', 'true');
    // 화면의 규칙(CSP)이 style 태그를 막아도 되도록 속성으로만 꾸민다
    host.style.cssText = 'all:initial;position:fixed;inset:0;width:auto;height:auto;margin:0;padding:0;border:0;background:none;overflow:hidden;pointer-events:none;z-index:2147483647';
    const root = host.attachShadow({ mode: 'open' });
    for (const id of ['frame', 'bubble', 'cursor']) {
      const el = document.createElement('div');
      el.id = id;
      root.append(el);
    }
    document.documentElement.append(host);
  }
  host.style.visibility = 'visible';
  // 대화 상자보다 위에 오도록 맨 위 층에 다시 올린다
  try {
    if (host.matches(':popover-open')) host.hidePopover();
    host.showPopover();
  } catch {
    // 맨 위 층을 쓰지 못하면 z-index로만 올린다
  }
  const part = (id: string): HTMLElement => host.shadowRoot!.getElementById(id)!;
  const { box } = o;
  const base = 'position:fixed;pointer-events:none;box-sizing:border-box;';
  const x = box ? box.x + box.width / 2 : innerWidth / 2;
  const y = box ? box.y + box.height / 2 : 60;

  const cursor = part('cursor');
  if (!cursor.style.left) cursor.style.cssText = `${base}left:${innerWidth / 2}px;top:${innerHeight / 2}px`;
  void cursor.offsetWidth; // 옮기는 움직임이 앞의 자리에서 시작하게 한다
  cursor.style.cssText = `${base}left:${box ? x : parseFloat(cursor.style.left)}px;top:${box ? y : parseFloat(cursor.style.top)}px;width:18px;height:24px;background:#1a73e8;clip-path:polygon(0 0,100% 62%,55% 66%,78% 100%,56% 100%,36% 70%,0 92%);transition:left ${o.moveMs}ms,top ${o.moveMs}ms`;
  part('frame').style.cssText = box
    ? `${base}left:${box.x - 4}px;top:${box.y - 4}px;width:${box.width + 8}px;height:${box.height + 8}px;border:3px solid #1a73e8;border-radius:6px`
    : 'display:none';

  const bubble = part('bubble');
  bubble.textContent = o.label;
  bubble.style.cssText = `${base}max-width:min(360px,90vw);max-height:40vh;overflow:hidden;padding:8px 12px;border-radius:8px;background:#1a73e8;color:#fff;font:14px/1.4 system-ui,sans-serif;white-space:pre-wrap;overflow-wrap:anywhere`;
  const size = bubble.getBoundingClientRect();
  const below = box ? box.y + box.height + 12 : 16;
  const top = box && below + size.height > innerHeight ? box.y - size.height - 12 : below;
  bubble.style.left = `${Math.max(8, Math.min(x - size.width / 2, innerWidth - size.width - 8))}px`;
  bubble.style.top = `${Math.max(8, Math.min(top, innerHeight - size.height - 8))}px`;
}
