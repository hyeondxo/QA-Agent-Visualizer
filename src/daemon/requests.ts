import { isDeepStrictEqual } from 'node:util';
import { parseRunConfig } from '../core/config.js';
import { homeDir } from '../core/paths.js';
import { parsePlan, PlanError } from '../core/plan.js';
import type { Redactor } from '../core/redact.js';
import type { ActionKind, ActionRequest, Plan, RunConfig, Verdict } from '../core/types.js';
import { visible } from '../ui/text.js';
import { bad, SecretGiven } from './errors.js';
import type { UploadFile } from '../engine/engine.js';
import { readUpload, uploadablePath, uploadDirProblem } from './uploads.js';

// 거절하는 문구에는 받은 글을 넣지 않는다. 가려진 자리로 비밀값을 알아낼 수 있다

const MAX_TEXT = 4000;
const MAX_PLAN_BYTES = 1024 * 1024;
const MAX_WAIT_MS = 10 * 60 * 1000;
const REF = /^(f\d+)?e\d+$/;
/** 브라우저가 아는 키. 자판의 글자 하나나 정해진 이름이고, 앞에 Control+ 같은 것이 붙을 수 있다 */
const KEY = new RegExp(`^(?:(?:Shift|Control|Alt|Meta|ControlOrMeta)\\+)*(?:[!-~]|${[
  'Enter', 'Escape', 'Tab', 'Space', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown', 'Arrow(?:Up|Down|Left|Right)',
  'F(?:[1-9]|1[0-2])', 'Key[A-Z]', 'Digit[0-9]', 'CapsLock', 'ContextMenu', 'Shift', 'Control', 'Alt', 'Meta',
].join('|')})$`);

/** 종류마다 있어야 하는 값과 함께 쓸 수 있는 값 */
const ACTION_FIELDS: Record<ActionKind, { required: (keyof ActionRequest)[]; optional?: (keyof ActionRequest)[] }> = {
  goto: { required: ['url'] },
  click: { required: ['ref'] },
  fill: { required: ['ref'], optional: ['text', 'secretName'] },
  select: { required: ['ref'], optional: ['text', 'secretName'] },
  press: { required: ['key'], optional: ['ref'] },
  upload: { required: ['ref', 'file'] },
  tab: { required: ['tabIndex'] },
};
const TARGET_FIELDS = ['ref', 'text', 'secretName', 'url', 'key', 'file', 'tabIndex'] as const;

export const blank = (s: unknown): boolean => typeof s !== 'string' || s.trim() === '';
export const isVerdict = (v: unknown): v is Verdict => v === 'pass' || v === 'fail';

export function validPorts(ports: number[]): readonly number[] {
  if (!Array.isArray(ports) || !ports.every((p) => Number.isInteger(p) && p > 0 && p < 65536)) {
    throw bad('ownPorts: 도구가 듣는 포트의 목록이어야 합니다');
  }
  return Object.freeze([...ports]);
}

export function waitMs(ms: number): number {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) throw bad('기다리는 시간은 0 이상의 수여야 합니다');
  return Math.min(ms, MAX_WAIT_MS);
}

export function freeText(v: unknown, what: string): string {
  if (typeof v !== 'string') throw bad(`${what}은(는) 글이어야 합니다`);
  if (v.length > MAX_TEXT) throw bad(`${what}은(는) ${MAX_TEXT}자까지입니다`);
  return v;
}

/** 설정의 모양을 검사하고 얼린 사본을 돌려준다 */
export function parsedConfig(json: RunConfig): RunConfig {
  try {
    const config = parseRunConfig(json);
    Object.freeze(config.hosts);
    Object.freeze(config.accounts);
    return Object.freeze(config);
  } catch (e) {
    throw e instanceof PlanError ? bad(`주행 설정이 틀렸습니다. ${e.message}`) : e;
  }
}

/** 사람이 승인 화면에서 본 글자 그대로 열리는 https 주소인지 */
function webPage(url: string): boolean {
  if (!/^https:\/\/[^\s\\]+$/.test(url) || visible(url) !== url || !URL.canParse(url)) return false;
  const { hostname, username, password } = new URL(url);
  return hostname.includes('.') && username === '' && password === '';
}

/** 새 주행을 열 때만 본다. 끝난 주행은 폴더가 없어진 뒤에도 다시 볼 수 있어야 한다 */
export function assertSafeConfig(config: RunConfig, redactor: Redactor): void {
  assertNoSecret(config, '주행 설정', redactor);
  const problem = config.uploadDir === undefined ? undefined : uploadDirProblem(config.uploadDir, homeDir());
  if (problem) throw bad(`uploadDir: ${problem}`);
  if (config.notionUrl !== undefined && !webPage(config.notionUrl)) throw bad('notionUrl: https://로 시작하는 노션 페이지의 주소를 그대로 적어 주세요');
}

