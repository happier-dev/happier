import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import { createPluginUiReactNativeRuntimeProjectionReconciler } from '@/components/plugins/reactNative/projectionInvalidation';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import { resolveServerScopedMachineInventoryKeys } from '@/sync/domains/machines/resolveServerScopedMachines';
import type { ProfileScopeResolver } from '@/sync/domains/server/serverProfiles';
import { scopeStorageSubscriptions } from '@/sync/domains/state/scopedStorage';
import type { StorageState } from '@/sync/store/types';
import { act, renderHook } from '@/dev/testkit';

describe('W80-WEB-A17 F4b, F5, F7a — Clean Flame Cost Contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('F4b: projectionInvalidation skips redundant target reconciliation on no-op source updates', () => {
        const reconcileIdentities = vi.fn();
        const reconcileKeys = vi.fn();
        const coordinator = createPluginUiReactNativeRuntimeProjectionReconciler({
            cache: { reconcileActiveProjectionIdentities: reconcileIdentities },
            surfaceModules: { reconcileActiveCacheKeys: reconcileKeys },
        });
        const source = coordinator.createSource();
        const lifetime = {
            scope: { serverId: 'srv-1', accountId: 'acct-1' },
            isCurrent: () => true,
            onRetire: () => ({ dispose: () => {} }),
        };
        const snapshot = {
            projection: EMPTY_PLUGIN_UI_PROJECTION,
            accountLifetime: lifetime,
            isCurrent: () => true,
        };
        source.update(snapshot);
        for (let i = 0; i < 20; i += 1) {
            source.update({ ...snapshot });
        }
        expect(reconcileIdentities).toHaveBeenCalledTimes(1);
        expect(reconcileKeys).toHaveBeenCalledTimes(1);
        source.dispose();
    });

    it('F5: resolveServerScopedMachineInventoryKeys returns stable cached array with 0 repeat resolveScopeId calls on steady-state inputs', () => {
        const resolveScopeSpy = vi.fn((id: string) => id === 'alias-1' ? 'srv-canonical' : id);
        const resolveScopeId: ProfileScopeResolver = (id) => resolveScopeSpy(String(id ?? ''));
        const machineListByServerId: Record<string, unknown> = {
            'srv-canonical': [],
            'alias-1': [],
            'srv-other-1': [],
            'srv-other-2': [],
        };
        const first = resolveServerScopedMachineInventoryKeys({
            serverId: 'srv-canonical',
            serverIdAliases: ['alias-1'],
            machineListByServerId,
        }, resolveScopeId);
        expect(first).toEqual(['srv-canonical', 'alias-1']);
        const callsAfterFirst = resolveScopeSpy.mock.calls.length;

        for (let i = 0; i < 50; i += 1) {
            const repeated = resolveServerScopedMachineInventoryKeys({
                serverId: 'srv-canonical',
                serverIdAliases: ['alias-1'],
                machineListByServerId,
            }, resolveScopeId);
            expect(repeated).toBe(first);
        }
        expect(resolveScopeSpy.mock.calls.length).toBe(callsAfterFirst);

        // New machineListByServerId reference invalidates immediately.
        const nextMap = { ...machineListByServerId, 'srv-canonical-2': [] };
        const updated = resolveServerScopedMachineInventoryKeys({
            serverId: 'srv-canonical',
            serverIdAliases: ['alias-1'],
            machineListByServerId: nextMap,
        }, resolveScopeId);
        expect(updated).toEqual(['srv-canonical', 'alias-1']);
        expect(resolveScopeSpy.mock.calls.length).toBeGreaterThan(callsAfterFirst);
    });

    it('F7a: scopedStorage skips re-running stable selectors on parent re-render after unrelated root-state updates', async () => {
        const base = createStore<StorageState>(() => ({
            sessions: { s1: { id: 's1', seq: 1 } },
            machines: { m1: { id: 'm1', active: true } },
            settings: { theme: 'dark' },
        } as unknown as StorageState));
        const scoped = scopeStorageSubscriptions(base);
        const selectSettings = vi.fn((state: StorageState) => state.settings);

        const hook = await renderHook((_tick: number) => scoped(selectSettings), { initialProps: 0 });
        expect(hook.getCurrent()).toBe(base.getState().settings);
        const callsAfterMount = selectSettings.mock.calls.length;

        // Mutate an unrelated slice, then force parent re-renders.
        for (let i = 1; i <= 5; i += 1) {
            await act(async () => {
                base.setState({ sessions: { s1: { id: 's1', seq: i + 1 } } } as unknown as Partial<StorageState>);
            });
            await hook.rerender(i);
        }
        expect(selectSettings.mock.calls.length).toBe(callsAfterMount);

        // Mutating the tracked slice MUST still deliver the fresh value.
        const nextSettings = { theme: 'light' };
        await act(async () => {
            base.setState({ settings: nextSettings } as unknown as Partial<StorageState>);
        });
        expect(hook.getCurrent()).toBe(nextSettings);
        await hook.unmount();
    });
});
