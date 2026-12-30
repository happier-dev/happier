import { describe, expect, it } from 'vitest';

import { createMemorySearchSnippet, segmentMemorySearchCjkRuns } from './memorySearchText.js';

describe('memory search snippets', () => {
  it('centres on a full phrase after an isolated indexed character', () => {
    const text = `会 ${'先の話題 '.repeat(60)} 開催は会議室です`;
    const snippet = createMemorySearchSnippet(text, '会議室', 24, segmentMemorySearchCjkRuns('会議室'));
    expect(snippet).toContain('会議室');
    expect(createMemorySearchSnippet(text, '会議録', 24)).toContain('先の話題');
  });

  it('gives the same excerpt from plain text as from text with other characters, across Windows line breaks', () => {
    const plain = `${'first line\r\n'.repeat(40)}Deploy the shop${' later'.repeat(40)}`;
    const snippet = createMemorySearchSnippet(plain, 'deploy THE shop', 30);
    expect(snippet).toBe('…rst line\r\nDeploy the shop late…');
    expect(createMemorySearchSnippet(`${plain} é`, 'deploy THE shop', 30)).toBe(snippet);
  });

  it('falls back to code-point segmentation when Hermes omits Intl.Segmenter', () => {
    const original = Intl.Segmenter;
    Object.defineProperty(Intl, 'Segmenter', { configurable: true, value: undefined });
    try {
      expect(createMemorySearchSnippet('café task', 'cafe', 20)).toContain('café');
    } finally {
      Object.defineProperty(Intl, 'Segmenter', { configurable: true, value: original });
    }
  });
});
