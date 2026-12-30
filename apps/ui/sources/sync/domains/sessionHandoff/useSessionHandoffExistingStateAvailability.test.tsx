import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@/dev/testkit';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { storage } from '@/sync/domains/state/storage';
import * as serverScopedMachineRpc from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { useSessionHandoffExistingStateAvailability } from './useSessionHandoffExistingStateAvailability';

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const initialStorage = storage.getState();

function seedMachines(serverId: string, versions: Record<string, number>) {
    const list = Object.entries(versions).map(([id, daemonStateVersion]) =>
        createMachineFixture({ id, daemonStateVersion, active: true, activeAt: Date.now() }),
    );
    storage.setState({
        isDataReady: true,
        machines: Object.fromEntries(list.map((m) => [m.id, m])),
        machineListByServerId: { [serverId]: list },
    });
}

afterEach(async () => {
    vi.restoreAllMocks();
    storage.setState(initialStorage, true);
    const mod = await import('./useSessionHandoffExistingStateAvailability');
    if ('resetSessionHandoffExistingStateAvailabilityCacheForTests' in mod && typeof mod.resetSessionHandoffExistingStateAvailabilityCacheForTests === 'function') {
        mod.resetSessionHandoffExistingStateAvailabilityCacheForTests();
    }
});

