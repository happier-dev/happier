import { assert, describe, expect, it } from 'vitest';

import { summarizeDirectSessionTitleText } from './summarizeDirectSessionTitleText';

describe('summarizeDirectSessionTitleText', () => {
  it('keeps truncated titles valid UTF-8 when the ellipsis would split a surrogate pair', () => {
    const prefix = 'a'.repeat(118);
    const title = summarizeDirectSessionTitleText(prefix + '🚀xy');
    assert.isNotNull(title);
    expect(title).toBe(prefix + '…');
    expect(Buffer.from(title, 'utf8').toString('utf8')).toBe(title);
    expect(title.length).toBeLessThanOrEqual(120);
  });

  it('keeps a complete emoji at the exact limit', () => {
    const title = 'a'.repeat(118) + '🚀';
    expect(summarizeDirectSessionTitleText(title)).toBe(title);
  });

  it.each([
    [117, 'a'.repeat(117) + '🚀…'],
    [119, 'a'.repeat(119) + '…'],
    [120, 'a'.repeat(119) + '…'],
  ] as const)('respects the ellipsis budget with a %i-character prefix', (length, expected) => {
    expect(summarizeDirectSessionTitleText('a'.repeat(length) + '🚀xy')).toBe(expected);
  });

  it('uses the custom limit for the cut and trims trailing whitespace', () => {
    const prefix = '中'.repeat(13);
    expect(summarizeDirectSessionTitleText(prefix + ' 🚀xy', { maxChars: 16 })).toBe(prefix + '…');
  });

  it('shortens ASCII, normalizes whitespace and ignores blank titles', () => {
    expect(summarizeDirectSessionTitleText('a'.repeat(121))).toBe('a'.repeat(119) + '…');
    expect(summarizeDirectSessionTitleText('  Hello\n  世界 ')).toBe('Hello 世界');
    expect(summarizeDirectSessionTitleText(' \t ')).toBeNull();
  });
});
