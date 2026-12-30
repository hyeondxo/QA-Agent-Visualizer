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
  ['https://a.test/view?file=file:///U/kim/a.pdf', 'https://a.test/view?file=file://~/a.pdf'],
  ['https://a.test/view?file=file%3A%2F%2F%2FUsers%2Fkim%2Fa.pdf', 'https://a.test/view?file=file%3A%2F%2F~%2Fa.pdf'],
  ['https://a.test/?p=/U/%EA%B9%80%EC%B2%A0%EC%88%98/a', 'https://a.test/?p=~/a'],
  ['%2fUsers%2fkim %252FUsers%252Fkim%252Fa', '~ ~%252Fa'],
  ['{"path":"\\/Users\\/kim\\/a"}', '{"path":"~\\/a"}'],
  ['"\\/mnt\\/c\\/Users\\/kim\\/a" ?p=%2Fc%2FUsers%2Fkim%2Fa', '"~\\/a" ?p=~%2Fa'],
  ['/U/kim%20lee/a /U/kim%2520lee/a', '~/a ~/a'],
  ['/U/John Doe/a, /mnt/c/U/Mary Ann Lee/b', '~/a, ~/b'],
  // 이름 뒤의 다른 글은 남긴다
  ['%7B%22p%22%3A%22%2FUsers%2Fkim%22%2C%22x%22%3A1%7D', '%7B%22p%22%3A%22~%22%2C%22x%22%3A1%7D'],
  ['/U/kim src/a.ts, /U/kim 및 tests/b.ts', '~ src/a.ts, ~ 및 tests/b.ts'],
  ['/U/kim and /U/lee/a', '~ and ~/a'],
  [`${homedir()} ${homedir()}/a ${homedir().toUpperCase()}/b`, '~ ~/a ~/b'],
])('%s → %s', (text, want) => expect(withoutHome(real(text))).toBe(want));

it.each(['src/H/page.tsx', 'app/U/list.ts', 'https://a.test/U/42', ['', 'users', '42'].join('/'), 'http://127.0.0.1:80/H/list', '*/H/list', 'src\\/home\\/page.tsx', 'src%2Fhome%2Fpage', 'https%3A%2F%2Fa.test%2FUsers%2F42', 'https://a.test/file/U/42', '~/a', '/Users', 'C:\\Users'])(
  '사용자 폴더가 아닌 것은 그대로 둔다: %s', (text) => expect(withoutHome(real(text))).toBe(real(text)));

it('긴 글도 빨리 본다', () => {
  const at = process.cpuUsage().user;
  for (const unit of ['/', '/U/', '/U/a', 'C:\\Users\\a ', '\\', '/mnt/c', '%2FUsers', '%25', '%2525', '/U/%41', '/U/A B', 'file://', 'file%3A%2F%2F', '\\/Users']) withoutHome(real(unit).repeat(20_000));
  expect((process.cpuUsage().user - at) / 1000).toBeLessThan(1000);
});
