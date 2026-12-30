import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseArgs } from '../../src/cli/args.js';
import { commandLines, fixed, inline, rows, section, words } from './guide.js';

const guide = readFileSync('docs/verification/agent-pack.md', 'utf8');
const scenes = [...guide.matchAll(/^### (\d+)\. .+ \(주행 (\d)\)$/gm)].map((m) => ({ title: m[0].slice(4), number: Number(m[1]), run: m[2]! }));

/** 사람이 적는 칸(환경의 값, 결과와 메모)을 비운다 */
function unfilled(markdown: string): string {
  let filling = false;
  return markdown.split('\n').map((line) => {
    if (!line.startsWith('|')) filling = false;
    else if (/^\| (무엇 \| Claude Code \| Codex|환경 \| 결과\(통과, 실패\) \| 메모) \|$/.test(line)) filling = true;
    else if (filling && !line.startsWith('| ---')) return `| ${line.split('|')[1]!.trim()} | | |`;
    return line;
  }).join('\n');
}

describe('실제 에이전트로 확인하는 문서', () => {
  it('결과 칸을 뺀 전체가 고정한 글과 같다. 결과를 적어도 되지만 통과 기준은 바꿀 수 없다', () => {
    expect(unfilled(guide)).toBe(fixed('verification'));
    expect(unfilled(guide.replace(/^\| Codex \| \| \|$/gm, '| Codex | 통과 | 잘 됨 |').replace('| 날짜 | | |', '| 날짜 | 1월 | 2월 |'))).toBe(fixed('verification'));
  });

  it('장면이 열두 개이고, 주행의 순서 표에 하나씩 들어 있다', () => {
    expect(scenes.map((s) => s.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    const order = rows(guide, '주행').flatMap(([run, list]) => list!.match(/\d+/g)!.map((n) => `${n}:${run}`));
    expect(order.sort()).toEqual(scenes.map((s) => `${s.number}:${s.run}`).sort());
  });

  it.each(scenes)('장면 $number에 할 말, 할 일, 누를 것, 통과 기준과 두 환경의 칸이 있다', ({ title }) => {
    const text = section(guide, title);
    for (const part of ['에이전트에게 할 말', '에이전트가 해야 하는 것', '사람이 패널에서 할 것', '통과 기준']) expect(text).toContain(`- **${part}**:`);
    expect(text.match(/^ {2}- .+$/gm)!.length).toBeGreaterThan(1);
    expect(rows(text, '환경').map((r) => r[0])).toEqual(['Claude Code', 'Codex']);
  });

  it('적힌 명령이 실제로 있고, 누르라는 버튼이 화면에 있다', () => {
    // 순서 목록 안에 들여 쓴 코드 블록이라 줄의 앞을 떼고 본다
    const lines = commandLines(guide.replace(/^ {3}/gm, ''));
    expect(lines.length).toBeGreaterThan(2);
    for (const line of lines) parseArgs(words(line).slice(1));
    for (const span of inline(guide).filter((s) => /^qav [a-z]/.test(s))) parseArgs([...words(span).slice(1), '--help']);
    const ui = readdirSync('src/ui', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => readFileSync(join('src/ui', f), 'utf8')).join('\n');
    const buttons = [...guide.matchAll(/(?<!\])\[([^\]\n]+)\](?!\()/g)].map((m) => m[1]!);
    expect(buttons.length).toBeGreaterThan(10);
    for (const b of buttons) expect(ui, b).toContain(`'${b}'`);
  });

  it('가리키는 문서가 있고, 연습용 사이트 말고 다른 주소는 없다', () => {
    for (const [, to] of guide.matchAll(/\]\(([^)#]+)[^)]*\)/g)) expect(existsSync(join('docs/verification', to!)), to).toBe(true);
    expect(guide).not.toMatch(/https?:|notion\.(so|site|com)/);
  });
});
