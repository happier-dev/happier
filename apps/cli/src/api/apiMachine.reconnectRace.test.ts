import { createDaemonMachineAdminAccessRoutes } from '@/machines/adminAccess/createDaemonMachineAdminAccessRoutes';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagedConnectionState, ReadinessProbeResult } from '@happier-dev/connection-supervisor';
import { FeaturesResponseSchema, MACHINE_LIVE_STREAM_SOCKET_EVENT, MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1, SESSION_SERVER_START_DAEMON_RPC_METHOD_V1 } from '@happier-dev/protocol';
import { MACHINE_HEARTBEAT_INTERVAL_MS } from '@happier-dev/protocol/machines/machineReachabilityV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { decodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { StoredMachinePublishedDaemonStateV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';

import { bindApiSessionSocketSequenceMock, createApiSessionSocketStub, type ApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createDeferred } from '@/testkit/async/deferred';
import { createHttpStatusError } from '@/api/client/httpStatusError';
import { logger } from '@/ui/logger';
import * as installationStore from '@/daemon/identity/store';
import { ApiMachineClient, type ApiMachineClientLifecycleDependencies } from './apiMachine';
import type { RpcHandlerManager } from './rpc/RpcHandlerManager';
import type { Machine, MachineMetadata } from './types';

const ioMock = vi.hoisted(() => vi.fn());
const probeReadiness = vi.hoisted(() => vi.fn<() => Promise<ReadinessProbeResult>>(async () => ({ status: 'ready' })));

// Only network, environment and logging boundaries are replaced. Both the
// connection supervisor and RPC manager execute their production lifecycle.
vi.mock('socket.io-client', () => ({ io: ioMock }));
vi.mock('@/configuration', () => ({ configuration: {
    serverUrl: 'https://example.test', apiServerUrl: 'https://example.test',
    activeServerId: 'reconnect-race-home', currentCliVersion: '0.0.0-test',
    socketForceWebsocketOnly: false, socketIoTransports: ['polling', 'websocket'],
    activeServerDir: '/private/tmp/happier-api-machine-reconnect-race/server',
    happyHomeDir: '/private/tmp/happier-api-machine-reconnect-race',
    installationIdentityFile: '',
    readHomeClientCertificateForUrl: () => undefined,
    organizationPolicy: { status: 'absent' },
} }));
vi.mock('@/api/connection/createLoopbackReadinessProbe', () => ({ createLoopbackReadinessProbe: () => probeReadiness }));
vi.mock('@/ui/logger', () => ({ logger: {
    debug: vi.fn(), info: vi.fn(), infoFile: vi.fn(), warn: vi.fn(), warnLocalFile: vi.fn(), debugLargeJson: vi.fn(),
} }));

const clients: ApiMachineClient[] = [];
const states = new WeakMap<ApiMachineClient, ManagedConnectionState>();

function readState(client: ApiMachineClient): ManagedConnectionState {
    const state = states.get(client);
    if (!state) throw new Error('Expected an observed connection state');
    return state;
}

function createSocket(id: string): ApiSessionSocketStub {
    return createApiSessionSocketStub({
        id, disconnectReason: 'transport close',
        emitWithAck: (event, payload) => {
            if (event === MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1) return { v: 1, result: 'success', revision: 1 };
            if (event === 'machine-update-state') {
                const update = payload as { expectedVersion: number; daemonState: string };
                return { result: 'success', version: update.expectedVersion + 1, daemonState: update.daemonState };
            }
            return { result: 'success', version: 1 };
        },
    });
}

function createClient(dependencies?: ApiMachineClientLifecycleDependencies, metadata: Machine['metadata'] = null) {
    const client = new ApiMachineClient('token', {
        id: 'machine-1', encryptionMode: 'plain',
        metadata, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
    }, {
        runtimeId: 'runtime-dev', cliVersion: '0.2.4-dev', publicReleaseChannel: 'dev',
        startupSource: 'manual', serviceManaged: false,
    }, dependencies);
    clients.push(client);
    client.onConnectionStateChange(state => states.set(client, state));
    return client;
}

function sendLiveStreamReceipt(client: ApiMachineClient) {
    void client.sendMachineLiveStreamRelayEnvelope({
        v: 1,
        sourceMachineId: 'machine-1',
        targetMachineId: 'machine-2',
        message: {
            kind: 'receipt',
            receipt: {
                v: 1,
                id: 'stream.paused',
                flowKind: 'live_stream',
                routeKind: 'server_relay',
                streamId: 'stream-1',
                reasonCode: 'capture_source_unavailable',
                maxBitrateBps: 64_000,
                maxFramesPerSecond: 12,
                maxFrameBytes: 8_192,
                maxDurationMs: 60_000,
            },
        },
    });
}

