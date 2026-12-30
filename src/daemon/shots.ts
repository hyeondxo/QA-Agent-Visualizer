import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Redactor } from '../core/redact.js';
import type { SceneShot, Shot } from '../core/types.js';
import type { BrowserEngine } from '../engine/engine.js';
import { bounded } from '../engine/errors.js';

const CALL_MS = 15_000;
/** 전체를 찍다 시간을 넘기면 보이는 부분을 다시 찍을 틈까지 */
const SCENE_MS = 30_000;

/** 비밀값이 남지 않는 스크린샷을 찍는다 */
export class Shooter {
  /** 비밀값을 넣은 칸 */
  private readonly maskRefs = new Set<string>();

  constructor(
    private readonly engine: BrowserEngine,
    private readonly redactor: Redactor,
    private readonly dir: string,
  ) {}

  mask(ref: string): void {
    this.maskRefs.add(ref);
  }

  /** 번호가 새로 매겨질 때 부른다. 앞서 채운 칸은 엔진이 기억해 가린다 */
  forgetRefs(): void {
    this.maskRefs.clear();
  }

  /** 스크린샷을 남긴다. 찍지 못하면 까닭을 남기고, 이미 끝난 액션이나 확인의 결과는 바꾸지 않는다 */
  capture(name: string, signal: AbortSignal, o: { hideMarks?: boolean } = {}): Promise<Shot> {
    return this.save(name, signal, async (maskRefs) => ({ png: await this.engine.screenshot({ maskRefs, ...o }) }));
  }

  /** 사람이 판단할 장면을 되도록 페이지의 크기만큼 남긴다. 그림을 남기지 못했으면 크기도 없다 */
  captureScene(name: string, signal: AbortSignal): Promise<SceneShot> {
    return this.save(name, signal, (maskRefs) => this.engine.scene({ maskRefs }), SCENE_MS);
  }

  private async save(name: string, signal: AbortSignal, take: (maskRefs: string[]) => Promise<{ png: Buffer } & Pick<SceneShot, 'page' | 'clipped'>>, ms = CALL_MS): Promise<SceneShot> {
    try {
      const before = await this.findSecrets(signal);
      if (before.visible) return { screenshotSkipped: 'secret_visible' };
      const maskRefs = [...new Set([...this.maskRefs, ...before.refs])];
      const { png, page, clipped } = await bounded(take(maskRefs), { ms, signal });
      // 찍는 사이에 나타난 비밀값이 그림에 남았을 수 있으면 버린다
      const after = await this.findSecrets(signal);
      if (after.visible || after.refs.some((ref) => !maskRefs.includes(ref))) return { screenshotSkipped: 'secret_visible' };
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      writeFileSync(join(this.dir, `${name}.png`), png, { mode: 0o600 });
      return { screenshot: `${name}.png`, ...(page ? { page } : {}), ...(clipped ? { clipped } : {}) };
    } catch {
      return { screenshotSkipped: 'failed' };
    }
  }

  /** 비밀값이 화면의 글자로 보이는지, 어느 칸에 들어 있는지 본다 */
  private async findSecrets(signal?: AbortSignal): Promise<{ visible: boolean; refs: string[] }> {
    const visible = this.redactor.spans(await bounded(this.engine.visibleText(), { ms: CALL_MS, signal })).length > 0;
    // 카드 번호처럼 여러 칸에 나눠 든 값도 찾도록 이어 붙여 본다
    const fields = await bounded(this.engine.fieldValues(), { ms: CALL_MS, signal });
    const spans = this.redactor.spans(fields.map((f) => f.value).join('\n'));
    const refs: string[] = [];
    let start = 0;
    for (const { ref, value } of fields) {
      const end = start + value.length;
      if (spans.some((s) => s.start < end && s.end > start)) refs.push(ref);
      start = end + 1;
    }
    return { visible, refs };
  }
}
