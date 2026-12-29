import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Entry } from '@napi-rs/keyring';
import { homeDir } from './paths.js';

const SERVICE = 'qa-agent-visualizer';
const MIN_LENGTH = 6;
/** 긴 값일수록 가리는 데 오래 걸린다 */
const MAX_LENGTH = 256;
/** 눈에 보이지 않는 폭 없는 글자 */
const INVISIBLE_EDGE = /^[\u200b-\u200d\u2060\ufeff]|[\u200b-\u200d\u2060\ufeff]$/;

export interface SecretStore {
  get(name: string): string | undefined;
  set(name: string, value: string): void;
  remove(name: string): void;
  names(): string[];
}

/** 비밀값으로 쓸 수 없으면 그 까닭을 돌려준다 */
export function secretProblem(value: string): string | undefined {
  // 붙은 채 등록하면 화면에 나타나는 실제 값과 달라 가리지 못한다
  if (INVISIBLE_EDGE.test(value)) return '비밀값의 앞뒤에 폭 없는 글자가 붙어 있습니다';
  if (value !== value.trim()) return '비밀값의 앞뒤에 공백이나 줄바꿈이 붙어 있습니다';
  // 짧은 값은 가려진 자리를 보고 하나씩 맞혀 볼 수 있어 지킬 수 없다
  if ([...value].length < MIN_LENGTH) return `비밀값은 ${MIN_LENGTH}글자 이상이어야 합니다`;
  if (value.length > MAX_LENGTH) return `비밀값은 ${MAX_LENGTH}자까지입니다`;
  return undefined;
}

function assertStorable(name: string, value: string): void {
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(name)) {
    throw new Error('비밀값의 이름에는 영문, 숫자, 점, 밑줄, 붙임표만 쓸 수 있습니다');
  }
  const problem = secretProblem(value);
  if (problem) throw new Error(problem);
  if (name.includes(value)) throw new Error('비밀값의 이름에 값이 들어 있습니다');
}

export class MemorySecretStore implements SecretStore {
  private readonly values = new Map<string, string>();

  get(name: string): string | undefined {
    return this.values.get(name);
  }
  set(name: string, value: string): void {
    assertStorable(name, value);
    this.values.set(name, value);
  }
  remove(name: string): void {
    this.values.delete(name);
  }
  names(): string[] {
    return [...this.values.keys()];
  }
}

type KeyringEntry = Pick<Entry, 'getPassword' | 'setPassword' | 'deletePassword'>;

/** 값은 OS의 열쇠 보관함에, 이름의 목록만 파일에 둔다 */
export class KeyringSecretStore implements SecretStore {
  private readonly namesFile: string;
  private readonly open: (name: string) => KeyringEntry;

  constructor(o: { namesFile?: string; open?: (name: string) => KeyringEntry } = {}) {
    this.namesFile = o.namesFile ?? join(homeDir(), 'secret-names.json');
    this.open = o.open ?? ((name) => new Entry(SERVICE, name));
  }

  get(name: string): string | undefined {
    return this.names().includes(name) ? (this.open(name).getPassword() ?? undefined) : undefined;
  }
  set(name: string, value: string): void {
    assertStorable(name, value);
    const before = this.names();
    // 이름을 먼저 적는다. 도중에 죽어도 "이름만 있고 값이 없음"으로 남아 가리지 못한 채 넘어가지 않는다
    if (!before.includes(name)) this.writeNames([...before, name]);
    try {
      this.open(name).setPassword(value);
    } catch (e) {
      this.writeNames(before);
      throw e;
    }
  }
  remove(name: string): void {
    if (!this.names().includes(name)) return;
    this.open(name).deletePassword();
    this.writeNames(this.names().filter((n) => n !== name));
  }
  names(): string[] {
    return existsSync(this.namesFile) ? (JSON.parse(readFileSync(this.namesFile, 'utf8')) as string[]) : [];
  }

  private writeNames(names: string[]): void {
    mkdirSync(dirname(this.namesFile), { recursive: true, mode: 0o700 });
    writeFileSync(this.namesFile, JSON.stringify(names), { mode: 0o600 });
    chmodSync(this.namesFile, 0o600);
  }
}
