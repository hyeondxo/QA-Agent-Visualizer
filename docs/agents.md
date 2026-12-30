# 에이전트에 싣기

에이전트가 이 도구를 바르게 쓰게 하는 지침([SKILL.md](../plugin/skills/qav-browser-qa/SKILL.md))을 Claude Code와 Codex에 싣고, 에이전트용 명령만 묻지 않고 실행하게 하는 방법입니다. 지침은 한 파일이고 두 환경이 함께 씁니다. 싣는 폴더 `plugin/`에는 지침과 선언만 있으며, 스스로 실행되는 것(hooks, MCP 서버, 실행 파일)은 없습니다.

## 1. 프로그램 설치

지침과 프로그램은 따로 설치합니다. Node 22 이상이 필요합니다. 저장소를 받아 빌드하고, 그 폴더를 전역 명령으로 겁니다. 한 줄씩 실행합니다.

```sh
git clone https://github.com/hyeondxo/QA-Agent-Visualizer.git
```

```sh
cd QA-Agent-Visualizer
```

```sh
npm ci
```

```sh
npm run build
```

```sh
npm install -g .
```

```sh
qav --version
```

- 마지막 설치는 복사가 아니라 이 폴더로 가는 링크를 만듭니다. 폴더를 옮기거나 지우면 `qav`도 되지 않습니다. 걸 때 npm이 이 저장소의 `prepare` 스크립트를 돌리지 않았다고 알려도, 위에서 이미 빌드했으므로 괜찮습니다.
- 새로 받을 때는 그 폴더에서 `git pull`, `npm ci`, `npm run build`를 차례로 합니다. 걸어 둔 것은 그대로 씁니다. 도는 주행이 없을 때 `qav stop-daemon`으로 앞의 데몬을 끝내야 새 판이 돕니다.
- 전용 브라우저로 쓸 Chromium이 없으면 `qav start`가 설치 명령을 알려 줍니다. 설치와 다른 줄에서 따로 실행합니다.

### 다른 길: Git 주소에서 바로 설치

폴더를 남기지 않고 설치하는 길입니다. 실제로 되는지는 **확인되지 않았습니다.**

```sh
npm install -g 'git+https://github.com/hyeondxo/QA-Agent-Visualizer.git#<40자 커밋 번호>'
```

