import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { createMachineFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { prefetchMachineCapabilitiesIfStale } from '@/hooks/server/useMachineCapabilitiesCache';

import { useNewSessionCapabilitiesPrefetch } from './useNewSessionCapabilitiesPrefetch';

const machineRpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: machineRpc,
}));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

afterEach(() => {
    standardCleanup();
    machineRpc.mockReset();
    vi.useRealTimers();
});

const request = { requests: [{ id: 'tool.tmux' as const }] };
const alwaysOnline = () => true;

describe('useNewSessionCapabilitiesPrefetch candidate deferral (A5)', () => {
    it('prefetches only the selected machine on mount and defers candidate machines until picker opens or selection changes', async () => {
        vi.useFakeTimers();
        const serverId = 'prefetch-defer-candidates-home';
        const machines = Array.from({ length: 5 }, (_, index) =>
            createMachineFixture({ id: `defer-machine-${index + 1}`, activeAt: Date.now() }),
        );
        machineRpc.mockResolvedValue({
            protocolVersion: 1,
            results: { 'tool.tmux': { ok: true, checkedAt: 12, data: { available: true } } },
        });

        const hook = await renderHook(
            (props: { selectedMachineId: string; prefetchCandidateMachines?: boolean }) =>
                useNewSessionCapabilitiesPrefetch({
                    enabled: true,
                    serverId,
                    machines,
                    favoriteMachineItems: [machines[1]!, machines[2]!],
                    recentMachines: [machines[3]!],
                    selectedMachineId: props.selectedMachineId,
                    prefetchCandidateMachines: props.prefetchCandidateMachines,
                    isMachineOnline: alwaysOnline,
                    staleMs: 60_000,
                    request,
                    prefetchMachineCapabilitiesIfStale,
                }),
            { initialProps: { selectedMachineId: 'defer-machine-1', prefetchCandidateMachines: false }, flushOptions: { cycles: 0 } },
        );

        await act(async () => {
            await vi.advanceTimersByTimeAsync(0);
        });
        expect(machineRpc.mock.calls.map((call: any[]) => call[0]?.machineId)).toEqual(['defer-machine-1']);

        // Selecting another machine prefetches ONLY that newly selected machine.
        await hook.rerender({ selectedMachineId: 'defer-machine-2', prefetchCandidateMachines: false });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(0);
        });
        expect(machineRpc.mock.calls.map((call: any[]) => call[0]?.machineId)).toEqual(['defer-machine-1', 'defer-machine-2']);

        // Opening the picker (prefetchCandidateMachines: true) prefetches the remaining candidate machines.
        await hook.rerender({ selectedMachineId: 'defer-machine-2', prefetchCandidateMachines: true });
        await act(async () => {
            await vi.advanceTimersByTimeAsync(0);
        });
        const prefetchedIds = new Set(machineRpc.mock.calls.map((call: any[]) => call[0]?.machineId));
        expect(prefetchedIds).toEqual(
            new Set(['defer-machine-1', 'defer-machine-2', 'defer-machine-3', 'defer-machine-4', 'defer-machine-5']),
        );

        await hook.unmount();
    });
});
