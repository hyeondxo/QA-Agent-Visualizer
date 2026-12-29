import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard'], { encoding: 'utf8' }).split('\n').filter((f) => f && !/\.png$/.test(f) && existsSync(f)); // 지웠지만 아직 커밋하지 않은 것은 뺀다

/** 낱말의 목록을 저장소에 적지 않으려고 환경 변수로 받는다. 비어 있으면 돌지 않는다 */
const words = (process.env.QAV_FORBIDDEN_WORDS ?? '').split(',').map((w) => w.trim()).filter(Boolean);
it.runIf(words.length > 0)('저장소의 글에 금지한 낱말이 없다', () => {
  for (const f of files) {
    const text = readFileSync(f, 'utf8').toLowerCase();
    for (const w of words) expect(text.includes(w.toLowerCase()), f).toBe(false);
  }
});

it('저장소의 글에 이 컴퓨터의 사용자 폴더 경로가 없다', () => {
  for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toMatch(/\/(?:Users|home)\/(?!me\b|you\b)[a-z][\w.-]+\//i);
});
