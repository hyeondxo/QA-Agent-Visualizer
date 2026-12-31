import { AGENT_COMMANDS, HUMAN_COMMANDS, usage } from './commands.js';
import type { Command } from './commands.js';

export class CliError extends Error {
  constructor(
    readonly code: string,
    message: string,
    /** 실패 출력에 함께 실을 것 */
    readonly extra: object = {},
  ) {
    super(message);
  }
}

export interface Parsed {
  command: Command;
  human: boolean;
  help: boolean;
  argument: string | undefined;
  /** 하나만 쓰는 옵션의 값 */
  get(name: string): string | undefined;
  all(name: string): string[];
}

/** 받은 글은 문구에 넣지 않는다. 실수로 적은 비밀값이 기록에 남을 수 있다 */
export function parseArgs(argv: string[]): Parsed {
  const find = (list: readonly Command[]): Command | undefined =>
    list.find((c) => c.name === argv.slice(0, c.name.split(' ').length).join(' '));
  const human = find(HUMAN_COMMANDS);
  const command = human ?? find(AGENT_COMMANDS);
  if (!command) throw new CliError('unknown_command', '모르는 명령입니다. qav --help로 명령을 볼 수 있습니다');

  const fail = (message: string): never => {
    throw new CliError('usage', `${message}. 사용법: ${usage(command)}`);
  };
  const values = new Map<string, string[]>();
  const positional: string[] = [];
  const rest = argv.slice(command.name.split(' ').length);
  let help = false;
  const isOption = (s: string): boolean => s === '--help' || (s.startsWith('--') && Object.hasOwn(command.options ?? {}, s.slice(2)));
  for (let i = 0; i < rest.length && !help; i++) {
    const arg = rest[i]!;
    if (arg === '--help') {
      help = true;
      continue;
    }
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    const name = arg.slice(2);
    const option = Object.hasOwn(command.options ?? {}, name) ? command.options![name]! : fail('모르는 옵션이 있습니다');
    const value = option.value === undefined ? '' : rest[++i];
    if (value === undefined || isOption(value)) return fail(`--${name} 뒤에 값이 있어야 합니다`);
    const before = values.get(name) ?? [];
    if (before.length > 0 && !option.repeat) fail(`--${name}은(는) 한 번만 쓸 수 있습니다`);
    values.set(name, [...before, value]);
  }
  if (!help) {
    if (positional.length !== (command.argument ? 1 : 0)) {
      fail(command.argument ? `<${command.argument}> 하나를 적어야 합니다(빈칸이 있으면 따옴표로 감쌉니다)` : '옵션이 아닌 값이 있습니다');
    }
    for (const [name, option] of Object.entries(command.options ?? {})) {
      if (option.required && !values.has(name)) fail(`--${name}이(가) 있어야 합니다`);
    }
  }
  return { command, human: human !== undefined, help, argument: positional[0], get: (name) => values.get(name)?.[0], all: (name) => values.get(name) ?? [] };
}

/** 1 이상의 정수. 사람이 보는 번호는 모두 1부터다 */
export function ordinal(value: string, what: string): number {
  if (!/^[1-9]\d{0,5}$/.test(value)) throw new CliError('usage', `${what}은(는) 1부터 세는 번호여야 합니다`);
  return Number(value);
}

export function seconds(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!/^\d{1,6}(\.\d+)?$/.test(value)) throw new CliError('usage', '--timeout은 0 이상의 초여야 합니다');
  return Number(value);
}
