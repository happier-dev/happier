import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    MACHINE_LIVE_STREAM_SOCKET_EVENT,
    type MachineLiveStreamRelayEnvelopeV1,
} from '@happier-dev/protocol/machines/peer/mediation/stream/v1';
import type { createEphemeralServerSocketClient as createEphemeralServerSocketClientFn } from './createEphemeralServerSocketClient';
import type { resolveServerScopedContext as resolveServerScopedContextFn } from './resolveServerScopedContext';
import { resolveServerScopedMachineLiveStreamRelaySocket } from './serverScopedMachineLiveStreamRelaySocket';
import { Encryption } from '@/sync/encryption/encryption';
import { sealMachineLiveStreamEnvelopeV1 } from '@happier-dev/protocol/machines/peer/mediation/stream/payloadV1';
import type { HomeCarrier } from '@/sync/runtime/homeCarrier';

const state = vi.hoisted(() => ({
    profileId: 'user-1',
}));

const apiSocketSendSpy = vi.hoisted(() => vi.fn<(payload: MachineLiveStreamRelayEnvelopeV1) => void>());
const apiSocketOnSpy = vi.hoisted(() => vi.fn<(listener: (payload: MachineLiveStreamRelayEnvelopeV1) => void) => () => void>(() => () => {}));
const createEphemeralServerSocketClientSpy = vi.hoisted(() => vi.fn<typeof createEphemeralServerSocketClientFn>());
const resolveServerScopedContextSpy = vi.hoisted(() => vi.fn<typeof resolveServerScopedContextFn>());
let scopedRpcEncryptionStub: Encryption;

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
        storage: {
            getState: () => ({ profile: state.profileId ? { id: state.profileId } : null }),
        },
    });
});

vi.mock('@/sync/api/session/apiSocket', () => ({
    apiSocket: {
        sendMachineLiveStreamRelayEnvelope: (payload: MachineLiveStreamRelayEnvelopeV1) => apiSocketSendSpy(payload),
        onMachineLiveStreamRelayEnvelope: (listener: (payload: MachineLiveStreamRelayEnvelopeV1) => void) => apiSocketOnSpy(listener),
        getSocketId: () => 'viewer-socket-1',
        onStatusChange: () => () => {},
    },
}));

vi.mock('./createEphemeralServerSocketClient', () => ({
    createEphemeralServerSocketClient: (
        params: Parameters<typeof createEphemeralServerSocketClientFn>[0],
    ) => createEphemeralServerSocketClientSpy(params),
}));

vi.mock('./resolveServerScopedContext', () => ({
    resolveServerScopedContext: (
        params: Parameters<typeof resolveServerScopedContextFn>[0],
    ) => resolveServerScopedContextSpy(params),
}));

function makeStartEnvelope(): MachineLiveStreamRelayEnvelopeV1 {
    return {
        v: 1,
        sourceMachineId: 'daemon-1',
        // The relay target machine is the capture daemon; the per-tab viewer rides
        // `viewerSocketId`, never a viewer id masquerading as a machine id (C4).
        targetMachineId: 'daemon-1',
        viewerSocketId: 'viewer-socket-1',
        message: {
            kind: 'control',
            control: {
                v: 1,
                streamId: 'stream-1',
                kind: 'stop',
                reasonCode: 'viewer_closed',
            },
        },
    };
}

