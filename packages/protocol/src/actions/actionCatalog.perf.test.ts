import { describe, expect, it, vi } from 'vitest';
import * as toolCatalogSearch from '../tools/toolCatalogSearchV1.js';
import { listActionSpecsForCatalogSurface, searchSerializedActionSpecsForSurface } from './actionCatalog.js';

describe('searchSerializedActionSpecsForSurface cost contracts (CM-B10)', () => {
  it('scores each host Action spec once (not twice) during search', () => {
    const surface = 'mcp' as const;
    const hostCount = listActionSpecsForCatalogSurface({ surface }).length;
    expect(hostCount).toBeGreaterThan(5);

    const scoreSpy = vi.spyOn(toolCatalogSearch, 'scoreToolSearchMatchV1');
    const rankSpy = vi.spyOn(toolCatalogSearch, 'rankToolCatalogSearchV1');
    try {
      const results = searchSerializedActionSpecsForSurface({
        surface,
        query: 'session',
        limit: 10,
      });
      expect(results.length).toBeGreaterThan(0);
      // No redundant pre-filter scoreToolSearchMatchV1 pass in actionCatalog.ts; rankToolCatalogSearchV1 does the single pass.
      expect(scoreSpy).toHaveBeenCalledTimes(0);
      expect(rankSpy).toHaveBeenCalledTimes(1);
    } finally {
      scoreSpy.mockRestore();
      rankSpy.mockRestore();
    }
  });
});
