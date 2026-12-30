import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseArgs } from '../../src/cli/args.js';
import { actionRequest, AGENT_COMMANDS, ERROR_CODES, HUMAN_COMMANDS, REPLIES } from '../../src/cli/main.js';
import type { ReplyField, ReplyFields } from '../../src/cli/replies.js';
import { parseCoverage } from '../../src/core/coverage.js';
import { parsePlan, STATES } from '../../src/core/plan.js';
import { validAction } from '../../src/daemon/requests.js';
import { isolateHome, tempDir } from '../daemon/helpers.js';
import { blocks, commandLines, coverageFormat, fixed, inline, notionReport, planFormat, rows, section, skill, SKILL_DIR, words } from './guide.js';

isolateHome();
const guides = { 'SKILL.md': skill, 'plan-format.md': planFormat, 'coverage-format.md': coverageFormat, 'notion-report.md': notionReport };
const header = /^---\n([\s\S]*?)\n---\n/.exec(skill)![1]!;
const field = (name: string): string => new RegExp(`^${name}: (.*)$`, 'm').exec(header)![1]!;

const agentNames = AGENT_COMMANDS.map((c) => c.name);
const humanNames = HUMAN_COMMANDS.map((c) => c.name);
/** 앞의 낱말들이 명령 이름의 앞부분이거나, 명령 이름이 낱말들의 앞부분인지 */
const covers = (given: string, name: string): boolean => `${name} `.startsWith(`${given} `) || `${given} `.startsWith(`${name} `);
/** 허용 설정에 적는 단위. plan submit과 plan wait은 plan 하나로 적는다 */
const AGENT_RULES = [...new Set(agentNames.map((n) => (n.startsWith('plan ') ? 'plan' : n)))];
const HUMAN_RULES = [...new Set(humanNames.map((n) => n.split(' ')[0]!))];
const code = (cell: string): string[] => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);

describe('지침의 모양', () => {
  it('머리말의 이름이 폴더 이름과 같고, 길이가 규격 안이다', () => {
    expect(field('name')).toBe(basename(SKILL_DIR));
    expect(field('name')).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(field('description').length).toBeLessThanOrEqual(1024);
    expect(field('description')).toMatch(/browser QA/);
    // 따옴표 없이 적은 YAML의 글을 깨는 것
    expect(field('description')).not.toMatch(/: | #|[<>]/);
    expect(skill.split('\n').length).toBeLessThan(500);
  });

  it('가리키는 파일이 모두 있고, 지침은 저장소에 하나뿐이다', () => {
    for (const [file, text] of Object.entries(guides)) {
      const base = file === 'SKILL.md' ? SKILL_DIR : join(SKILL_DIR, 'references');
      for (const [, to] of text.matchAll(/\]\(([^)]+)\)/g)) expect(existsSync(join(base, to!)), to).toBe(true);
    }
    const all = ['plugin', '.agents', '.claude-plugin', 'docs', 'src', 'demo'].flatMap((d) => readdirSync(d, { recursive: true, encoding: 'utf8' }).map((f) => join(d, f)));
    expect(all.filter((f) => basename(f) === 'SKILL.md')).toEqual([join(SKILL_DIR, 'SKILL.md')]);
  });
});

