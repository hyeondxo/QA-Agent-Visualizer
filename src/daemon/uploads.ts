import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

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
