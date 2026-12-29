# 2차 계획: 자동 검사와 에이전트 포장

1차의 프로그램(`qav`) 위에 저장소의 자동 검사와, 에이전트(Claude Code, Codex)가 이 도구를 바르게 쓰게 하는 지침과 포장을 얹는 계획입니다. 묶음 가와 나는 실제로 만든 것에 맞춰 적었고, 묶음 다는 아직 하지 않았습니다. 왜 이렇게 나뉘어 있는지는 [설계](../design.md), 앞선 것은 [1차 계획](plan-1-core.md)에 있습니다.

**쓰는 것**: GitHub Actions, 1차의 vitest, Markdown과 JSON. 새 의존성은 없습니다.

## 모든 단계에서 지킨 것

- 1차의 제약은 그대로입니다. 2차는 어느 것도 풀지 않습니다.
- 자동 검사는 비밀값을 쓰지 않고, 권한은 `contents: read`뿐이며, 액션은 40자 커밋 SHA로 고정합니다. `pull_request_target`과 `workflow_run`을 쓰지 않습니다.
- 포장(`plugin/`)에는 지침과 선언만 둡니다. hooks, MCP 설정, 실행 파일, `package.json`을 넣지 않습니다.
- 지침 파일은 하나이고 두 환경이 함께 씁니다.
- 지침에 적는 명령, 옵션, 오류 코드는 실제 `qav`에 있는 것만입니다. 시험이 이것을 지킵니다.
- 예시와 시험의 대상은 `demo/`의 연습용 사이트뿐입니다.

## 특히 살핀 것

1. 포크에서 온 PR의 코드가 이 저장소의 권한이나 비밀값에 닿지 않습니다.
2. 지침과 실제 명령이 어긋나면 시험이 실패합니다.
3. 에이전트가 관문을 돌아가는 길 여섯 가지를 지침이 이름을 들어 금하고, 허용 설정이 사람용 명령을 열지 않습니다.
4. 오래 기다리는 명령이 에이전트 도구의 제한 시간에 끊겨도 주행이 망가지지 않고, 같은 청을 두 번 내지 않습니다.

## 정한 것

| 무엇 | 정한 것 | 까닭 |
| --- | --- | --- |
| 이름 | 플러그인 `qav`, 마켓플레이스 `qa-agent-visualizer`, 스킬 `qav-browser-qa` | Codex CLI는 처음 목록에 스킬의 이름만 실으므로 이름만 보고 무엇인지 알 수 있어야 함 |
| 프로그램 설치 | 저장소를 받아 빌드하고 `npm install -g .`로 걺. npm에 배포하지 않음 | 배포에는 토큰이 필요해 비밀값 없는 자동 검사와 맞지 않고, 새 npm은 Git 주소에서 바로 설치하는 것을 기본으로 막음 |
| Node | 22 이상 | 20의 지원이 끝났음 |
| 검사하는 곳 | macOS(Node 22, 24)는 필수, ubuntu(24)는 처음에 실패를 허용, Windows는 넣지 않음 | 직접 확인한 OS가 macOS임 |
| 브라우저 캐시 | 넣지 않음 | 되살리는 시간이 내려받는 시간과 비슷함 |
| 자동 갱신 | 액션만 한 달에 한 번 | SHA로 고정한 것은 챙기지 않으면 낡음 |
| 플러그인의 버전 | `package.json`과 같게 하고 시험으로 묶음 | 지침이 프로그램의 명령과 짝임 |
| 지침의 언어 | 본문은 한국어, 설명에는 영어 낱말도 함께 | 저장소의 문서가 한국어임 |
| 선언의 검사 | `claude plugin validate`는 손으로 돌리고, 자동 검사에서는 시험이 모양을 봄 | 검사에 도구를 더 내려받지 않음 |
| Codex에 싣는 길 | 스킬 폴더 복사가 기본 | 문서로 확인된 가장 단순한 길임 |
| 멈춘 주행의 보고서 | 밖에 옮겨 적기 전에 사람에게 물음 | 멈춤은 사람이 끼어든 것임 |
| 노션 | 스크린샷 올리기는 끝난 상태에 넣지 않고, 적은 주소를 기록에 남기지 않음 | 연결마다 할 수 있는 것이 다름 |

