import { describe, expect, it } from 'vitest';

import { createMemorySearchSnippet, segmentMemorySearchCjkRuns } from './memorySearchText.js';

describe('memory search snippets', () => {
  it('centres on a full phrase after an isolated indexed character', () => {
    const text = `会 ${'先の話題 '.repeat(60)} 開催は会議室です`;
    const snippet = createMemorySearchSnippet(text, '会議室', 24, segmentMemorySearchCjkRuns('会議室'));
    expect(snippet).toContain('会議室');
    expect(createMemorySearchSnippet(text, '会議録', 24)).toContain('先の話題');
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
