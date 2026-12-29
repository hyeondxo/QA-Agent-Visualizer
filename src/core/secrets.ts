import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Entry } from '@napi-rs/keyring';
import { hostPatternProblem } from './hosts.js';
import { homeDir } from './paths.js';

const SERVICE = 'qa-agent-visualizer';
const MIN_LENGTH = 6;
/** 긴 값일수록 가리는 데 오래 걸린다 */
const MAX_LENGTH = 256;
/** 한두 글자만 이보다 길게 되풀이한 값은, 같은 글자가 이어진 글에서 가리는 데 너무 오래 걸린다 */
const MAX_MONOTONOUS = 32;
/** 눈에 보이지 않는 폭 없는 글자 */
const INVISIBLE_EDGE = /^[\u200b-\u200d\u2060\ufeff]|[\u200b-\u200d\u2060\ufeff]$/;

export interface SecretInfo {
  name: string;
  /** 이 값을 넣어도 되는 사이트. 비어 있으면 어디에도 넣을 수 없다 */
  hosts: string[];
  /** 값을 바꿀 때마다 달라진다. 보관함을 다시 읽어야 하는지 볼 때 쓴다. 빈 글이면 저장하다 만 것이라 값을 믿을 수 없다 */
  stamp: string;
}

export interface SecretStore {
  /** 보관함에서 값을 읽는다. OS가 사람에게 물을 수 있어 느리다 */
  get(name: string): string | undefined;
  set(name: string, value: string, hosts?: string[]): void;
  remove(name: string): void;
  /** 등록된 것의 목록. 보관함을 읽지 않는다 */
  list(): SecretInfo[];
}

/** 비밀값으로 쓸 수 없으면 그 까닭을 돌려준다 */
export function secretProblem(value: string): string | undefined {
  // 붙은 채 등록하면 화면에 나타나는 실제 값과 달라 가리지 못한다
  if (INVISIBLE_EDGE.test(value)) return '비밀값의 앞뒤에 폭 없는 글자가 붙어 있습니다';
  if (value !== value.trim()) return '비밀값의 앞뒤에 공백이나 줄바꿈이 붙어 있습니다';
  // 짧은 값은 가려진 자리를 보고 하나씩 맞혀 볼 수 있어 지킬 수 없다
  if ([...value].length < MIN_LENGTH) return `비밀값은 ${MIN_LENGTH}글자 이상이어야 합니다`;
  if (value.length > MAX_LENGTH) return `비밀값은 ${MAX_LENGTH}자까지입니다`;
  if (value.length > MAX_MONOTONOUS && new Set(value).size < 3) return '한두 글자만 길게 되풀이한 값은 비밀값으로 쓸 수 없습니다';
  return undefined;
}

export function secretNameProblem(name: string): string | undefined {
  return /^[A-Za-z0-9._-]{1,64}$/.test(name) ? undefined : '비밀값의 이름에는 영문, 숫자, 점, 밑줄, 붙임표만 쓸 수 있습니다';
}

function assertStorable(name: string, value: string, hosts: string[]): void {
  const problem = secretNameProblem(name) ?? secretProblem(value);
  if (problem) throw new Error(problem);
  if (name.includes(value)) throw new Error('비밀값의 이름에 값이 들어 있습니다');
  for (const host of hosts) {
    const hostProblem = hostPatternProblem(host);
    if (hostProblem) throw new Error(`비밀값을 넣을 사이트: ${hostProblem}`);
  }
}

export class MemorySecretStore implements SecretStore {
  private readonly values = new Map<string, SecretInfo & { value: string }>();

  get(name: string): string | undefined {
    return this.values.get(name)?.value;
  }
  set(name: string, value: string, hosts: string[] = []): void {
    assertStorable(name, value, hosts);
    this.values.set(name, { name, value, hosts, stamp: randomUUID() });
  }
  remove(name: string): void {
    this.values.delete(name);
  }
  list(): SecretInfo[] {
    return [...this.values.values()].map(({ name, hosts, stamp }) => ({ name, hosts, stamp }));
  }
}

type KeyringEntry = Pick<Entry, 'getPassword' | 'setPassword' | 'deletePassword'>;

/** 값은 OS의 열쇠 보관함에, 이름과 넣을 사이트의 목록만 파일에 둔다 */
export class KeyringSecretStore implements SecretStore {
  private readonly namesFile: string;
  private readonly open: (name: string) => KeyringEntry;

  constructor(o: { namesFile?: string; open?: (name: string) => KeyringEntry } = {}) {
    this.namesFile = o.namesFile ?? join(homeDir(), 'secret-names.json');
    this.open = o.open ?? ((name) => new Entry(SERVICE, name));
  }

  get(name: string): string | undefined {
    return this.list().some((s) => s.name === name) ? (this.open(name).getPassword() ?? undefined) : undefined;
  }
  set(name: string, value: string, hosts: string[] = []): void {
    assertStorable(name, value, hosts);
    const before = this.list();
    const save = (stamp: string): void => this.write([...before.filter((s) => s.name !== name), { name, hosts, stamp }]);
    // 이름을 먼저 적는다. 도중에 죽으면 값을 믿을 수 없는 이름으로 남아, 가리지 못한 채 넘어가지 않는다
    save('');
    try {
      this.open(name).setPassword(value);
    } catch (e) {
      this.write(before);
      throw e;
    }
    save(randomUUID());
  }
  remove(name: string): void {
    if (!this.list().some((s) => s.name === name)) return;
    this.open(name).deletePassword();
    this.write(this.list().filter((s) => s.name !== name));
  }
  list(): SecretInfo[] {
    return existsSync(this.namesFile) ? (JSON.parse(readFileSync(this.namesFile, 'utf8')) as SecretInfo[]) : [];
  }

  /** 다른 프로세스가 반쪽만 써진 목록을 읽지 않도록, 새 파일로 쓰고 이름을 바꾼다 */
  private write(list: SecretInfo[]): void {
    mkdirSync(dirname(this.namesFile), { recursive: true, mode: 0o700 });
    const next = `${this.namesFile}.${randomUUID()}`;
    writeFileSync(next, JSON.stringify(list), { mode: 0o600 });
    renameSync(next, this.namesFile);
  }
}
