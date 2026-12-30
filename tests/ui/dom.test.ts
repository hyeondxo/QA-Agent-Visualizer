import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** 화면 코드가 글을 요소, 스크립트, 스타일, 주소로 바꾸는 길을 쓰지 않는지 본다 */
const files = readdirSync('src/ui').map((name) => ({ name, text: readFileSync(join('src/ui', name), 'utf8') }));
const scripts = files.filter((f) => f.name.endsWith('.ts'));
const FORBIDDEN = [
  /innerHTML|outerHTML|insertAdjacentHTML|setHTML/, /document\.write/, /DOMParser|createContextualFragment|<template/, /srcdoc/,
  /\beval\s*\(|new Function|import\s*\(/, /\.style\b|cssText|insertRule|CSSStyleSheet/, /href/i, /javascript:/i, /window\.open|\bopen\(\s*['"`]/,
  /setAttributeNS|createElementNS/, /\bon[a-z]+\s*=\s*['"`]/, /location\.hash|document\.cookie|localStorage|sessionStorage/, /console\./,
];

describe('화면 코드', () => {
  it('글을 요소나 스크립트로 바꾸는 API가 없다', () => {
    expect(scripts.length).toBeGreaterThan(5);
    for (const { name, text } of scripts) for (const bad of FORBIDDEN) expect(text, `${name}: ${String(bad)}`).not.toMatch(bad);
  });

  it('요소를 만들고 속성을 넣는 곳은 dom.ts 하나다', () => {
    for (const { name, text } of scripts) {
      if (name !== 'dom.ts') expect(text, name).not.toMatch(/createElement|setAttribute|\.src\s*=|\bappend|prepend|insertBefore/);
    }
  });

  it('HTML에는 글이 스크립트가 될 자리가 없다', () => {
    const pages = files.filter((f) => f.name.endsWith('.html'));
    expect(pages.map((p) => p.name).sort()).toEqual(['coverage.html', 'panel.html', 'record.html']);
    for (const { name, text } of pages) {
      expect(text, name).not.toMatch(/\son[a-z]+=|style=|<style|javascript:|https?:\/\//);
      expect([...text.matchAll(/<script[^>]*>([^<]*)<\/script>/g)].map((m) => m[1])).toEqual(['']);
      expect([...text.matchAll(/(?:href|src)="([^"]*)"/g)].map((m) => m[1]).sort()).toEqual([`/${name.replace('html', 'js')}`, '/style.css']);
    }
  });

  it('화면 코드는 core의 모양만 빌려 쓰고, 실제로 불러오는 것은 화면 폴더 안의 파일뿐이다', () => {
    for (const { name, text } of scripts) {
      for (const [, kind, from] of text.matchAll(/^import (type )?.* from '([^']+)'/gm)) if (!kind) expect(from, name).toMatch(/^\.\/[a-z]+\.js$/);
    }
  });
});
