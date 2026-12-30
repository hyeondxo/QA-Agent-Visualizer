import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const claude = json('plugin/.claude-plugin/plugin.json');
const portable = json('plugin/plugin.json');
const claudeMarket = json('.claude-plugin/marketplace.json');
const codexMarket = json('.agents/plugins/marketplace.json');

it('두 선언의 이름과 버전이 같고, 버전은 package.json과 같다', () => {
  for (const m of [claude, portable]) expect(m).toMatchObject({ name: 'qav', version: json('package.json').version, license: json('package.json').license });
  expect(portable.description).toBe(claude.description);
});

it('선언에는 소개만 있고, 스스로 실행되는 것을 적지 않는다', () => {
  const about = ['name', 'version', 'description', 'author', 'homepage', 'repository', 'license', 'keywords'];
  expect(Object.keys(claude).sort()).toEqual([...about, 'displayName'].sort());
  expect(Object.keys(portable).sort()).toEqual([...about, '$schema'].sort());
});

it('마켓플레이스는 저장소 안의 plugin 폴더를 가리킨다', () => {
  expect(claudeMarket).toMatchObject({ name: 'qa-agent-visualizer', owner: { name: expect.any(String) }, plugins: [{ name: claude.name, source: './plugin' }] });
  expect(codexMarket).toMatchObject({
    name: claudeMarket.name,
    plugins: [{ name: portable.name, source: { source: 'local', path: './plugin' }, policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' }, category: expect.any(String) }],
  });
});

it('plugin 폴더에는 지침과 선언뿐이다', () => {
  // hooks, MCP 설정, 실행 파일, package.json이 들어오면 설치한 사람의 컴퓨터에서 무언가가 돌 수 있다
  const files = readdirSync('plugin', { recursive: true, encoding: 'utf8' }).filter((f) => !lstatSync(join('plugin', f)).isDirectory());
  expect(files.sort()).toEqual([
    '.claude-plugin/plugin.json',
    'plugin.json',
    'skills/qav-browser-qa/SKILL.md',
    'skills/qav-browser-qa/examples/demo-coverage.json',
    'skills/qav-browser-qa/examples/demo-plan.json',
    'skills/qav-browser-qa/references/coverage-format.md',
    'skills/qav-browser-qa/references/notion-report.md',
    'skills/qav-browser-qa/references/plan-format.md',
  ]);
  for (const f of files) {
    const s = lstatSync(join('plugin', f));
    expect(s.isFile(), f).toBe(true);
    expect(s.mode & 0o111, f).toBe(0);
  }
});
