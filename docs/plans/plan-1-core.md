# 1차 계획: 프로그램 본체

에이전트가 `qav` 명령으로만 브라우저를 몰고, 사람이 옆 패널에서 승인하고 따라가며 멈출 수 있는 로컬 프로그램을 만드는 계획입니다. 실제로 만든 것에 맞춰 줄여 적었습니다. 왜 이렇게 나눴는지는 [설계](../design.md)에 있습니다.

**쓰는 것**: Node 20 이상, TypeScript, Playwright(Chromium), vitest, `@napi-rs/keyring`. 웹 서버는 Node에 든 `http`, 실시간 갱신은 Server-Sent Events, 화면은 프레임워크 없이 만든 ES 모듈입니다.

## 모든 단계에서 지킨 것

- 예시와 시험의 대상은 `demo/`의 연습용 사이트뿐입니다. 특정 사이트의 모양을 아는 코드를 `src/`에 넣지 않습니다.
- 데몬은 `127.0.0.1`에서만 듣고, 브라우저는 디버깅 포트 없이 띄웁니다.
- 시험 대상과 에이전트의 글은 화면에 텍스트 노드로만 넣습니다.
- 비밀값은 명령 인자, 기록, 스크린샷, 보고서, 에이전트에게 돌려주는 글에 남기지 않습니다.

## 특히 살핀 것

1. 멈춤과 액션이 거의 동시에 올 때, 멈춤이 기록된 뒤에는 입력이 나가지 않습니다.
2. 화면이 바뀌어 요소 번호가 낡았을 때, 엉뚱한 요소를 누르지 않고 다시 읽으라고 답합니다.
3. 비밀값이 주소의 쿼리, 오류 문구, 에이전트가 쓴 이유에 다시 나타나도 가립니다.
4. 글에 태그, 아주 긴 줄, 줄바꿈이 있어도 화면과 보고서가 깨지지 않습니다.
5. 데몬이 죽었다 다시 떠도 승인되지 않은 주행이 승인된 것으로 바뀌지 않습니다.

## 단계

### 묶음 가: 브라우저 없이 되는 것

| 단계 | 만든 것 | 시험 |
| --- | --- | --- |
| 1. 계획서 | `core/types`, `core/plan`, `core/config` | `tests/core/plan`, `config` |
| 2. 사건 기록과 상태 계산 | `core/events`, `core/state`, `core/paths` | `tests/core/events`, `state`, `paths` |
| 3. 주소 목록, 비밀값, 가리기 | `core/hosts`, `core/urls`, `core/secrets`, `core/redact`, `core/escapes` | `tests/core/hosts`, `urls`, `secrets`, `redact` |
| 4. 주행 제어기 | `daemon/run`, `gate`, `recorder`, `shots`, `trim`, `uploads`, `engine/engine`, `engine/fake` | `tests/daemon/run`, `guards`, `leaks`, `trust`, `contract` |

### 묶음 나: 브라우저, 데몬, 명령

| 단계 | 만든 것 | 시험 |
| --- | --- | --- |
| 5. 연습용 사이트 | `demo/server`, `demo/site` | `tests/demo` |
| 6. 띄우기, 화면 읽기, 이동 막기 | `engine/playwright`, `engine/guard`, `engine/page-script` | `tests/engine/snapshot`, `hosts`, `view` |
| 7. 커서, 액션, 스크린샷, 확인 | `engine/input`, `engine/overlay`, `engine/errors` | `tests/engine/act`, `run`, `site` |
| 8. HTTP 서버와 인증, 패널 창, 잠금 | `daemon/server`, `auth`, `host`, `panel`, `lock`, `main` | `tests/daemon/server`, `panel`, `lock`, `env` |
| 9. `qav` 명령 | `cli/*` | `tests/cli`, `tests/e2e/qav` |

### 묶음 다: 화면과 보고서

| 단계 | 만든 것 | 시험 |
| --- | --- | --- |
| 10. 옆 패널과 승인 화면 | `ui/panel`, `ui/dom`, `ui/api`, `ui/labels`, `ui/rows` | `tests/ui/panel`, `dom` |
| 11. 전체 기록 화면과 지난 주행 | `ui/record`, `ui/timeline`, `daemon/past` | `tests/ui/record` |
| 12. 보고서 | `report/build`, `report/markdown`, `daemon/report` | `tests/report`, `tests/daemon/nearby` |
| 13. 끝에서 끝까지와 문서 | `README.md`, `docs/` | `tests/e2e/drive`, `tests/words` |

## 처음 계획에서 달라진 것

- **패널의 인증**: 주소의 `#` 뒤에 열쇠값을 싣는 대신, 데몬이 패널 창의 요청에 머리말로 붙입니다. 열쇠값이 주소, 프로세스 인자, 화면의 스크립트에 남지 않습니다.
- **비밀값의 사이트**: 비밀값마다 넣어도 되는 사이트를 정하고, 이 컴퓨터 밖에서는 `https`만 받습니다.
- **계획서를 다시 낼 때**: 기대 결과 하나씩 이어받는 대신, 케이스가 통째로 같을 때만 이어받습니다. 앞선 실패는 따로 남깁니다.
- **막힘과 실패**: 에이전트의 조작 실수, 막힌 이동, 도구의 오류를 사이트의 실패와 나눠 셉니다.
- **대화 상자**: 처음 계획에 없던 것입니다. 기본으로 닫고, 액션마다 수락을 고를 수 있습니다.
- **파일 올리기**: 승인받은 폴더 안의 파일만 됩니다.
- **리다이렉트**: Playwright의 요청 가로채기가 보지 못하는 리다이렉트는 탭마다 붙인 CDP 세션으로 막습니다.

## 다음 계획에서 할 것

자동 검사, 에이전트 지침과 플러그인, 노션에 보고서 적기, 실제 에이전트로 연습용 사이트를 도는 확인.
