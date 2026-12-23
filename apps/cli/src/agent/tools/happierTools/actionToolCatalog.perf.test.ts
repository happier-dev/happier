import { describe, expect, it, vi } from 'vitest';
import type { ProjectedPluginToolCatalogEntry } from '@/plugins/runtime/toolCatalog';

import {
  createActionToolCatalog,
  getActionToolIdForToolName,
  resolveActionToolCatalogAvailability,
} from './actionToolCatalog';
import { dispatchBuiltInHappierTool } from './dispatchBuiltInHappierTool';
import { createActionToolExecutorBridge } from './createActionToolExecutorBridge';

function buildPluginCatalog(count: number): readonly ProjectedPluginToolCatalogEntry[] {
  const entries: ProjectedPluginToolCatalogEntry[] = [];
  for (let i = 0; i < count; i += 1) {
    const entry: ProjectedPluginToolCatalogEntry = {
      toolId: `perf.plugin/tool-${i}`,
      name: `perf_plugin_tool_${i}`,
      actionId: `perf.plugin/actions/tool-${i}`,
      title: `Perf Tool ${i}`,
      description: `Synthetic plugin tool ${i}`,
      surfaces: Object.freeze(['agent', 'mcp'] as const),
      inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
      safety: 'safe',
      toolExposure: { agent: 'direct', mcp: 'direct' },
      expectedContributorOccurrenceId: `occ-${i}`,
    };
    entries.push(Object.freeze(entry));
  }
  return Object.freeze(entries);
}

describe('W20-L perf contract: actionToolCatalog WeakMap memoization & O(1) plugin tool dispatch', () => {
  it('reuses one cached ActionToolCatalog per admitted pluginToolCatalog snapshot across repeated dispatches', async () => {
    const smallCatalog = buildPluginCatalog(1);
    const pluginToolCatalog = buildPluginCatalog(120);

    const firstCatalog = createActionToolCatalog({ pluginToolCatalog });
    const secondCatalog = createActionToolCatalog({ pluginToolCatalog });
    const reusedCatalog = secondCatalog === firstCatalog;

    const runDispatches = async (catalog: readonly ProjectedPluginToolCatalogEntry[], calls: number) => {
      const executeMock = vi.fn(async (_actionId: unknown, input: unknown, ctx: Readonly<{ expectedContributorOccurrenceId?: string }>) => ({
        ok: true as const,
        result: { input, occurrence: ctx.expectedContributorOccurrenceId },
      }));
      const bridge = createActionToolExecutorBridge({
        executor: { execute: executeMock as never },
        surface: 'agent',
        pluginToolCatalog: catalog,
        actionToolNameToId: new Map(catalog.map((entry) => [entry.name, entry.actionId])),
      });
      const warm = await dispatchBuiltInHappierTool({
        toolName: catalog[0]!.name,
        args: { value: 'warm' },
        sessionId: 'sess-1',
        surface: 'agent',
        pluginToolCatalog: catalog,
        deps: {
          changeTitle: async () => ({ success: true }),
          executeActionByToolName: bridge.executeActionByToolName,
        },
      });
      expect(warm, JSON.stringify(warm)).toMatchObject({ ok: true });
      executeMock.mockClear();

      const freezeSpy = vi.spyOn(Object, 'freeze');
      const t0 = performance.now();
      for (let i = 0; i < calls; i += 1) {
        const target = catalog[i % catalog.length]!;
        const outcome = await dispatchBuiltInHappierTool({
          toolName: target.name,
          args: { value: `arg-${i}` },
          sessionId: 'sess-1',
          surface: 'agent',
          pluginToolCatalog: catalog,
          deps: {
            changeTitle: async () => ({ success: true }),
            executeActionByToolName: bridge.executeActionByToolName,
          },
        });
        expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true });
      }
      const elapsedMs = performance.now() - t0;
      const freezeCalls = freezeSpy.mock.calls.length;
      freezeSpy.mockRestore();
      return { elapsedMs, freezeCalls, executeMock };
    };

    const calls = 200;
    const small = await runDispatches(smallCatalog, calls);
    const large = await runDispatches(pluginToolCatalog, calls);

    // eslint-disable-next-line no-console
    console.log(
      `[W20-L-BENCH] actionToolCatalog ${calls} plugin dispatches: 1-tool=${small.elapsedMs.toFixed(2)}ms (freeze=${small.freezeCalls}), 120-tool=${large.elapsedMs.toFixed(2)}ms (freeze=${large.freezeCalls}, reusedCatalog=${reusedCatalog})`,
    );

    expect(large.executeMock).toHaveBeenCalledTimes(calls);
    expect(large.executeMock).toHaveBeenLastCalledWith(
      pluginToolCatalog[(calls - 1) % pluginToolCatalog.length]!.actionId,
      { value: `arg-${calls - 1}` },
      expect.objectContaining({
        expectedContributorOccurrenceId: `occ-${(calls - 1) % pluginToolCatalog.length}`,
      }),
    );

    // Cost contract 1: same snapshot identity must reuse the indexed catalog without rebuilding Maps.
    expect(reusedCatalog).toBe(true);
    // Cost contract 2: steady-state per-dispatch Object.freeze count must be O(1) in catalog size
    // (0 extra freezes for 120 tools vs 1 tool; old code triggers ~96,000 extra freezes for 120 tools).
    expect(large.freezeCalls).toBe(small.freezeCalls);

    // Sanity check lookup helpers still return exact results.
    expect(getActionToolIdForToolName('perf_plugin_tool_42', { pluginToolCatalog })).toBe('perf.plugin/actions/tool-42');
    expect(resolveActionToolCatalogAvailability({
      actionId: 'perf.plugin/actions/tool-42',
      toolName: 'perf_plugin_tool_42',
      surface: 'agent',
      pluginToolCatalog,
    }).available).toBe(true);
  });
});
