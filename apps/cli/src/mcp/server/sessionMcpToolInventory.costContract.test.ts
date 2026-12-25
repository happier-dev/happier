import { describe, expect, it, vi } from 'vitest';
import { createSessionMcpToolInventory } from './sessionMcpToolInventory';

vi.mock('@/plugins/runtime/toolCatalog', async () => {
    const actual = await vi.importActual<typeof import('@/plugins/runtime/toolCatalog')>(
        '@/plugins/runtime/toolCatalog',
    );
    return {
        ...actual,
        projectOccurrenceBoundExecutablePluginToolCatalog: vi.fn(actual.projectOccurrenceBoundExecutablePluginToolCatalog),
    };
});

import { projectOccurrenceBoundExecutablePluginToolCatalog } from '@/plugins/runtime/toolCatalog';

function makeRegistry() {
    return {
        contributes: {
            tools: [],
            actions: [],
        },
        readPluginOccurrenceId: () => null,
        readPluginSourceCustody: () => null,
    } as never;
}

describe('sessionMcpToolInventory lease projection cost contract', () => {
    it('projects the lease plugin tool catalog once per registry identity and refreshes when the registry changes', async () => {
        const spy = vi.mocked(projectOccurrenceBoundExecutablePluginToolCatalog);
        spy.mockClear();

        let currentRegistry = makeRegistry();
        const lease = {
            get registry() { return currentRegistry; },
            release: async () => {},
        };

        const controller = createSessionMcpToolInventory({
            happierToolsEnabled: true,
            hasAuthenticatedRuntime: true,
            pluginRuntimeRegistryLease: lease as never,
            actionSettingsProvider: {
                getActionsSettings: () => ({ v: 1, actions: {} }),
            },
            client: {
                getMetadataSnapshot: () => ({}),
                getCurrentSessionLocation: () => ({ machineId: 'm1', path: '/repo' }),
                getServerFeaturesSnapshot: () => ({ status: 'ready', features: { features: {}, capabilities: {} } } as never),
                getServerBinding: () => ({ serverId: 's1' } as never),
            } as never,
        });

        const first = await controller.readPluginToolCatalog();
        const second = await controller.readPluginToolCatalog();
        const third = await controller.readPluginToolCatalog();

        // Same registry reference -> 1 projection (BEFORE: 3 projections, fresh array every call).
        expect(spy).toHaveBeenCalledTimes(1);
        expect(second).toBe(first);
        expect(third).toBe(first);

        // Freshness: swapping the lease registry projects the new registry immediately.
        currentRegistry = makeRegistry();
        const fourth = await controller.readPluginToolCatalog();
        expect(spy).toHaveBeenCalledTimes(2);
        expect(fourth).not.toBe(first);
    });
});
