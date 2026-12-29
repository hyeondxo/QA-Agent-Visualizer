import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const DIR = '.github/workflows';
const text = readFileSync(`${DIR}/ci.yml`, 'utf8');
const lines = text.split('\n');
/** 이름이 key인 줄의 값 */
const values = (key: string): string[] => lines.flatMap((l) => new RegExp(`^\\s*(?:- )?${key}:\\s*(.*)$`).exec(l)?.[1] ?? []);

/** 액션의 판만 뺀 파일 전체. 단계의 이름과 순서와 조건, 행렬, 시간 제한, 동시 실행이 하나라도 바뀌면 이 글도 함께 고친다 */
const WHOLE = `name: ci

on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

concurrency:
  group: ci-$\{{ github.ref }}
  cancel-in-progress: true

jobs:
  check:
    name: check ($\{{ matrix.os }}, node $\{{ matrix.node }})
    runs-on: $\{{ matrix.os }}
    timeout-minutes: 15
    # ubuntu에서는 통과가 이어질 때까지 실패해도 막지 않는다
    continue-on-error: $\{{ matrix.optional == true }}
    strategy:
      fail-fast: false
      matrix:
        include:
          - { os: macos-latest, node: 22 }
          - { os: macos-latest, node: 24 }
          - { os: ubuntu-latest, node: 24, optional: true }
    steps:
      - uses: actions/checkout@<고정>
        with:
          persist-credentials: false
      - uses: actions/setup-node@<고정>
        with:
          node-version: $\{{ matrix.node }}
          cache: npm
      - name: 의존성 설치
        run: npm ci
      - name: Chromium 내려받기
        if: runner.os != 'Linux'
        run: npx --no-install playwright install chromium
      - name: Chromium과 OS 라이브러리 내려받기
        if: runner.os == 'Linux'
        run: npx --no-install playwright install --with-deps chromium
      # ubuntu는 Chromium의 샌드박스에 필요한 사용자 이름공간을 막아 둔다. 샌드박스를 끄는 대신, 쓰고 버리는 이 실행기에서만 그 제한을 푼다
      # https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md
      - name: Chromium의 샌드박스가 뜨게 하기
        if: runner.os == 'Linux'
        run: sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
      - name: 타입 검사
        run: npm run typecheck
      - name: 빌드
        run: npm run build
      - name: 시험
        run: npm test
`;

// 포크에서 온 PR의 코드가 이 저장소의 권한이나 비밀값에 닿지 않아야 한다
describe('자동 검사의 워크플로', () => {
  it('파일이 ci.yml 하나뿐이다', () => {
    // 새 워크플로를 더하면 이 시험을 함께 고쳐야 하므로, 검사 없이 늘어나지 않는다
    expect(readdirSync(DIR)).toEqual(['ci.yml']);
  });

  it('고정한 모양과 글자까지 같다', () => {
    expect(text.replace(/@[0-9a-f]{40} # v[\d.]+/g, '@<고정>')).toBe(WHOLE);
  });

  it('부르는 액션은 모두 40자 커밋 SHA로 고정돼 있고 줄 끝에 버전이 있다', () => {
    const uses = values('uses');
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
  });

  it('pull_request와 main의 push에만 돈다', () => {
    const on = /^on:\n((?: .*\n)+)/m.exec(text)![1]!;
    expect(on).toBe('  pull_request:\n  push:\n    branches: [main]\n');
    expect(text).not.toMatch(/pull_request_target|workflow_run/);
  });

  it('권한은 맨 위의 contents: read 하나뿐이고 비밀값을 쓰지 않는다', () => {
    expect(text).toMatch(/^permissions:\n  contents: read\n(?! )/m);
    expect(text.match(/permissions:/g)).toHaveLength(1);
    expect(text).not.toMatch(/\bwrite\b|write-all|secrets\b|github\.token|GITHUB_TOKEN/);
    expect(values('persist-credentials')).toEqual(['false']);
  });

  it('run에는 명령 하나만 있고, 밖에서 온 글이 끼워져 있지 않다', () => {
    const runs = values('run');
    expect(runs.length).toBeGreaterThan(0);
    for (const r of runs) {
      if (r === 'sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0') continue; // 관리자 권한으로 도는 것은 이 한 줄뿐이다
      expect(r).toMatch(/^(npm|npx) /);
      expect(r).not.toMatch(/\$\{\{|&&|\|\||[;|>]/);
    }
  });

  it('npx는 설치된 것만 실행한다', () => {
    for (const r of values('run').filter((r) => r.includes('npx'))) expect(r).toMatch(/^npx --no-install /);
  });

  it('macOS는 실패하면 막고, ubuntu만 실패를 허용한다', () => {
    const matrix = lines.filter((l) => l.includes('{ os:'));
    expect(matrix.map((l) => [/os: ([a-z]+)/.exec(l)![1], /node: (\d+)/.exec(l)![1], l.includes('optional: true')])).toEqual([
      ['macos', '22', false], ['macos', '24', false], ['ubuntu', '24', true],
    ]);
    expect(values('continue-on-error')).toEqual(['${{ matrix.optional == true }}']);
  });
});

it('자동 갱신은 액션만 한 달에 한 번이다', () => {
  const bot = readFileSync('.github/dependabot.yml', 'utf8');
  expect(bot.match(/package-ecosystem: .*/g)).toEqual(['package-ecosystem: github-actions']);
  expect(bot.match(/interval: .*/g)).toEqual(['interval: monthly']);
});
