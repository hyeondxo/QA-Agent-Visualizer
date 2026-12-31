# QA-Agent-Visualizer

[![ci](https://github.com/hyeondxo/QA-Agent-Visualizer/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/hyeondxo/QA-Agent-Visualizer/actions/workflows/ci.yml)

QA 에이전트가 브라우저를 스스로 몰며 시험하는 동안, 사람이 옆 패널에서 무엇을 하는지 함께 보고 멈출 수 있게 하는 로컬 도구입니다. 에이전트는 `qav` 명령으로만 전용 브라우저를 다루고, 사람이 계획서를 승인하기 전에는 아무것도 누를 수 없습니다(예외는 이 컴퓨터의 서버로만 가는 [무인 주행](#사람-없이-도는-주행) 하나입니다). 모든 것이 내 컴퓨터 안에서 돌고, 끝나면 기록과 보고서가 폴더에 남습니다.

| 계획서 승인 | 주행 중 | 전체 기록 |
| --- | --- | --- |
| ![다시 낸 계획서에서 달라진 것을 보고 승인하는 화면](docs/images/approval.png) | ![진행률, 다음 액션, 방금 한 것이 보이는 옆 패널](docs/images/panel.png) | ![케이스마다 액션과 확인, 스크린샷이 시간 순서로 보이는 화면](docs/images/record.png) |

그림의 사이트와 값은 모두 함께 들어 있는 연습용 사이트의 지어낸 것입니다.

## 설치

Node 22 이상이 필요합니다. npm에는 아직 올리지 않아, 저장소를 받아 빌드하고 그 폴더를 전역 명령으로 겁니다. macOS에서만 확인했습니다. 새로 받는 법과 다른 설치 길은 [에이전트에 싣기](docs/agents.md#1-프로그램-설치)에 있습니다.

```sh
git clone https://github.com/hyeondxo/QA-Agent-Visualizer.git
cd QA-Agent-Visualizer
npm ci
npm run build
npm install -g .
qav --version
```

전용 브라우저로 쓸 Chromium이 없으면 `qav start`가 `"<node의 경로>" "<설치된 곳>/playwright/cli.js" install chromium` 모양의 명령을 실제 경로로 채워 알려 줍니다. 어느 폴더에서든 그대로 붙여 넣어 실행한 뒤 `qav start`를 다시 부르면 됩니다. 다른 폴더에서 `npx playwright install`을 하면 판이 다른 Chromium이 설치될 수 있습니다.

## 5분 안에 해 보기

에이전트에게 시켜 모아 보기까지 보는 순서는 [처음 한 번 해 보기](docs/first-run.md)에 있습니다. 여기서는 명령을 손으로 쳐 봅니다.

터미널 두 개를 씁니다.

1. 첫째 터미널에서 연습용 사이트를 띄웁니다. 나온 `appUrl`을 적어 둡니다. 끝낼 때는 Ctrl+C를 누릅니다.

   ```sh
   qav demo
   ```

2. 둘째 터미널에서 연습용 비밀번호를 등록합니다. 값은 따로 묻고 화면에 보이지 않습니다. 지어낸 8자 이상이면 됩니다.

   ```sh
   qav secret set demo-password --host 127.0.0.1
   ```

3. 계획서를 `plan.json`으로 저장합니다.

   ```json
   {
     "title": "연습용 사이트 한 바퀴",
     "cases": [
       {
         "id": "1",
         "title": "로그인",
         "steps": ["로그인 화면 열기", "이메일 입력", "비밀번호 입력", "로그인 누르기"],
         "expectations": [
           { "text": "설정 화면이 열림", "verify": "program", "how": { "kind": "url", "pattern": "*/settings.html" } },
           { "text": "화면이 어색하지 않음", "verify": "human" }
         ]
       }
     ]
   }
   ```

4. 주행을 열고 계획서를 냅니다. 전용 브라우저와 옆 패널이 뜹니다.

   ```sh
   qav start --name "연습" --hosts 127.0.0.1 --profile demo --account demo@example.test
   qav plan submit plan.json
   ```

5. 옆 패널에서 계획서를 읽고 [승인]을 누릅니다. 이제 에이전트가 할 일을 손으로 해 봅니다. `<appUrl>`은 1번에서 적어 둔 주소로 바꿉니다. `--ref`에는 `qav snapshot`이 준 번호를 적습니다. 아래의 번호는 연습용 로그인 화면의 것입니다.

   ```sh
   qav act goto --case 1 --step 1 --say "로그인 화면을 엽니다" --url <appUrl>/login.html
   qav snapshot
   qav act fill --case 1 --step 2 --say "이메일을 넣습니다" --ref e3 --text demo@example.test
   qav act fill --case 1 --step 3 --say "비밀번호를 넣습니다" --ref e5 --secret demo-password
   qav act click --case 1 --step 4 --say "로그인을 누릅니다" --ref e7
   qav check --case 1 --expect 1
   qav case end 1
   qav done
   ```

6. 옆 패널의 [전체 기록 열기]에서 장면을 크게 보고 [통과]나 [실패]를 고른 뒤 [마무리]를 누릅니다. 기다리던 `qav done`이 보고서의 자리를 돌려줍니다. `qav done`은 100초가 지나면 `{"status":"waiting"}`으로 끝나므로, 그 사이에 마무리하지 못했으면 `qav done`을 다시 부릅니다.
7. `qav stop-daemon`으로 끝냅니다.

## 에이전트에 싣기

에이전트가 이 도구를 바르게 쓰게 하는 지침을 [plugin/](plugin/)에 두었습니다. Claude Code에는 플러그인으로, Codex에는 스킬 폴더를 복사해 싣습니다. 에이전트용 명령만 묻지 않고 실행하게 하는 설정도 함께 안내합니다. 어디까지 확인했는지와 자세한 것은 [에이전트에 싣기](docs/agents.md)에 있습니다.

```sh
claude plugin marketplace add 'hyeondxo/QA-Agent-Visualizer#main'
claude plugin install qav@qa-agent-visualizer
```

## 계획서

- 케이스마다 `id`(영문, 숫자, 점, 밑줄, 붙임표), `title`, `steps`, `expectations`가 있어야 하고 `source`(출처)를 더할 수 있습니다.
- 기대 결과의 `verify`는 셋 가운데 하나입니다.
  - `program`: 프로그램이 봅니다. `how`에 무엇을 볼지 적습니다. `{"kind":"text","value":"글"}`, `{"kind":"url","pattern":"*/a.html"}`, `{"kind":"state","role":"button","name":"저장","state":"enabled"}`(`visible`, `hidden`, `checked`, `unchecked`, `enabled`, `disabled`, `value=…`)
  - `agent`: 에이전트가 판정합니다. `basis`에 무엇을 근거로 볼지 적습니다.
  - `human`: 사람이 전체 기록 화면에서 페이지의 크기만큼 찍은 그림을 보고 판정합니다.
- 주행 도중에 계획서를 다시 내면 새로 승인받을 때까지 멈춥니다. 바뀐 케이스는 처음부터 다시 하고, 앞의 실패는 "앞선 계획에서의 실패"로 남습니다. 한 주행에 30번까지 낼 수 있습니다.

## 테스트 범위 목록과 모아 보기

계획서에는 이번 주행에서 돌 케이스만 있습니다. 시험할 케이스를 모두 적은 **범위 목록**을 `qav start --coverage '<파일>'`로 함께 주면, 여러 주행의 결과를 모은 화면에서 아직 돌리지 않은 케이스까지 보입니다.

- 패널의 [모아 보기 열기]를 누르면 열립니다. 케이스마다 가장 최근에 돌린 결과(초록 `✓` 통과, 빨강 `✕` 실패, 회색 `○` 안 돌림 등), 마지막으로 돌린 때, 지난 결과가 있고, 그 케이스의 기록으로 바로 갑니다.
- 범위 목록은 사람이 승인 화면에서 함께 확인합니다. 지난번에 승인한 목록에서 빠지거나 제목이 바뀐 케이스가 있거나, 다 견주지 못했거나, 같은 대상 주소에 아직 확인하지 않은 다른 이름의 목록이 있으면 따로 확인해야 승인할 수 있습니다.
- 목록 없이 돌린 주행도 대상 주소가 같은 것끼리 모아 보입니다. 다만 한 번도 돌리지 않은 케이스는 보이지 않습니다.
- 통과여도 확인 방법이 앞 주행과 달라졌거나 다시 확인해 통과했으면 점에 테두리가 있고 까닭이 적힙니다.
- 계획서가 승인된 최근 200개 주행까지 봅니다. 읽지 못했거나 보지 않은 주행이 있으면 그 수가 보입니다.

양식은 [테스트 범위 목록의 모양](plugin/skills/qav-browser-qa/references/coverage-format.md)에, 본보기는 [demo-coverage.json](plugin/skills/qav-browser-qa/examples/demo-coverage.json)에 있습니다.

## 사람 없이 도는 주행

이 컴퓨터에서 도는 서버를 에이전트가 혼자 시험하게 할 때 `qav start`에 `--unattended`를 더합니다. 도구가 계획서를 바로 승인하고 `qav done`에서 마무리합니다. `--headless`를 더하면 창도 띄우지 않습니다.

- 대상 주소는 `127.x.x.x`, `[::1]`, `localhost`와 그 하위 이름만 됩니다. 비밀값과 파일 올리기는 쓸 수 없습니다.
- 사람이 판단할 항목은 판단 대기로 남고 통과로 세지 않습니다.
- 패널, 전체 기록, 보고서, 모아 보기에 사람이 승인하지 않은 주행이라고 적힙니다.
- 같은 이름의 프로필을 적어도 사람이 로그인해 둔 프로필을 쓰지 않습니다.
- 사람이 마지막 주행을 멈췄으면 열리지 않습니다. 사람이 승인하는 주행을 한 번 돌거나 `qav unattended on`을 다시 실행하면 열립니다.
- **처음에는 꺼져 있습니다.** 쓰려면 사람이 터미널에서 `qav unattended on`을 한 번 실행하고, 다시 막으려면 `qav unattended off`를 실행합니다. 켜면 이 컴퓨터의 서버라면 무엇이든 승인 없이 대상이 될 수 있습니다. 포트 포워딩으로 연 운영 관리 화면이나 DB 화면도 그렇습니다. 켜기 전에 [알려진 한계](docs/known-limits.md#무인-주행)를 읽어 주세요.

## 명령

옵션의 뜻과 답의 속성은 `qav <명령> --help`에 있습니다.

### 에이전트가 쓰는 명령

성공하면 표준 출력에 JSON 한 줄을 내고 종료 코드 0, 실패하면 표준 오류에 `{"code","message"}`를 내고 종료 코드 2로 끝납니다.

| 명령 | 하는 일 |
| --- | --- |
| `qav start --name <이름> --hosts <a,b> --profile <이름>` | 주행을 엽니다. `--account`(여러 번), `--notion`, `--upload-dir`, `--coverage`(테스트 범위 목록)를 더할 수 있습니다. `--unattended`와 `--headless`는 [사람 없이 도는 주행](#사람-없이-도는-주행)에 씁니다. `--notion`의 주소는 보고서 정보에 실릴 뿐이고, 적는 것은 노션 연결이 있는 에이전트입니다 |
| `qav plan submit <계획서.json>` | 계획서를 내고 승인을 청합니다 |
| `qav plan wait` | 승인(`approved`)이나 되돌림(`returned`과 `memo`)을 기다립니다 |
| `qav snapshot` | 지금 화면의 요소와 번호, 탭 목록을 읽습니다. 창 밖에 있는 것까지 페이지 전체를 읽습니다. 계획의 한 줄이 읽기만 하는 일이면 `--case <번호> --step <번호>`를 더해 그 줄을 읽기로 했다고 남깁니다 |
| `qav act <goto\|click\|fill\|select\|press\|upload\|tab> --case <번호> --step <번호> --say <문장>` | 액션 하나를 합니다. 계획에 없는 액션이면 `--step` 대신 `--unplanned <이유>` |
| `qav check --case <번호> --expect <번호>` | 기대 결과 하나를 확인합니다. 에이전트가 판정하는 항목이면 `--verdict pass\|fail --reason <이유>`. 확인하지 못했으면 `--verdict unchecked --reason <까닭>`으로 미확인으로 남깁니다 |
| `qav flag --case <번호> --ref <번호>` | 화면에 지시처럼 보이는 글이 있다고 알립니다. 요소로 가리킬 수 없으면 `--ref` 대신 `--text <글>` |
| `qav case end <번호>` | 케이스를 끝냅니다 |
| `qav human <해 줄 일>` | 사람에게 일을 청하고 답(`done`, `cannot`)을 기다립니다. 무인 주행이면 바로 `absent`로 답합니다. 계획의 한 줄이면 `--case <번호> --step <번호>`를 더합니다 |
| `qav done` | 다 돌았다고 알리고 사람의 마무리를 기다립니다. `--note <글>` |
| `qav status` | 상태를 봅니다. `state`는 `no_daemon`, `no_run`, `active`, `ended` |
| `qav report` | 끝난 주행이면 보고서 파일과 그림의 전체 경로를, 끝나지 않았으면 주행 폴더와 단계를 돌려줍니다 |

- `--step`과 `--expect`는 1부터 셉니다. 화면에 보이는 번호와 같습니다.
- 액션마다 함께 쓰는 옵션: `goto`는 `--url`, `click`은 `--ref`, `fill`과 `select`는 `--ref`와 `--text`나 `--secret`, `press`는 `--key`(예: `Enter`, `Control+A`. `--ref`는 없어도 됨), `upload`는 `--ref`와 `--file`(올릴 파일의 경로), `tab`은 `--tab`입니다.
- `--tab`은 `snapshot`이 준 `tabs[].index`입니다.
- `--timeout <초>`는 `plan wait`, `human`, `done`이 기다릴 시간입니다(기본 100초). 지나면 `{"status":"waiting"}`을 돌려주고, 다시 부르면 이어서 기다립니다.
- `--on-dialog accept`는 그 액션이 띄운 `alert`와 `confirm`을 수락합니다. 적지 않으면 닫습니다.
- `--upload-dir`로 정한 폴더 안의 파일만 올릴 수 있습니다.
- `--secret <이름>`은 비밀값을 이름으로만 넣습니다.

### 사람이 터미널에서 쓰는 명령

| 명령 | 하는 일 |
| --- | --- |
| `qav secret set <이름> --host <호스트>` | 비밀값을 등록합니다. 값은 따로 묻습니다 |
| `qav secret list`, `qav secret rm <이름>` | 등록한 이름을 보거나 지웁니다 |
| `qav unattended on`, `qav unattended off` | 에이전트가 사람 없이 도는 주행을 열 수 있게 하거나 열지 못하게 합니다. 처음에는 꺼져 있습니다. 사람이 주행을 멈춘 뒤에 다시 `on`을 실행하면 무인 주행을 또 열 수 있습니다. 이미 도는 주행은 멈추지 않습니다 |
| `qav panel` | 닫은 옆 패널을 다시 엽니다 |
| `qav profile reset <이름>` | 브라우저 프로필을 지워 로그인을 처음으로 되돌립니다 |
| `qav demo` | 연습용 사이트를 띄웁니다 |
| `qav stop-daemon` | 뒤에서 도는 프로그램과 브라우저를 닫습니다 |

승인, 되돌려 보내기, 일시중지, 재개, 멈춤, 판단, 마무리는 명령이 없고 화면의 버튼으로만 됩니다. 무인 주행의 승인과 마무리는 도구가 합니다.

### 오류 코드

| 코드 | 뜻 |
| --- | --- |
| `usage` | 명령을 틀리게 적음 |
| `unknown_command` | 없는 명령 |
| `not_terminal` | 사람이 터미널에서만 쓸 수 있는 명령 |
| `file` | 계획서나 범위 목록 파일을 읽을 수 없음 |
| `no_daemon` | 도구가 돌고 있지 않음. qav start로 연다 |
| `daemon_failed` | 도구를 띄우지 못함 |
| `no_run` | 열린 주행이 없음 |
| `unfinished_run` | 끝나지 않은 주행이 있어 새로 열 수 없음 |
| `not_approved` | 사람이 계획서를 아직 승인하지 않음 |
| `bad_request` | 요청의 내용이 틀림 |
| `busy` | 앞의 명령이 끝나지 않았거나 사람 차례임 |
| `stale` | 화면이 바뀌어 요소 번호가 낡음. snapshot을 다시 한다 |
| `host` | 대상 주소 목록 밖으로 가거나 목록 밖의 탭이나 틀을 쓰려다 막힘. 무인 주행에서는 새 창으로 보내는 폼도 막힌다 |
| `secret_site` | 비밀값을 넣어도 되는 사이트가 아님 |
| `wrong_element` | 그 요소에는 할 수 없는 액션이라 하지 않음. 케이스의 실패로 남지 않는다 |
| `bad_value` | 그 칸에 넣을 수 없는 값이라 하지 않음. 케이스의 실패로 남지 않는다 |
| `no_tab` | 그 번호의 탭이 없음. 케이스의 실패로 남지 않는다 |
| `secret_unavailable` | 등록된 비밀값을 읽지 못해 기록할 수 없음. 사람이 열쇠 보관함을 확인해야 한다 |
| `stopped` | 주행이 멈춤. 더 할 수 없다 |
| `cancelled` | 명령이 끊겨 취소됨 |
| `action_failed` | 액션을 했지만 실패함. 케이스의 실패로 기록된다 |
| `engine` | 브라우저에서 오류가 남 |
| `no_view` | 사람의 화면에 보일 상태를 만들지 못해 새 일을 받지 않음. 사람에게 알린다 |
| `run_full` | 이 주행의 기록이 상한에 닿음. qav done으로 끝내고 새 주행에서 이어 간다 |
| `unattended` | 무인 주행에서는 할 수 없는 일이거나, 무인 주행이 꺼져 있거나, 사람이 주행을 멈춘 뒤라 무인 주행을 열 수 없음 |
| `too_large` | 보낸 것이 너무 큼 |
| `unauthorized` | 열쇠값이 맞지 않음. 다른 데몬이 돌고 있을 수 있다 |
| `forbidden` | 이 도구가 보낸 요청이 아님 |
| `not_found` | 없는 경로. 도구의 판이 서로 다를 수 있다 |
| `internal` | 도구 안의 오류 |

## 기록과 보고서

데이터는 `~/.qav`(환경 변수 `QAV_HOME`으로 바꿀 수 있음)에 있습니다. 주행마다 `runs/<주행 번호>/`에 사건 기록 `events.jsonl`, 스크린샷, 보고서 `report.md`가 남습니다. 보고서는 마무리하거나 멈출 때 만들어지고, 지난 주행은 전체 기록 화면의 주행 목록에서 다시 볼 수 있습니다. 범위 목록의 내용은 사건 기록에 함께 남고, 파일의 경로는 남기지 않습니다.

## 보안에서 지키는 것

- 데몬은 `127.0.0.1`에서만 듣고, 요청마다 열쇠값과 출처를 봅니다. 전용 브라우저는 밖에서 붙을 수 있는 디버깅 포트를 열지 않습니다.
- 승인과 조작 버튼은 `qav`가 띄운 창에서만 됩니다. 그 주소를 다른 브라우저로 열면 아무것도 보이지 않습니다.
- 전용 브라우저의 창은 승인한 대상 주소 밖으로 옮겨 가지 못합니다. 이 도구의 화면으로도 가지 못합니다.
- 비밀값은 운영체제의 열쇠 보관함에 두고, 등록한 사이트에만 넣습니다. **이 컴퓨터 밖의 사이트에는 `https` 주소에만 넣습니다.** `http`는 `localhost`와 `127.*` 같은 이 컴퓨터의 주소만 됩니다.
- 등록한 비밀값은 기록, 화면, 보고서, 에이전트에게 돌려주는 글에서 `‹이름›`으로 바뀌고, 화면에 글자로 보이면 스크린샷을 찍지 않습니다.

막지 못하는 것도 있습니다. 쓰기 전에 [알려진 한계](docs/known-limits.md)를 읽어 주세요. 특히 에이전트가 같은 컴퓨터의 다른 도구로 하는 일은 이 도구가 막지 못하므로, 에이전트 도구의 권한 설정에서 함께 좁혀야 합니다.

## 아직 없는 것

- 실제 에이전트(Claude Code, Codex)가 지침을 따라 도는 것과 노션에 보고서를 적는 것의 확인. 지침과 포장은 있지만 아직 해 보지 않았습니다. 해 보는 순서는 [실제 에이전트로 확인하기](docs/verification/agent-pack.md)와 [모아 보기를 실제 에이전트로 확인하기](docs/verification/coverage.md)에 있습니다. 실제로 움직이는 웹 앱(홀덤 게임)으로 해 보는 순서와 예시 계획서는 [홀덤 게임으로 시연하기](docs/demos/holdem.md)에 있습니다
- Windows와 Linux에서의 확인

써 본 의견은 [사용 의견 양식](docs/feedback.md)에 적고, 요구에서 고친 것까지는 [요구에서 고친 것까지](docs/requirements-trail.md)에 모읍니다.

## 개발

```sh
npm install
npm run typecheck
npm test
```

시험은 창이 보이지 않는 Chromium으로 돕니다. 설계는 [docs/design.md](docs/design.md), 만든 순서는 [1차 계획](docs/plans/plan-1-core.md)과 [2차 계획](docs/plans/plan-2-agent-pack.md)에 있습니다.

## 라이선스

[Apache-2.0](LICENSE)
