import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { parseArgs } from '../../src/cli/args.js';
import { parseCoverage } from '../../src/core/coverage.js';
import { parsePlan } from '../../src/core/plan.js';
import { AUTO, CALL, CHECK, firstScreen, FOLD } from '../e2e/holdem.js';
import { blocks, commandLines, inline, rows, words } from './guide.js';

const README = 'examples/holdem/README.md';
const DEMO = 'docs/demos/holdem.md';
const read = (file: string): string => readFileSync(file, 'utf8');
const plan = parsePlan(JSON.parse(read('examples/holdem/plan.json')));

it('예시 계획서는 제출할 수 있는 모양이고, 설명의 표와 케이스와 확인하는 쪽의 수가 같다', () => {
  const NAMES = { program: '프로그램', agent: '에이전트', human: '사람' };
  const COUNTS = ['', '하나', '둘', '셋'];
  expect(rows(read(README), '케이스').map((r) => [r[0], r[2]])).toEqual(plan.cases.map((c) => {
    const of = (v: keyof typeof NAMES) => c.expectations.filter((x) => x.verify === v).length;
    const kinds = (['program', 'agent', 'human'] as const).filter((v) => of(v) > 0);
    return [c.id, c.expectations.length === 1 ? NAMES[kinds[0]!] : kinds.map((v) => `${NAMES[v]} ${COUNTS[of(v)]}`).join(', ')];
  }));
});

it('예시 범위 목록은 계획서의 케이스를 같은 id와 제목으로 담고, 더한 케이스는 설명의 표에 있는 것과 같다', () => {
  const list = parseCoverage(JSON.parse(read('examples/holdem/coverage.json')));
  const cases = list.areas.flatMap((a) => a.cases);
  for (const c of plan.cases) expect(cases).toContainEqual({ id: c.id, title: c.title });
  const extra = cases.filter((c) => !plan.cases.some((p) => p.id === c.id));
  expect(extra.length).toBeGreaterThan(2);
  expect(rows(read(README), '계획서에 없는 케이스').map((r) => [r[0], r[1]])).toEqual(extra.map((c) => [c.id, c.title]));
  // 사람이 볼 수가 문서에도 같게 적혀 있다
  expect(read(DEMO)).toContain(`${cases.length}개 가운데 ${plan.cases.length}개`);
  expect(read(DEMO)).toContain(`안 돌림 ${extra.length}`);
});

it.each([[README, 0, 1], [DEMO, 2, 0]])('%s에 적힌 명령, 버튼, 가리키는 파일이 실제로 있다', (file, lineCount, spanCount) => {
  const text = read(file);
  // 하나도 찾지 못했는데 통과하지 않게 수를 함께 본다
  const lines = commandLines(text.replace(/^ {3}/gm, ''));
  expect(lines).toHaveLength(lineCount);
  for (const line of lines) parseArgs(words(line).slice(1));
  const spans = inline(text).filter((s) => /^qav [a-z]/.test(s));
  expect(spans.length).toBeGreaterThanOrEqual(spanCount);
  for (const span of spans) parseArgs([...words(span).slice(1), '--help']);
  for (const [, to] of text.matchAll(/\]\((?!https:)([^)#]+)[^)]*\)/g)) expect(existsSync(join(dirname(file), to!)), to).toBe(true);
  const ui = readdirSync('src/ui', { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => read(join('src/ui', f))).join('\n');
  /** 게임의 탭 */
  const GAME = ['바로 시작', '새 토너먼트'];
  const buttons = [...text.matchAll(/(?<!\])\[([^\]\n]+)\](?!\()/g)];
  expect(buttons.length).toBeGreaterThan(1);
  for (const [, name] of buttons) if (!GAME.includes(name!)) expect(ui, name).toContain(`'${name}'`);
});

it('문서와 계획서에 진짜 방의 주소가 없다', () => {
  for (const file of [README, DEMO, 'examples/holdem/plan.json', 'examples/holdem/coverage.json']) expect(read(file), file).not.toMatch(/\/t\/[A-Za-z0-9]/);
});

it('설명에 적힌 버튼의 이름을 시험이 내 차례와 아닌 것으로 바르게 가른다', () => {
  const [mine, others] = rows(read(README), '화면에 있는 버튼').map((r) => [...r[0]!.matchAll(/`([^`]+)`/g)].map((m) => m[1]!));
  expect(mine!.map((name) => [CALL, FOLD, CHECK].filter((p) => p.test(name)).length)).toEqual([1, 1, 1, 1]);
  expect(mine).toContain('F2 콜 (올인) 1,234');
  expect(others!.length).toBe(3);
  for (const name of others!) for (const p of [CALL, FOLD, CHECK]) expect(name).not.toMatch(p);
  for (const line of ['시연: 폴드 (시간 초과)', '시연: 폴드 (자리 비움)']) expect(line).toMatch(AUTO);
  expect('시연: 폴드').not.toMatch(AUTO);
});

it('시험은 게임의 첫 화면 주소만 받고, 거절할 때 받은 주소를 되풀이하지 않는다', () => {
  expect(firstScreen('http://127.0.0.1:8080/').hostname).toBe('127.0.0.1');
  expect(firstScreen('http://127.0.0.1:8080').href).toBe('http://127.0.0.1:8080/');
  for (const path of ['t/ABC', 't/ABC#madeup', '#madeup', '?a=madeup', '#', 'x/']) {
    expect(() => firstScreen(`http://127.0.0.1:8080/${path}`)).toThrow(/^(?!.*(madeup|127|ABC)).*첫 화면 주소만/);
  }
  expect(() => firstScreen('madeup')).toThrow(/^(?!.*madeup)/);
});

it('게임을 켜고 끄는 명령 앞에 이미 떠 있는 게임을 건드리지 말라는 말이 있다', () => {
  const text = read(DEMO);
  expect(blocks(text.replace(/^ {3}/gm, ''), 'sh').filter((b) => /docker/.test(b))).toEqual(['POKER_HAND_PAUSE_MS=45000 docker compose up -d --wait\n']);
  expect(text.indexOf('**떠 있으면 아래 명령을 실행하지 않고**')).toBeGreaterThan(0);
  expect(text.indexOf('**떠 있으면 아래 명령을 실행하지 않고**')).toBeLessThan(text.indexOf('docker compose up'));
  expect(text).toMatch(/\*\*이 순서에서 직접 켠 경우에만\*\*.*docker compose down/);
});
