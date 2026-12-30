// tsc가 옮기지 않는 화면 파일과 연습용 사이트를 dist나 받은 폴더로 복사한다.
import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs';

const out = process.argv[2] ?? 'dist';
if (existsSync('src/ui')) {
  mkdirSync(`${out}/ui`, { recursive: true });
  for (const name of readdirSync('src/ui')) {
    if (/\.(html|css)$/.test(name)) cpSync(`src/ui/${name}`, `${out}/ui/${name}`);
  }
}
if (existsSync('demo/site')) cpSync('demo/site', `${out}/demo/site`, { recursive: true });
