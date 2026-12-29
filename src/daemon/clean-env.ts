// 데몬을 직접 띄웠을 때를 위해, 다른 모듈(특히 Playwright)을 읽어 들이기 전에 허락하지 않은 환경 변수를 지운다.
import { daemonEnv } from './env.js';

const kept = daemonEnv();
for (const name of Object.keys(process.env)) if (!Object.hasOwn(kept, name)) delete process.env[name];
