const SLICE_MS = 20;

/** 긴 계산의 사이사이에 부른다. 오래 붙잡았으면 밀린 다른 일(멈춤 등)에 자리를 내준다 */
export function breather(): () => Promise<void> {
  let since = performance.now();
  return async () => {
    if (performance.now() - since < SLICE_MS) return;
    await new Promise((r) => setImmediate(r));
    since = performance.now();
  };
}
