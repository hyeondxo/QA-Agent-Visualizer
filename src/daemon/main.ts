import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { homeDir } from '../core/paths.js';
import { KeyringSecretStore } from '../core/secrets.js';
import type { SecretStore } from '../core/secrets.js';
import type { BrowserEngine } from '../engine/engine.js';
import { PlaywrightEngine } from '../engine/playwright.js';
import { RunHost } from './host.js';
import { daemonFile, lockFile } from './info.js';
import type { DaemonInfo } from './info.js';
import { acquireLock } from './lock.js';
import { clearPanelProfiles, PanelWindow } from './panel.js';
import { startServer } from './server.js';
import type { Server } from './server.js';

const DEFAULT_DWELL_MS = 600;
const MAX_DWELL_MS = 10_000;

export interface DaemonOptions {
  engineFor?: () => BrowserEngine;
  secrets?: SecretStore;
  dwellMs?: number;
  headless?: boolean;
  /** false면 패널 창을 띄우지 않는다(시험용) */
  panel?: boolean;
  /** 패널을 띄울 브라우저의 종류(시험용) */
  panelChannel?: string;
  holdMs?: number;
  /** 화면에 살아 있다는 신호를 보내는 간격(시험용) */
  beatMs?: number;
  /** 빌드한 화면 파일이 든 폴더(시험용) */
  staticDir?: string;
}

export type Daemon = Server & { panel: PanelWindow | undefined };


export function dwellFromEnv(value = process.env.QAV_DWELL_MS): number {
  const ms = Number(value);
  return value === undefined || value === '' || !Number.isFinite(ms) || ms < 0 ? DEFAULT_DWELL_MS : Math.min(ms, MAX_DWELL_MS);
}

/** 도구가 스스로 낸 오류. 문구에 비밀이 없어 로그에 그대로 남긴다 */
export class DaemonError extends Error {}

/** 서버를 띄우고 마지막 주행을 되살린 뒤에야 daemon.json을 쓴다. 화면용 열쇠값은 어떤 파일에도 쓰지 않는다 */
export async function startDaemon(o: DaemonOptions = {}): Promise<Daemon> {
  mkdirSync(homeDir(), { recursive: true, mode: 0o700 });
  const unlock = await acquireLock(lockFile());
  if (!unlock) throw new DaemonError('이미 도는 데몬이 있습니다');
  const file = daemonFile();
  let panel: PanelWindow | undefined;
  try {
    await clearPanelProfiles();
    const server = await startServer({
      staticDir: o.staticDir ?? fileURLToPath(new URL('../ui/', import.meta.url)),
      ...(o.holdMs === undefined ? {} : { holdMs: o.holdMs }),
      ...(o.beatMs === undefined ? {} : { beatMs: o.beatMs }),
      hostFor: ({ port, uiToken }) => {
        if (o.panel !== false) panel = new PanelWindow({ port, uiToken, headless: o.headless, channel: o.panelChannel });
        return new RunHost({
          port,
          engineFor: o.engineFor ?? (() => new PlaywrightEngine()),
          secrets: o.secrets ?? new KeyringSecretStore(),
          dwellMs: o.dwellMs ?? dwellFromEnv(),
          headless: o.headless,
          openPanel: async () => panel?.open(),
          openRecord: async (page) => panel?.openRecord(page),
        });
      },
    });
    await server.host.restoreLast();
    const info: DaemonInfo = { pid: process.pid, port: server.port, agentToken: server.agentToken };
    writeFileSync(`${file}.new`, JSON.stringify(info), { mode: 0o600 });
    renameSync(`${file}.new`, file);
    const close = async (): Promise<void> => {
      rmSync(file, { force: true });
      await Promise.all([server.host.close(), panel?.close()]);
      await server.close();
      unlock();
    };
    return { ...server, panel, close };
  } catch (e) {
    unlock();
    throw e;
  }
}
