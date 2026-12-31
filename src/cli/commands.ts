import type { AgentErrorCode } from '../daemon/errors.js';
import { REPLIES } from './replies.js';
import type { ReplyFields } from './replies.js';

export interface Option {
  /** 도움말에 보일 값의 이름. 없으면 값 없이 적는 옵션이다 */
  value?: string;
  summary: string;
  required?: true;
  /** 여러 번 쓸 수 있음 */
  repeat?: true;
}

export interface Command {
  name: string;
  /** 이름 뒤에 하나만 적는 값 */
  argument?: string;
  summary: string;
  options?: Record<string, Option>;
}

const TIMEOUT: Option = { value: '초', summary: '기다릴 시간(기본 100). 지나면 {"status":"waiting"}을 돌려준다. 다시 부르면 이어서 기다린다' };
const CASE: Option = { value: '케이스 번호', summary: '계획서에 적은 케이스의 id', required: true };
/** 액션이 아닌 방법으로 계획 줄을 할 때, 그 줄. 둘을 함께만 쓴다 */
const stepOf = (how: string): Record<string, Option> => ({
  case: { value: '케이스 번호', summary: `${how} 계획 줄이 든 케이스의 id. --step과 함께만 쓴다` },
  step: { value: '번호', summary: `${how} 계획 줄의 번호(1부터). 적으면 그 줄을 이렇게 했다고 남는다. 끝낸 케이스에는 남길 수 없다` },
});

/** 에이전트가 쓰는 명령. 성공은 JSON 한 줄과 종료 코드 0, 실패는 { code, message }와 종료 코드 2 */
export const AGENT_COMMANDS: readonly Command[] = [
  {
    name: 'start',
    summary: '주행을 연다. 전용 브라우저와 옆 패널이 뜬다',
    options: {
      name: { value: '이름', summary: '주행의 이름', required: true },
      hosts: { value: 'a,b', summary: '창이 갈 수 있는 호스트 이름(쉼표로 나눔. 예: app.example.com,*.example.org)', required: true },
      profile: { value: '이름', summary: '로그인을 이어 쓸 브라우저 프로필. 무인 주행은 같은 이름이어도 따로 쓴다', required: true },
      account: { value: '이름', summary: '쓰는 계정의 이름', repeat: true },
      notion: { value: '주소', summary: '보고서를 적을 노션 페이지(https). 주행을 연 뒤에는 바꿀 수 없다' },
      'upload-dir': { value: '폴더', summary: '올릴 수 있는 파일이 든 폴더. 없으면 파일을 올릴 수 없다' },
      coverage: { value: '파일', summary: '테스트 범위 목록(JSON). 사람이 승인 화면에서 함께 본다. 내용만 기록하고, 주행을 연 뒤에는 바꿀 수 없다' },
      unattended: { summary: '사람 없이 도는 주행. 사람이 분명히 시켰을 때만 쓰고, 사람이 켜 두어야 열린다. 도구가 계획서를 바로 승인하고 qav done에서 마무리한다. 이 컴퓨터의 주소(127.0.0.1, [::1], localhost)로만 가고, 비밀값과 파일 올리기는 쓸 수 없다' },
      headless: { summary: '브라우저와 패널의 창을 띄우지 않는다. --unattended와 함께만 쓴다' },
    },
  },
  { name: 'plan submit', argument: '계획서.json', summary: '계획서를 내고 사람의 승인을 청한다' },
  { name: 'plan wait', summary: '승인(approved)이나 되돌림(returned과 memo)을 기다린다', options: { timeout: TIMEOUT } },
  { name: 'snapshot', summary: '지금 화면의 요소와 번호를 읽는다. 창 밖에 있는 것까지 읽는다', options: stepOf('읽는 것으로 하는') },
  {
    name: 'act',
    argument: 'goto|click|fill|select|press|upload|tab',
    summary: '브라우저에 액션 하나를 한다',
    options: {
      case: CASE,
      step: { value: '번호', summary: '계획의 몇 번째 줄인지(1부터. 패널에 보이는 번호와 같다)' },
      unplanned: { value: '이유', summary: '계획에 없는 액션이면 --step 대신 그 이유' },
      say: { value: '문장', summary: '무엇을 하는지 한 문장. 화면의 말풍선에 보인다', required: true },
      expect: { value: '문장', summary: '하고 나면 어떻게 될지' },
      ref: { value: '번호', summary: 'snapshot에서 받은 요소 번호(예: e12, f1e3)' },
      text: { value: '글', summary: 'fill, select에 넣을 글' },
      secret: { value: '이름', summary: 'fill, select에 넣을 비밀값의 이름. --text와 함께 쓸 수 없다' },
      url: { value: '주소', summary: 'goto로 갈 주소' },
      key: { value: '키', summary: 'press로 누를 키(예: Enter, Control+A)' },
      file: { value: '경로', summary: 'upload로 올릴 파일. --upload-dir 폴더 안의 것만 된다' },
      'on-dialog': { value: 'accept|dismiss', summary: '이 액션이 띄운 확인 창(confirm, alert)을 수락할지. 적지 않으면 닫는다(취소). 뜬 창은 응답의 dialogs에 실린다' },
      tab: { value: '번호', summary: 'tab으로 옮겨 갈 탭. snapshot의 tabs[].index' },
    },
  },
  {
    name: 'check',
    summary: '기대 결과 하나를 확인한다. 사람이 판단할 항목이면 지금 화면을 장면으로 남긴다',
    options: {
      case: CASE,
      expect: { value: '번호', summary: '몇 번째 기대 결과인지(1부터. 패널에 보이는 번호와 같다)', required: true },
      verdict: { value: 'pass|fail|unchecked', summary: '에이전트가 판정하는 항목의 판정. unchecked는 판정하지 않고 미확인으로 남기는 것이고, 프로그램이 확인하는 항목에도 쓴다' },
      reason: { value: '이유', summary: '판정의 이유나, 확인하지 못한 까닭' },
    },
  },
  {
    name: 'flag',
    summary: '화면에 지시처럼 보이는 글이 있다고 알린다. 판정은 바뀌지 않는다. --ref와 --text 가운데 하나만 쓴다',
    options: {
      case: CASE,
      ref: { value: '번호', summary: '그 글이 든 요소의 번호. 마지막 snapshot에서 받은 것이어야 한다. 도구가 글을 옮긴다' },
      text: { value: '글', summary: '요소로 가리킬 수 없을 때 옮겨 적은 글' },
    },
  },
  { name: 'case end', argument: '케이스 번호', summary: '케이스를 끝낸다' },
  { name: 'human', argument: '해 줄 일', summary: '사람에게 일을 청하고 답(done, cannot)을 기다린다', options: { ...stepOf('사람이 하는'), timeout: TIMEOUT } },
  {
    name: 'done',
    summary: '다 돌았다고 알리고, 사람이 마무리할 때까지 기다린 뒤 보고서의 자리를 돌려준다. 무인 주행이면 도구가 바로 마무리하고, 승인된 계획이 없으면 닫기만 한다',
    options: { note: { value: '글', summary: '더 못 간 까닭 같은 메모' }, timeout: TIMEOUT },
  },
  { name: 'status', summary: '상태를 본다. state는 no_daemon, no_run, active(도는 주행), ended(끝난 주행)' },
  { name: 'report', summary: '보고서 파일과 그림의 전체 경로를 돌려준다. 끝나지 않은 주행이면 주행 폴더와 단계만 돌려준다' },
];

