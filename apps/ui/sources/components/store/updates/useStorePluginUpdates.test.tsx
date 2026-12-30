import { afterEach, expect, it, vi } from 'vitest';
import { PluginMachineMaterializationV1Schema } from '@happier-dev/protocol/plugins/availability';
import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { createInstalledPluginCapabilityFixture } from '@/dev/testkit/fixtures/pluginCapabilityFixtures';
import { createPluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/reader';
import { useStorePluginUpdates } from './useStorePluginUpdates';

afterEach(standardCleanup);

function placedPlugin(pluginId: string, machineIds: readonly string[]) {
    const scope = { serverId: 'srv_store_updates', accountId: 'account-a' };
    const admission = createPluginAccountAvailabilityReader({ scope, snapshot: {
        availabilityCursor: 1, intentReads: [], snapshots: [], inventoryComplete: true,
        materializations: machineIds.map(machineId => PluginMachineMaterializationV1Schema.parse({ serverIdentityId: scope.serverId,
            machineId, materializationId: `installed-${machineId}`, pluginId, version: '1.0.0',
            sourceClass: 'registryPackage', portableRelease: false, uiArtifacts: [], enabled: true,
            trustState: 'trusted', observedAt: 1 })),
    } }).readInstalledPlugins();
    if (admission.kind !== 'available' || !admission.plugins[0]) throw new Error('Expected installed plugin');
    const native = admission.plugins[0];
    return { key: `plugin:${pluginId}`, native, installations: native.installations };
}

it.each([false, true])('keeps an update when another Machine is already current (current first=%s)', async currentFirst => {
    const available = { kind: 'plugin' as const, key: 'pl50.fixture', machineId: 'installed-1',
        upstream: { state: 'update_available' as const, latest: { kind: 'version' as const, version: '1.1.0' } } };
    const current = { ...available, machineId: 'installed-2', upstream: { ...available.upstream, state: 'current' as const } };
    const results = currentFirst ? [current, available] : [available, current];
    const row = placedPlugin('pl50.fixture', ['installed-1', 'installed-2']);
    const hook = await renderHook(() => useStorePluginUpdates({ rows: [row],
        check: { checking: false, checkedAt: 10, failed: false, code: null, results } }));
    expect(hook.getCurrent().entries.find(entry => entry.state === 'available')).toMatchObject({ state: 'available', observation: available.upstream });
    expect(hook.getCurrent().count).toBe(1);
});
it('retains unknown coverage, supplies native update review props, and performs zero reads on open or idle', async () => {
    const detail = createInstalledPluginCapabilityFixture({ pluginId: 'acme.tools', source: { kind: 'npm', locator: '@acme/tools', trustPolicy: 'trusted' } });
    // The Account projection is not a daemon lifecycle authority: only detail can offer review.
    const row = { key: 'plugin:acme.tools', installations: [], native: { pluginId: 'acme.tools' }, detail };
    let rows: Parameters<typeof useStorePluginUpdates>[0]['rows'] = [row];
    let results: import('@/registries/useRegistryUpdateCheck').RegistryUpdateCheckState['results'] = [];
    const check = () => ({ checking: false, failed: false, checkedAt: null, code: null, results });
    const fetches = vi.spyOn(globalThis, 'fetch');
    vi.useFakeTimers();
    const hook = await renderHook(() => useStorePluginUpdates({ rows, check: check() }));
    try {
        expect(hook.getCurrent().count).toBeNull();
        expect(hook.getCurrent().entries[0]?.state).toBe('unknown');
        results = [{ kind: 'plugin', key: 'acme.tools', upstream: { state: 'update_available', latest: { kind: 'version', version: '2' } } }];
        await hook.rerender();
        expect(hook.getCurrent().entries[0]?.state).toBe('available');
        expect(hook.getCurrent().entries[0]?.review).toEqual({ action: 'update', pluginId: 'acme.tools' });
        results = [{ kind: 'plugin', key: 'acme.tools', upstream: { state: 'unchecked', reason: { state: 'needs_machine' } } }];
        await hook.rerender();
        expect(hook.getCurrent().entries[0]).toMatchObject({ state: 'unchecked', reason: { state: 'needs_machine' } });
        rows = [{ key: row.key, installations: [], native: row.native }];
        await hook.rerender();
        expect(hook.getCurrent().entries[0]?.review).toBeUndefined();
        await act(async () => { vi.advanceTimersByTime(60_000); });
        expect(fetches).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    } finally { await hook.unmount(); vi.useRealTimers(); vi.restoreAllMocks(); }
});

it('drops an update once its Machine placement disappears from the Account inventory', async () => {
    let rows = [placedPlugin('acme.tools', ['old-machine', 'remaining-machine'])];
    const hook = await renderHook(() => useStorePluginUpdates({ rows,
        check: { checking: false, checkedAt: 10, failed: false, code: null, results: [
            { kind: 'plugin', key: 'acme.tools', machineId: 'old-machine', upstream: { state: 'update_available', latest: { kind: 'version', version: '2' } } },
            { kind: 'plugin', key: 'acme.tools', machineId: 'remaining-machine', upstream: { state: 'update_available', latest: { kind: 'version', version: '3' } } },
        ] } }));
    expect(hook.getCurrent().entries).toMatchObject([
        { machineId: 'old-machine', state: 'available' }, { machineId: 'remaining-machine', state: 'available' },
    ]);
    rows = [placedPlugin('acme.tools', ['remaining-machine'])];
    await hook.rerender();
    expect(hook.getCurrent()).toMatchObject({ count: 1, entries: [
        { machineId: 'remaining-machine', state: 'available', from: '1.0.0' },
    ] });
    await hook.unmount();
});
