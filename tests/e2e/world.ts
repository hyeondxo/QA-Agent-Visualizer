import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { expect, onTestFinished } from 'vitest';
import { startDemo } from '../../demo/server.js';
import { MemorySecretStore } from '../../src/core/secrets.js';
import type { PlanCase } from '../../src/core/types.js';
import { PlaywrightEngine } from '../../src/engine/playwright.js';
import { tempDir } from '../daemon/helpers.js';
import { daemon } from '../daemon/server-helpers.js';
import { press } from '../ui/helpers.js';
import { shell } from './shell.js';

export const PASSWORD = 'made-up-pass-1';

const START = ['start', '--name', '연습용 사이트', '--hosts', '127.0.0.1', '--profile', 'demo', '--account', 'demo@example.test'];

/** 진짜 데몬, 보이지 않는 진짜 Chromium, 연습용 사이트. 에이전트는 qav 명령으로, 사람은 화면의 버튼으로 한다 */
export async function world(start = START) {
  const demo = await startDemo();
  onTestFinished(() => demo.close());
  const secrets = new MemorySecretStore();
  secrets.set('demo-password', PASSWORD, ['127.0.0.1']);
  const engineFor = () => new PlaywrightEngine();
  const s = await daemon({ engineFor, secrets, panel: true, holdMs: 1000 });
  const sh = shell();
  await sh.ok(...start);
  const page = s.d.panel!.page()!;
  page.context().setDefaultTimeout(15_000);
  await page.setViewportSize({ width: 400, height: 900 });
  const submit = async (cases: PlanCase[]): Promise<void> => {
    const file = join(tempDir(), 'plan.json');
    writeFileSync(file, JSON.stringify({ title: '연습용 사이트', cases }));
    await sh.ok('plan', 'submit', file);
  };
  const approve = async (cases: PlanCase[]): Promise<void> => {
    await submit(cases);
    await press(page, '승인');
    expect(await sh.ok('plan', 'wait', '--timeout', '30')).toEqual({ status: 'approved' });
  };
  const ref = async (role: string, name: string): Promise<string> => {
    const { elements } = (await sh.ok('snapshot')) as { elements: { ref: string; role: string; name: string }[] };
    const found = elements.find((e) => e.role === role && e.name === name);
    expect(found, `${role} ${name}: ${JSON.stringify(elements)}`).toBeDefined();
    return found!.ref;
  };
  const args = (kind: string, caseId: string, step: number, say: string, ...rest: string[]) => ['act', kind, '--case', caseId, '--step', String(step), '--say', say, ...rest];
  const act = (kind: string, caseId: string, step: number, say: string, ...rest: string[]) => sh.ok(...args(kind, caseId, step, say, ...rest));
  const go = (path: string, caseId = '1') => act('goto', caseId, 1, '화면을 엽니다', '--url', `${demo.appUrl}/${path}`);
  const record = async (): Promise<Page> => {
    await press(page, '전체 기록 열기');
    await expect.poll(() => s.d.panel!.recordPage()?.url()).toContain('/record.html');
    return s.d.panel!.recordPage()!;
  };
  const view = async () => (await s.ui('state')).body;
  return { ...s, ...sh, demo, page, submit, approve, ref, args, act, go, record, view, secrets, engineFor };
}