describe('useSessionHandoffExistingStateAvailability count contracts (W4-LOCAL-5)', () => {
    it('handles null -> loaded and caches capability RPCs across target toggles and sheet reopens (1 + distinct_targets)', async () => {
        const serverId = 'srv-handoff-1';
        seedMachines(serverId, { m_src: 1, m_t1: 1, m_t2: 1 });

        const rpcSpy = vi.spyOn(serverScopedMachineRpc, 'machineRpcWithServerScope').mockResolvedValue({
            protocolVersion: 3,
            atomicTargetResume: true,
            targetCleanup: true,
            existingState: true,
        });

        // Sheet open #1: starts with null target (Rules of Hooks null -> loaded transition).
        const sheet1 = await renderHook(
            ({ sourceMachineId, targetMachineId }) => useSessionHandoffExistingStateAvailability({
                serverId,
                sourceMachineId,
                targetMachineId,
            }),
            { initialProps: { sourceMachineId: 'm_src' as string | null, targetMachineId: null as string | null } },
        );
        expect(sheet1.getCurrent()).toBe('checking');
        expect(rpcSpy).toHaveBeenCalledTimes(0);

        // Select m_t1 -> probes m_src + m_t1 (2 RPCs).
        await sheet1.rerender({ sourceMachineId: 'm_src', targetMachineId: 'm_t1' });
        await vi.waitFor(() => expect(sheet1.getCurrent()).toBe('available'));
        expect(rpcSpy).toHaveBeenCalledTimes(2);

        // Click m_t2 -> probes m_t2 only (3 RPCs total).
        await sheet1.rerender({ sourceMachineId: 'm_src', targetMachineId: 'm_t2' });
        await vi.waitFor(() => expect(sheet1.getCurrent()).toBe('available'));
        expect(rpcSpy).toHaveBeenCalledTimes(3);

        // Toggle back and forth m_t1 -> m_t2 -> m_t1 -> 0 additional RPCs.
        await sheet1.rerender({ sourceMachineId: 'm_src', targetMachineId: 'm_t1' });
        expect(sheet1.getCurrent()).toBe('available');
        await sheet1.rerender({ sourceMachineId: 'm_src', targetMachineId: 'm_t2' });
        expect(sheet1.getCurrent()).toBe('available');
        await sheet1.rerender({ sourceMachineId: 'm_src', targetMachineId: 'm_t1' });
        expect(sheet1.getCurrent()).toBe('available');
        expect(rpcSpy).toHaveBeenCalledTimes(3);
        await sheet1.unmount();

        // Sheet reopen #2 with same machines -> 0 additional RPCs (resolved immediately from cache).
        const sheet2 = await renderHook(() => useSessionHandoffExistingStateAvailability({
            serverId,
            sourceMachineId: 'm_src',
            targetMachineId: 'm_t2',
        }));
        expect(sheet2.getCurrent()).toBe('available');
        expect(rpcSpy).toHaveBeenCalledTimes(3);
        await sheet2.unmount();
    });

    it('deduplicates concurrent in-flight capability RPCs for the same machine', async () => {
        const serverId = 'srv-handoff-2';
        seedMachines(serverId, { m_src: 1, m_t1: 1 });

        const srcDeferred = createDeferred<unknown>();
        const t1Deferred = createDeferred<unknown>();

        const rpcSpy = vi.spyOn(serverScopedMachineRpc, 'machineRpcWithServerScope').mockImplementation(async (params) => {
            return params.machineId === 'm_src' ? srcDeferred.promise : t1Deferred.promise;
        });

        const hookA = await renderHook(() => useSessionHandoffExistingStateAvailability({
            serverId,
            sourceMachineId: 'm_src',
            targetMachineId: 'm_t1',
        }));
        const hookB = await renderHook(() => useSessionHandoffExistingStateAvailability({
            serverId,
            sourceMachineId: 'm_src',
            targetMachineId: 'm_t1',
        }));

        expect(hookA.getCurrent()).toBe('checking');
        expect(hookB.getCurrent()).toBe('checking');
        // 1 RPC for m_src + 1 RPC for m_t1 (not 4).
        expect(rpcSpy).toHaveBeenCalledTimes(2);

        await act(async () => {
            srcDeferred.resolve({ protocolVersion: 3, atomicTargetResume: true, targetCleanup: true, existingState: true });
            t1Deferred.resolve({ protocolVersion: 3, atomicTargetResume: true, targetCleanup: true, existingState: true });
        });

        await vi.waitFor(() => {
            expect(hookA.getCurrent()).toBe('available');
            expect(hookB.getCurrent()).toBe('available');
        });
        expect(rpcSpy).toHaveBeenCalledTimes(2);

        await hookA.unmount();
        await hookB.unmount();
    });

    it('rechecks a failed source probe on reselection and preserves confirmed lack of support', async () => {
        const serverId = 'srv-handoff-reconnect';
        seedMachines(serverId, { m_src: 1, m_t1: 1, m_t2: 1 });
        let sourceReachable = false;
        const rpc = vi.spyOn(serverScopedMachineRpc, 'machineRpcWithServerScope').mockImplementation(async ({ machineId }) => {
            if (machineId === 'm_src' && !sourceReachable) throw new Error('Connection lost');
            return { protocolVersion: 3, atomicTargetResume: true, targetCleanup: true, existingState: machineId !== 'm_t2' };
        });
        const sheet = await renderHook(({ targetMachineId }) => useSessionHandoffExistingStateAvailability({
            serverId, sourceMachineId: 'm_src', targetMachineId,
        }), { initialProps: { targetMachineId: 'm_t2' } });
        await vi.waitFor(() => expect(sheet.getCurrent()).toBe('unavailable'));

        sourceReachable = true;
        await sheet.rerender({ targetMachineId: 'm_t1' });
        await vi.waitFor(() => expect(sheet.getCurrent()).toBe('available'));
        await sheet.rerender({ targetMachineId: 'm_t2' });
        expect(sheet.getCurrent()).toBe('unavailable');
        expect(rpc.mock.calls.filter(([input]) => input.machineId === 'm_t2')).toHaveLength(1);
        await sheet.unmount();
    });

    it('invalidates cached capability when daemonStateVersion advances', async () => {
        const serverId = 'srv-handoff-3';
        seedMachines(serverId, { m_src: 1, m_t1: 1 });

        let targetSupportsExistingState = false;
        const rpcSpy = vi.spyOn(serverScopedMachineRpc, 'machineRpcWithServerScope').mockImplementation(async (params) => ({
            protocolVersion: 3,
            atomicTargetResume: true,
            targetCleanup: true,
            existingState: params.machineId === 'm_src' ? true : targetSupportsExistingState,
        }));

        const hook = await renderHook(() => useSessionHandoffExistingStateAvailability({
            serverId,
            sourceMachineId: 'm_src',
            targetMachineId: 'm_t1',
        }));

        await vi.waitFor(() => expect(hook.getCurrent()).toBe('unavailable'));
        expect(rpcSpy).toHaveBeenCalledTimes(2);

        // Daemon on m_t1 upgrades and bumps daemonStateVersion 1 -> 2.
        targetSupportsExistingState = true;
        await act(async () => {
            seedMachines(serverId, { m_src: 1, m_t1: 2 });
        });

        await vi.waitFor(() => expect(hook.getCurrent()).toBe('available'));
        // Only m_t1 was re-probed (m_src stayed cached at version 1).
        expect(rpcSpy).toHaveBeenCalledTimes(3);

        await hook.unmount();
    });

    it('isolates cached peer capabilities across account switches on the same serverId and machineId', async () => {
        const serverId = 'srv-handoff-account-switch';
        storage.setState({ profile: { ...storage.getState().profile, id: 'account-a' } });
        seedMachines(serverId, { m_src: 1, m_t1: 1 });

        const rpcSpy = vi.spyOn(serverScopedMachineRpc, 'machineRpcWithServerScope')
            .mockResolvedValueOnce({ protocolVersion: 3, atomicTargetResume: true, targetCleanup: true, existingState: false })
            .mockResolvedValueOnce({ protocolVersion: 3, atomicTargetResume: true, targetCleanup: true, existingState: false })
            .mockResolvedValueOnce({ protocolVersion: 3, atomicTargetResume: true, targetCleanup: true, existingState: true })
            .mockResolvedValueOnce({ protocolVersion: 3, atomicTargetResume: true, targetCleanup: true, existingState: true });

        const hookA = await renderHook(() => useSessionHandoffExistingStateAvailability({
            serverId,
            sourceMachineId: 'm_src',
            targetMachineId: 'm_t1',
        }));
        await vi.waitFor(() => expect(hookA.getCurrent()).toBe('unavailable'));
        expect(rpcSpy).toHaveBeenCalledTimes(2);
        await hookA.unmount();

        storage.setState({ profile: { ...storage.getState().profile, id: 'account-b' } });
        const hookB = await renderHook(() => useSessionHandoffExistingStateAvailability({
            serverId,
            sourceMachineId: 'm_src',
            targetMachineId: 'm_t1',
        }));
        await vi.waitFor(() => expect(hookB.getCurrent()).toBe('available'));
        expect(rpcSpy).toHaveBeenCalledTimes(4);
        await hookB.unmount();
    });
});
