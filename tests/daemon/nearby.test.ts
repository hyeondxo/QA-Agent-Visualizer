import { describe, expect, it } from 'vitest';
import { closestLine } from '../../src/daemon/trim.js';
import { cpuTimer } from '../core/cpu.js';
import { approved, isolateHome, recorded, SECRET } from './helpers.js';

isolateHome();

describe('찾는 글과 비슷한 줄', () => {
  it.each([
    ['결제 금액: 24,000원', '설정\n예상 결제: 24,000원\n결제  금액: 24,012원\n도움말', '결제 금액: 24,012원'],
    ['환영합니다', '로그인\n이메일', undefined],
    ['환영합니다', '환불', undefined],
    ['가나다라', '가나마\n앞 가나다 뒤', '앞 가나다 뒤'],
    ['가', '나', undefined],
  ])('%s', (want, text, line) => expect(closestLine(want, text)).toBe(line));

  it('긴 화면에서도 바로 끝난다', () => {
    const text = Array.from({ length: 50_000 }, (_, i) => `줄 ${i} ${'가'.repeat(15)}`).join('\n');
    const spent = cpuTimer();
    closestLine('가'.repeat(4000), text);
    expect(spent()).toBeLessThan(1000);
  });
});

it('실패한 확인의 실제 값에 비슷한 줄이 붙고, 줄에 걸친 비밀값과 주소의 토큰은 가려진다', async () => {
  const { run, engine, secrets } = approved();
  secrets.set('split', '4111111111111111', []);
  engine.checkResult = { ok: false, actual: '없음', text: `환영합니 ${SECRET} 4111 1111\n1111 1111 http://127.0.0.1/?token=abc` };
  const r = await run.check('1', 0);
  expect(r).toMatchObject({ verdict: 'fail', actual: expect.stringContaining('없음. 가장 비슷한 줄: 환영합니 ‹qa-password›') });
  expect(recorded()).not.toMatch(/S3cret|4111|token=abc/);
});

it('화면의 글이 너무 길어 가릴 수 없으면 비슷한 줄 없이 판정만 남긴다', async () => {
  const { run, engine } = approved();
  engine.checkResult = { ok: false, actual: '없음', text: '환영합니 '.repeat(300_000) };
  expect(await run.check('1', 0)).toEqual({ verdict: 'fail', judge: 'program', actual: '없음' });
});
