import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, truncateSync } from 'node:fs';
import { dirname } from 'node:path';
import type { RunEvent, RunEventBody } from './types.js';

const NEWLINE = 0x0a;

function parses(line: string): boolean {
  try {
    JSON.parse(line);
    return true;
  } catch {
    return false;
  }
}

interface FileOps {
  append(path: string, data: string, o: { mode: number }): void;
  truncate(path: string, size: number): void;
}

/** 사건을 한 줄에 하나씩 쌓는 기록 */
export class EventLog {
  private ready = false;
  /** 실패한 쓰기를 아직 지우지 못했을 때, 되돌아갈 길이 */
  private rollbackTo: number | undefined;
  private readonly ops: FileOps;
  /** 마지막 사건의 시각. 화면과 보고서가 시각으로 줄을 세우므로, 같은 순간에 쓴 것도 뒤의 것이 뒤에 오게 한다 */
  private lastAt = 0;

  constructor(
    private readonly file: string,
    ops: Partial<FileOps> = {},
  ) {
    this.ops = { append: appendFileSync, truncate: truncateSync, ...ops };
  }

  append(body: RunEventBody): RunEvent {
    this.prepare();
    const at = Math.max(Date.now(), this.lastAt + 1);
    const event: RunEvent = { at: new Date(at).toISOString(), ...body };
    const size = existsSync(this.file) ? statSync(this.file).size : 0;
    try {
      this.ops.append(this.file, `${JSON.stringify(event)}\n`, { mode: 0o600 });
    } catch (e) {
      this.rollbackTo = size;
      this.rollBack({ quiet: true });
      throw e;
    }
    this.lastAt = at;
    return event;
  }

  /** 쓰다 죽어 깨진 마지막 줄만 버린다. 가운데가 깨졌으면 상태를 믿을 수 없으므로 오류를 낸다 */
  readAll(): RunEvent[] {
    if (!existsSync(this.file)) return [];
    const lines = readFileSync(this.file, 'utf8').split('\n');
    const tail = lines.pop()!;
    if (tail !== '' && parses(tail)) lines.push(tail);
    return lines.map((line) => JSON.parse(line) as RunEvent);
  }

  /** 처음 쓰기 전에 폴더를 만들고, 앞서 쓰다 만 줄이 있으면 정리한다 */
  private prepare(): void {
    this.rollBack({ quiet: false });
    if (this.ready) return;
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    if (existsSync(this.file)) {
      const data = readFileSync(this.file);
      const lineStart = data.lastIndexOf(NEWLINE) + 1;
      if (lineStart < data.length) {
        if (parses(data.subarray(lineStart).toString('utf8'))) appendFileSync(this.file, '\n');
        else truncateSync(this.file, lineStart);
      }
    }
    this.lastAt = Date.parse(this.readAll().at(-1)?.at ?? '') || 0;
    this.ready = true;
  }

  /** 반쪽만 써진 줄을 지운다. quiet이면 지우지 못해도 넘어가고 다음 쓰기 전에 다시 지운다 */
  private rollBack(o: { quiet: boolean }): void {
    if (this.rollbackTo === undefined) return;
    try {
      if (existsSync(this.file)) this.ops.truncate(this.file, this.rollbackTo);
      this.rollbackTo = undefined;
    } catch (e) {
      if (!o.quiet) throw e;
    }
  }
}
