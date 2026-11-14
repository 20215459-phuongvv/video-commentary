import { describe, expect, it } from 'vitest';
import { contentDisposition } from './filename';

const utf8Name = (cd: string) => decodeURIComponent(cd.split("filename*=UTF-8''")[1]);

describe('contentDisposition', () => {
  it('an emoji straddling position 80 does not throw and is kept whole or dropped, never split', () => {
    const title = 'a'.repeat(79) + '😀' + 'tail';
    const cd = contentDisposition(title);
    const name = utf8Name(cd);
    expect(name).toBe('a'.repeat(79) + '😀.xlsx');
    expect(name.isWellFormed?.() ?? true).toBe(true);
  });
  it('a lone surrogate in the title is replaced instead of crashing', () => {
    const cd = contentDisposition('ab\uD800cd');
    expect(utf8Name(cd)).toBe('ab�cd.xlsx');
  });
  it('truncates by code points to 80', () => {
    const name = utf8Name(contentDisposition('😀'.repeat(100)));
    expect(Array.from(name.replace(/\.xlsx$/, ''))).toHaveLength(80);
  });
});