describe('resolveServerScopedMachineLiveStreamRelaySocket', () => {
    beforeEach(async () => {
        scopedRpcEncryptionStub = await Encryption.create(new Uint8Array(32).fill(17));
        state.profileId = 'user-1';
        apiSocketSendSpy.mockReset();
        apiSocketOnSpy.mockReset();
        apiSocketOnSpy.mockImplementation(() => () => {});
        createEphemeralServerSocketClientSpy.mockReset();
        resolveServerScopedContextSpy.mockReset();
    });

    it('rides the active apiSocket when the target server is active', async () => {
        resolveServerScopedContextSpy.mockResolvedValue({
            scope: 'active',
            machineId: 'daemon-1',
            timeoutMs: 1_000,
        });

        const client = await resolveServerScopedMachineLiveStreamRelaySocket({
            machineId: 'daemon-1',
            serverId: 'server-a',
            timeoutMs: 1_000,
        });

        expect(client.scopeUserId).toBe('user-1');
        expect(client.machineId).toBe('daemon-1');
        // The viewer identity is the account id + per-tab socket id — NOT a machine id.
        expect(client.viewerId).toBe('user-1');
        expect(client.socketId).toBe('viewer-socket-1');

        const listener = vi.fn();
        const unsubscribe = client.onEnvelope(listener);
        const envelope = makeStartEnvelope();
        client.sendEnvelope(envelope);

        const receive = apiSocketOnSpy.mock.calls[0][0];
        receive(envelope);
        expect(listener).toHaveBeenCalledWith(envelope);
        expect(apiSocketSendSpy).toHaveBeenCalledWith(envelope);

        const closing = client.disconnect();
        listener.mockClear();
        receive(envelope);
        expect(listener).not.toHaveBeenCalled();
        apiSocketSendSpy.mockClear();
        client.sendEnvelope(envelope);
        expect(apiSocketSendSpy).toHaveBeenCalledWith(envelope);
        unsubscribe();
        await closing;
        apiSocketSendSpy.mockClear();
        client.sendEnvelope(envelope);
        expect(apiSocketSendSpy).not.toHaveBeenCalled();
        expect(createEphemeralServerSocketClientSpy).not.toHaveBeenCalled();
    });

    it('opens an ephemeral scoped socket on the live-stream channel for a non-active server', async () => {
        const token = `e30.${Buffer.from(JSON.stringify({ sub: 'user-2' })).toString('base64')}.signature`;
        const socketOffSpy = vi.fn();
        const socketDisconnectSpy = vi.fn();
        const socketOnSpy = vi.fn();
        const socketEmitSpy = vi.fn();
        createEphemeralServerSocketClientSpy.mockResolvedValue({
            emit: socketEmitSpy,
            timeout: vi.fn(),
            disconnect: socketDisconnectSpy,
            on: socketOnSpy,
            off: socketOffSpy,
            getSocketId: () => 'viewer-socket-2',
        });
        resolveServerScopedContextSpy.mockResolvedValue({
            scope: 'scoped',
            machineId: 'daemon-2',
            timeoutMs: 2_000,
            targetServerId: 'server-b',
            targetServerUrl: 'https://server-b.example.test',
            token,
            encryption: scopedRpcEncryptionStub,
        });

        const client = await resolveServerScopedMachineLiveStreamRelaySocket({
            machineId: 'daemon-2',
            serverId: 'server-b',
            timeoutMs: 2_000,
        });

        // The ephemeral cross-server socket now surfaces its connection id, so the viewer is
        // targeted per-tab (`io.to(socketId)`) instead of falling back to the shared user room.
        expect(client.socketId).toBe('viewer-socket-2');
        expect(client.scopeUserId).toBe('user-2');

        const listener = vi.fn();
        const unsubscribe = client.onEnvelope(listener);

        expect(createEphemeralServerSocketClientSpy).toHaveBeenCalledWith({
            serverUrl: 'https://server-b.example.test',
            reachabilityServerUrl: 'https://server-b.example.test',
            token,
            timeoutMs: 2_000,
            takeCarrierRelease: expect.any(Function),
        });
        const receive = socketOnSpy.mock.calls.find(([event]) => event === MACHINE_LIVE_STREAM_SOCKET_EVENT)?.[1];
        expect(receive).toBeTypeOf('function');

        const envelope = makeStartEnvelope();
        client.sendEnvelope(envelope);
        expect(socketEmitSpy).toHaveBeenCalledWith(MACHINE_LIVE_STREAM_SOCKET_EVENT, envelope);
        receive(envelope);
        expect(listener).toHaveBeenCalledWith(envelope);

        unsubscribe();
        listener.mockClear(); receive(envelope);
        expect(listener).not.toHaveBeenCalled();

        client.disconnect();
        expect(socketOffSpy).toHaveBeenCalledWith(MACHINE_LIVE_STREAM_SOCKET_EVENT, receive);
        expect(socketDisconnectSpy).toHaveBeenCalledTimes(1);
    });

    it('opens the first frame from a replacement connection after the previous content read failed', async () => {
        let socketId = 'viewer-1';
        const events = new Map<string, (payload: unknown) => void>();
        createEphemeralServerSocketClientSpy.mockResolvedValue({
            on: vi.fn((event, listener) => { events.set(event, listener); }),
            off: vi.fn(),
            timeout: vi.fn(),
            emit: vi.fn(),
            disconnect: vi.fn(),
            getSocketId: () => socketId,
        });
        const request = vi.fn<HomeCarrier['request']>()
            .mockImplementationOnce(async () => new Response(null, { status: 404 }))
            .mockImplementation(async () => Response.json({ session: {
                id: 'relay-session', seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
                archivedAt: null, metadata: 'metadata', metadataVersion: 1, agentState: null,
                agentStateVersion: 0, pendingCount: 0, pendingVersion: 0,
                dataEncryptionKey: null, encryptionMode: 'plain',
            } }));
        resolveServerScopedContextSpy.mockResolvedValue({
            scope: 'scoped', machineId: 'daemon-1', timeoutMs: 2000, targetServerId: 'relay-home',
            targetServerUrl: 'https://relay.example.test', targetAccountId: 'viewer', token: 'token',
            encryption: scopedRpcEncryptionStub,
            homeCarrier: {
                endpointId: 'relay-home', request, readObservedPath: () => 'relay',
                createWebSocket: () => { throw new Error('Socket is supplied by the test boundary'); },
            },
        });
        const client = await resolveServerScopedMachineLiveStreamRelaySocket({
            machineId: 'daemon-1', sessionId: 'relay-session', serverId: 'relay-home',
        });
        const listener = vi.fn();
        const release = client.onEnvelope(listener);
        const unsubscribeConnection = client.onSocketIdChange(() => {});
        const receiveFrame = async (streamId: string, sequence: number) => {
            const frame: MachineLiveStreamRelayEnvelopeV1 = {
                ...makeStartEnvelope(), viewerSocketId: socketId,
                message: { kind: 'frame', frame: {
                    v: 1, streamId, sequence, timestampMs: 1000, payloadKind: 'image_keyframe',
                    payloadEncoding: 'binary_base64', payloadBase64: 'AQID', payloadSizeBytes: 3,
                } },
            };
            const sealed = await sealMachineLiveStreamEnvelopeV1(frame, { mode: 'plain' });
            if (!sealed.ok) throw new Error(sealed.code);
            events.get(MACHINE_LIVE_STREAM_SOCKET_EVENT)!(sealed.value);
            return frame;
        };
        try {
            await receiveFrame('old-stream', 1);
            await vi.waitFor(() => expect(listener).toHaveBeenCalledWith(expect.objectContaining({
                message: { kind: 'control', control: expect.objectContaining({ kind: 'stop', streamId: 'old-stream' }) },
            })));
            expect(request).toHaveBeenCalledOnce();

            socketId = 'viewer-2';
            events.get('connect')?.(undefined);
            const first = await receiveFrame('replacement-stream', 1);
            await vi.waitFor(() => expect(listener).toHaveBeenCalledWith(first));
            const second = await receiveFrame('replacement-stream', 2);
            await vi.waitFor(() => expect(listener).toHaveBeenCalledWith(second));
            expect(request).toHaveBeenCalledTimes(2);
        } finally {
            unsubscribeConnection();
            release();
            await client.disconnect();
        }
    });

    it('fails closed when the active account profile id is unavailable', async () => {
        state.profileId = '';
        resolveServerScopedContextSpy.mockResolvedValue({
            scope: 'active',
            machineId: 'daemon-1',
            timeoutMs: 1_000,
        });

        await expect(resolveServerScopedMachineLiveStreamRelaySocket({
            machineId: 'daemon-1',
            serverId: 'server-a',
            timeoutMs: 1_000,
        })).rejects.toThrow('Active account profile id is unavailable for machine live-stream relay');
    });
});