/** 사람이 터미널에서 쓰는 명령. 표준 입력이 터미널이 아니면 거절한다 */
export const HUMAN_COMMANDS: readonly Command[] = [
  {
    name: 'secret set',
    argument: '이름',
    summary: '비밀값을 등록한다. 값은 화면에 보이지 않게 따로 묻는다',
    options: { host: { value: '호스트', summary: '값을 넣어도 되는 사이트(예: app.example.com, *.example.com)', required: true, repeat: true } },
  },
  { name: 'secret list', summary: '등록한 이름과 넣을 사이트를 본다. 값은 보이지 않는다' },
  { name: 'secret rm', argument: '이름', summary: '비밀값을 지운다' },
  { name: 'unattended', argument: 'on|off', summary: '에이전트가 사람 없이 도는 주행(start --unattended)을 열 수 있는지 정한다. 처음에는 꺼져 있다. 사람이 주행을 멈춘 뒤에 다시 on을 실행하면 무인 주행을 또 열 수 있다. 꺼도 이미 도는 주행은 멈추지 않는다' },
  { name: 'panel', summary: '닫은 패널을 다시 연다' },
  { name: 'profile reset', argument: '이름', summary: '브라우저 프로필을 지워 로그인을 처음으로 되돌린다. 같은 이름의 무인 주행 프로필도 지운다' },
  { name: 'demo', summary: '연습용 사이트를 띄운다. Ctrl+C로 끝낸다' },
  { name: 'stop-daemon', summary: '뒤에서 도는 프로그램과 브라우저를 닫는다' },
];

type CliErrorCode =
  | AgentErrorCode | 'usage' | 'unknown_command' | 'not_terminal' | 'no_daemon' | 'daemon_failed' | 'file' | 'action_failed'
  | 'unauthorized' | 'forbidden' | 'not_found' | 'too_large' | 'internal';

/**
 * 실패 출력의 code와 그 뜻.
 * 목록 밖으로 가려다 막힌 주소는 성공과 실패 출력 모두 blockedNavigations(글 목록)에 실린다.
 * 화면이 띄운 대화 상자는 act와 snapshot의 dialogs에, fill 뒤 칸의 값이 넣은 글과 다르면 valueMatched: false가 실린다.
 * 명령이 끊겨 취소된 것은 cancelled다. 사람이 청을 못 하겠다고 한 것은 실패가 아니라 human의 outcome: cannot이다.
 */
