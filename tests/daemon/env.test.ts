import { expect, it } from 'vitest';
import { daemonEnv } from '../../src/daemon/env.js';

it('데몬은 허락한 환경 변수만 물려받는다', () => {
  const given = {
    HOME: '/h', PATH: '/bin', TMPDIR: '/t', LANG: 'ko_KR.UTF-8', LC_ALL: 'C', USER: 'u', DISPLAY: ':0', QAV_HOME: '/q', QAV_DWELL_MS: '1',
    DEBUG: '*', DEBUG_FILE: '/x', NODE_DEBUG: 'http', NODE_OPTIONS: '--inspect', PLAYWRIGHT_BROWSERS_PATH: '/evil', PWDEBUG: '1', MY_TOKEN: 'x', NODE_V8_COVERAGE: '/c',
  };
  expect(Object.keys(daemonEnv(given)).sort()).toEqual(['DISPLAY', 'HOME', 'LANG', 'LC_ALL', 'PATH', 'QAV_DWELL_MS', 'QAV_HOME', 'TMPDIR', 'USER']);
});
