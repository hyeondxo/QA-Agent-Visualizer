// tsc가 옮기지 않는 화면 파일과 연습용 사이트를 dist로 복사한다.
import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs';

if (existsSync('src/ui')) {
  mkdirSync('dist/ui', { recursive: true });
  for (const name of readdirSync('src/ui')) {
    if (/\.(html|css)$/.test(name)) cpSync(`src/ui/${name}`, `dist/ui/${name}`);
  }
}
if (existsSync('demo/site')) cpSync('demo/site', 'dist/demo/site', { recursive: true });