- 설치할 때 **이 저장소의 빌드 스크립트(`prepare`)가 내 컴퓨터에서 돕니다.** 내용을 살펴본 커밋의 40자 번호로 설치합니다. 브랜치 이름은 가리키는 내용이 바뀝니다.
- npm 12는 Git에서 설치하는 것을 기본으로 막습니다([npm 문서](https://docs.npmjs.com/cli/v12/commands/npm-install/)). 풀어야 하면 `--allow-git`을 이 명령에만 붙이고, 가장 좁은 값인 `root`부터 씁니다. `.npmrc`에는 적지 않습니다. 적으면 그 뒤의 모든 설치에서 풀립니다.

## 2. 사람이 하는 일

직접 합니다. 에이전트에게 시키지 않습니다.

- 처음 한 번 자기 터미널에서 비밀값을 등록합니다: `qav secret set <이름> --host <호스트>`. 값은 따로 묻고 화면에 보이지 않습니다. 에이전트에게는 이름만 알려 줍니다.
- **주행마다 패널의 "승인하는 범위"를 봅니다.** 대상 주소, 올릴 파일의 폴더, 보고서를 적을 노션 페이지, 프로필, 테스트 범위 목록은 에이전트가 `qav start`에 적습니다. 노션 페이지는 내가 준 주소와 글자까지 같은지, 주지 않았으면 "없음"인지 봅니다. 범위 목록은 빠진 케이스가 없는지 봅니다. 여기서 승인한 목록이 모아 보기의 범위가 됩니다. 아래의 허용 설정을 넣으면 셸이 그것을 묻지 않으므로, 사람이 확인할 곳은 승인 화면의 이 자리뿐입니다.

- **사람 없이 도는 주행을 허락할지 정합니다.** 처음에는 꺼져 있습니다. 자기 터미널에서 `qav unattended on`을 실행하면 에이전트가 `qav start --unattended`로 이 컴퓨터에서 도는 서버를 승인 없이 시험할 수 있습니다. `--unattended`는 `qav start`의 옵션이라 아래 허용 설정으로는 막지 못하므로, 쓰지 않을 때는 `qav unattended off`로 꺼 두세요. 데이터 폴더(`QAV_HOME`)를 나눠 쓰면 켜고 끄는 것도 폴더마다 따로입니다. 무인 주행의 결과에는 어디서나 표시가 붙습니다. 판단 대기로 남은 것은 마무리된 뒤라 판단할 수 없으므로, 필요하면 사람이 승인하는 주행으로 다시 돕니다.

연습해 보려면 다음을 등록합니다. 값은 지어낸 8자 이상이면 됩니다.

```sh
qav secret set demo-password --host 127.0.0.1
```

그리고 다른 터미널에서 `qav demo`로 연습용 사이트를 띄우고, 나온 주소와 [본보기 계획서](../plugin/skills/qav-browser-qa/examples/demo-plan.json)를 에이전트에게 알려 줍니다. 처음부터 끝까지 따라 하는 순서는 [처음 한 번 해 보기](first-run.md)에 있습니다.

## 3. Claude Code

### 싣기

셸에서:

```sh
claude plugin marketplace add 'hyeondxo/QA-Agent-Visualizer#main'
```

```sh
claude plugin install qav@qa-agent-visualizer
```

세션 안에서는 `/plugin marketplace add`와 `/plugin install`이 같은 일을 합니다. 스킬은 `/qav:qav-browser-qa`로 부르고, 브라우저 QA를 부탁하면 저절로 골라지기도 합니다. 설치하지 않고 한 세션에서만 써 보려면 저장소를 받은 폴더에서 `claude --plugin-dir ./plugin`을 씁니다.

`#main`은 아직 태그가 없어서 적은 것입니다. 태그가 생기면 이 문서의 `main`을 모두 태그로 바꿉니다.

### 새로 받기

Claude Code는 플러그인의 `version`이 바뀌어야 새 내용을 받습니다([플러그인 문서](https://code.claude.com/docs/en/plugins-reference)). 다른 사람이 만든 마켓플레이스는 따로 켜지 않으면 저절로 갱신되지 않습니다.

```sh
claude plugin marketplace update qa-agent-visualizer
```

```sh
claude plugin update qav@qa-agent-visualizer
```

열려 있는 세션에서는 `/reload-plugins`를 부르거나 새로 엽니다. **이 저장소를 고치는 사람은 지침만 바꿔도 `version`을 올립니다.** `package.json`과 `plugin/`의 두 선언에 함께 올려야 시험이 통과합니다. 올리지 않으면 이미 설치한 사람에게 가지 않습니다.

### 허용 설정

액션마다 사람에게 허락을 물으면 주행이 이어지지 않습니다. `~/.claude/settings.json`(모든 프로젝트)이나 프로젝트의 `.claude/settings.json`에 다음을 더합니다. 이미 있는 목록에는 줄만 더합니다.

```json
{
  "permissions": {
    "allow": [
      "Bash(qav start *)",
      "Bash(qav plan *)",
      "Bash(qav snapshot *)",
      "Bash(qav act *)",
      "Bash(qav check *)",
      "Bash(qav flag *)",
      "Bash(qav case end *)",
      "Bash(qav human *)",
      "Bash(qav done *)",
      "Bash(qav status *)",
      "Bash(qav report *)"
    ],
    "deny": [
      "Bash(qav secret *)",
      "Bash(qav unattended *)",
      "Bash(qav panel *)",
      "Bash(qav profile *)",
      "Bash(qav demo *)",
      "Bash(qav stop-daemon *)"
    ]
  }
}
```

- **`Bash(qav *)` 한 줄로 열지 않습니다.** 사람용 명령까지 열립니다.
- 스킬의 `allowed-tools`는 스킬을 부른 턴에만 듣고, 사람이 다음 말을 하면 풀립니다. 주행은 여러 턴에 걸치므로 위 설정이 따로 필요합니다.
- 명령을 `&&`나 `|`로 이으면 조각이 모두 허용돼야 해서 다시 묻습니다. 지침이 한 번에 하나만 실행하라고 하는 까닭입니다.
- 이 규칙은 명령의 글을 보는 것이라, 전체 경로로 부르거나 `sh -c`로 감싼 것은 막지 못합니다. 사람용 명령은 터미널이 아니면 `qav`도 거절하지만, 둘 다 실수를 막는 장치입니다.

## 4. Codex

### 싣기

스킬 폴더를 그대로 복사하는 것이 기본입니다. 저장소를 받은 폴더에서:

```sh
mkdir -p ~/.agents/skills
```

```sh
cp -R plugin/skills/qav-browser-qa ~/.agents/skills/
```

`/skills`에 보이지 않으면 Codex를 다시 띄웁니다. 새로 받을 때는 앞의 폴더를 지우고 다시 복사합니다.

**부를 때는 `$qav-browser-qa`라고 이름을 적습니다.** Codex CLI 0.176부터는 처음 목록에 스킬의 이름만 싣고 설명은 빼므로, 설명에만 있는 말로는 골라지지 않을 수 있습니다.

플러그인으로 싣는 길도 있지만, 실제로 설치되는지는 **확인되지 않았습니다.** 마켓플레이스를 더하는 명령은 [공식 문서](https://developers.openai.com/plugins/build/plugins)에 있습니다.

```sh
codex plugin marketplace add hyeondxo/QA-Agent-Visualizer --ref main
```

플러그인을 설치하는 다음 명령은 그 문서에 없고 Codex CLI 0.177.4의 도움말에만 있습니다. 문서는 데스크톱 앱에서 설치하라고 안내합니다.

```sh
codex plugin add qav@qa-agent-visualizer
```

### 허용 설정

`~/.codex/rules/default.rules`에 다음을 더하고 Codex를 다시 띄웁니다. 규칙 기능은 Codex 문서에 "실험 중이며 바뀔 수 있다"고 적혀 있습니다.

```python
prefix_rule(
    pattern = ["qav", ["start", "plan", "snapshot", "act", "check", "flag", "human", "done", "status", "report"]],
    decision = "allow",
    justification = "QA 주행 도구의 에이전트용 명령",
    match = ["qav snapshot", "qav act click --case 1 --step 1 --say x --ref e1"],
    not_match = ["qav secret list"],
)
prefix_rule(
    pattern = ["qav", "case", "end"],
    decision = "allow",
    justification = "QA 주행 도구의 에이전트용 명령",
)
prefix_rule(
    pattern = ["qav", ["secret", "profile", "demo", "stop-daemon", "panel", "unattended"]],
    decision = "forbidden",
    justification = "사람이 자기 터미널에서 쓰는 명령입니다. 사람에게 부탁하세요",
)
```

- `allow`는 그 명령을 **샌드박스 밖에서** 묻지 않고 실행한다는 뜻입니다. `qav`는 이 컴퓨터의 데몬과 이야기하고 브라우저를 띄우므로 샌드박스 밖에서 돌아야 합니다.
- 적은 뒤에 다음으로 확인합니다([공식 문서](https://learn.chatgpt.com/docs/agent-configuration/rules)에 있는 명령). 앞의 것은 `allow`, 뒤의 것은 `forbidden`이 나와야 합니다.

```sh
codex execpolicy check --pretty --rules ~/.codex/rules/default.rules -- qav snapshot
```

```sh
codex execpolicy check --pretty --rules ~/.codex/rules/default.rules -- qav secret list
```

## 5. 다른 환경

Claude Code나 Codex를 감싼 환경은 위를 그대로 따릅니다. [Agent Skills 규격](https://agentskills.io/specification)의 스킬을 읽는 다른 에이전트에는 `plugin/skills/qav-browser-qa` 폴더를 그 에이전트가 찾는 자리에 둡니다.

## 6. 지침이 하지 못하는 것

지침은 에이전트에게 다른 브라우저 도구를 쓰지 말라고 하지만 **막지는 못합니다.** 주행하는 동안에는 다른 브라우저 도구와 확장을 꺼 두기를 권합니다. 에이전트가 같은 컴퓨터에서 할 수 있는 다른 일도 마찬가지입니다([알려진 한계](known-limits.md)).

## 확인한 것과 확인되지 않은 것

2026-12-30, macOS에서 본 것입니다.

| 무엇 | 결과 |
| --- | --- |
| 지침의 명령, 옵션, 답의 속성과 값, 오류 코드가 실제 `qav`와 같은지 | 확인함(자동 시험. 지침의 액션은 데몬의 검사까지 지나게 하고, 지침 전체를 사본과 글자까지 견줌) |
| 저장소를 받아 빌드하고 `npm install -g .`로 거는 설치 | 확인함(Node 26, npm 11. 저장소의 사본과 임시 전역 폴더에서 `qav`가 주행을 엶) |
| Git 주소에서 바로 설치 | 확인되지 않음 |
| 지침의 명령으로 본보기 계획서를 연습용 사이트에서 끝까지 도는지 | 확인함(자동 시험, 보이지 않는 Chromium. 승인과 판단은 시험이 화면의 버튼을 누름) |
| 본보기 계획서를 사람 없이(`--unattended --headless`) 끝까지 도는지 | 확인함(자동 시험, 보이지 않는 Chromium. 비밀값이 드는 로그인 케이스는 막혀 미확인으로 남음) |
| 플러그인과 마켓플레이스의 선언 | Claude Code 2.1.356의 `claude plugin validate --strict` 통과 |
| Claude Code에 실제로 설치해 스킬이 보이고 불리는지 | 확인되지 않음 |
| Codex에 실제로 실어 스킬이 보이고 불리는지, 플러그인으로 설치되는지 | 확인되지 않음. Codex 문서의 원문과 0.177.4의 도움말만 대조함 |
| 한 저장소에 두 환경의 마켓플레이스 파일이 함께 있을 때 Codex가 어느 것을 읽는지 | 확인되지 않음 |
| 위 허용 설정을 넣었을 때 묻지 않고 실행되고, 사람용 명령은 막히는지 | 확인되지 않음 |
| 샌드박스를 켠 환경에서 `qav`가 데몬과 이야기하고 브라우저를 띄우는지 | 확인되지 않음 |
| 실제 에이전트가 지침을 따라 주행하는지 | 확인되지 않음. 해 보는 순서는 [실제 에이전트로 확인하기](verification/agent-pack.md)와 [모아 보기를 실제 에이전트로 확인하기](verification/coverage.md)에 있음 |
| 노션 연결로 보고서를 적는지 | 확인되지 않음 |
| GitHub에서 자동 검사가 도는지 | macOS에서 도는 것을 확인함(Node 24는 통과. Node 22는 시간을 재는 시험 하나가 실패해 고침) |
| ubuntu에서 시험이 통과하는지 | 확인되지 않음. 처음 돌렸을 때 브라우저를 띄우는 시험이 모두 실패함. ubuntu가 Chromium의 샌드박스에 필요한 기능(권한 없는 사용자 이름공간)을 막아서라고 보고, 자동 검사에서만 그 제한을 풀게 함. 통과가 이어질 때까지 ubuntu의 실패는 막지 않음 |

자동으로 새 판을 확인하는 것은 GitHub 액션뿐이고 npm 의존성은 확인하지 않습니다. 저장소를 맡은 사람은 저장소 설정에서 취약점 알림(Dependabot alerts)을 켜 두어야 합니다.
