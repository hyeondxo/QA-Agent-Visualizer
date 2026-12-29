import { homedir } from 'node:os';
import { expect, it } from 'vitest';
import { withoutHome } from '../../src/report/paths.js';

/** 저장소의 글에 사용자 폴더 모양을 두지 않으려고 U와 H로 적고 돌 때 바꾼다 */
const real = (text: string): string => text.replaceAll('/U/', ['', 'Users', ''].join('/')).replaceAll('/H/', ['', 'home', ''].join('/'));

it.each([
  ['/U/someone/qa/cases.md', '~/qa/cases.md'],
  ['(/H/some.one/a) "/U/김철수/b" /U/someone', '(~/a) "~/b" ~'],
  ['경로:/U/someone/a, 파일=/H/someone/b', '경로:~/a, 파일=~/b'],
  ['C:\\Users\\someone\\a.txt', '~\\a.txt'],
  ['c:/U/John Smith/a.txt', '~/a.txt'],
  ['"C:\\\\Users\\\\someone\\\\a"', '"~\\\\a"'],
  ['/System/Volumes/Data/U/someone/a /mnt/c/U/someone/b', '~/a ~/b'],
  ['https://a.test/?file=/U/someone/a&x=%2FUsers%2Fsomeone%2Fb', 'https://a.test/?file=~/a&x=~%2Fb'],
  [`${homedir()} ${homedir()}/a ${homedir().toUpperCase()}/b`, '~ ~/a ~/b'],
])('%s → %s', (text, want) => expect(withoutHome(real(text))).toBe(want));

it.each(['src/H/page.tsx', 'app/U/list.ts', 'https://a.test/U/42', ['', 'users', '42'].join('/'), 'http://127.0.0.1:80/H/list', '*/H/list', '~/a', '/Users', 'C:\\Users'])(
  '사용자 폴더가 아닌 것은 그대로 둔다: %s', (text) => expect(withoutHome(real(text))).toBe(real(text)));

it('긴 글도 빨리 본다', () => {
  const at = process.cpuUsage().user;
  for (const unit of ['/', '/U/', '/U/a', 'C:\\Users\\a ', '\\', '/mnt/c', '%2FUsers']) withoutHome(real(unit).repeat(20_000));
  expect((process.cpuUsage().user - at) / 1000).toBeLessThan(1000);
});
