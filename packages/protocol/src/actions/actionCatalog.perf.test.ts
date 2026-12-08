import { describe, expect, it, vi } from 'vitest';
import * as toolCatalogSearch from '../tools/toolCatalogSearchV1.js';
import { listActionSpecsForCatalogSurface, searchSerializedActionSpecsForSurface } from './actionCatalog.js';
import { ActionDiscoveryDefinitionSummaryV1Schema } from './actionDefinitionV1.js';
import { createActionExecutor } from './actionExecutor.js';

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

it('projects host discovery summaries once across successive Action searches', async () => {
  const executor = createActionExecutor({});
  const parse = vi.spyOn(ActionDiscoveryDefinitionSummaryV1Schema, 'parse');
  const context = { surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' } } as const;
  const search = () => executor.execute('action.spec.search', { query: 'session', limit: 10 }, context);
  try {
    const first = await search();
    expect(first).toMatchObject({ ok: true, result: { actionSpecs: expect.arrayContaining([
      expect.objectContaining({ id: expect.any(String), inputHints: null }),
    ]) } });
    parse.mockClear();
    expect(await search()).toEqual(first);
    expect(parse).not.toHaveBeenCalled();
  } finally {
    parse.mockRestore();
  }
});
