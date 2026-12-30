import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { MAX_COVERAGE_BYTES } from '../core/coverage.js';
import { profileDir } from '../core/paths.js';
import { setUnattended } from '../core/unattended.js';
import { KeyringSecretStore, secretNameProblem, secretProblem } from '../core/secrets.js';
import type { SecretStore } from '../core/secrets.js';
import { hostPatternProblem } from '../core/hosts.js';
import type { ActionKind, ActionRequest } from '../core/types.js';
import { alive } from '../daemon/info.js';
import { CliError, ordinal, parseArgs, seconds } from './args.js';
import type { Parsed } from './args.js';
import { Client, ensureDaemon, spawnDaemon } from './client.js';
import { helpText } from './commands.js';
import { askHidden } from './prompt.js';

export { AGENT_COMMANDS, ERROR_CODES, HUMAN_COMMANDS } from './commands.js';
export { REPLIES } from './replies.js';

/** 에이전트의 도구가 명령 하나를 2분쯤에 끊으므로 그보다 짧게 기다린다 */
const DEFAULT_WAIT_S = 100;
const HOLD_MS = 25_000;
const STOP_MS = 10_000;

export interface CliIo {
  out(s: string): void;
  err(s: string): void;
  stdin: NodeJS.ReadableStream & { isTTY?: boolean };
  /** 시험에서 바꿔 끼우는 것 */
  secrets?: SecretStore;
  spawnDaemon?: (found: AbortSignal) => Promise<void> | void;
}

type Run = (p: Parsed, io: CliIo) => Promise<object>;

async function connected(): Promise<Client> {
  const client = await Client.find();
  if (!client) throw new CliError('no_daemon', '도구가 돌고 있지 않습니다. qav start로 주행을 열어 주세요');
  return client;
}

/** 답이 올 때까지, 또는 --timeout이 지날 때까지 다시 부른다 */
async function waitFor(p: Parsed, path: string, body: object = {}): Promise<object> {
  const client = await connected();
  const until = Date.now() + seconds(p.get('timeout'), DEFAULT_WAIT_S) * 1000;
  for (;;) {
    const left = Math.max(0, until - Date.now());
    const reply = await client.call('POST', path, { ...body, timeoutMs: Math.min(left, HOLD_MS) });
    if (reply.status !== 'waiting' || Date.now() >= until) return reply;
  }
}

/** 계획서나 범위 목록을 읽는다. what은 문구에 쓸 이름이고, 파일의 경로와 내용은 문구에 넣지 않는다 */
function readJson(file: string, what: string): unknown {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    throw new CliError('file', `${what} 파일을 읽을 수 없습니다`);
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new CliError('file', `${what} 파일이 JSON이 아닙니다`);
  }
}

/** 데몬이 받지 않을 만큼 크면 보내기 전에 알린다. 파이프와 장치는 끝없이 읽을 수 있어 열지 않는다 */
function readCoverage(file: string): unknown {
  let size: number | undefined;
  try {
    const stat = statSync(file);
    if (stat.isFile()) size = stat.size;
  } catch {
    // 오류의 원문에는 전체 경로가 있어 옮기지 않는다
  }
  if (size === undefined) throw new CliError('file', '범위 목록 파일을 읽을 수 없습니다');
  if (size > MAX_COVERAGE_BYTES) throw new CliError('file', '범위 목록 파일이 256KB를 넘습니다');
  return readJson(file, '범위 목록');
}

/** 명령에 적은 것을 데몬에 보낼 모양으로 바꾼다. 지침의 시험도 부른다 */
export function actionRequest(p: Parsed): ActionRequest {
  const step = p.get('step');
  const unplanned = p.get('unplanned');
  if ((step === undefined) === (unplanned === undefined)) throw new CliError('usage', '--step과 --unplanned 가운데 하나만 적어야 합니다');
  const secretName = p.get('secret');
  if (secretName !== undefined && p.get('text') !== undefined) throw new CliError('usage', '--secret과 --text는 함께 쓸 수 없습니다. 비밀값은 이름으로만 적습니다');
  const tab = p.get('tab');
  if (tab !== undefined && !/^\d{1,4}$/.test(tab)) throw new CliError('usage', '--tab은 snapshot의 tabs[].index여야 합니다');
  const fields = {
    expect: p.get('expect'), ref: p.get('ref'), text: p.get('text'), secretName, url: p.get('url'), key: p.get('key'), file: p.get('file'),
    tabIndex: tab === undefined ? undefined : Number(tab),
    unplannedReason: unplanned,
    onDialog: p.get('on-dialog') as ActionRequest['onDialog'],
  };
  return {
    caseId: p.get('case')!,
    step: step === undefined ? null : ordinal(step, '--step') - 1,
    say: p.get('say')!,
    kind: p.argument as ActionKind,
    ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)),
  };
}

