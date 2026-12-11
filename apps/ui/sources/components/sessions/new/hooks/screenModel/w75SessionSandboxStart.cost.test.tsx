import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit/hooks/renderHook';

const rpcMock = vi.fn();
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: (...args: unknown[]) => rpcMock(...args),
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useNewSessionDirectoryPreflight } from './useNewSessionDirectoryPreflight';
import { useNewSessionCapabilitiesPrefetch } from '../useNewSessionCapabilitiesPrefetch';

const OK_PREFLIGHT_RESPONSE = {
    ok: true,
    directory: '/work/app',
    directoryKind: 'path',
    directoryCreationRequired: false,
    checkout: null,
} as const;

describe('W75 UI new-session composer cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        rpcMock.mockReset();
    });

    it('useNewSessionDirectoryPreflight does not abort/refire RPC or churn result identity when binding wrapper rebuilds with identical scope and revision', async () => {
        rpcMock.mockResolvedValue(OK_PREFLIGHT_RESPONSE);
        const makeBinding = (revision = 1): ServerCredentialAccountScopeBinding => ({
            scope: { serverId: 'srv-1', accountId: 'acct-1' },
            revision,
            serverId: 'srv-1',
            accountId: 'acct-1',
            isCurrent: () => true,
            onRetire: () => ({ dispose: () => {} }),
        });

        const hook = await renderHook(
            (props: { binding: ReturnType<typeof makeBinding>; path: string; enabled: boolean }) =>
                useNewSessionDirectoryPreflight({
                    machineId: 'm1',
                    binding: props.binding,
                    enabled: props.enabled,
                    requesterReady: true,
                    path: props.path,
                }),
            { initialProps: { binding: makeBinding(1), path: '/work/app', enabled: true } },
        );

        // The probe runs after the composer's first paint, so wait for its result.
        await vi.waitFor(() => expect(hook.getCurrent()).toEqual({ ready: true, code: null }));
        expect(rpcMock).toHaveBeenCalledTimes(1);
        const settledRef = hook.getCurrent();
        expect(settledRef).toEqual({ ready: true, code: null });

        for (let i = 0; i < 10; i += 1) {
            await hook.rerender({ binding: makeBinding(1), path: '/work/app', enabled: true });
        }

        // Identical (scope, revision) wrapper rebuilds must fire 0 extra RPCs and preserve referential stability.
        expect(rpcMock).toHaveBeenCalledTimes(1);
        expect(hook.getCurrent()).toBe(settledRef);

        // Disabled branch also returns referentially stable result across renders.
        await hook.rerender({ binding: makeBinding(1), path: '/work/app', enabled: false });
        const disabledRef1 = hook.getCurrent();
        await hook.rerender({ binding: makeBinding(1), path: '/work/app', enabled: false });
        expect(hook.getCurrent()).toBe(disabledRef1);
        expect(disabledRef1).toEqual({ ready: true, code: null });

        // Changing revision genuinely re-probes once.
        await hook.rerender({ binding: makeBinding(2), path: '/work/app', enabled: true });
        await vi.waitFor(() => expect(rpcMock).toHaveBeenCalledTimes(2));
        await hook.unmount();
    });

    it('useNewSessionCapabilitiesPrefetch skips fleet-wide machine scanning when candidate prefetch is inactive', async () => {
        const machines = Array.from({ length: 50 }, (_, index) => ({
            id: `machine-${index}`,
            daemonStateVersion: 1,
        }));
        const isMachineOnline = vi.fn(() => true);
        const prefetchMachineCapabilitiesIfStale = vi.fn();
        const request = { checklistId: 'new-session' };

        const hook = await renderHook(
            (props: { tick: number; prefetchCandidateMachines: boolean }) => {
                void props.tick;
                useNewSessionCapabilitiesPrefetch({
                    enabled: true,
                    serverId: 'srv-1',
                    machines,
                    favoriteMachineItems: machines.slice(0, 10),
                    recentMachines: machines.slice(10, 20),
                    selectedMachineId: 'machine-0',
                    prefetchCandidateMachines: props.prefetchCandidateMachines,
                    isMachineOnline,
                    staleMs: 60_000,
                    request,
                    prefetchMachineCapabilitiesIfStale,
                });
            },
            { initialProps: { tick: 0, prefetchCandidateMachines: false } },
        );

        isMachineOnline.mockClear();
        for (let tick = 1; tick <= 20; tick += 1) {
            await hook.rerender({ tick, prefetchCandidateMachines: false });
        }

        // Only the selected machine should be evaluated per render (20 calls, not 51 * 20 = 1,020 calls).
        expect(isMachineOnline).toHaveBeenCalledTimes(20);
        await hook.unmount();
    });
});
