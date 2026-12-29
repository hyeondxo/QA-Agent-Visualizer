import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { UploadFile } from '../engine/engine.js';

/** 브라우저에 내용으로 넘길 수 있는 크기의 상한 */
export const MAX_UPLOAD_BYTES = 50_000_000;

/** 링크를 모두 따라간 실제 경로. 없으면 undefined */
function realPath(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
}

/** 아직 없는 폴더면, 있는 데까지만 링크를 따라간 경로 */
function futurePath(path: string): string {
  const full = resolve(path);
  return realPath(full) ?? (dirname(full) === full ? full : join(futurePath(dirname(full)), basename(full)));
}

function inside(folder: string, file: string): boolean {
  const rel = relative(folder, file);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

const covers = (folder: string, path: string): boolean => folder === path || inside(folder, path);

/** 올릴 파일의 폴더로 쓸 수 없으면 그 까닭을 돌려준다. home은 도구의 데이터 폴더다 */
export function uploadDirProblem(uploadDir: string, home: string): string | undefined {
  const real = realPath(uploadDir);
  if (!real) return '없는 폴더입니다';
  // 사람이 본 경로와 실제로 쓰는 경로가 다르지 않도록 실제 경로만 받는다
  if (real !== uploadDir) return '링크를 풀어 쓴 실제 경로로 적어야 합니다';
  if (dirname(real) === real || covers(real, futurePath(homedir()))) return '범위가 너무 넓습니다. 올릴 파일만 든 폴더를 적어 주세요';
  const data = futurePath(home);
  if (covers(real, data) || covers(data, real)) return '도구의 데이터 폴더와 겹칩니다';
  return undefined;
}

/**
 * 올려도 되는 파일이면 실제 경로를 돌려준다.
 * 링크를 따라간 곳이 uploadDir 안이어야 하고, 도구의 데이터 폴더(home) 아래는 언제나 안 된다.
 */
export function uploadablePath(file: string, uploadDir: string, home: string): string | undefined {
  const root = realPath(uploadDir);
  const real = realPath(resolve(uploadDir, file));
  if (root !== uploadDir || !real || !inside(root, real)) return undefined;
  if (inside(futurePath(home), real)) return undefined;
  return statSync(real).isFile() ? real : undefined;
}

/**
 * 올려도 되는 파일의 내용을 읽는다. 검사한 바로 그 파일을 읽으므로, 그 뒤에 링크를 바꿔치기해도 다른 파일이 올라가지 않는다.
 * 올릴 수 없는 파일이면 undefined, 너무 크면 'too_large'.
 */
export function readUpload(file: string, uploadDir: string, home: string): UploadFile | 'too_large' | undefined {
  const real = uploadablePath(file, uploadDir, home);
  if (!real) return undefined;
  let fd: number;
  try {
    fd = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return undefined;
  }
  try {
    const opened = fstatSync(fd);
    // 여는 사이에 앞의 폴더가 링크로 바뀌었을 수 있어, 연 파일이 지금도 폴더 안의 그 파일인지 다시 본다
    const again = uploadablePath(file, uploadDir, home);
    const now = again === undefined ? undefined : statSync(again);
    if (!opened.isFile() || !now || now.dev !== opened.dev || now.ino !== opened.ino) return undefined;
    if (opened.size > MAX_UPLOAD_BYTES) return 'too_large';
    return { name: basename(real), content: readFileSync(fd) };
  } finally {
    closeSync(fd);
  }
}
