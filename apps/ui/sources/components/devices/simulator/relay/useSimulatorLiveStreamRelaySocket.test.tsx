import { afterEach, describe, expect, it, vi } from 'vitest';

import { act } from 'react-test-renderer';
import { renderHook, standardCleanup } from '@/dev/testkit';
import type { ServerScopedMachineLiveStreamRelaySocket } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineLiveStreamRelaySocket';

const testState = vi.hoisted(() => ({
    useFeatureDecision: vi.fn(),
    resolveSocket: vi.fn(),
}));

vi.mock('@/hooks/server/useFeatureDecision', () => ({
    useFeatureDecision: (...args: readonly unknown[]) => testState.useFeatureDecision(...args),
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineLiveStreamRelaySocket', () => ({
    resolveServerScopedMachineLiveStreamRelaySocket: (
        ...args: readonly unknown[]
    ) => testState.resolveSocket(...args),
}));

function fakeSocket(disconnect: () => Promise<void>, socketId = 'viewer-socket-1'): ServerScopedMachineLiveStreamRelaySocket {
    return {
        scopeUserId: 'user_1',
        machineId: 'daemon_1',
        viewerId: 'user_1',
        socketId,
        onSocketIdChange: () => () => {},
        sendEnvelope: vi.fn(),
        onEnvelope: vi.fn(() => () => {}),
        disconnect,
    };
}

describe('useSimulatorLiveStreamRelaySocket', () => {
    afterEach(() => {
        testState.useFeatureDecision.mockReset();
        testState.resolveSocket.mockReset();
        standardCleanup();
    });

    it('reattaches the simulator viewer to the same target when the certificate connection is retired', async () => {
        testState.useFeatureDecision.mockReturnValue({ state: 'enabled' });
        const disconnect = vi.fn(async () => {});
        const disconnectReplacement = vi.fn(async () => {});
        testState.resolveSocket.mockResolvedValueOnce(fakeSocket(disconnect))
            .mockResolvedValueOnce(fakeSocket(disconnectReplacement, 'viewer-socket-2'));
        const mod = await import('./useSimulatorLiveStreamRelaySocket');

        const hook = await renderHook(() => mod.useSimulatorLiveStreamRelaySocket({
            machineId: 'daemon_1',
            serverId: 'server_1',
        }));

        expect(testState.resolveSocket).toHaveBeenCalledWith(expect.objectContaining({ machineId: 'daemon_1', serverId: 'server_1' }));
        expect(hook.getCurrent().socket?.socketId).toBe('viewer-socket-1');

        const firstAcquisition = testState.resolveSocket.mock.calls[0]![0];
        await act(async () => { firstAcquisition.onCertificateRetired(); });

        expect(hook.getCurrent().socket?.socketId).toBe('viewer-socket-2');
        expect(testState.resolveSocket).toHaveBeenNthCalledWith(
            2, expect.objectContaining({ machineId: 'daemon_1', serverId: 'server_1' }),
        );
        expect(disconnect).toHaveBeenCalledTimes(1);
        await hook.unmount();
        expect(disconnectReplacement).toHaveBeenCalledTimes(1);
    });

    it('exposes a refused acquisition until the person retries once', async () => {
        testState.useFeatureDecision.mockReturnValue({ state: 'enabled' });
        const failure = new Error('Connection refused');
        const socket = fakeSocket(async () => {});
        testState.resolveSocket.mockRejectedValueOnce(failure).mockResolvedValueOnce(socket);
        const { useSimulatorLiveStreamRelaySocket } = await import('./useSimulatorLiveStreamRelaySocket');
        const hook = await renderHook(() => useSimulatorLiveStreamRelaySocket({ machineId: 'daemon_1' }));
        try {
            expect(hook.getCurrent()).toMatchObject({ socket: null, failure: { error: failure } });
            await act(async () => { hook.getCurrent().retry(); });
            expect(hook.getCurrent()).toMatchObject({ socket, failure: null });
            expect(testState.resolveSocket).toHaveBeenCalledTimes(2);
        } finally {
            await hook.unmount();
        }
    });

    it('stays null and opens no socket while the feature gate is disabled', async () => {
        testState.useFeatureDecision.mockReturnValue({ state: 'disabled' });
        const mod = await import('./useSimulatorLiveStreamRelaySocket');

        const hook = await renderHook(() => mod.useSimulatorLiveStreamRelaySocket({
            machineId: 'daemon_1',
            serverId: 'server_1',
        }));

        expect(hook.getCurrent().socket).toBeNull();
        expect(testState.resolveSocket).not.toHaveBeenCalled();
    });

    it('stays null when no machine id is available even if the gate is enabled', async () => {
        testState.useFeatureDecision.mockReturnValue({ state: 'enabled' });
        const mod = await import('./useSimulatorLiveStreamRelaySocket');

        const hook = await renderHook(() => mod.useSimulatorLiveStreamRelaySocket({
            machineId: null,
            serverId: 'server_1',
        }));

        expect(hook.getCurrent().socket).toBeNull();
        expect(testState.resolveSocket).not.toHaveBeenCalled();
    });
});