describe('지침의 규칙', () => {
  it('절이 정해진 순서로 있고, 모르는 절이 없다', () => {
    expect([...skill.matchAll(/^##+ .+$/gm)].map((m) => m[0])).toEqual([
      '## 언제나 지키는 것', '## 절대 하지 않는 것', '## 시작하기 전에', '## 순서', '### 1. 주행을 연다', '### 2. 계획서를 만든다', '### 3. 제출하고 승인을 기다린다',
      '### 4. 케이스를 하나씩 돈다', '### 5. 사람 차례를 청한다', '### 6. 끝낸다', '## 일시중지와 멈춤', '## 사람이 없는 주행', '## 막혔을 때', '## 범위 밖',
    ]);
  });

  // 끼워 넣은 문장이나 뜻이 뒤집힌 문장은 프로그램이 알아볼 수 없어, 글 전체를 고정한다
  it.each([['SKILL.md', 'skill'], ['references/plan-format.md', 'plan-format'], ['references/coverage-format.md', 'coverage-format'], ['references/notion-report.md', 'notion-report'], ['examples/demo-plan.json', 'demo-plan'], ['examples/demo-coverage.json', 'demo-coverage']])(
    '%s 전체가 고정한 글과 글자까지 같다', (file, copy) => expect(readFileSync(join(SKILL_DIR, file), 'utf8')).toBe(fixed(copy)));

  it('에이전트가 읽는 파일이 모두 고정돼 있다', () => {
    expect(readdirSync(SKILL_DIR, { recursive: true, encoding: 'utf8' }).filter((f) => /\.\w+$/.test(f)).sort()).toEqual(
      ['SKILL.md', 'examples/demo-coverage.json', 'examples/demo-plan.json', 'references/coverage-format.md', 'references/notion-report.md', 'references/plan-format.md']);
  });

  it('노션에 적는 지침은 특정한 연결의 도구 이름이나 실제 노션 주소를 적지 않는다', () => {
    for (const text of Object.values(guides)) expect(text).not.toMatch(/mcp__|notion-(?!report)[a-z]+|notion\.(so|site|com)/i);
  });

  it('사람용 명령은 하나도 빠짐없이 이름을 들어 금한다', () => {
    const line = section(skill, '절대 하지 않는 것').split('\n').find((l) => l.startsWith('- **사람용 명령을 실행하는 것.**'))!;
    expect(code(line).map((c) => c.replace(/^qav /, '')).sort()).toEqual([...HUMAN_RULES].sort());
  });

  it('사람이 없는 주행은 분명히 시켰을 때만 열고, 울타리 다섯과 끝내는 법, 이어 가는 법이 적혀 있다', () => {
    const text = section(skill, '사람이 없는 주행');
    for (const rule of ['분명히 시켰을 때만', '시킨 것이 아니다', '다음 주행까지 넓히지 않는다', '이 컴퓨터(', '비밀값을 넣지 못한다', '파일을 올리지 못한다', '사람이 꺼 두었으면', '`qav human`을 부르지 않는다', '가능한 한 `agent`', '통과로 세지 않는다', '다 돌면 `qav done`을 부른다', '같은 허락이다', '누르거나 넣지 못한다(`host`)', '`qav unattended on`을 실행해 달라고', '사람이 마지막 주행을 멈췄으면 열리지 않는다', '그 주행에서 돌릴 케이스만', '턴을 끝내지 않는다', '`browser_closed`나 `restarted`면 남은 케이스로 새 무인 주행을', '사람이 멈춘 것이므로 열지 않고', '`closed`로 답하고']) expect(text, rule).toContain(rule);
    expect([...text.matchAll(/^\d\. /gm)]).toHaveLength(5);
  });

  it('번호는 언제나 1부터 센다고 적혀 있다', () => {
    const counts = (text: string) => [...text.matchAll(/(\d+)부터 (?:센다|세)/g)].map((m) => m[1]);
    expect(counts(skill)).toEqual(['1', '1']);
    expect(counts(planFormat)).toEqual(['1']);
  });
});

/** 답의 속성과, 정해진 값의 이름 */
function vocabulary(fields: ReplyFields): string[] {
  return Object.entries(fields).flatMap(([name, f]: [string, ReplyField]) => [name, ...Object.keys(f.values ?? {}), ...vocabulary(f.fields ?? {})]);
}

// 지침이 실제 명령과 어긋나면 에이전트가 주행 도중에 막힌다
describe('지침과 실제 명령', () => {
  const uploadDir = tempDir();
  writeFileSync(join(uploadDir, 'a.txt'), '올릴 것');
  /** 옵션마다 지침에 적는 자리의 이름과, 거기에 채울 값 */
  const PLACES: Record<string, Record<string, string>> = {
    case: { '케이스 id': '1' }, step: { '할 일의 번호': '1' }, say: { '무엇을 하는지 한 문장': '합니다' }, url: { 주소: 'http://127.0.0.1/' },
    ref: { '요소 번호': 'e12' }, text: { 글: '글', '고를 글': '글', '그 글': '글' }, secret: { '비밀값의 이름': 'demo-password' }, key: { 'Enter 같은 키': 'Enter' },
    file: { '파일 경로': join(uploadDir, 'a.txt') }, tab: { '탭 번호': '0' }, expect: { '기대 결과의 번호': '1', 문장: '됩니다' },
    verdict: { 'pass|fail': 'pass' }, reason: { '무엇을 보고 그렇게 판단했는지': '보았음', '확인하지 못한 까닭': '볼 수 없음' }, name: { '주행 이름': '연습' }, hosts: { '호스트,호스트': 'a.example,b.example' },
    profile: { '프로필 이름': 'demo' }, account: { '계정 이름': 'demo' }, 'upload-dir': { 폴더: uploadDir }, notion: { 주소: 'https://notes.example/p' }, coverage: { '범위 목록 파일': 'qav-coverage.json' },
    unplanned: { 이유: '안내 창' }, note: { 까닭: '막힘' }, timeout: { 초: '30' },
  };
  const ARGUMENTS: Record<string, string> = { '계획서 파일': 'plan.json', '케이스 id': '1', '사람이 할 일 한 문장': '눌러 주세요' };
  /** 옵션에 그 옵션의 자리가 적혀 있는지 보며 채운다 */
  const fill = (line: string): string[] => {
    const raw = words(line).slice(1);
    return raw.map((w, i) => {
      const place = /^<(.*)>$/.exec(w)?.[1];
      if (place === undefined) return w;
      const before = raw[i - 1]!;
      const value = before.startsWith('--') ? PLACES[before.slice(2)]?.[place] : ARGUMENTS[place];
      expect(value, `${line}: ${before} ${w}`).toBeDefined();
      return value!;
    });
  };
  /** 명령의 인자 해석과, act이면 데몬의 검사까지 지나는지 */
  const accept = (args: string[]): ReturnType<typeof parseArgs> => {
    const parsed = parseArgs(args);
    const shown = args.join(' ');
    expect(parsed.human, shown).toBe(false);
    for (const [name, option] of Object.entries(parsed.command.options ?? {})) {
      const values = option.value ?? '';
      if (/^[a-z]+(\|[a-z]+)+$/.test(values)) for (const v of parsed.all(name)) expect(values.split('|'), shown).toContain(v);
    }
    if (parsed.command.name === 'act') validAction(actionRequest(parsed), 1, uploadDir);
    return parsed;
  };

  it.each(Object.entries(guides))('%s: 실행하라고 적은 명령은 모두 실제 qav와 데몬이 받아들이는 에이전트용 명령이다', (_file, text) => {
    for (const line of commandLines(text)) {
      expect(line).toMatch(/^qav /);
      accept(fill(line));
    }
  });

  it('에이전트용 명령과 액션의 종류가 하나도 빠지지 않았다', () => {
    const lines = commandLines(skill).map((l) => parseArgs(words(l).slice(1)));
    // status는 순서에 들지 않고 본문에서 부른다
    expect(new Set([...lines.map((p) => p.command.name), 'status'])).toEqual(new Set(agentNames));
    expect(new Set(lines.filter((p) => p.command.name === 'act').map((p) => p.argument))).toEqual(new Set(AGENT_COMMANDS.find((c) => c.name === 'act')!.argument!.split('|')));
    expect(inline(skill)).toContain('qav status');
  });

  it.each(Object.entries(guides))('%s: 본문에 든 명령과 옵션이 모두 실제로 있고, 값까지 적은 것은 그 명령에 붙이면 받아들인다', (_file, text) => {
    const base: Record<string, string> = Object.fromEntries(commandLines(skill).map((l) => [parseArgs(words(l).slice(1)).command.name, l]));
    base.act = commandLines(skill).find((l) => l.startsWith('qav act click'))!;
    for (const span of inline(text)) {
      if (span.startsWith('qav ')) {
        const name = words(span).slice(1).filter((w) => !w.startsWith('-')).join(' ');
        expect([...agentNames, ...humanNames].some((n) => covers(name, n)), span).toBe(true);
      }
      if (!span.startsWith('--')) continue;
      const [option, ...rest] = words(span);
      const owners = AGENT_COMMANDS.filter((c) => Object.hasOwn(c.options ?? {}, option!.slice(2)));
      expect(owners.length, span).toBeGreaterThan(0);
      if (rest.length === 0) continue;
      for (const c of owners) {
        // 계획 밖의 액션이면 --step 대신 --unplanned를 적는다
        const line = option === '--unplanned' ? base[c.name]!.replace(/ --step <[^>]+>/, '') : base[c.name]!;
        if (!parseArgs(fill(line)).all(option!.slice(2)).length) accept(fill(`${line} ${span}`));
      }
    }
  });

  const planWords = ['title', 'cases', 'id', 'source', 'steps', 'expectations', 'text', 'verify', 'how', 'basis', 'kind', 'value', 'pattern', 'role', 'name', 'state', 'url', 'program', 'agent', 'human', ...STATES];
  const roles = ['button', 'textbox', 'checkbox', 'link', 'heading', 'text'];
  const identifiers = (text: string): string[] => inline(text).filter((s) => /^[a-z]+([A-Z_][A-Za-z]*)*$/.test(s));

  it('본문에 이름을 든 속성, 값, 코드가 모두 실제 목록에 있다', () => {
    const known = new Set([...Object.values(REPLIES).flatMap((r) => vocabulary(r)), ...Object.keys(ERROR_CODES), 'code', 'message', 'qav', 'sleep', 'echo', 'date', 'null', 'false', 'localhost', 'http', 'https', 'prompt', 'beforeunload', 'confirm', ...AGENT_COMMANDS.find((c) => c.name === 'act')!.argument!.split('|'), ...planWords, ...roles]);
    for (const word of identifiers(skill)) expect([...known], word).toContain(word);
    // 노션에 적는 지침은 qav report의 답만 본다
    for (const word of identifiers(notionReport)) expect([...vocabulary(REPLIES.report), 'qav'], word).toContain(word);
    for (const word of identifiers(planFormat)) expect([...planWords, ...roles], word).toContain(word);
    for (const word of identifiers(coverageFormat)) expect(['name', 'title', 'source', 'areas', 'cases', 'id'], word).toContain(word);
  });

  it.each([
    ['3. 제출하고', REPLIES['plan wait'], ['qav']],
    ['5. 사람 차례를', REPLIES.human, []],
    ['6. 끝낸다', { ...REPLIES.done, ...REPLIES.report }, ['null']],
  ] as const)('"%s" 절의 속성과 값은 그 명령의 답에 있는 것뿐이다', (title, reply, more) => {
    const text = section(skill, title);
    for (const word of identifiers(text)) expect([...vocabulary(reply), ...more], word).toContain(word);
    for (const span of inline(text).filter((s) => s.startsWith('{"status"'))) {
      for (const [name, value] of Object.entries(JSON.parse(span) as Record<string, string>)) {
        expect(Object.keys((reply as ReplyFields)[name]?.values ?? {}), span).toContain(value);
      }
    }
  });

  it('답을 풀이한 표에 실제 값이 빠짐없이 있고, 없는 값은 없다', () => {
    const first = (text: string, head: string): string[] => rows(text, head).flatMap((r) => code(r[0]!)).sort();
    const keys = (f: ReplyField): string[] => Object.keys(f.values!).sort();
    const before = section(skill, '시작하기 전에');
    expect(first(before, '`state`')).toEqual(keys(REPLIES.status.state));
    expect(first(before, '`phase`')).toEqual(keys(REPLIES.status.phase));
    expect(first(section(skill, '3. 제출하고'), '`status`')).toEqual(keys(REPLIES['plan wait'].status));
    const { ok, error, url, ...notable } = REPLIES.act;
    expect(first(section(skill, '4. 케이스를'), '속성')).toEqual([...Object.keys(notable), 'truncated'].sort());
    expect(first(section(skill, '막혔을 때'), '`code`')).toEqual(Object.keys(ERROR_CODES).sort());
  });

  it('사람 차례를 이어받는 법에 status가 주는 청의 자리와 답한 표시가 있다', () => {
    const table = Object.fromEntries(rows(section(skill, '시작하기 전에'), '`phase`').map(([phase, todo]) => [code(phase!)[0], todo!]));
    const { case: id, step } = REPLIES.status.humanPlan.fields;
    expect([id.summary, step.summary].join()).toMatch(/--case.*--step/);
    for (const word of ['humanAsk', 'humanPlan', '--case', '--step']) expect(code(table.human_turn!), word).toContain(word);
    expect(code(table.running!)).toContain('humanAnswered');
    // 일시중지 절은 읽으라고 하기 전에 답부터 받으라고 한다
    const paused = section(skill, '일시중지와 멈춤');
    const [answer, reread] = [paused.indexOf('`humanAnswered`'), paused.indexOf('`running`이면 `qav snapshot`')];
    expect(answer).toBeGreaterThan(-1);
    expect(reread).toBeGreaterThan(answer);
    expect(paused.slice(answer, reread)).toContain('`qav human`');
  });

  it('프로그램이 견줄 수 없었던 까닭과 그림을 남기지 못한 까닭을 빠짐없이 풀이한다', () => {
    const text = section(skill, '4. 케이스를');
    for (const word of ['cause', 'screenshotSkipped', ...Object.keys(REPLIES.check.cause.values), ...Object.keys(REPLIES.check.screenshotSkipped.values)]) expect(inline(text), word).toContain(word);
  });

  it('다 보이지 않았다는 답의 값을 빠짐없이 풀이하고, 미확인으로 남기는 모양을 적었다', () => {
    const text = section(skill, '4. 케이스를');
    for (const value of Object.keys({ ...REPLIES.check.clipped.values, ...REPLIES['case end'].clipped.values })) expect(inline(text), value).toContain(value);
    expect(commandLines(skill).filter((l) => l.includes('--verdict unchecked'))).toHaveLength(1);
  });

  it('coverage-format.md의 JSON과 본보기 범위 목록은 실제 검사를 지나고, 본보기 계획서의 케이스를 같은 id와 제목으로 담는다', () => {
    const jsons = blocks(coverageFormat, 'json').map((b) => JSON.parse(b) as unknown);
    expect(jsons).toHaveLength(1);
    parseCoverage(jsons[0]);
    const listed = parseCoverage(JSON.parse(readFileSync(join(SKILL_DIR, 'examples/demo-coverage.json'), 'utf8'))).areas.flatMap((a) => a.cases);
    const plan = parsePlan(JSON.parse(readFileSync(join(SKILL_DIR, 'examples/demo-plan.json'), 'utf8')));
    for (const c of plan.cases) expect(listed).toContainEqual({ id: c.id, title: c.title });
    // 계획서에 없는 케이스가 있어야 "안 돌림"이 보인다
    expect(listed.length).toBeGreaterThan(plan.cases.length);
  });

  it('돌릴 케이스를 열기 전에 목록과 맞춰 보고, 연 뒤에 목록에 없는 케이스를 찾았을 때의 두 길이 적혀 있다', () => {
    const before = skill.slice(0, skill.indexOf('## 순서'));
    for (const rule of ['`qav start` 전에 맞춰 보고', '써도 되는지 묻는다']) expect(before, rule).toContain(rule);
    const text = section(skill, '2. 계획서를 만든다');
    for (const rule of ['겹치지 않는 새 `id`', '"범위 목록에 없는 케이스"로 남는다', '[멈춤]을 누르고', '`qav start`로 새로 연다']) expect(text, rule).toContain(rule);
    expect(section(skill, '1. 주행을 연다')).toContain('스스로 찾은 파일은 사람이 써도 된다고 한 뒤에');
  });

  it('범위 목록은 사람이 준 것만 쓰고, 빈 곳을 줄이려고 고치지 않는다고 적혀 있다', () => {
    const text = section(skill, '2. 계획서를 만든다') + section(skill, '1. 주행을 연다');
    for (const rule of ['사람이 준 파일만', '`id`와 제목을 그대로', '목록의 `id`로 끼워 넣지', '시켰을 때만', '빼지 않는다']) expect(text, rule).toContain(rule);
  });

  it('plan-format.md의 JSON은 모두 실제 검사를 지나고, 표와 목록이 받아들이는 것과 같다', () => {
    const [whole, ...hows] = blocks(planFormat, 'json').map((b) => JSON.parse(b) as Record<string, unknown>);
    parsePlan(whole);
    const check = (expectation: object) => parsePlan({ title: '연습', cases: [{ id: '1', title: '연습', steps: ['열기'], expectations: [{ text: '보임', ...expectation }] }] });
    for (const how of hows) check({ verify: 'program', how });
    expect(hows.map((h) => h.kind)).toEqual(['text', 'url', 'state']);

    const table = rows(planFormat, '`verify`');
    expect(table.map((r) => code(r[0]!)[0])).toEqual(['program', 'agent', 'human']);
    for (const [verify, extra] of table) {
      const names = code(extra!);
      check({ verify: code(verify!)[0], ...Object.fromEntries(names.map((n) => [n, n === 'how' ? hows[0] : '근거'])) });
    }
    const states = code(/^역할과 이름이 맞는 요소의 상태를 본다\. `state`는 (.*) 가운데 하나다/m.exec(planFormat)![1]!);
    expect(states).toEqual([...STATES, 'value=…']);
    for (const state of code(planFormat).filter((s) => s.startsWith('value='))) check({ verify: 'program', how: { kind: 'state', role: 'textbox', name: '이름', state } });
  });
});

describe('허용하는 명령', () => {
  const guide = readFileSync('docs/agents.md', 'utf8');
  const bash = (names: string[]): string[] => names.map((n) => `Bash(qav ${n} *)`);

  it('스킬의 allowed-tools는 에이전트용 명령 열한 개뿐이다', () => {
    expect(AGENT_RULES).toHaveLength(11);
    expect(field('allowed-tools')).toBe(bash(AGENT_RULES).join(' '));
  });

  it('Claude Code의 예시는 에이전트용만 허용하고 사람용은 모두 거절하며, 다른 설정은 없다', () => {
    const [settings, ...rest] = blocks(guide, 'json');
    expect(rest).toEqual([]);
    expect(JSON.parse(settings!)).toEqual({ permissions: { allow: bash(AGENT_RULES), deny: bash(HUMAN_RULES) } });
  });

  it('Codex의 예시도 그렇고, 정해진 모양의 규칙 셋 말고는 아무것도 없다', () => {
    const [block, ...rest] = blocks(guide, 'python');
    expect(rest).toEqual([]);
    const RULE = /^prefix_rule\(\n {4}pattern = (\[.*\]),\n {4}decision = "(\w+)",\n {4}justification = ".*",\n(?: {4}match = (\[.*\]),\n {4}not_match = (\[.*\]),\n)?\)\n/gm;
    expect(block!.replace(RULE, '')).toBe('');
    const rules = [...block!.matchAll(RULE)].map((m) => {
      const [first, ...parts] = JSON.parse(m[1]!) as (string | string[])[];
      expect(first).toBe('qav');
      const names = parts.reduce<string[]>((heads, part) => heads.flatMap((h) => [part].flat().map((p) => `${h} ${p}`.trim())), ['']);
      const starts = (c: string): boolean => names.some((n) => `${c} `.startsWith(`qav ${n} `));
      for (const c of JSON.parse(m[3] ?? '[]') as string[]) expect(starts(c), c).toBe(true);
      for (const c of JSON.parse(m[4] ?? '[]') as string[]) expect(starts(c), c).toBe(false);
      return { names, decision: m[2] };
    });
    expect(rules).toHaveLength(3);
    const named = (decision: string): string[] => rules.filter((r) => r.decision === decision).flatMap((r) => r.names).sort();
    expect(named('allow')).toEqual([...AGENT_RULES].sort());
    expect(named('forbidden')).toEqual([...HUMAN_RULES].sort());
  });

  it('문서에 적힌 qav 명령을 실제 qav가 받아들인다', () => {
    const lines = commandLines(guide).filter((l) => /^qav [a-z]/.test(l));
    expect(lines).toEqual(['qav secret set demo-password --host 127.0.0.1']);
    for (const l of lines) parseArgs(words(l).slice(1));
    const spans = inline(guide).filter((s) => /^qav [a-z]/.test(s));
    expect(spans.length).toBeGreaterThan(4);
    for (const span of spans) parseArgs([...words(span).slice(1), '--help']);
  });

  it('사람이 그대로 붙여 넣을 설치와 확인 명령은 정해 둔 것뿐이다', () => {
    expect(blocks(guide, 'sh').flatMap((b) => b.trimEnd().split('\n'))).toEqual([
      'git clone https://github.com/hyeondxo/QA-Agent-Visualizer.git', 'cd QA-Agent-Visualizer', 'npm ci', 'npm run build', 'npm install -g .', 'qav --version',
      "npm install -g 'git+https://github.com/hyeondxo/QA-Agent-Visualizer.git#<40자 커밋 번호>'",
      'qav secret set demo-password --host 127.0.0.1',
      "claude plugin marketplace add 'hyeondxo/QA-Agent-Visualizer#main'", 'claude plugin install qav@qa-agent-visualizer',
      'claude plugin marketplace update qa-agent-visualizer', 'claude plugin update qav@qa-agent-visualizer',
      'mkdir -p ~/.agents/skills', 'cp -R plugin/skills/qav-browser-qa ~/.agents/skills/',
      'codex plugin marketplace add hyeondxo/QA-Agent-Visualizer --ref main', 'codex plugin add qav@qa-agent-visualizer',
      'codex execpolicy check --pretty --rules ~/.codex/rules/default.rules -- qav snapshot',
      'codex execpolicy check --pretty --rules ~/.codex/rules/default.rules -- qav secret list',
    ]);
    // 언어를 적지 않은 코드 블록으로 비켜 가지 못하게 한다
    expect(blocks(guide)).toHaveLength(blocks(guide, 'sh').length + 2);
    expect(inline(guide).filter((s) => /^(claude|codex|git|npm|npx|curl|sh|sudo) /.test(s))).toEqual([
      'git pull', 'npm ci', 'npm run build', 'claude --plugin-dir ./plugin', 'sh -c', 'npm install -g .', 'claude plugin validate --strict',
    ]);
  });

  it('묻지 않게 하는 넓은 설정을 권하지 않는다', () => {
    expect(guide).not.toMatch(/bypass|dangerously|danger-full-access|dontAsk|yolo|full-auto|approval_policy|sandbox_mode|--allowedTools|--permission-mode/i);
    // 넓은 규칙은 쓰지 말라고 할 때 한 번만 나온다
    expect(guide.match(/Bash\((?:qav )?\*\)/g)).toEqual(['Bash(qav *)']);
    expect(guide).toContain('- **`Bash(qav *)` 한 줄로 열지 않습니다.** 사람용 명령까지 열립니다.');
  });
});
