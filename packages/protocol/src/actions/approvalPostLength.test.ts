import { afterEach, describe, expect, it } from 'vitest';

import { measureApprovalPostLength } from './actionApprovalPresentation.js';

const segmenter = Object.getOwnPropertyDescriptor(Intl, 'Segmenter')!;
afterEach(() => Object.defineProperty(Intl, 'Segmenter', segmenter));

describe('the length of a post', () => {
  it.each([
    ['', 0, 0],
    ['Hello, world', 12, 12],
    ['👨‍👩‍👧‍👦', 1, 2],
    ['👩🏽‍💻 ships', 7, 8],
    ['🏴󠁧󠁢󠁥󠁮󠁧󠁿', 1, 2],
    ['1️⃣', 1, 2],
    ['Cafe\u0301', 4, 4],
    ['🇨🇭🇫🇷', 2, 4],
    ['a\r\nb', 3, 4],
    ['See https://example.com/a/long/address/that/counts/23', 53, 27],
  ])('counts %j the same on a phone without Intl.Segmenter', (text, graphemes, weighted) => {
    expect(measureApprovalPostLength(text, 'graphemes')).toBe(graphemes);
    expect(measureApprovalPostLength(text, 'weighted')).toBe(weighted);
    Object.defineProperty(Intl, 'Segmenter', { configurable: true, value: undefined });
    expect(measureApprovalPostLength(text, 'graphemes')).toBe(graphemes);
    expect(measureApprovalPostLength(text, 'weighted')).toBe(weighted);
  });
});
