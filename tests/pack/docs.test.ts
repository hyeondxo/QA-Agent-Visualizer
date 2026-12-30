import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { parseArgs } from '../../src/cli/args.js';
import { commandLines, inline, rows, words } from './guide.js';

const read = (file: string): string => readFileSync(file, 'utf8');
const ui = readdirSync('src/ui', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => read(join('src/ui', f))).join('\n');
/** GitHub이 제목에 붙이는 자리 이름 */
const anchor = (title: string): string => title.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-');

it.each(['README.md', 'docs/first-run.md', 'docs/feedback.md', 'docs/requirements-trail.md', 'docs/agents.md', 'docs/design.md', 'docs/known-limits.md'])('%s가 가리키는 파일과 제목이 있다', (file) => {
  for (const [, to, at] of read(file).matchAll(/\]\((?!https?:)([^)#]*)#?([^)]*)\)/g)) {
    const target = to ? join(dirname(file), to) : file;
    expect(existsSync(target), to).toBe(true);
    if (at) expect([...read(target).matchAll(/^#+ (.+)$/gm)].map((m) => anchor(m[1]!)), at).toContain(at);
  }
});

it('처음 해 보는 순서의 명령과 버튼이 실제로 있다', () => {
  const text = read('docs/first-run.md');
  const lines = commandLines(text.replace(/^ {3}/gm, ''));
  expect(lines).toEqual(['qav secret set demo-password --host 127.0.0.1', 'qav demo']);
  for (const line of lines) parseArgs(words(line).slice(1));
  for (const span of inline(text).filter((s) => /^qav [a-z]/.test(s))) parseArgs([...words(span).slice(1), '--help']);
  const buttons = [...text.matchAll(/(?<!\])\[([^\]\n]+)\](?!\()/g)].map((m) => m[1]!);
  expect(buttons.length).toBeGreaterThan(10);
  for (const b of buttons) expect(ui, b).toContain(`'${b}'`);
});

it('요구의 표는 써 보기 전에는 의견과 고친 것이 비어 있고, 양식이 요구를 모두 묻는다', () => {
  const trail = rows(read('docs/requirements-trail.md'), '요구');
  expect(trail).toHaveLength(3);
  for (const row of trail) expect(row.slice(2)).toEqual(['(사용 뒤에 적음)', '(사용 뒤에 적음)']);
  expect(rows(read('docs/feedback.md'), '물음').map((r) => r[0])).toEqual([
    '전체 범위 가운데 어디를 돌렸고 어디가 비었는지 보였는가', '실패한 것을 바로 찾아 무엇이 틀렸는지 볼 수 있었는가',
    '도는 것을 지켜보다가 생각과 다를 때 멈출 수 있었는가', '색과 모양만 보고 정상인지 알 수 있었는가',
  ]);
});

it('README의 명령, 옵션, 오류 코드가 실제 qav와 같다', async () => {
  const { AGENT_COMMANDS, ERROR_CODES } = await import('../../src/cli/main.js');
  const text = read('README.md');
  expect(rows(text, '코드').map((r) => [r[0], r[1]])).toEqual(Object.entries(ERROR_CODES).map(([code, meaning]) => [`\`${code}\``, meaning]));
  for (const c of AGENT_COMMANDS) for (const name of Object.keys(c.options ?? {})) expect(text, `${c.name} --${name}`).toContain(`--${name}`);
});
