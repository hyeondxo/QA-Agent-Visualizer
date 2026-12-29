import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

const SITE = new URL('./site/', import.meta.url);
const TYPES: Record<string, string> = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8' };

export interface Demo {
  appUrl: string;
  payUrl: string;
  close(): Promise<void>;
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

/** 연습용 사이트를 127.0.0.1의 빈 포트 두 개에 띄운다. 결제 틀은 둘째 포트에서 다른 호스트 이름으로 나간다 */
export async function startDemo(): Promise<Demo> {
  let payUrl = '';
  const serve = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://demo.invalid');
    if (url.pathname === '/redirect') {
      res.writeHead(302, { location: url.searchParams.get('to') ?? '/' }).end();
      return;
    }
    const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const type = /^[a-z-]+\.(html|css)$/.exec(name)?.[1];
    const body = type ? await readFile(new URL(name, SITE), 'utf8').catch(() => undefined) : undefined;
    if (body === undefined) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('없는 화면입니다');
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[type!] }).end(body.replaceAll('{{payUrl}}', payUrl));
  };
  const handler = (req: IncomingMessage, res: ServerResponse): void => {
    serve(req, res).catch(() => res.writeHead(404).end());
  };
  const app = createServer(handler);
  const pay = createServer(handler);
  const appPort = await listen(app);
  payUrl = `http://localhost:${await listen(pay)}`;
  return {
    appUrl: `http://127.0.0.1:${appPort}`,
    payUrl,
    close: async () => void (await Promise.all([closeServer(app), closeServer(pay)])),
  };
}
