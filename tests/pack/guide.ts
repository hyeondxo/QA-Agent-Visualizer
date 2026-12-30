import { readFileSync } from 'node:fs';

export const SKILL_DIR = 'plugin/skills/qav-browser-qa';
export const skill = readFileSync(`${SKILL_DIR}/SKILL.md`, 'utf8');
export const planFormat = readFileSync(`${SKILL_DIR}/references/plan-format.md`, 'utf8');
export const coverageFormat = readFileSync(`${SKILL_DIR}/references/coverage-format.md`, 'utf8');
export const notionReport = readFileSync(`${SKILL_DIR}/references/notion-report.md`, 'utf8');

/** 고정한 글의 사본. 원본을 고치면 함께 고친다(tests/pack/fixed/README.md) */
export const fixed = (name: string): string => readFileSync(`tests/pack/fixed/${name}.txt`, 'utf8');

/** ``` 사이의 글. lang을 적으면 그 종류만 */
export const blocks = (markdown: string, lang?: string): string[] =>
  [...markdown.matchAll(/^```(\w*)\n([\s\S]*?)^```$/gm)].filter((m) => lang === undefined || m[1] === lang).map((m) => m[2]!);
/** 코드 블록에 실행할 것으로 적힌 qav 명령 */
export const commandLines = (markdown: string): string[] =>
  blocks(markdown).flatMap((b) => b.split('\n')).filter((l) => /\bqav /.test(l));
/** 제목이 title로 시작하는 절의 글. 제목 줄은 빼고, 같은 높이나 더 높은 제목 앞까지 */
export function section(markdown: string, title: string): string {
  const lines = markdown.split('\n');
  const from = lines.findIndex((l) => /^#+ /.test(l) && l.replace(/^#+ /, '').startsWith(title));
  if (from < 0) throw new Error(`없는 절: ${title}`);
  const level = lines[from]!.indexOf(' ');
  const to = lines.findIndex((l, i) => i > from && /^#+ /.test(l) && l.indexOf(' ') <= level);
  return lines.slice(from + 1, to < 0 ? undefined : to).join('\n').trim();
}
/** head로 시작하는 표의 줄. 칸마다 나눈다 */
export function rows(markdown: string, head: string): string[][] {
  const lines = markdown.split('\n');
  const from = lines.findIndex((l) => l.startsWith(`| ${head} |`));
  if (from < 0) throw new Error(`없는 표: ${head}`);
  const rest = lines.slice(from + 2);
  const end = rest.findIndex((l) => !l.startsWith('|'));
  return rest.slice(0, end < 0 ? undefined : end).map((l) => l.slice(2, -2).split(' | '));
}
/** 본문의 `…` 안의 글 */
export const inline = (markdown: string): string[] =>
  [...markdown.replace(/^```\w*\n[\s\S]*?^```$/gm, '').matchAll(/`([^`\n]+)`/g)].map((m) => m[1]!);

/** 셸이 나누는 것처럼 낱말로 나눈다. <…> 자리는 values의 값으로, 없으면 그대로 둔다 */
export function words(command: string, values: Record<string, string> = {}): string[] {
  return [...command.matchAll(/'([^']*)'|(<[^>]*>)|([^\s']+)/g)].map((m) => {
    const raw = m[1] ?? m[2] ?? m[3]!;
    return /^<.*>$/.test(raw) ? (values[raw.slice(1, -1)] ?? raw) : raw;
  });
}
