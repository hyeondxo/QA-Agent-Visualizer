import { isAbsolute } from 'node:path';
import { parseCoverage } from './coverage.js';
import { hostPatternProblem, unattendedHost } from './hosts.js';
import { profileDir } from './paths.js';
import { fields, PlanError, text } from './plan.js';
import type { RunConfig } from './types.js';

function strings(v: unknown, path: string): string[] {
  if (!Array.isArray(v)) throw new PlanError(path, '목록이어야 합니다');
  return v.map((item, i) => text(item, `${path}[${i}]`));
}

/** 폴더 이름은 255바이트까지다. 한글이어도 넘지 않게 한다 */
const MAX_PROFILE = 80;

/** 사람이 승인하지 않는 주행이 갈 수 있는 곳과 할 수 있는 일을 좁힌다 */
function assertFenced({ hosts, uploadDir }: RunConfig): void {
  hosts.forEach((host, i) => {
    if (!unattendedHost(host)) throw new PlanError(`hosts[${i}]`, '무인 주행은 이 컴퓨터의 주소로만 갈 수 있습니다(127.0.0.1, [::1], localhost, app.localhost). *는 쓸 수 없습니다');
  });
  if (uploadDir !== undefined) throw new PlanError('uploadDir', '무인 주행에서는 파일을 올릴 수 없습니다');
}

/** 주행 설정을 검사해 돌려준다. 틀리면 PlanError를 던진다 */
export function parseRunConfig(json: unknown): RunConfig {
  const f = fields(json, '', ['name', 'hosts', 'profile', 'accounts', 'notionUrl', 'uploadDir', 'coverage', 'unattended', 'headless']);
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
  for (const name of ['unattended', 'headless'] as const) {
    if (f[name] === undefined) continue;
    if (f[name] !== true) throw new PlanError(name, '적으려면 true여야 합니다');
    config[name] = true;
  }
  if (config.headless && !config.unattended) throw new PlanError('headless', '무인 주행에서만 쓸 수 있습니다. 사람이 지켜보는 주행은 창이 보여야 합니다');
  if (config.unattended) assertFenced(config);
  return config;
}