function expectLiveStreamReceipt(socket: ApiSessionSocketStub) {
    expect(socket.emit).toHaveBeenCalledWith(
        MACHINE_LIVE_STREAM_SOCKET_EVENT,
        expect.objectContaining({ targetMachineId: 'machine-2' }),
    );
}

async function connectPair(dependencies?: ApiMachineClientLifecycleDependencies, metadata?: Machine['metadata']) {
    const first = createSocket('first');
    const second = createSocket('second');
    bindApiSessionSocketSequenceMock(ioMock, [first, second]);
    const client = createClient(dependencies, metadata);
    const onConnect = vi.fn();
    const ownershipConflict = vi.fn();
    client.connect({ onConnect, onOwnershipConflict: ownershipConflict });
    await vi.waitFor(() => expect(onConnect).toHaveBeenCalledTimes(1));
    return { client, first, second, onConnect, ownershipConflict };
}

async function reconnect(pair: Awaited<ReturnType<typeof connectPair>>) {
    pair.first.disconnect();
    await vi.waitFor(() => expect(pair.onConnect).toHaveBeenCalledTimes(2));
    expect(pair.second.connected).toBe(true);
}

describe('ApiMachineClient reconnect race handling', () => {
    it('replays a detached transcript hint without replacing either order of the requester lifecycle hint', async () => {
        const installationId = '11111111-1111-4111-8111-111111111111';
        // Only the stored installation is substituted; the real socket lifecycle owns replay.
        const identity = vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({
            version: 1, installationId, createdAt: 1, publicKey: 'fixture-public', privateKey: 'fixture-private',
        });
        try {
            const pair = await connectPair();
            pair.client.emitExecutionRunSourceUpdated('lifecycle-first', 'requester-first');
            pair.client.emitDetachedRunTranscriptChanged('lifecycle-first');
            pair.client.emitDetachedRunTranscriptChanged('transcript-first');
            pair.client.emitExecutionRunSourceUpdated('transcript-first', 'requester-last');
            await pair.client.emitDetachedRunTranscriptChanged('requester-run', 'requester-proof');
            const publications = (socket: ApiSessionSocketStub) => socket.emit.mock.calls
                .filter(([event]) => event === 'execution-run-updated').map(([, payload]) => payload);
            const signedTranscripts = (socket: ApiSessionSocketStub) => socket.emitWithAck.mock.calls
                .filter(([event]) => event === 'execution-run-updated').map(([, payload]) => payload);
            const frame = { machineId: 'machine-1', installationId };
            const expected = [
                { ...frame, runId: 'lifecycle-first', executionAuthorizationToken: 'requester-first' },
                { ...frame, runId: 'lifecycle-first', transcriptChanged: true },
                { ...frame, runId: 'transcript-first', transcriptChanged: true },
                { ...frame, runId: 'transcript-first', executionAuthorizationToken: 'requester-last' },
            ];
            const expectedSigned = [{ ...frame, runId: 'requester-run', transcriptChanged: true, executionAuthorizationToken: 'requester-proof' }];
            expect(publications(pair.first)).toEqual(expected);
            expect(signedTranscripts(pair.first)).toEqual(expectedSigned);
            await reconnect(pair);
            expect(publications(pair.second)).toEqual(expected);
            expect(signedTranscripts(pair.second)).toEqual(expectedSigned);
        } finally { identity.mockRestore(); }
    });

    it('publishes the current CLI version when registration retained no version, including reconnect', async () => {
        const pair = await connectPair();
        const manager = Reflect.get(pair.client, 'rpcHandlerManager') as RpcHandlerManager;
        for (const method of [RPC_METHODS.SPAWN_HAPPY_SESSION, RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE,
            RPC_METHODS.SESSION_SPAWN_NEW, RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE_BY_NONCE,
            RPC_METHODS.STOP_SESSION, SESSION_SERVER_START_DAEMON_RPC_METHOD_V1,
            RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V2_GET]) {
            manager.registerHandler(method, async () => ({ ok: true }));
        }
        const acknowledge = async (socket: ApiSessionSocketStub) => {
            await vi.waitFor(() => expect(socket.emit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.REGISTER, expect.anything()));
            for (const [event, registration] of socket.emit.mock.calls) {
                if (event === SOCKET_RPC_EVENTS.REGISTER && registration && typeof registration === 'object'
                    && 'method' in registration) socket.trigger(SOCKET_RPC_EVENTS.REGISTERED, { method: registration.method });
            }
            await vi.waitFor(() => expect(pair.client.isMachineControlRegistrationReady()).toBe(true));
        };
        const publishedVersion = (socket: ApiSessionSocketStub) => {
            const publications = socket.emitWithAck.mock.calls.filter(([event]) => event === 'machine-update-state');
            const raw = publications.at(-1)?.[1] as { daemonState: string };
            return StoredMachinePublishedDaemonStateV1Schema.parse(decodePlainMachineStoredContent(raw.daemonState)).cliVersion;
        };
        await acknowledge(pair.first);
        expect(publishedVersion(pair.first)).toBe('0.2.4-dev');
        await reconnect(pair);
        await acknowledge(pair.second);
        // An unchanged reconnect retains the version without a redundant state write.
        expect(pair.second.emitWithAck.mock.calls.filter(([event]) => event === 'machine-update-state')).toHaveLength(0);
        expect(publishedVersion(pair.first)).toBe('0.2.4-dev');
    });

    beforeEach(() => {
        vi.stubEnv('HAPPY_ENABLE_V2_CHANGES', 'false');
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(FeaturesResponseSchema.parse({})), {
            status: 200, headers: { 'content-type': 'application/json' },
        })));
    });

    afterEach(async () => {
        for (const client of clients.splice(0)) await client.shutdown();
        ioMock.mockReset();
        probeReadiness.mockClear();
        vi.clearAllMocks();
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        vi.useRealTimers();
    });

    it('does not reconnect after the connection was retired for a successor', async () => {
        const pair = await connectPair();
        vi.useFakeTimers();
        pair.first.disconnect();
        await pair.client.retireServerConnection();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(ioMock).toHaveBeenCalledTimes(1);
        expect(pair.onConnect).toHaveBeenCalledTimes(1);
        expect(readState(pair.client).phase).toBe('shutting_down');
    });

    it('does not let a queued stale disconnect callback clear a newer transport socket', async () => {
        const pair = await connectPair();
        // Capture native callbacks before retirement, as an event already queued by Socket.IO.
        const queued = pair.first.getHandlers('disconnect');
        await reconnect(pair);
        for (const callback of queued) callback('transport close');
        sendLiveStreamReceipt(pair.client);
        expectLiveStreamReceipt(pair.second);
    });

    it('does not dispatch a stale RPC and dispatches once through the current transport', async () => {
        const pair = await connectPair();
        const manager = Reflect.get(pair.client, 'rpcHandlerManager') as RpcHandlerManager;
        const effect = vi.fn(async () => ({ ok: true }));
        manager.registerHandler('neutral.reconnect', effect);
        const queuedRequest = pair.first.getHandler(SOCKET_RPC_EVENTS.REQUEST);
        expect(queuedRequest).toBeDefined();
        const callId = '0123456789abcdef0123456789abcdef';
        const params = await socketRpcCodec.encodeParams({ mode: 'plain' }, {}, { method: 'machine-1:neutral.reconnect', callId });
        const request = { method: 'machine-1:neutral.reconnect', params, requestId: 'rpc_23b2ed82-2ef7-4e4e-af0f-f64d599a08c6' };
        await reconnect(pair);
        const staleAck = vi.fn();
        queuedRequest!(request, staleAck);
        expect(staleAck).not.toHaveBeenCalled();
        expect(effect).not.toHaveBeenCalled();
        expect(logger.warnLocalFile).toHaveBeenCalledWith('[API MACHINE] RPC transport retired before acknowledgement', expect.objectContaining({
            method: 'neutral.reconnect', requestId: request.requestId, phase: 'before-handler', sameSocket: false,
        }));
        const currentAck = vi.fn();
        pair.second.trigger(SOCKET_RPC_EVENTS.REQUEST, request, currentAck);
        await vi.waitFor(() => expect(currentAck).toHaveBeenCalledTimes(1));
        const response = await socketRpcCodec.decodeResult({ mode: 'plain' }, { ok: true, result: currentAck.mock.calls[0][0] }, callId);
        // This neutral test-only handler has no protected Action/Session route.
        // Its successful reply proves the real current dispatch path is live.
        expect(response).toEqual({ ok: true });
        expect(effect).toHaveBeenCalledTimes(1);
    });

    it('keeps what a plain Account sends to a Machine out of every log line', async () => {
        const pair = await connectPair();
        const manager = Reflect.get(pair.client, 'rpcHandlerManager') as RpcHandlerManager;
        const effect = vi.fn(async () => ({ ok: true }));
        manager.registerHandler('neutral.input', effect);
        const params = await socketRpcCodec.encodeParams({ mode: 'plain' }, { data: 'typed-private-text' },
            { method: 'machine-1:neutral.input', callId: '0123456789abcdef0123456789abcdef' });
        expect(JSON.stringify(params)).toContain('typed-private-text');
        const ack = vi.fn();
        pair.first.trigger(SOCKET_RPC_EVENTS.REQUEST, { method: 'machine-1:neutral.input', params }, ack);
        await vi.waitFor(() => expect(ack).toHaveBeenCalledTimes(1));
        expect(effect).toHaveBeenCalledTimes(1);
        const logged = JSON.stringify(Object.values(logger).flatMap(write => vi.mocked(write).mock.calls));
        expect(logged).toContain('machine-1:neutral.input');
        expect(logged).not.toContain('typed-private-text');
    });

    it.each([
        ['transport close', { description: 'websocket connection closed', context: { code: 1006, reason: 'private peer text' } }, { closeCode: 1006 }],
        ['transport error', Object.assign(new Error('websocket error'), {
            context: { error: Object.assign(new Error('private transport details'), { code: 'ECONNRESET' }) },
        }), { errorCode: 'ECONNRESET' }],
    ])('records the native %s cause without logging raw network details', async (reason, description, cause) => {
        const pair = await connectPair();
        pair.first.trigger('disconnect', reason, description);
        expect(logger.debug).toHaveBeenCalledWith('[API MACHINE] Disconnected from server', {
            reason, transportGeneration: expect.any(Number), ...cause,
        });
    });

    it('clears the active send route immediately when the current transport disconnects', async () => {
        const pair = await connectPair();
        pair.first.emit.mockClear();
        pair.first.disconnect();
        sendLiveStreamReceipt(pair.client);
        expect(pair.first.emit).not.toHaveBeenCalledWith(MACHINE_LIVE_STREAM_SOCKET_EVENT, expect.anything());
    });

    it.each(['same key', 'changed key', 'second drop', 'caller stop', 'failed reconnect'] as const)(
        'settles admitted membership after a transport loss (%s)', async outcome => {
        const refresh = createDeferred<void>();
        const pair = await connectPair({ loadMachine: async () => {
            await refresh.promise;
            return { id: 'machine-1', encryptionMode: 'plain', dataEncryptionKey: outcome === 'changed key' ? 'replacement' : null,
                metadata: null, metadataVersion: 1, daemonState: null, daemonStateVersion: 1 };
        } });
        const admitted = createDeferred<AbortSignal>();
        const nativeFinished = createDeferred<void>();
        const settled = createDeferred<unknown>();
        pair.client.getMachineRoleRpcHandlerManager().registerHandler('neutral.membership', async (_input, context) => {
            if (!context) throw new Error('Expected an RPC handler context');
            const recovery = pair.client.admitTailnetMembershipReconnect(context, context.signal);
            if (!recovery) throw new Error('Expected an online Home connection');
            admitted.resolve(context.signal);
            await nativeFinished.promise;
            try {
                context.signal.throwIfAborted();
                settled.resolve(await recovery.currentPort(context.signal) ? 'continued' : 'no-reconnect-port');
            } catch (error) { settled.resolve(error); }
            finally { recovery.dispose(); }
            return { ok: true };
        });
        const method = 'machine-1:neutral.membership';
        const params = await socketRpcCodec.encodeParams({ mode: 'plain' }, {}, { method, callId: '0123456789abcdef0123456789abcdef' });
        const requestId = 'rpc_23b2ed82-2ef7-4e4e-af0f-f64d599a08c6';
        pair.first.trigger(SOCKET_RPC_EVENTS.REQUEST, { method, params, requestId }, vi.fn());
        const signal = await admitted.promise;
        if (outcome === 'failed reconnect') probeReadiness.mockRejectedValueOnce(new Error('Home unreachable'));
        pair.first.disconnect();
        refresh.resolve();
        if (outcome === 'caller stop' || outcome === 'second drop') {
            await vi.waitFor(() => expect(pair.onConnect).toHaveBeenCalledTimes(2));
            if (outcome === 'caller stop') pair.second.trigger(SOCKET_RPC_EVENTS.CANCEL, { requestId });
            else pair.second.disconnect();
        }
        nativeFinished.resolve();
        if (outcome === 'changed key') {
            await expect(settled.promise).resolves.toMatchObject({ code: 'machine_setup_record_not_saved' });
        } else if (outcome === 'caller stop') {
            await expect(settled.promise).resolves.toMatchObject({ name: 'AbortError', code: 'SOCKET_RPC_ABORTED' });
        } else if (outcome === 'second drop' || outcome === 'failed reconnect') {
            await expect(settled.promise).resolves.toMatchObject({ code: 'RPC_TARGET_TRANSPORT_DISCONNECTED', transportReason: 'transport close' });
        } else {
            await expect(settled.promise).resolves.toBe('continued');
            expect(signal.aborted).toBe(false);
        }
    });

    it('reads administrator access over the new connection when the reconnect was over before anybody asked', async () => {
        const metadata: MachineMetadata = { host: 'host', platform: 'linux', happyCliVersion: '0.3.0',
            homeDir: '/home/ada', happyHomeDir: '/home/ada/.happier', happyLibDir: '/lib',
            adminAccess: { version: 1, mode: 'preauthorized' } };
        const pair = await connectPair({ loadMachine: async () => ({ id: 'machine-1', encryptionMode: 'plain', dataEncryptionKey: null,
            metadata, metadataVersion: 1, daemonState: null, daemonStateVersion: 1 }) }, metadata);
        pair.client.registerMachineAdminAccessRoutes(createDaemonMachineAdminAccessRoutes({ getMachineClient: () => pair.client,
            target: () => ({ serverId: 'home', machineId: 'machine-1', installationId: 'installation', custodianAccountId: 'owner' }),
            nativeDependencies: { platform: 'linux', execFile: async () => { throw new Error('Only the saved setting is read here'); } } }));
        const captured = pair.client.captureMachineAdminAccess();
        await expect(captured.readPolicy()).resolves.toMatchObject({ mode: 'preauthorized' });
        const run = new AbortController();
        // Enrolled Workflow steps have a Run lifetime but no incoming RPC request.
        const recovery = pair.client.admitTailnetMembershipReconnect({}, run.signal);
        if (!recovery) throw new Error('Expected an online Home connection');
        try {
            await expect(recovery.currentAdminAccess(run.signal)).resolves.toBeUndefined();
            await reconnect(pair);
            await expect(captured.readPolicy()).rejects.toMatchObject({ code: 'admin_access_unavailable' });
            const current = await recovery.currentAdminAccess(run.signal);
            await expect(current?.readPolicy()).resolves.toMatchObject({ mode: 'preauthorized' });
        } finally { recovery.dispose(); }
    });

    it('surfaces an explicit Home metadata refusal after one publication attempt', async () => {
        const before: MachineMetadata = { host: 'host', platform: 'linux', happyCliVersion: '0.3.0',
            homeDir: '/home/ada', happyHomeDir: '/home/ada/.happier', happyLibDir: '/lib' };
        const pair = await connectPair(undefined, before);
        const answer = pair.first.emitWithAck.getMockImplementation();
        pair.first.emitWithAck.mockImplementation(async (event, payload) => event === 'machine-update-metadata'
            ? { result: 'error', message: 'Publication refused by Home' } : answer?.(event, payload));
        vi.useFakeTimers();
        const publication = pair.client.updateMachineMetadata(() => ({ ...before, displayName: 'wanted' }))
            .catch((error: unknown) => error);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(pair.first.emitWithAck.mock.calls.filter(([event]) => event === 'machine-update-metadata')).toHaveLength(1);
        expect(await publication).toMatchObject({ message: expect.stringContaining('Publication refused by Home') });
    });

    it.each(['lost before Home saved it', 'saved by Home, answer lost', 'changed by somebody else'] as const)(
        'finishes the write of a Run whose membership change replaced the Home connection (%s)', async outcome => {
        const before: MachineMetadata = { host: 'host', platform: 'linux', happyCliVersion: '0.3.0',
            homeDir: '/home/ada', happyHomeDir: '/home/ada/.happier', happyLibDir: '/lib' };
        const wanted = { ...before, displayName: 'written' };
        const saved = outcome === 'lost before Home saved it' ? { metadata: before, metadataVersion: 0 }
            : { metadata: outcome === 'changed by somebody else' ? { ...before, displayName: 'theirs' } : wanted, metadataVersion: 1 };
        const pair = await connectPair({ loadMachine: async () => ({ id: 'machine-1', encryptionMode: 'plain', dataEncryptionKey: null,
            ...saved, daemonState: null, daemonStateVersion: 1 }) }, before);
        const answerSecond = pair.second.emitWithAck.getMockImplementation();
        pair.second.emitWithAck.mockImplementation(async (event, payload) => event === 'machine-update-metadata'
            ? { result: 'success', version: 1, metadata: (payload as { metadata: string }).metadata } : answerSecond?.(event, payload));
        const answerFirst = pair.first.emitWithAck.getMockImplementation();
        pair.first.emitWithAck.mockImplementation(async (event, payload) => {
            if (event !== 'machine-update-metadata') return answerFirst?.(event, payload);
            // The route is already gone; the socket learns it only while this answer is awaited.
            pair.first.disconnect();
            throw new Error('socket has been disconnected');
        });
        // A Run's step has no request on this connection, so no transport cancellation reaches it.
        const run = new AbortController();
        const recovery = pair.client.admitTailnetMembershipReconnect({ signal: run.signal }, run.signal);
        if (!recovery) throw new Error('Expected an online Home connection');
        try {
            const answer = await recovery.port.compareAndSwap({ metadata: wanted, expectedMetadataVersion: 0 });
            const writes = pair.second.emitWithAck.mock.calls.filter(([event]) => event === 'machine-update-metadata');
            if (outcome === 'lost before Home saved it') {
                expect(answer).toMatchObject({ status: 'applied', metadataVersion: 1, metadata: { displayName: 'written' } });
                expect(writes).toHaveLength(1);
            } else {
                // The caller observes what Home holds now; the write is never repeated over it.
                expect(answer).toEqual({ status: 'outcomeUnknown' });
                expect(writes).toHaveLength(0);
                expect(await recovery.port.read()).toMatchObject({ status: 'ready', ...saved });
            }
        } finally { recovery.dispose(); }
    });

    it.each(['snapshot unavailable', 'authentication refused'] as const)(
        'renews presence during reconnect snapshot refresh and respects %s', async (outcome) => {
            vi.useFakeTimers();
            const refresh = createDeferred<void>();
            const pair = await connectPair({ loadMachine: async () => {
                await refresh.promise;
                if (outcome === 'authentication refused') throw createHttpStatusError(401, 'Home rejected the credentials');
                return null;
            } });
            const beats = (socket: ApiSessionSocketStub) => socket.emit.mock.calls
                .filter(([event]) => event === 'machine-alive').map(([, payload]) => payload);
            try {
                await vi.advanceTimersByTimeAsync(MACHINE_HEARTBEAT_INTERVAL_MS);
                expect(beats(pair.first)).toEqual([expect.objectContaining({ machineId: 'machine-1' })]);

                pair.first.disconnect();
                await vi.waitFor(() => expect(pair.second.connected).toBe(true));
                await vi.advanceTimersByTimeAsync(MACHINE_HEARTBEAT_INTERVAL_MS);
                expect(readState(pair.client).phase).toBe('online');
                expect(pair.onConnect).toHaveBeenCalledOnce();
                expect(beats(pair.second)).toEqual([expect.objectContaining({ machineId: 'machine-1' })]);
                expect(beats(pair.first)).toHaveLength(1);

                refresh.resolve();
                await vi.advanceTimersByTimeAsync(MACHINE_HEARTBEAT_INTERVAL_MS);
                expect(pair.onConnect).toHaveBeenCalledOnce();
                if (outcome === 'authentication refused') {
                    expect(readState(pair.client).phase).toBe('auth_failed');
                    expect(pair.second.connected).toBe(false);
                    expect(beats(pair.second)).toHaveLength(1);
                } else {
                    expect(readState(pair.client).phase).toBe('online');
                    expect(beats(pair.second)).toHaveLength(2);
                }
            } finally { refresh.resolve(); }
        },
    );

    it('signals terminal credential rejection after retiring the Machine transport', async () => {
        const socket = createSocket('revoked');
        bindApiSessionSocketSequenceMock(ioMock, [socket]);
        const client = createClient();
        const onAuthFailed = vi.fn(() => {
            expect(client.readServerTransportIdentity()).toBeNull();
        });

        client.connect({ onAuthFailed });
        await vi.waitFor(() => expect(client.readServerTransportIdentity()).toBe(socket));
        probeReadiness.mockResolvedValueOnce({ status: 'auth_failed', statusCode: 401 });
        socket.disconnect();

        await vi.waitFor(() => expect(readState(client).phase).toBe('auth_failed'));
        expect(onAuthFailed).toHaveBeenCalledOnce();
        expect(socket.connected).toBe(false);
    });

    it.each([
        { status: 'retry_later', retryAfterMs: 1, errorMessage: 'Authenticated probe returned 503' },
        { status: 'server_unreachable', errorMessage: 'Readiness request timed out' },
    ] satisfies ReadinessProbeResult[])('reconnects after $errorMessage without terminal shutdown', async (failure) => {
        const first = createSocket('before-outage');
        const second = createSocket('after-outage');
        bindApiSessionSocketSequenceMock(ioMock, [first, second]);
        const client = createClient();
        const onAuthFailed = vi.fn();

        client.connect({ onAuthFailed });
        await vi.waitFor(() => expect(client.readServerTransportIdentity()).toBe(first));
        probeReadiness.mockResolvedValueOnce(failure);
        first.disconnect();

        await vi.waitFor(() => expect(client.readServerTransportIdentity()).toBe(second), { timeout: 5000 });
        expect(readState(client).phase).toBe('online');
        expect(onAuthFailed).not.toHaveBeenCalled();
    });

    it('does not let queued auth failure callbacks from an older transport clear the current socket', async () => {
        const pair = await connectPair();
        const queued = pair.first.getHandlers('connect_error');
        await reconnect(pair);
        for (const callback of queued) callback(Object.assign(new Error('expired token'), { data: { statusCode: 401 } }));
        sendLiveStreamReceipt(pair.client);
        expectLiveStreamReceipt(pair.second);
        expect(readState(pair.client).phase).toBe('online');
    });

    it('stops reconnecting and reports a relay ownership conflict from connect_error', async () => {
        const socket = createSocket('conflict');
        bindApiSessionSocketSequenceMock(ioMock, [socket]);
        const client = createClient();
        const ownershipConflict = vi.fn();
        const onConnect = vi.fn();
        client.connect({ onOwnershipConflict: ownershipConflict, onConnect });
        await vi.waitFor(() => expect(onConnect).toHaveBeenCalledOnce());
        expect(ioMock).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ auth: expect.objectContaining({
            runtimeId: 'runtime-dev', cliVersion: '0.2.4-dev', publicReleaseChannel: 'dev', startupSource: 'manual', serviceManaged: false,
        }) }));
        const owner = { cliVersion: '0.2.0', publicReleaseChannel: 'stable', startupSource: 'background-service', serviceManaged: true,
            serviceLabel: 'com.happier.cli.daemon.default' };
        socket.trigger('connect_error', { message: 'machine-owner-conflict', data: { error: 'machine-owner-conflict', statusCode: 409, owner } });
        await vi.waitFor(() => expect(readState(client).phase).toBe('shutting_down'));
        expect(ownershipConflict).toHaveBeenCalledWith({ owner });
        expect(socket.connected).toBe(false);
    });

    it('redacts active non-ownership connect errors without stopping a usable transport', async () => {
        const pair = await connectPair();
        pair.first.trigger('connect_error', { message: 'transport rejected', name: 'Error', code: 'ERR_BAD_REQUEST',
            data: { error: 'transport-not-ready', statusCode: 503, secret: 'must-not-log' } });
        expect(logger.warn).toHaveBeenCalledWith('[API MACHINE] Machine socket connect error', {
            message: 'transport rejected', name: 'Error', code: 'ERR_BAD_REQUEST', statusCode: 503,
        });
        expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain('must-not-log');
        expect(readState(pair.client).phase).toBe('online');
        sendLiveStreamReceipt(pair.client);
        expectLiveStreamReceipt(pair.first);
    });

    it('does not classify an account-storage result as a connection-wide upgrade rejection', async () => {
        const pair = await connectPair();
        pair.first.trigger('connect_error', { message: 'client-upgrade-required', data: { error: 'client-upgrade-required',
            requirement: { v: 1, kind: 'account-stored-content', minimumProtocolVersion: 2 } } });
        expect(readState(pair.client).phase).toBe('online');
        sendLiveStreamReceipt(pair.client);
        expectLiveStreamReceipt(pair.first);
    });

    it('stops reconnecting and reports a replaced machine from connect_error', async () => {
        const socket = createSocket('replaced');
        bindApiSessionSocketSequenceMock(ioMock, [socket]);
        const client = createClient();
        const machineReplaced = vi.fn();
        const onConnect = vi.fn();
        client.connect({ onMachineReplaced: machineReplaced, onConnect });
        await vi.waitFor(() => expect(onConnect).toHaveBeenCalledOnce());
        socket.trigger('connect_error', { message: 'machine-replaced', data: { error: 'machine-replaced', statusCode: 410 } });
        await vi.waitFor(() => expect(readState(client).phase).toBe('shutting_down'));
        expect(machineReplaced).toHaveBeenCalledWith({ machineId: 'machine-1' });
        expect(socket.connected).toBe(false);
    });

    it('stops a displaced installation and reports the existing revoked reason', async () => {
        const socket = createSocket('displaced');
        bindApiSessionSocketSequenceMock(ioMock, [socket]);
        const client = createClient();
        const machineReplaced = vi.fn();
        const onConnect = vi.fn();
        client.connect({ onMachineReplaced: machineReplaced, onConnect });
        await vi.waitFor(() => expect(onConnect).toHaveBeenCalledOnce());
        socket.trigger('connect_error', { message: 'machine_revoked', data: { error: 'machine_revoked', statusCode: 410 } });
        await vi.waitFor(() => expect(readState(client).phase).toBe('shutting_down'));
        expect(machineReplaced).toHaveBeenCalledWith({ machineId: 'machine-1', reason: 'revoked' });
        expect(socket.connected).toBe(false);
    });

    it('ignores queued ownership conflicts from an older socket', async () => {
        const pair = await connectPair();
        const queued = pair.first.getHandlers('connect_error');
        await reconnect(pair);
        for (const callback of queued) callback({ message: 'machine-owner-conflict', data: {
            error: 'machine-owner-conflict', statusCode: 409, owner: { cliVersion: '0.2.0' },
        } });
        expect(pair.ownershipConflict).not.toHaveBeenCalled();
        expect(readState(pair.client).phase).toBe('online');
        sendLiveStreamReceipt(pair.client);
        expectLiveStreamReceipt(pair.second);
    });

    it('keeps takeover on failed attempts and clears it only after a successful connection', async () => {
        vi.useFakeTimers();
        const first = createSocket('failed');
        const second = createSocket('connected');
        const third = createSocket('reconnected');
        first.connect.mockImplementation(() => {
            first.trigger('connect_error', new Error('connection refused'));
            return first;
        });
        bindApiSessionSocketSequenceMock(ioMock, [first, second, third]);
        const client = createClient();
        const onConnect = vi.fn();
        client.connect({ takeover: true, onConnect });
        await vi.waitFor(() => expect(onConnect).toHaveBeenCalledOnce());
        expect(ioMock.mock.calls.slice(0, 2).map(([, options]) => options.auth.takeover)).toEqual([true, true]);
        second.disconnect();
        await vi.waitFor(() => expect(readState(client).nextRetryAt).not.toBeNull());
        const retryAt = readState(client).nextRetryAt;
        if (retryAt === null) throw new Error('Expected a scheduled reconnect');
        await vi.advanceTimersByTimeAsync(Math.max(0, retryAt - Date.now()));
        await vi.waitFor(() => expect(onConnect).toHaveBeenCalledTimes(2));
        expect(ioMock.mock.calls[2][1].auth).not.toHaveProperty('takeover');
    });

    it('tracks connected client RPC availability only from current machine-prefixed events', async () => {
        const pair = await connectPair();
        const method = RPC_METHODS.UI_BROWSER_RECORDING_CAPTURE_FRAME;
        const queued = pair.first.getHandlers(SOCKET_RPC_EVENTS.REGISTERED);
        for (const invalid of [method, `other-machine:${method}`]) pair.first.trigger(SOCKET_RPC_EVENTS.REGISTERED, { method: invalid });
        expect(pair.client.hasConnectedClientRpcHandler(method)).toBe(false);
        pair.first.trigger(SOCKET_RPC_EVENTS.REGISTERED, { method: `machine-1:${method}` });
        expect(pair.client.hasConnectedClientRpcHandler(method)).toBe(true);
        await reconnect(pair);
        expect(pair.client.hasConnectedClientRpcHandler(method)).toBe(false);
        for (const callback of queued) callback({ method: `machine-1:${method}` });
        expect(pair.client.hasConnectedClientRpcHandler(method)).toBe(false);
        pair.second.trigger(SOCKET_RPC_EVENTS.REGISTERED, { method: `machine-1:${method}` });
        expect(pair.client.hasConnectedClientRpcHandler(method)).toBe(true);
        pair.second.trigger(SOCKET_RPC_EVENTS.UNREGISTERED, { method: `machine-1:${method}` });
        expect(pair.client.hasConnectedClientRpcHandler(method)).toBe(false);
    });
});
