import { appendFileSync, readFileSync, statSync, truncateSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { EventLog } from '../../src/core/events.js';
import { tempDir } from '../temp.js';

let file: string;
beforeEach(() => {
  file = join(tempDir(), 'run', 'events.jsonl');
});

function writeThree(): EventLog {
  const log = new EventLog(file);
  log.append({ type: 'plan_returned', memo: '첫 줄\n둘째 줄' });
  log.append({ type: 'paused' });
  log.append({ type: 'resumed' });
  return log;
}

it('쓴 순서대로 읽히고 사건 하나가 JSON 한 줄이다', () => {
  const log = writeThree();
  expect(log.readAll().map((e) => e.type)).toEqual(['plan_returned', 'paused', 'resumed']);
  const lines = readFileSync(file, 'utf8').trimEnd().split('\n');
  expect(lines).toHaveLength(3);
  expect(JSON.parse(lines[0]!)).toMatchObject({ type: 'plan_returned', memo: '첫 줄\n둘째 줄', at: expect.any(String) });
});

it('마지막 줄이 깨져 있으면 그 줄만 버린다', () => {
  writeThree();
  appendFileSync(file, '{"type":"stop');
  expect(new EventLog(file).readAll().map((e) => e.type)).toEqual(['plan_returned', 'paused', 'resumed']);
});

it('깨진 마지막 줄 뒤에 이어 써도 새 사건을 잃지 않는다', () => {
  writeThree();
  appendFileSync(file, '{"type":"stop');
  const log = new EventLog(file);
  log.append({ type: 'stopped' });
  expect(new EventLog(file).readAll().map((e) => e.type)).toEqual(['plan_returned', 'paused', 'resumed', 'stopped']);
});

it('아직 없는 기록은 빈 목록이다', () => {
  expect(new EventLog(file).readAll()).toEqual([]);
});

it('기록 파일은 나만 읽고 쓸 수 있다', () => {
  writeThree();
  expect(statSync(file).mode & 0o777).toBe(0o600);
});

describe('쓰다가 실패했을 때', () => {
  /** 두 번째 쓰기에서 반만 쓰고 던진다 */
  function halfWriter() {
    let n = 0;
    return (path: string, data: string, o: { mode: number }): void => {
      if (++n !== 2) return appendFileSync(path, data, o);
      appendFileSync(path, data.slice(0, data.length / 2), o);
      throw new Error('디스크가 가득 참');
    };
  }

  it('반쪽 줄을 지워 다음 사건을 그대로 읽을 수 있다', () => {
    const log = new EventLog(file, { append: halfWriter() });
    log.append({ type: 'paused' });
    expect(() => log.append({ type: 'plan_returned', memo: '반쪽' })).toThrow('디스크가 가득 참');
    expect(readFileSync(file, 'utf8')).toMatch(/\}\n$/);
    log.append({ type: 'resumed' });
    expect(new EventLog(file).readAll().map((e) => e.type)).toEqual(['paused', 'resumed']);
  });

  it('바로 지우지 못했으면 다음에 쓰기 전에 지운다', () => {
    let fail = true;
    const truncate = (path: string, size: number): void => {
      if (fail) throw new Error('지우지 못함');
      truncateSync(path, size);
    };
    const log = new EventLog(file, { append: halfWriter(), truncate });
    log.append({ type: 'paused' });
    expect(() => log.append({ type: 'stopped' })).toThrow('디스크가 가득 참');
    fail = false;
    log.append({ type: 'resumed' });
    expect(new EventLog(file).readAll().map((e) => e.type)).toEqual(['paused', 'resumed']);
  });
});

it('같은 순간이나 시계가 뒤로 간 뒤에 쓴 사건도, 다시 연 뒤에도 시각이 언제나 앞의 것보다 뒤다', () => {
  vi.useFakeTimers({ now: new Date('2026-01-01T00:00:01.000Z') });
  onTestFinished(() => void vi.useRealTimers());
  const log = new EventLog(file);
  log.append({ type: 'paused' });
  log.append({ type: 'resumed' });
  vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
  log.append({ type: 'paused' });
  new EventLog(file).append({ type: 'resumed' });
  expect(new EventLog(file).readAll().map((e) => e.at.slice(17))).toEqual(['01.000Z', '01.001Z', '01.002Z', '01.003Z']);
});
