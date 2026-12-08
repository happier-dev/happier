import { describe, expect, it, vi } from 'vitest';

const loadCacheEntry = vi.hoisted(() => vi.fn());
vi.mock('@/agents/backendCatalog/loadDaemonMergedProjectionInputs', () => ({
    loadDaemonMergedProjectionCacheEntry: loadCacheEntry,
}));

vi.mock('@/sync/domains/plugins/availability/projection', () => ({
    readPluginAccountAvailability: () => ({
        ensureCurrentAccountExecution: async () => {},
        readAccountUiProjection: () => null,
    }),
}));

const { acquirePluginSurfaceContributedAction } = await import('./pluginSurfaceActionAcquisition');

describe('acquirePluginSurfaceContributedAction Link-only Guest database carrier', () => {
    const accountLifetime = {
        scope: { serverId: 'home-1', accountId: 'guest-1' },
        isCurrent: () => true,
    } as never;

    it('synthesizes an unpinned daemon carrier projection for Environment database reads when Machine projection is access-denied', async () => {
        loadCacheEntry.mockResolvedValueOnce({ kind: 'error', reason: 'access-denied', retryAtMs: Date.now() + 5000 });
        const acquired = await acquirePluginSurfaceContributedAction({
            actionId: 'action.invoke',
            input: {
                scope: {
                    kind: 'environment',
                    environment: { serverId: 'home-1', projectSourceId: 'source-1', environmentId: 'env-1' },
                },
            },
        } as never, { pluginId: 'happier.database', localId: 'targets/list' }, {
            machineId: 'controller-1',
            serverId: 'home-1',
            accountLifetime,
        });

        expect(acquired).not.toBeNull();
        expect('ok' in (acquired ?? {})).toBe(false);
        const resolved = (acquired as { resolveContributedAction?: (id: { pluginId: string; localId: string }) => unknown })
            .resolveContributedAction?.({ pluginId: 'happier.database', localId: 'targets/list' });
        expect(resolved).toMatchObject({
            pluginId: 'happier.database',
            id: 'targets/list',
            available: true,
            unpinnedCarrier: true,
            execution: { target: 'daemon' },
        });
    });

    it('fails closed for non-database daemon actions or explicitly pinned occurrenceId when Machine projection is access-denied', async () => {
        loadCacheEntry.mockResolvedValue({ kind: 'error', reason: 'access-denied', retryAtMs: Date.now() + 5000 });
        const nonDb = await acquirePluginSurfaceContributedAction({
            actionId: 'action.invoke',
            input: { environmentId: 'env-1' },
        } as never, { pluginId: 'happier.other', localId: 'read' }, {
            machineId: 'controller-1',
            serverId: 'home-1',
            accountLifetime,
        });
        expect(nonDb).toBeNull();

        const pinned = await acquirePluginSurfaceContributedAction({
            actionId: 'action.invoke',
            expectedContributorOccurrenceId: 'occ-1',
            input: {
                scope: {
                    kind: 'environment',
                    environment: { serverId: 'home-1', projectSourceId: 'source-1', environmentId: 'env-1' },
                },
            },
        } as never, { pluginId: 'happier.database', localId: 'targets/list' }, {
            machineId: 'controller-1',
            serverId: 'home-1',
            accountLifetime,
        });
        expect(pinned).toBeNull();
    });
});