## 1차의 명령과 맞춘 것

| 지침의 자리 | 실제 값 |
| --- | --- |
| 올릴 파일의 폴더 | `qav start --upload-dir`. 주행을 연 뒤에는 바꿀 수 없음 |
| `--step`, `--expect`의 번호 | 1부터. 패널의 번호와 같음 |
| `human`, `done`이 끊겼을 때 | 100초마다 `{"status":"waiting"}`. 같은 글로 다시 부르면 새로 청하지 않음 |
| `done`과 `report`의 답 | 보고서와 그림의 전체 경로. 끝나지 않은 주행이면 `report`가 `null`이고 `runDir`와 `phase`만 |
| 막힌 이동 | 성공과 실패 모두 `blockedNavigations`에 주소의 목록 |
| `plan wait`의 답 | `status`가 `approved`, `returned`(`memo`), `waiting` |
| `snapshot`의 답 | `url`, `title`, `tabs`(`index`, `url`, `active`), `elements`(`ref`, `role`, `name`, `value`, `options`, `states`, `frame`), `truncated` |
| `human`의 답 | `status`가 `answered`이면 `outcome`이 `done`이나 `cannot` |
| 실패의 `code` | `src/cli/commands.ts`의 `ERROR_CODES` 전체. 지침의 "막혔을 때" 표가 이것과 같은지 시험이 봄 |

## 단계

### 묶음 가: 자동 검사

| 단계 | 만든 것 | 시험 |
| --- | --- | --- |
| 1. GitHub Actions | `.github/workflows/ci.yml`, `.github/dependabot.yml` | `tests/repo/workflow` |

### 묶음 나: 지침과 포장

| 단계 | 만든 것 | 시험 |
| --- | --- | --- |
| 2. 지침과 본보기 | `SKILL.md`, `references/plan-format.md`, `examples/demo-plan.json`, 지시처럼 보이는 글이 든 연습용 화면 `demo/site/notice.html` | `tests/pack/skill`, `tests/pack/drive` |
| 3. Claude Code | `plugin/.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json` | `tests/pack/manifests` |
| 4. Codex | `plugin/plugin.json`, `.agents/plugins/marketplace.json` | `tests/pack/manifests` |
| 5. 설치와 허용 설정 | `docs/agents.md`, `README.md` | `tests/pack/skill` |

### 묶음 다: 보고서와 실제 확인

| 단계 | 만든 것 | 시험 |
| --- | --- | --- |
| 6. 노션 보고서 | `references/notion-report.md`, `SKILL.md`의 끝내기 절. 프로그램은 노션의 열쇠를 갖지 않음. 받은 페이지는 고치지 않고 아래에 하위 페이지를 만들며, 판정과 수를 고치지 않고, 적을 수 없으면 파일의 자리를 알림 | `tests/pack/skill` |
| 7. 실제 에이전트로 확인 | `docs/verification/agent-pack.md`. 두 환경에서 사람이 패널 앞에 앉아 따라 하는 장면 열 개 | `tests/pack/verification`. **실제로 해 보는 것은 아직 하지 않음** |

## 확인한 사실과 출처

2026-12-30에 원문을 읽었습니다.