export function validPlan(json: unknown, redactor: Redactor): Plan {
  if (Buffer.byteLength(JSON.stringify(json) ?? '') > MAX_PLAN_BYTES) throw bad('계획서가 1MB를 넘습니다');
  let plan: Plan;
  try {
    plan = parsePlan(json);
  } catch (e) {
    throw e instanceof PlanError ? bad(`계획서가 틀렸습니다. ${e.message}`) : e;
  }
  assertNoSecret(plan, '계획서', redactor);
  return plan;
}

/** 승인할 때 본 것과 실제로 쓰는 것이 같도록, 가려질 값이 든 것은 받지 않는다 */
function assertNoSecret(v: unknown, what: string, redactor: Redactor): void {
  if (!isDeepStrictEqual(redactor.deep(v), v)) throw new SecretGiven('bad_request', `${what}에 비밀값이 들어 있습니다. 비밀값은 이름으로만 적어 주세요`);
}

/** 요청을 검사하고 아는 값만 골라 돌려준다. stepCount는 그 케이스의 계획 줄 수다 */
export function validAction(r: ActionRequest, stepCount: number, uploadDir: string | undefined): ActionRequest {
  if (r.step === null) {
    if (blank(r.unplannedReason)) throw bad('계획 밖의 액션에는 이유가 있어야 합니다');
  } else if (!Number.isInteger(r.step) || r.step < 0 || r.step >= stepCount) {
    throw bad('그 케이스에 없는 계획 줄의 번호입니다');
  }
  if (blank(r.say)) throw bad('할 일을 한 문장으로 적어야 합니다');
  for (const key of ['say', 'expect', 'unplannedReason'] as const) {
    if (r[key] !== undefined) freeText(r[key], key);
  }
  if (typeof r.kind !== 'string' || !Object.hasOwn(ACTION_FIELDS, r.kind)) throw bad(`모르는 액션입니다. 쓸 수 있는 것: ${Object.keys(ACTION_FIELDS).join(', ')}`);
  const { required, optional = [] } = ACTION_FIELDS[r.kind];
  const target: Partial<ActionRequest> = {};
  for (const key of TARGET_FIELDS) {
    const value = r[key];
    if (value === undefined) {
      if (required.includes(key)) throw bad(`${r.kind}에는 ${key}가 있어야 합니다`);
      continue;
    }
    if (!required.includes(key) && !optional.includes(key)) throw bad(`${r.kind}에는 ${key}를 쓸 수 없습니다`);
    if (key === 'tabIndex') {
      if (!Number.isInteger(value) || (value as number) < 0) throw bad('탭의 번호는 0 이상의 정수여야 합니다');
    } else {
      freeText(value, key);
    }
    Object.assign(target, { [key]: value });
  }
  if (r.onDialog !== undefined && r.onDialog !== 'accept' && r.onDialog !== 'dismiss') throw bad('onDialog는 accept나 dismiss여야 합니다');
  if (target.ref !== undefined && !REF.test(target.ref)) throw bad('요소 번호는 화면 읽기에서 받은 것(예: e12, f1e3)이어야 합니다');
  if (target.key !== undefined && !KEY.test(target.key)) {
    throw bad('모르는 키입니다. 자판의 글자 하나나 Enter, Escape, Tab, Space, Backspace, Delete, ArrowDown, PageDown, F5 같은 이름을 쓰고, 함께 누를 것은 Control+A, Shift+Tab처럼 앞에 붙입니다');
  }
  if ((r.kind === 'fill' || r.kind === 'select') && (r.text === undefined) === (r.secretName === undefined)) {
    throw bad(`${r.kind}에는 글과 비밀값의 이름 가운데 하나만 있어야 합니다`);
  }
  if (target.file !== undefined) uploadPath(target.file, uploadDir);
  return {
    caseId: r.caseId, step: r.step, say: r.say, kind: r.kind, ...target,
    ...(r.step === null ? { unplannedReason: r.unplannedReason } : {}),
    ...(r.expect === undefined ? {} : { expect: r.expect }),
    ...(r.onDialog === undefined ? {} : { onDialog: r.onDialog }),
  };
}

export function uploadPath(file: string, uploadDir: string | undefined): string {
  if (uploadDir === undefined) throw bad('이 주행에는 올릴 파일의 폴더가 정해져 있지 않습니다');
  const real = uploadablePath(file, uploadDir, homeDir());
  if (!real) throw bad('올릴 파일의 폴더 안에 있는 파일이 아닙니다');
  return real;
}

/** 올릴 파일의 내용. 입력하기 바로 전에 읽는다 */
export function uploadFile(file: string, uploadDir: string | undefined): UploadFile {
  uploadPath(file, uploadDir);
  const read = readUpload(file, uploadDir!, homeDir());
  if (read === 'too_large') throw bad('올릴 파일이 50MB를 넘습니다');
  if (!read) throw bad('올릴 파일의 폴더 안에 있는 파일이 아닙니다');
  return read;
}
