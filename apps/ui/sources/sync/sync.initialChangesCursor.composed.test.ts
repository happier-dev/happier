import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { PluginAvailabilityActionHttpPathsV1, PluginMachineMaterializationV1Schema } from '@happier-dev/protocol/plugins/availability';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { subscribeHomeAccountChange, type HomeAccountChangeEvent } from '@/sync/runtime/orchestration/homeAccountChange';
import { storage } from '@/sync/domains/state/storage';
import type { InvalidateSync } from '@/utils/sessions/sync';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
beforeAll(loadSyncSingletonForTests);
let disposeHome: (() => Promise<void>) | undefined;
let unsubscribe: (() => void) | undefined;
afterEach(async () => { unsubscribe?.(); unsubscribe = undefined; await disposeHome?.(); disposeHome = undefined; });

// A cold process has no preceding Home transition. Mixing this case into a
// multi-Home singleton suite legitimately adds the incumbent recovery reads.
it('captures one cold Account changes base and reads complete Plugin Availability only for a consumer', async () => {
    const accountId = 'initial-base-account';
    const fleet = Array.from({ length: 137 }, (_, index) => createPlainMachineRowFixture({ id: `initial-${index}`, accountId }));
    const requests: string[] = [];
    const inventoryPath = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read'];
    const inventoryBodies: unknown[] = [];
    let installed = true;
    let availabilityCursor = 37;
    let changedWhileParked = false;
    const installation = PluginMachineMaterializationV1Schema.parse({
        serverIdentityId: 'srv_initial', machineId: fleet[0]!.id, materializationId: 'outside-installation',
        pluginId: 'acme.outside', version: '1.0.0', enabled: true, sourceClass: 'localPath',
        portableRelease: false, trustState: 'trusted', uiArtifacts: [], observedAt: 1,
    });
    const changesDuringBaseline: HomeAccountChangeEvent[] = [];
    const { profileDefaults } = await import('@/sync/domains/profiles/profile');
    const restored = await restoreServerAccountForTest({
        serverUrl: 'https://initial-base.example.test', accountId,
        request: async (input, init) => {
            const path = new URL(String(input)).pathname;
            requests.push(path);
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
            if (path === inventoryPath) {
                inventoryBodies.push(JSON.parse(String(init?.body)));
                return Response.json({ availabilityCursor, inventoryComplete: true, snapshots: [
                    { serverIdentityId: installation.serverIdentityId, machineId: installation.machineId, materializations: installed ? [installation] : [] },
                    { serverIdentityId: installation.serverIdentityId, machineId: fleet[1]!.id, materializations: [] },
                ] });
            }
            if (path === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']) {
                return Response.json({ availabilityCursor, pluginIds: [], failedPluginIds: [], intentReads: [{
                    pluginId: installation.pluginId,
                    response: { availabilityCursor, intent: null, release: null, packageAssets: [], uiArtifacts: [],
                        hostingCapability: { enabled: false } },
                }] });
            }
            if (path === '/v2/cursor') {
                unsubscribe = subscribeHomeAccountChange(change => changesDuringBaseline.push(change));
                return Response.json({ cursor: 37, changesFloor: 0 });
            }
            if (path === '/v2/changes') {
                const hasNewChange = changedWhileParked && Number(new URL(String(input)).searchParams.get('after')) < 39;
                return Response.json({ changes: hasNewChange ? [{
                    cursor: 39, kind: 'pluginDomain', entityId: `pluginDomain/${installation.pluginId}/availability`,
                    changedAt: 39, hint: { pluginDomain: 'availability', pluginId: installation.pluginId },
                }] : [], nextCursor: changedWhileParked ? 39 : 37 });
            }
            if (path === '/v1/machines') return Response.json(fleet);
            if (path === '/v1/artifacts') return Response.json([]);
            if (path === '/v1/friends' || path === '/v1/friends/requests') return Response.json({ friends: [], requests: [] });
            if (path === '/v1/kv') return Response.json({ items: [] });
            return createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    disposeHome = restored.dispose;
    const { sync } = await import('@/sync/sync');
    const queues = sync as unknown as { settingsSync: InvalidateSync; profileSync: InvalidateSync;
        machinesSync: InvalidateSync; sessionsSync: InvalidateSync; artifactsSync: InvalidateSync; pluginAvailabilitySync: InvalidateSync };
    const settleInventory = () => Promise.all([queues.settingsSync, queues.profileSync, queues.machinesSync, queues.sessionsSync,
        queues.artifactsSync, queues.pluginAvailabilitySync].map(queue => queue.awaitQueue()));
    await sync.awaitBootstrapForegroundAcquisition();
    unsubscribe?.();
    expect(changesDuringBaseline).toEqual([]);
    await sync.refreshMachines();
    await settleInventory();
    expect(requests.filter(path => path === '/v2/cursor')).toHaveLength(1);
    expect(requests.filter(path => path === '/v2/changes')).toHaveLength(0);
    expect(inventoryBodies).toEqual([]);
    // A new object with byte-equal credentials is the same Account authority.
    await sync.switchServer({ ...restored.credentials });
    await sync.awaitBootstrapForegroundAcquisition();
    await sync.refreshMachines();
    await sync.resumeSync('changes-catch-up');
    await settleInventory();
    expect(requests.filter(path => path === '/v2/cursor')).toHaveLength(1);
    expect(Object.keys(storage.getState().machines)).toHaveLength(137);
    expect(inventoryBodies).toEqual([]);

    const { useActivePluginAccountAvailabilityReader } = await import('@/sync/domains/plugins/availability/projection');
    const mounted = await renderHook(() => useActivePluginAccountAvailabilityReader());
    try {
        await queues.pluginAvailabilitySync.awaitQueue();
        expect(inventoryBodies).toEqual([{}]);
        const reader = mounted.getCurrent();
        expect(reader?.readUiProjectionInputs()?.reportedMachines?.map(machine => machine.machineId))
            .toEqual([fleet[0]!.id, fleet[1]!.id]);
        expect(reader?.readInstalledPlugins()).toMatchObject({ kind: 'available', completeness: 'complete',
            plugins: [{ pluginId: installation.pluginId }] });

        installed = false;
        availabilityCursor = 38;
        await sync.refreshPluginAccountAvailability();
        expect(inventoryBodies).toEqual([{}, {}]);
        expect(reader?.readInstalledPlugins()).toMatchObject({ kind: 'available', completeness: 'complete', plugins: [] });
    } finally { await mounted.unmount(); }
    const reopen = await renderHook(() => useActivePluginAccountAvailabilityReader());
    try {
        await queues.pluginAvailabilitySync.awaitQueue();
        expect(inventoryBodies).toEqual([{}, {}]);
    } finally { await reopen.unmount(); }

    installed = true;
    availabilityCursor = 39;
    changedWhileParked = true;
    await sync.resumeSync('changes-catch-up');
    await settleInventory();
    expect(inventoryBodies).toEqual([{}, {}]);

    const reactivated = await renderHook(() => useActivePluginAccountAvailabilityReader());
    try {
        await queues.pluginAvailabilitySync.awaitQueue();
        expect(inventoryBodies).toEqual([{}, {}, { pluginIds: [installation.pluginId] }]);
        expect(reactivated.getCurrent()?.readInstalledPlugins()).toMatchObject({ kind: 'available', completeness: 'complete',
            plugins: [{ pluginId: installation.pluginId }] });
    } finally { await reactivated.unmount(); }
});