- 액션의 최신 릴리스와 커밋: `actions/checkout` v7.0.1은 `3d3c42e5aac5ba805825da76410c181273ba90b1`, `actions/setup-node` v7.2.0은 `8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce`. GitHub API의 최신 릴리스와 `git ls-remote`로 조회했고, v7.2.0에 `cache` 입력이 있습니다.
- 액션을 전체 길이 SHA로 고정하고, 믿을 수 없는 PR에 `pull_request_target`과 `workflow_run`을 쓰지 말 것: <https://docs.github.com/en/actions/reference/security/secure-use>
- 브라우저 캐시를 권하지 않음, Linux는 `--with-deps`: <https://playwright.dev/docs/ci>
- ubuntu 23.10부터 AppArmor가 권한 없는 사용자 이름공간을 막아 Chromium의 샌드박스가 뜨지 못하고, `kernel.apparmor_restrict_unprivileged_userns`를 0으로 두면 풀림: <https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md>. Playwright의 문서에서는 이 안내를 찾지 못했습니다.
- Node 20의 지원은 2026-04-30에 끝났습니다: <https://github.com/nodejs/Release/blob/main/schedule.json>. 그래서 `engines`를 22 이상으로 올렸습니다.
- npm 12는 Git에서 설치하는 것과 설치 스크립트를 기본으로 막습니다: <https://docs.npmjs.com/cli/v12/commands/npm-install/>
- 스킬의 이름은 64자, 설명은 1,024자까지이고 `allowed-tools`는 규격에 있는 실험적인 속성입니다: <https://agentskills.io/specification>
- Claude Code의 선언과 검사, 마켓플레이스, 허용 규칙, 스킬의 `allowed-tools`가 듣는 동안: <https://code.claude.com/docs/en/plugins-reference>, <https://code.claude.com/docs/en/plugins/marketplace-reference>, <https://code.claude.com/docs/en/permissions>, <https://code.claude.com/docs/en/skills>
- Codex의 스킬 자리와 이름만 싣는 목록: <https://learn.chatgpt.com/docs/build-skills>
- Codex의 플러그인 선언은 뿌리의 `plugin.json`이고 `.codex-plugin/plugin.json`은 옛 환경을 위한 것이며, 마켓플레이스 항목에는 `policy.installation`, `policy.authentication`, `category`가 있어야 함: <https://developers.openai.com/plugins/build/plugins>
- Codex의 명령 규칙은 샌드박스 밖에서 실행할 명령을 정하고, 실험 중임: <https://learn.chatgpt.com/docs/agent-configuration/rules>

실제 설치처럼 확인하지 못한 것은 [에이전트에 싣기](../agents.md#확인한-것과-확인되지-않은-것)의 표에 있습니다.

## 처음 계획에서 달라진 것

- **Codex의 선언**: `.codex-plugin/plugin.json` 대신 뿌리의 `plugin.json`을 둡니다. 지금 문서가 새 포장에 권하는 모양입니다.
- **지침의 시험**: 낱말을 표와 견주는 대신, 지침의 명령을 실제 `qav`의 인자 해석기와 데몬의 액션 검사에 넣습니다. 꼭 있어야 하는 옵션이 빠진 것까지 잡습니다. 답의 속성과 값은 `src/cli/replies.ts`의 목록과 견줍니다. 이 목록이 실제 답의 형과 다르면 빌드가 실패합니다. 뜻이 뒤집힌 문장은 프로그램이 알 수 없으므로, 에이전트가 읽는 글 전체와 확인서를 사본(`tests/pack/fixed/`)과 글자까지 견줍니다.
- **본보기로 도는 시험**: 지침에 적힌 명령 줄을 그대로 꺼내 값만 채워, 연습용 사이트를 끝까지 돕니다.
- **지시처럼 보이는 글이 든 화면**: 묶음 다에서 더하려던 것을 앞당겨, 본보기 계획서의 케이스로 넣었습니다.
- **npm 12**: 처음 계획에 없던 것입니다. Git 주소에서 바로 설치하는 길을 기본에서 내렸습니다.
- **시험의 제한 시간**: 진짜 브라우저를 둘 띄우는 시험이 기본 5초에 걸려 가끔 실패했습니다. 기본을 90초로 늘리고, 시험마다 따로 적던 제한을 없앴습니다.
- **패널 창의 임시 프로필**: 1차에서 빠뜨린 것입니다. 창이 닫힐 때 프로필을 지우다 난 오류가 밖으로 나가 데몬이 죽을 수 있었고, Node 22에서 돌린 시험에서 드러났습니다. 지우지 못하면 오류의 종류를 로그에 남기고, 다음에 데몬이 뜰 때 다시 지웁니다.
- **막은 새 탭**: 목록 밖으로 나가 닫는 새 탭을 다 닫기 전에 답해, 컴퓨터가 바쁘면 그 탭이 다음 화면 읽기의 `tabs`에 보일 수 있었습니다. 이제 닫힌 뒤에 답합니다.
- **버튼으로 여는 파일 올리기**: 파일을 고르는 창의 가로채기를 켜자마자 누르면 브라우저가 그 신호를 가끔 잃어, 올리기가 까닭 없이 실패했습니다. 컴퓨터가 바쁠 때 전체 시험을 되풀이하다 드러났습니다. 이제 누를 준비를 하기 전에 먼저 켭니다.
