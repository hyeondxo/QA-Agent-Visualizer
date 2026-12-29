import { CliError } from './args.js';

type Terminal = NodeJS.ReadableStream & { setRawMode?(on: boolean): unknown };

/** 친 글자를 화면에 되비추지 않고 한 줄을 받는다 */
export function askHidden(stdin: Terminal, show: (s: string) => void, question: string): Promise<string> {
  if (!stdin.setRawMode) throw new CliError('not_terminal', '사람이 터미널에서 직접 쓰는 명령입니다');
  stdin.setRawMode(true); // 묻기 전에 끈다. 물음을 보고 바로 친 글자도 보이면 안 된다
  show(question);
  stdin.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    let value: string[] = [];
    const finish = (settle: () => void): void => {
      stdin.removeListener('data', onData);
      stdin.setRawMode!(false);
      stdin.pause();
      settle();
    };
    const onData = (chunk: string | Buffer): void => {
      // 붙여 넣을 때 터미널이 앞뒤에 붙이는 표시는 값이 아니다
      for (const c of String(chunk).replace(/\x1b\[20[01]~/g, '')) {
        if (c === '\r' || c === '\n') return finish(() => resolve(value.join('')));
        if (c === '\x03' || c === '\x04') return finish(() => reject(new CliError('cancelled', '취소했습니다')));
        if (c === '\x7f' || c === '\b') value.pop();
        else if (c === '\x15') value = [];
        else value.push(c);
      }
    };
    stdin.on('data', onData);
    stdin.resume();
  });
}