/** 읽거나 사람이 하는 계획 줄. 케이스와 줄을 함께 적었거나 둘 다 없어야 한다 */
function stepOf(p: Parsed): { caseId?: string; step?: number } {
  const caseId = p.get('case');
  const step = p.get('step');
  if ((caseId === undefined) !== (step === undefined)) throw new CliError('usage', '--case와 --step은 함께 적어야 합니다');
  return caseId === undefined ? {} : { caseId, step: ordinal(step!, '--step') - 1 };
}

const COMMANDS: Record<string, Run> = {
  start: async (p, io) => {
    const uploadDir = p.get('upload-dir');
    const notionUrl = p.get('notion');
    const coverage = p.get('coverage');
    const config = {
      name: p.get('name')!,
      hosts: p.get('hosts')!.split(',').map((h) => h.trim()),
      profile: p.get('profile')!,
      accounts: p.all('account'),
      ...(notionUrl === undefined ? {} : { notionUrl }),
      ...(uploadDir === undefined ? {} : { uploadDir: resolve(uploadDir) }),
      ...(coverage === undefined ? {} : { coverage: readCoverage(coverage) }),
      ...(p.get('unattended') === undefined ? {} : { unattended: true }),
      ...(p.get('headless') === undefined ? {} : { headless: true }),
    };
    return (await ensureDaemon(io.spawnDaemon ?? spawnDaemon)).call('POST', 'start', { config });
  },
  'plan submit': async (p) => {
    const plan = readJson(p.argument!, '계획서');
    return (await connected()).call('POST', 'plan', { plan });
  },
  'plan wait': (p) => waitFor(p, 'plan/wait'),
  snapshot: async (p) => {
    const of = stepOf(p);
    return (await connected()).call('POST', 'snapshot', of);
  },
  act: async (p) => {
    const request = actionRequest(p);
    const { ok, error, ...rest } = await (await connected()).call('POST', 'act', { request });
    if (!ok) throw new CliError('action_failed', String(error), rest);
    return { ok, ...rest };
  },
  check: async (p) => {
    const index = ordinal(p.get('expect')!, '--expect') - 1;
    const verdict = p.get('verdict');
    const reason = p.get('reason');
    return (await connected()).call('POST', 'check', {
      caseId: p.get('case')!, index, ...(verdict === undefined ? {} : { verdict }), ...(reason === undefined ? {} : { reason }),
    });
  },
  flag: async (p) => {
    const ref = p.get('ref');
    const text = p.get('text');
    if ((ref === undefined) === (text === undefined)) throw new CliError('usage', '--ref와 --text 가운데 하나만 적어야 합니다');
    return (await connected()).call('POST', 'flag', { caseId: p.get('case')!, ...(ref === undefined ? { text } : { ref }) });
  },
  'case end': async (p) => (await connected()).call('POST', 'case-end', { caseId: p.argument! }),
  human: async (p) => waitFor(p, 'human', { ask: p.argument!, ...stepOf(p) }),
  done: (p) => waitFor(p, 'done', p.get('note') === undefined ? {} : { note: p.get('note') }),
  status: async () => {
    const client = await Client.find();
    if (!client) return { state: 'no_daemon' };
    return (await client.call('GET', 'status')) ?? { state: 'no_run' };
  },
  // 다 끝나고 도구가 꺼진 뒤에도 볼 수 있어야 하므로, 꺼져 있으면 띄운다
  report: async (_p, io) => (await ensureDaemon(io.spawnDaemon ?? spawnDaemon)).call('GET', 'report'),

  'secret set': async (p, io) => {
    const name = p.argument!;
    const hosts = p.all('host');
    const nameProblem = secretNameProblem(name);
    if (nameProblem) throw new CliError('usage', nameProblem);
    for (const host of hosts) {
      const problem = hostPatternProblem(host);
      if (problem) throw new CliError('usage', `--host: ${problem}`);
    }
    const value = await askHidden(io.stdin, (s) => io.err(s), `${name}의 값(화면에 보이지 않습니다): `);
    const problem = secretProblem(value);
    if (problem) throw new CliError('usage', problem);
    secretsOf(io).set(name, value, hosts);
    return { saved: name, hosts };
  },
  'secret list': async (_p, io) => ({ secrets: secretsOf(io).list().map(({ name, hosts }) => ({ name, hosts })) }),
  'secret rm': async (p, io) => {
    const known = secretsOf(io).list().some((s) => s.name === p.argument);
    if (!known) throw new CliError('usage', '등록되지 않은 이름입니다');
    secretsOf(io).remove(p.argument!);
    return { removed: p.argument };
  },
  unattended: async (p) => {
    if (p.argument !== 'on' && p.argument !== 'off') throw new CliError('usage', 'on이나 off를 적어야 합니다');
    setUnattended(p.argument === 'on');
    const status = await (await Client.find())?.call('GET', 'status');
    // 끈 사람이 이미 도는 것까지 멈춘 줄 알지 않게 한다
    return { unattended: p.argument, ...(p.argument === 'off' && status?.unattended && status.state === 'active' ? { running: true } : {}) };
  },
  panel: async (_p, io) => (await ensureDaemon(io.spawnDaemon ?? spawnDaemon)).call('POST', 'panel'),
  'profile reset': async (p) => {
    let dir: string;
    try {
      dir = profileDir(p.argument!);
    } catch {
      throw new CliError('usage', '프로필의 이름이 틀렸습니다');
    }
    const status = await (await Client.find())?.call('GET', 'status');
    // 멈춘 주행의 브라우저는 아직 떠 있을 수 있다
    if (status && status.profile === p.argument && status.phase !== 'finalized') {
      throw new CliError('busy', '이 프로필을 쓰는 브라우저가 떠 있습니다. qav stop-daemon을 먼저 해 주세요');
    }
    if (!existsSync(dir)) throw new CliError('usage', '없는 프로필입니다');
    rmSync(dir, { recursive: true });
    return { reset: p.argument };
  },
  demo: async (_p, io) => {
    const { startDemo } = (await import(new URL('../demo/server.js', import.meta.url).href)) as { startDemo(): Promise<{ appUrl: string; payUrl: string; close(): Promise<void> }> };
    const demo = await startDemo();
    io.out(JSON.stringify({ appUrl: demo.appUrl, email: 'demo@example.test', password: '아무 8자 이상' }));
    await new Promise<void>((r) => ['SIGINT', 'SIGTERM', 'SIGHUP'].forEach((s) => process.once(s, () => r())));
    await demo.close();
    return { closed: true };
  },
  'stop-daemon': async () => {
    const client = await Client.find();
    if (!client) return { stopped: false, reason: '돌고 있지 않습니다' };
    process.kill(client.info.pid, 'SIGTERM');
    for (const until = Date.now() + STOP_MS; alive(client.info.pid); await new Promise((r) => setTimeout(r, 50))) {
      if (Date.now() > until) throw new CliError('daemon_failed', '도구가 끝나지 않습니다');
    }
    return { stopped: true };
  },
};

const secretsOf = (io: CliIo): SecretStore => io.secrets ?? new KeyringSecretStore();

function version(): string {
  return (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;
}

/** 종료 코드를 돌려준다. 성공은 0, 실패는 2 */
export async function main(argv: string[], io: CliIo): Promise<number> {
  try {
    if (argv[0] === '--version') {
      io.out(JSON.stringify({ version: version() }));
      return 0;
    }
    if (argv[0] === '--help') {
      io.out(helpText());
      return 0;
    }
    const parsed = parseArgs(argv);
    if (parsed.help) {
      io.out(helpText(parsed.command));
      return 0;
    }
    if (parsed.human && !io.stdin.isTTY) throw new CliError('not_terminal', '사람이 터미널에서 직접 쓰는 명령입니다');
    io.out(JSON.stringify(await COMMANDS[parsed.command.name]!(parsed, io)));
    return 0;
  } catch (e) {
    const known = e instanceof CliError ? e : new CliError('internal', e instanceof Error ? e.message : '알 수 없는 오류');
    io.err(JSON.stringify({ code: known.code, message: known.message, ...known.extra }));
    return 2;
  }
}
