import { isAbsolute } from 'node:path';
import { parseCoverage } from './coverage.js';
import { hostPatternProblem } from './hosts.js';
import { profileDir } from './paths.js';
import { fields, PlanError, text } from './plan.js';
import type { RunConfig } from './types.js';

function strings(v: unknown, path: string): string[] {
  if (!Array.isArray(v)) throw new PlanError(path, '목록이어야 합니다');
  return v.map((item, i) => text(item, `${path}[${i}]`));
}

/** 폴더 이름은 255바이트까지다. 한글이어도 넘지 않게 한다 */
const MAX_PROFILE = 80;

/** 주행 설정을 검사해 돌려준다. 틀리면 PlanError를 던진다 */
export function parseRunConfig(json: unknown): RunConfig {
  const f = fields(json, '', ['name', 'hosts', 'profile', 'accounts', 'notionUrl', 'uploadDir', 'coverage']);
  const hosts = strings(f.hosts, 'hosts');
  if (hosts.length === 0) throw new PlanError('hosts', '대상 주소가 하나 이상 있어야 합니다');
  hosts.forEach((host, i) => {
    const problem = hostPatternProblem(host);
    if (problem) throw new PlanError(`hosts[${i}]`, problem);
  });
  const profile = text(f.profile, 'profile', MAX_PROFILE);
  try {
    profileDir(profile);
  } catch {
    throw new PlanError('profile', '폴더 이름으로 쓸 수 없습니다');
  }
  const config: RunConfig = { name: text(f.name, 'name'), hosts, profile, accounts: strings(f.accounts, 'accounts') };
  if (f.notionUrl !== undefined) config.notionUrl = text(f.notionUrl, 'notionUrl');
  if (f.uploadDir !== undefined) {
    config.uploadDir = text(f.uploadDir, 'uploadDir');
    if (!isAbsolute(config.uploadDir)) throw new PlanError('uploadDir', '전체 경로로 적어야 합니다');
  }
  if (f.coverage !== undefined) config.coverage = parseCoverage(f.coverage, 'coverage');
  return config;
}
