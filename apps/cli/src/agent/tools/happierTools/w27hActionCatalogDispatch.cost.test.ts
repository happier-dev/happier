import { describe, expect, it, vi } from 'vitest';
import type { ActionId } from '@happier-dev/protocol';
import type { ProjectedPluginToolCatalogEntry } from '@/plugins/runtime/toolCatalog';

import { getActionToolIdForToolName } from './actionToolCatalog';
import { resolveActionToolContextualDefaults } from './actionToolContext';
import { createActionToolExecutorBridge } from './createActionToolExecutorBridge';
import { dispatchBuiltInHappierTool } from './dispatchBuiltInHappierTool';

function buildPluginCatalog(count: number): readonly ProjectedPluginToolCatalogEntry[] {
  const entries: ProjectedPluginToolCatalogEntry[] = [];
  for (let i = 0; i < count; i += 1) {
    entries.push({
      toolId: `w27h.plugin/tool-${i}`,
      name: `w27h_plugin_tool_${i}`,
      actionId: `w27h.plugin/actions/tool-${i}`,
      title: `W27H Tool ${i}`,
      description: `Synthetic plugin tool ${i}`,
      surfaces: ['agent', 'mcp', 'cli'],
      inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
      contextualDefaults: { sessionId: 'current_session' },
      safety: 'safe',
      toolExposure: { agent: 'direct', mcp: 'direct', cli: 'direct' },
      expectedContributorOccurrenceId: `occ-${i}`,
    });
  }
  return Object.freeze(entries);
}

describe('W27-H cost contract: core Actions catalog lookup & direct tool dispatch', () => {
  it('resolves a single direct tool without scanning all built-in ActionSpecs when actionToolNameToId is omitted', async () => {
    const isActionEnabled = vi.fn((_id: ActionId) => true);
    const executeMock = vi.fn(async () => ({ ok: true as const, result: { ok: true } }));

    const bridge = createActionToolExecutorBridge({
      executor: { execute: executeMock as never },
      isActionEnabled,
      surface: 'cli',
    });

    const outcome = await dispatchBuiltInHappierTool({
      toolName: 'action_spec_search',
      args: {},
      sessionId: 'sess-1',
      surface: 'cli',
      deps: {
        changeTitle: async () => ({ success: true }),
        executeActionByToolName: bridge.executeActionByToolName,
        isActionEnabled,
      },
    });

    expect(outcome).toMatchObject({ ok: true });
    expect(executeMock).toHaveBeenCalledTimes(1);
    // Before fix: bridge built createActionToolNameToIdMap() across ALL built-in specs (>100 calls)
    // plus dispatchBuiltInHappierTool checked availability + direct exposure twice.
    // After fix: O(1) single-action resolution (<= 2 calls total across dispatch + bridge).
    expect(isActionEnabled.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('indexes pluginToolCatalog in O(1) without linear .find scans in getActionToolIdForToolName and resolveActionToolContextualDefaults', () => {
    const catalog = buildPluginCatalog(200);
    const findSpy = vi.spyOn(Array.prototype, 'find');

    // Warm index
    expect(getActionToolIdForToolName('w27h_plugin_tool_199', { pluginToolCatalog: catalog }))
      .toBe('w27h.plugin/actions/tool-199');
    expect(resolveActionToolContextualDefaults({
      actionId: 'w27h.plugin/actions/tool-199',
      pluginToolCatalog: catalog,
    })).toEqual({ sessionId: 'current_session' });

    findSpy.mockClear();
    for (let i = 0; i < 50; i += 1) {
      const idx = 199 - i;
      expect(getActionToolIdForToolName(`w27h_plugin_tool_${idx}`, { pluginToolCatalog: catalog }))
        .toBe(`w27h.plugin/actions/tool-${idx}`);
      expect(resolveActionToolContextualDefaults({
        actionId: `w27h.plugin/actions/tool-${idx}`,
        pluginToolCatalog: catalog,
      })).toEqual({ sessionId: 'current_session' });
    }

    const findCalls = findSpy.mock.calls.length;
    findSpy.mockRestore();
    // Before fix: 100 linear Array.prototype.find scans across 200-item catalog.
    // After fix: 0 linear scans (O(1) WeakMap lookup).
    expect(findCalls).toBe(0);
  });

  it('overlaps independent resolveCallerPermissionMode and resolveActiveTurnPermissionWitness in buildActionExecutorContext', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    let releaseMode!: () => void;
    let releaseWitness!: () => void;
    const modeGate = new Promise<void>((resolve) => { releaseMode = resolve; });
    const witnessGate = new Promise<void>((resolve) => { releaseWitness = resolve; });

    const executeMock = vi.fn(async (_id: unknown, _input: unknown, ctx: Readonly<{ callerPermissionMode?: string | null }>) => ({
      ok: true as const,
      result: { callerPermissionMode: ctx.callerPermissionMode ?? null },
    }));

    const bridge = createActionToolExecutorBridge({
      executor: { execute: executeMock as never },
      surface: 'agent',
      actionToolNameToId: new Map([['action_spec_search', 'action.spec.search']]),
      resolveCallerPermissionMode: async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await modeGate;
        inFlight -= 1;
        return 'read-only';
      },
      resolveActiveTurnPermissionWitness: async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await witnessGate;
        inFlight -= 1;
        return { turnId: 'turn-1', causalPermissionAuthority: { kind: 'turn' } };
      },
    });

    const pending = bridge.executeActionByToolName('action_spec_search', {}, 'sess-1');
    // Wait a couple microtasks so both concurrent resolvers can enter before releasing.
    await Promise.resolve();
    await Promise.resolve();
    releaseMode();
    releaseWitness();

    const result = await pending;
    expect(result).toMatchObject({ ok: true, result: { callerPermissionMode: 'read-only' } });
    // Before fix: serialized awaits -> maxInFlight === 1.
    // After fix: Promise.all overlap -> maxInFlight === 2.
    expect(maxInFlight).toBe(2);
  });
});
