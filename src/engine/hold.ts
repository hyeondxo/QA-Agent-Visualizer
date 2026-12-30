/** 화면에 보내는 신호에 싣는 것. 화면의 Promise나 시계가 바뀌어 있어도 되게 끝난 것은 함수로 알린다 */
interface HoldSignal {
  on: boolean;
  /** 풀라는 말이 오지 않아도 이만큼 지나면 스스로 푼다(ms) */
  limit: number;
  done(): void;
  heard: boolean;
}

/**
 * 화면의 코드보다 먼저 돌아, 정한 신호가 켜져 있는 동안 창 크기 사건(resize와 matchMedia의 change)이 화면에 닿지 않게 한다.
 * 글로 바뀌어 브라우저로 넘어가므로 바깥의 것을 쓸 수 없다. 화면이 나중에 바꿔 둘 수 있는 함수는 미리 잡아 둔다.
 */
export function holdResize(event: string): void {
  const frame = requestAnimationFrame.bind(window);
  const later = setTimeout.bind(window);
  let held: { size: string; lists: { list: MediaQueryList; matches: boolean }[] } | undefined;
  const size = (): string => `${innerWidth}x${innerHeight}`;
  const stop = (e: Event): void => {
    if (held !== undefined) e.stopImmediatePropagation();
  };

  // change는 목록에만 나고 창을 지나지 않으며, 단 순서대로 불린다. 그래서 화면이 목록에 처음 리스너를 달 때 막는 것을 먼저 단다.
  // matchMedia가 돌려줄 때마다 달면, 값만 묻고 버리는 목록까지 브라우저가 버리지 못해 쌓인다
  const lists: MediaQueryList[] = [];
  const known = new WeakSet<MediaQueryList>();
  const native = EventTarget.prototype.addEventListener;
  const watch = (list: MediaQueryList): void => void held?.lists.push({ list, matches: list.matches });
  const guard = (list: unknown): void => {
    if (!(list instanceof MediaQueryList) || known.has(list)) return;
    known.add(list);
    lists.push(list);
    native.call(list, 'change', stop);
    watch(list);
  };
  /** 부르면 막는 것을 먼저 달고 원래의 일을 그대로 한다 */
  const first = <F extends (...args: never[]) => unknown>(f: F, real: () => F = () => f): F => new Proxy(f, {
    apply(_target, self, args): unknown {
      guard(self);
      return Reflect.apply(real(), self, args);
    },
  });
  const proto = MediaQueryList.prototype;
  // 화면의 틀이 나중에 EventTarget의 것을 바꿔 두면 그것을 부른다
  Object.defineProperty(proto, 'addEventListener', { configurable: true, enumerable: true, writable: true, value: first(native, () => EventTarget.prototype.addEventListener) });
  const old = Object.getOwnPropertyDescriptor(proto, 'addListener');
  if (old?.value) Object.defineProperty(proto, 'addListener', { ...old, value: first(old.value) });
  const on = Object.getOwnPropertyDescriptor(proto, 'onchange');
  if (on?.set) Object.defineProperty(proto, 'onchange', { ...on, set: first(on.set) });

  const release = (): void => {
    if (!held) return;
    const before = held;
    held = undefined;
    // 막는 사이에 정말 바뀐 것은 화면도 알아야 한다
    if (before.size !== size()) dispatchEvent(new Event('resize'));
    for (const { list, matches } of before.lists) {
      if (list.matches !== matches) list.dispatchEvent(new MediaQueryListEvent('change', { media: list.media, matches: list.matches }));
    }
  };

  addEventListener(event, (e) => {
    e.stopImmediatePropagation();
    const signal = (e as CustomEvent<HoldSignal>).detail;
    signal.heard = true;
    if (signal.on) {
      if (!held) {
        held = { size: size(), lists: [] };
        lists.forEach(watch);
      }
      const mine = held;
      later(() => held === mine && release(), signal.limit);
      signal.done();
      return;
    }
    // 이미 난 사건이 지나가도록 두 번 그릴 동안 기다린다
    let waiting = true;
    const end = (): void => {
      if (!waiting) return;
      waiting = false;
      release();
      signal.done();
    };
    frame(() => frame(end));
    later(end, 300);
  }, true);
  addEventListener('resize', stop, true);
  window.visualViewport?.addEventListener('resize', stop, true);
}

/** 켜거나 끈다. 끌 때는 정말 풀릴 때까지 기다린다. 화면이 자신을 새로 써서 듣는 것이 없으면 바로 끝난다 */
export async function setHold({ event, on, limit }: { event: string; on: boolean; limit: number }): Promise<void> {
  // 화면이 Promise를 없앴을 수 있어 new Promise를 쓰지 않는다
  await {
    then(done: () => void): void {
      const detail: HoldSignal = { on, limit, done, heard: false };
      dispatchEvent(new CustomEvent(event, { detail }));
      if (!detail.heard) done();
    },
  };
}