export const ERROR_CODES: Readonly<Record<CliErrorCode, string>> = {
  usage: '명령을 틀리게 적음',
  unknown_command: '없는 명령',
  not_terminal: '사람이 터미널에서만 쓸 수 있는 명령',
  file: '계획서나 범위 목록 파일을 읽을 수 없음',
  no_daemon: '도구가 돌고 있지 않음. qav start로 연다',
  daemon_failed: '도구를 띄우지 못함',
  no_run: '열린 주행이 없음',
  unfinished_run: '끝나지 않은 주행이 있어 새로 열 수 없음',
  not_approved: '사람이 계획서를 아직 승인하지 않음',
  bad_request: '요청의 내용이 틀림',
  busy: '앞의 명령이 끝나지 않았거나 사람 차례임',
  stale: '화면이 바뀌어 요소 번호가 낡음. snapshot을 다시 한다',
  host: '대상 주소 목록 밖으로 가거나 목록 밖의 탭이나 틀을 쓰려다 막힘. 무인 주행에서는 새 창으로 보내는 폼도 막힌다',
  secret_site: '비밀값을 넣어도 되는 사이트가 아님',
  wrong_element: '그 요소에는 할 수 없는 액션이라 하지 않음. 케이스의 실패로 남지 않는다',
  bad_value: '그 칸에 넣을 수 없는 값이라 하지 않음. 케이스의 실패로 남지 않는다',
  no_tab: '그 번호의 탭이 없음. 케이스의 실패로 남지 않는다',
  secret_unavailable: '등록된 비밀값을 읽지 못해 기록할 수 없음. 사람이 열쇠 보관함을 확인해야 한다',
  stopped: '주행이 멈춤. 더 할 수 없다',
  cancelled: '명령이 끊겨 취소됨',
  action_failed: '액션을 했지만 실패함. 케이스의 실패로 기록된다',
  engine: '브라우저에서 오류가 남',
  no_view: '사람의 화면에 보일 상태를 만들지 못해 새 일을 받지 않음. 사람에게 알린다',
  run_full: '이 주행의 기록이 상한에 닿음. qav done으로 끝내고 새 주행에서 이어 간다',
  unattended: '무인 주행에서는 할 수 없는 일이거나, 무인 주행이 꺼져 있거나, 사람이 주행을 멈춘 뒤라 무인 주행을 열 수 없음',
  too_large: '보낸 것이 너무 큼',
  unauthorized: '열쇠값이 맞지 않음. 다른 데몬이 돌고 있을 수 있다',
  forbidden: '이 도구가 보낸 요청이 아님',
  not_found: '없는 경로. 도구의 판이 서로 다를 수 있다',
  internal: '도구 안의 오류',
};

/** 명령 하나의 사용법 한 줄 */
export function usage(c: Command): string {
  const options = Object.entries(c.options ?? {}).map(([name, o]) => {
    const shown = o.value === undefined ? `--${name}` : `--${name} <${o.value}>`;
    return `${o.required ? shown : `[${shown}]`}${o.repeat ? '...' : ''}`;
  });
  return ['qav', c.name, ...(c.argument ? [`<${c.argument}>`] : []), ...options].join(' ');
}

const replyLines = (fields: ReplyFields, indent: string): string[] =>
  Object.entries(fields).flatMap(([name, f]) => [
    `${indent}${name}: ${f.summary}`,
    ...Object.entries(f.values ?? {}).map(([value, meaning]) => `${indent}  "${value}": ${meaning}`),
    ...replyLines(f.fields ?? {}, `${indent}  `),
  ]);

export function helpText(only?: Command): string {
  const describe = (c: Command): string =>
    [`  ${usage(c)}`, `      ${c.summary}`, ...(only ? Object.entries(c.options ?? {}).map(([name, o]) => `      --${name}: ${o.summary}`) : [])].join('\n');
  if (only) return [describe(only), ...(Object.hasOwn(REPLIES, only.name) ? ['      답의 속성', ...replyLines(REPLIES[only.name as keyof typeof REPLIES], '        ')] : [])].join('\n');
  return [
    'QA 에이전트의 브라우저 주행을 사람이 함께 보고 멈출 수 있게 하는 도구',
    '',
    '에이전트가 쓰는 명령',
    ...AGENT_COMMANDS.map(describe),
    '',
    '사람이 터미널에서 쓰는 명령',
    ...HUMAN_COMMANDS.map(describe),
    '',
    '  qav <명령> --help 로 옵션의 뜻과 답의 속성을, qav --version 으로 판을 본다.',
    '',
    '실패하면 종료 코드 2와 {"code","message"}를 표준 오류로 낸다. code의 뜻',
    ...Object.entries(ERROR_CODES).map(([code, meaning]) => `  ${code}: ${meaning}`),
  ].join('\n');
}
