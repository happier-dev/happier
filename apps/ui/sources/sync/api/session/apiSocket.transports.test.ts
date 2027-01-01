import Constants from 'expo-constants';
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { selectActiveTestHomeForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { RPC_ERROR_CODES, RPC_ERROR_MESSAGES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { SESSION_HUMAN_PRESENCE_SNAPSHOT_EVENT } from '@happier-dev/protocol/sessions';
import { createSocketIoBoundaryStub } from '@/dev/testkit/mocks/socketIo';
import { DEFAULT_MANAGED_CONNECTION_POLICY } from '@happier-dev/connection-supervisor';
import { act, createDeferred, createMachineFixture, renderHook } from '@/dev/testkit';
import { Encryption } from '@/sync/encryption/encryption';
import { storage } from '@/sync/domains/state/storage';
import { useSimulatorRelayIngestion, type UseSimulatorRelayIngestionInput } from '@/components/devices/simulator/relay/useSimulatorRelayIngestion';
import { sealMachineLiveStreamEnvelopeV1 } from '@happier-dev/protocol/machines/peer/mediation/stream/payloadV1';
import { MACHINE_LIVE_STREAM_SOCKET_EVENT, type MachineLiveStreamStartRequestV1 } from '@happier-dev/protocol/machines/peer/mediation/stream/v1';
import { fetchAndApplyMachines } from '@/sync/engine/machines/syncMachines';
import { encodeBase64 } from '@/encryption/base64';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { proveMachineRpcAccountRequestV1 } from '@happier-dev/protocol/crypto/accountKeyProofV1';
import { resolveAccountProofKeys } from '@/sync/ops/actions/requesterSessionSpawnPreparation';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
// Ordinary transport lifecycles share one real module graph and retire their concrete sockets.
import './apiSocket';

const ioSpy = vi.hoisted(() => vi.fn());
let activeSocket: typeof import('./apiSocket')['apiSocket'] | undefined;
let resetReachability: (() => Promise<void>) | undefined;
let coldEnvironmentGraph = false;
vi.mock('socket.io-client', () => ({ io: (...args: unknown[]) => ioSpy(...args) }));
vi.mock('@/utils/system/runtimeFetch', () => {
    // Named first so the getter's `this` is this object, not vi.mock's Partial<unknown> factory type.
    const mocked = {
        runtimeFetch: vi.fn(async () => new Response('{}', { status: 200 })),
        resetRuntimeFetch: () => {},
        setRuntimeFetch: () => {},
        get runtimeFetchManualResponse() { return this.runtimeFetch; },
    };
    return mocked;
});

async function boot(socketRole?: Readonly<{ clientType: 'session-scoped'; sessionId: string }>, encryption: Encryption | null = null,
    serverId = 'socket-test-home', credentials?: AuthCredentials) {
    const boundary = createSocketIoBoundaryStub();
    ioSpy.mockReturnValue(boundary.socket);
    const { apiSocket } = await import('./apiSocket');
    activeSocket = apiSocket;
    const { resetServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
    resetReachability = resetServerReachabilitySupervisors;
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'self' })).toString('base64')}.signature`;
    const config = { endpoint: 'https://server.example.test/', token: credentials?.token ?? token,
        // A signed-in socket without a named Home belongs to the active one.
        ...(credentials ? { credentials } : { serverId }),
        generation: 1, ...(socketRole ? { socketRole, request: await createViewerRequest() } : {}) };
    apiSocket.initialize(config, encryption);
    await vi.waitFor(() => expect(boundary.socket.connected).toBe(true));
    return { apiSocket, ...boundary };
}

async function createViewerRequest() {
    const { runtimeFetch } = await import('@/utils/system/runtimeFetch');
    // The real embed Session caller supplies a captured endpoint request. Keep
    // that scoped transport lifecycle while replacing only its HTTP bytes.
    return (path: string, init?: RequestInit) => runtimeFetch(new URL(path, 'https://server.example.test/'), init);
}

describe('apiSocket transports and roles', () => {
    it('localizes a Home PQ Machine refusal through the real socket RPC failure presenters', async () => {
        const { createPqAccountForeignMachineFailure } = await import('@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission');
        const { normalizeActionExecutorThrownError } = await import('@happier-dev/protocol/actions/executor/resultProjection');
        const { presentActionExecutionFailure } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
        const { resolveSessionSpawnNewActionFailureMessage } = await import('@/sync/ops/actions/sessionSpawnFailurePresentation');
        const { getErrorMessage } = await import('@/utils/errors/getErrorMessage');
        const { preloadTranslations, setPreferredLanguageFromSettings, t } = await import('@/text');
        storage.setState({ machines: { machine: createMachineFixture({ id: 'machine', storageMode: 'plain' }) } });
        const { apiSocket, socket } = await boot();
        const refusal = createPqAccountForeignMachineFailure();
        // registerSocketRpcHandlers.buildForbiddenRpcResponse keeps Machine admission's code in the cause.
        const rpcRefusal = { ok: false, error: RPC_ERROR_MESSAGES.FORBIDDEN, errorCode: RPC_ERROR_CODES.FORBIDDEN,
            effectAttempted: false, failureCause: { phase: 'rpc.admission.machine', errorClass: 'Error',
                errorCode: refusal.errorCode, httpStatus: 403 } };
        const defaultAck = socket.emitWithAck.getMockImplementation()!;
        socket.emitWithAck.mockImplementation(async (event, payload) => event === SOCKET_RPC_EVENTS.CALL
            ? rpcRefusal : defaultAck(event, payload));
        const error: unknown = await apiSocket.machineRPC('machine', RPC_METHODS.SESSION_SPAWN_NEW, {}).catch(error => error);
        const failure = { ok: false as const, ...normalizeActionExecutorThrownError(error) };
        expect(failure.errorCode).toBe(rpcRefusal.errorCode);
        expect(failure.failureCause?.errorCode).toBe(refusal.errorCode);
        try {
            for (const language of ['en', 'fr'] as const) {
                await preloadTranslations(language);
                setPreferredLanguageFromSettings(language);
                const expected = t('errors.pqAccountForeignMachine');
                expect(presentActionExecutionFailure(failure).reason).toBe(expected);
                expect(resolveSessionSpawnNewActionFailureMessage(failure, 'details')).toBe(expected);
                expect(getErrorMessage(error)).toBe(expected);
                expect(expected).not.toBe('errors.pqAccountForeignMachine');
                if (language === 'fr') expect(presentActionExecutionFailure(failure).reason).not.toBe(refusal.error);
                expect(presentActionExecutionFailure(failure).technicalDetails)
                    .toContainEqual(expect.objectContaining({ key: 'causeCode', value: refusal.errorCode }));
            }
        } finally {
            setPreferredLanguageFromSettings('en');
        }
    });
    it('classifies unavailable Machine content before sending a read', async () => {
        const { apiSocket } = await boot();
        await expect(apiSocket.machineRPC('missing-machine', 'scm.diff.file', {})).rejects.toMatchObject({
            rpcErrorCode: 'MACHINE_ENCRYPTION_UNAVAILABLE',
        });
    });
    it('classifies a disconnected socket before sending a Machine read', async () => {
        storage.setState({ machines: { machine: createMachineFixture({ id: 'machine', storageMode: 'plain' }) } });
        const { apiSocket, trigger } = await boot();
        trigger('disconnect', 'transport close');
        await expect(apiSocket.machineRPC('machine', 'scm.diff.file', {})).rejects.toMatchObject({
            rpcErrorCode: 'RPC_TRANSPORT_UNAVAILABLE',
        });
    });
    const initialState = storage.getState();
    const previousForceWebsocket = process.env.EXPO_PUBLIC_HAPPIER_SOCKET_FORCE_WEBSOCKET;
    afterEach(async () => {
        activeSocket?.disconnect(); activeSocket = undefined;
        await resetReachability?.(); resetReachability = undefined;
        ioSpy.mockReset();
        storage.setState(initialState, true);
        vi.useRealTimers();
        vi.unstubAllGlobals();
        if (previousForceWebsocket === undefined) delete process.env.EXPO_PUBLIC_HAPPIER_SOCKET_FORCE_WEBSOCKET;
        else process.env.EXPO_PUBLIC_HAPPIER_SOCKET_FORCE_WEBSOCKET = previousForceWebsocket;
        if (coldEnvironmentGraph) {
            coldEnvironmentGraph = false;
            vi.resetModules();
        }
    });

    it.each(['available', 'cached-available', 'pending-material', 'pending-material-settled', 'locked', 'list-failed', 'disconnected'] as const)('awaits Machine hydration after screen-stream mount without Retry, then respects %s', async outcome => {
        const machineId = 'cold-machine';
        const streamId = 'cold-stream';
        const serverId = resolveServerProfileScopeIdForIdentifier(getActiveServerSnapshot().serverId);
        const secret = new Uint8Array(32).fill(1);
        const dataKey = new Uint8Array(32).fill(2);
        const source = await Encryption.create(secret);
        await source.initializeMachines(new Map([[machineId, dataKey]]));
        const encryption = await Encryption.create(secret);
        const cold = createMachineFixture({ id: machineId, storageMode: 'e2ee', metadata: null,
            ...(outcome === 'cached-available' ? { availability: { kind: 'available' } } : {}),
            ...(outcome.startsWith('pending-material') ? { storageMode: undefined,
                availability: { kind: 'locked', reason: 'encryption_material_unavailable' } } : {}),
            dataEncryptionKey: encodeBase64(await source.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'session' }), 'base64') });
        storage.setState({ machines: { [machineId]: cold }, machineListStatusByServerId: { [serverId]: 'loading' } });
        const { apiSocket, trigger } = await boot(undefined, encryption, serverId);
        const startRequest: MachineLiveStreamStartRequestV1 = {
            v: 1, streamId, streamFamily: 'screen', sourceId: 'computer-display', routeKind: 'server_relay',
            sourceMachineId: machineId, targetMachineId: machineId,
            authorization: { payload: { v: 1, grantId: 'grant', accountId: 'self', sourceMachineId: machineId,
                targetMachineId: machineId, flowKind: 'live_stream', routeKind: 'server_relay', streamId,
                streamFamily: 'screen', sourceId: 'computer-display', iat: Date.now(), exp: Date.now() + 60_000,
                aud: 'happier-live-stream-relay-authorization' },
                signature: { keyId: 'relay', alg: 'ml-dsa-65', valueBase64Url: 'AbCdEf012_-' } },
        };
        const input: UseSimulatorRelayIngestionInput = {
            transport: { send: (_event, envelope) => apiSocket.sendMachineLiveStreamRelayEnvelope(envelope),
                onEnvelope: listener => apiSocket.onMachineLiveStreamRelayEnvelope(listener) },
            sourceMachineId: machineId, targetMachineId: machineId, streamId, streamFamily: 'screen',
            sourceId: 'computer-display', simulatorId: 'computer-display', caps: {}, sourceCodecs: ['image.frame.v1'],
            // These are the HTTP grant and daemon RPC boundaries. The socket framing, crypto,
            // hydration, relay client, ingestion and player remain the production implementations.
            startProduction: async () => ({ ok: true, routeKind: 'server_relay', startRequest,
                relayAuthorization: startRequest.authorization! }),
            startDaemonRelay: async () => ({ ok: true, streamId }),
        };
        const mounted = await renderHook(() => useSimulatorRelayIngestion(input));
        const frame = await sealMachineLiveStreamEnvelopeV1({ v: 1, sourceMachineId: machineId, targetMachineId: machineId,
            message: { kind: 'frame', frame: { v: 1, streamId, sequence: 1, timestampMs: 1,
                payloadKind: 'image_keyframe', payloadEncoding: 'binary_base64', payloadBase64: 'AQID', payloadSizeBytes: 3 } } },
            { mode: 'e2ee', cipher: source.getMachineEncryption(machineId)! });
        expect(frame.ok).toBe(true);
        if (!frame.ok) throw new Error(frame.code);
        const firstPicture = createDeferred<void>();
        const stopObserving = apiSocket.onMachineLiveStreamRelayEnvelope(envelope => {
            if (envelope.message.kind === 'frame' && envelope.message.frame.streamId === streamId) firstPicture.resolve();
        });
        try {
            await act(async () => trigger(MACHINE_LIVE_STREAM_SOCKET_EVENT, frame.value));
            expect(mounted.getCurrent().playerStatesBySimulatorId['computer-display']?.phase).toBe('opening');
            if (outcome === 'pending-material-settled') {
                await act(async () => storage.getState().markMachineListSettled(serverId));
                await vi.waitFor(() => expect(mounted.getCurrent().playerStatesBySimulatorId['computer-display'])
                    .toMatchObject({ phase: 'stopped', diagnostic: { reasonCode: 'stream_payload_mode_mismatch' } }));
                expect(mounted.getCurrent().playerStatesBySimulatorId['computer-display']?.lastFrameUrl).toBeUndefined();
                return;
            }
            if (outcome === 'list-failed') {
                await act(async () => storage.getState().markMachineListUnavailable(serverId));
                await vi.waitFor(() => expect(mounted.getCurrent().playerStatesBySimulatorId['computer-display'])
                    .toMatchObject({ phase: 'stopped', diagnostic: { reasonCode: 'stream_encryption_material_unavailable' } }));
                expect(mounted.getCurrent().playerStatesBySimulatorId['computer-display']?.lastFrameUrl).toBeUndefined();
                return;
            }
            if (outcome === 'locked') {
                await act(async () => {
                    await encryption.initializeMachines(new Map(), new Set([machineId]));
                    storage.setState({ machines: { [machineId]: { ...cold,
                        availability: { kind: 'locked', reason: 'decryption_failed' } } } });
                });
                await vi.waitFor(() => expect(mounted.getCurrent().playerStatesBySimulatorId['computer-display'])
                    .toMatchObject({ phase: 'stopped', diagnostic: { reasonCode: 'stream_payload_mode_mismatch' } }));
                expect(mounted.getCurrent().playerStatesBySimulatorId['computer-display']?.lastFrameUrl).toBeUndefined();
                return;
            }
            if (outcome === 'disconnected') {
                apiSocket.disconnect();
                await act(async () => {
                    await encryption.initializeMachines(new Map([[machineId, dataKey]]));
                    storage.setState({ machines: { [machineId]: { ...cold, availability: { kind: 'available' } } } });
                });
                expect(mounted.getCurrent().playerStatesBySimulatorId['computer-display']?.lastFrameUrl).toBeUndefined();
                return;
            }
            const metadata = await source.getMachineEncryption(machineId)!.encryptMetadata(createMachineFixture().metadata!);
            await act(async () => {
                await fetchAndApplyMachines({
                    credentials: { token: `e30.${Buffer.from(JSON.stringify({ sub: 'self' })).toString('base64')}.signature`,
                        secret: encodeBase64(secret) }, expectedAccountMode: 'e2ee', sourceServerId: serverId,
                    encryption, machineDataKeys: new Map(),
                    request: async () => new Response(JSON.stringify([{ ...cold, metadata }])),
                    getMachineSnapshot: () => storage.getState().machines,
                    getExistingMachine: id => storage.getState().machines[id],
                    displayFirst: true,
                    applyMachines: (machines, replace, _rows, warmDisplays) => storage.getState().applyMachines(machines, replace, { sourceServerId: serverId, warmDisplays }),
                    onListComplete: () => storage.getState().markMachineListSettled(serverId),
                });
                await firstPicture.promise;
            });
            expect(mounted.getCurrent().playerStatesBySimulatorId['computer-display'])
                .toMatchObject({ phase: 'playing', lastFrameUrl: 'data:image/jpeg;base64,AQID' });
        } finally {
            stopObserving(); await mounted.unmount();
        }
    });

    it('holds an early Machine RPC on the active socket until the Machine list opens its key', async () => {
        const machineId = 'early-rpc-machine';
        const serverId = resolveServerProfileScopeIdForIdentifier(getActiveServerSnapshot().serverId);
        const secret = new Uint8Array(32).fill(3);
        const dataKey = new Uint8Array(32).fill(4);
        const source = await Encryption.create(secret);
        await source.initializeMachines(new Map([[machineId, dataKey]]));
        const encryption = await Encryption.create(secret);
        const cold = createMachineFixture({ id: machineId, storageMode: 'e2ee', metadata: null,
            dataEncryptionKey: encodeBase64(await source.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'session' }), 'base64') });
        storage.setState({ machines: { [machineId]: cold }, machineListStatusByServerId: { [serverId]: 'loading' } });
        const { apiSocket, socket } = await boot(undefined, encryption, serverId);
        const rpcCalls = () => socket.emitWithAck.mock.calls.filter(([event]) => event === SOCKET_RPC_EVENTS.CALL).length;
        // A first-paint caller (Project favicon) asks before Sync's Machine list has opened this key.
        // Reporting the key as missing sends the caller to a second, scoped socket to the same Home.
        let rejected: unknown = null;
        const pending = apiSocket.machineRPC(machineId, 'method-test', {}, { timeoutMs: 5_000 }).catch(error => { rejected = error; });
        await act(async () => { await Promise.resolve(); });
        expect(rejected).toBeNull();
        expect(rpcCalls()).toBe(0);
        const metadata = await source.getMachineEncryption(machineId)!.encryptMetadata(createMachineFixture().metadata!);
        await act(async () => {
            await fetchAndApplyMachines({
                credentials: { token: `e30.${Buffer.from(JSON.stringify({ sub: 'self' })).toString('base64')}.signature`,
                    secret: encodeBase64(secret) }, expectedAccountMode: 'e2ee', sourceServerId: serverId,
                encryption, machineDataKeys: new Map(),
                request: async () => new Response(JSON.stringify([{ ...cold, metadata }])),
                getMachineSnapshot: () => storage.getState().machines,
                getExistingMachine: id => storage.getState().machines[id],
                displayFirst: true,
                applyMachines: (machines, replace, _rows, warmDisplays) => storage.getState().applyMachines(machines, replace, { sourceServerId: serverId, warmDisplays }),
                onListComplete: () => storage.getState().markMachineListSettled(serverId),
            });
        });
        await vi.waitFor(() => expect(rpcCalls()).toBe(1));
        expect(String((rejected as Error | null)?.message ?? '')).not.toContain('Machine encryption not found');
        apiSocket.disconnect();
        await pending;
    });

    it.each(['hydrated', 'settled-without-key', 'caller-canceled'] as const)('settles a registered reverse Action during %s', async outcome => {
        const machineId = 'early-reverse-action-machine';
        const serverId = resolveServerProfileScopeIdForIdentifier(getActiveServerSnapshot().serverId);
        const secret = new Uint8Array(32).fill(5);
        const dataKey = new Uint8Array(32).fill(6);
        const source = await Encryption.create(secret);
        await source.initializeMachines(new Map([[machineId, dataKey]]));
        const encryption = await Encryption.create(secret);
        const cold = createMachineFixture({ id: machineId, storageMode: 'e2ee', availability: { kind: 'available' } });
        storage.setState({ machines: { [machineId]: cold }, machineListStatusByServerId: { [serverId]: 'loading' } });
        const credentials: AuthCredentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'self' })).toString('base64')}.signature`,
            secret: encodeBase64(secret, 'base64url') };
        const { apiSocket, socket, trigger } = await boot(undefined, encryption, serverId, credentials);
        const method = `${machineId}:${RPC_METHODS.UI_ACTION_EXECUTE}`;
        const request = { v: 1, actionId: 'widgets.area.layout.select', input: { surface: {
            serverId, accountId: 'self', owner: { kind: 'corePage', pageId: 'usage', area: 'main', layoutId: 'costs' },
        } }, context: { surface: 'api', authority: 'account_automation' } };
        const receipt = { v: 1, execution: { ok: true, result: request.input } };
        const handle = vi.fn(async () => receipt);
        const dispose = apiSocket.registerMachineScopedRpcHandler(machineId, RPC_METHODS.UI_ACTION_EXECUTE, handle);
        const content = { mode: 'e2ee' as const, cipher: source.getMachineEncryption(machineId)! };
        const callId = '0123456789abcdef0123456789abcdef';
        const requestId = 'early-reverse-action-request';
        const params = await socketRpcCodec.encodeParams(content, proveMachineRpcAccountRequestV1(
            { machineId, method: RPC_METHODS.UI_ACTION_EXECUTE }, request, resolveAccountProofKeys(credentials)), { method, callId });
        const acknowledgement = createDeferred<unknown>();
        const acknowledge = vi.fn(acknowledgement.resolve);
        try {
            expect(socket.emit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.REGISTER, { method });
            await act(async () => trigger(SOCKET_RPC_EVENTS.REQUEST, { method, params, requestId }, acknowledge));
            expect(acknowledge).not.toHaveBeenCalled();
            expect(handle).not.toHaveBeenCalled();
            if (outcome === 'caller-canceled') {
                trigger(SOCKET_RPC_EVENTS.CANCEL, { requestId });
                expect(await acknowledgement.promise).toMatchObject({ errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND });
            }
            if (outcome === 'hydrated') await encryption.initializeMachines(new Map([[machineId, dataKey]]));
            storage.getState().markMachineListSettled(serverId);
            const ack = await acknowledgement.promise;
            if (outcome === 'hydrated') {
                expect(await socketRpcCodec.decodeResult(content, { ok: true, result: ack }, callId)).toEqual(receipt);
                expect(handle).toHaveBeenCalledExactlyOnceWith(request, expect.objectContaining({ signal: expect.any(AbortSignal) }));
            } else {
                expect(ack).toMatchObject({ errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND });
                expect(handle).not.toHaveBeenCalled();
            }
        } finally { dispose(); }
    });

    it('rejects unwrapped live-stream pixels at socket ingress', async () => {
        const { MACHINE_LIVE_STREAM_SOCKET_EVENT} = await import('@happier-dev/protocol/machines/peer/mediation/stream/v1');
        storage.setState({ machines: { 'machine-source': createMachineFixture({ id: 'machine-source', storageMode: 'plain' }) } });
        const { apiSocket, trigger } = await boot();
        const received = vi.fn();
        const error = vi.fn();
        const detachError = apiSocket.onError(error);
        const detach = apiSocket.onMachineLiveStreamRelayEnvelope(received);
        trigger(MACHINE_LIVE_STREAM_SOCKET_EVENT, {
            v: 1, sourceMachineId: 'machine-source', targetMachineId: 'viewer-machine',
            message: { kind: 'frame', frame: {
                v: 1, streamId: 'stream_1', sequence: 1, timestampMs: 1000,
                payloadKind: 'image_keyframe', payloadEncoding: 'binary_base64',
                payloadBase64: 'AQID', payloadSizeBytes: 3,
            } },
        });
        // A frame is checked once, after the socket knows how this Machine's frames are sealed.
        await vi.waitFor(() => expect(error).toHaveBeenCalledWith(expect.objectContaining({ code: 'stream_payload_invalid' })));
        expect(received).not.toHaveBeenCalled();
        detachError();
        detach();
    });

    it('keeps the default account handshake and Engine.IO upgrade lifecycle through apiSocket', async () => {
        const { socket } = await boot();
        expect(socket.io.timeout()).toBe(15_000 + 45_000);
        // Socket.IO reads the address's path as a namespace: `/` is the one the Home serves.
        expect(ioSpy).toHaveBeenCalledWith('https://server.example.test/', expect.objectContaining({
            path: '/v1/updates/', auth: expect.objectContaining({ clientType: 'user-scoped', clientPurpose: 'sync', deviceLabel: null }),
            forceNew: true, multiplex: false, reconnection: false, autoConnect: false, withCredentials: false,
        }));
        expect(ioSpy.mock.calls[0]?.[1]).not.toHaveProperty('transports');
    });

    it('advertises the local device label in handshake auth, never in method registration', async () => {
        const original = Object.getOwnPropertyDescriptor(Constants, 'deviceName');
        Object.defineProperty(Constants, 'deviceName', { configurable: true, value: '  My phone  ' });
        try {
            const { apiSocket, socket } = await boot();
            expect(ioSpy).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
                auth: expect.objectContaining({ deviceLabel: 'My phone' }),
            }));
            const dispose = apiSocket.registerMachineScopedRpcHandler('machine-1', 'ui.demo', async () => ({}));
            expect(socket.emit).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.REGISTER, { method: 'machine-1:ui.demo' });
            socket.connect();
            expect(socket.emit.mock.calls.filter(([event]) => event === SOCKET_RPC_EVENTS.REGISTER)
                .every(([, payload]) => payload !== null && typeof payload === 'object' && !Object.hasOwn(payload, 'deviceLabel'))).toBe(true);
            dispose();
        } finally {
            if (original) Object.defineProperty(Constants, 'deviceName', original);
            else Reflect.deleteProperty(Constants, 'deviceName');
        }
    });

    it('uses Engine.IO defaults in browser runtimes', async () => {
        vi.stubGlobal('window', {}); vi.stubGlobal('document', {});
        await boot();
        expect(ioSpy.mock.calls[0]?.[1]).not.toHaveProperty('transports');
    });

    it('delivers Account changes after the same Home and bearer are reapplied while retiring old ingress', async () => {
        const initial = await boot();
        const next = createSocketIoBoundaryStub();
        ioSpy.mockReturnValue(next.socket);
        const received = vi.fn();
        const detach = initial.apiSocket.onMessage('update', received);
        const token = `e30.${Buffer.from(JSON.stringify({ sub: 'self' })).toString('base64')}.signature`;
        initial.apiSocket.initialize({ endpoint: 'https://server.example.test/', token, serverId: 'socket-test-home',
            generation: 1 }, null);
        const settled = { id: 'settled', seq: 2, createdAt: 2, body: { t: 'account-change' } };
        await vi.waitFor(() => expect(initial.socket.connected || next.socket.connected).toBe(true));
        (initial.socket.connected ? initial : next).trigger('update', settled);
        expect(received).toHaveBeenCalledWith(settled, { serverId: 'socket-test-home' });
        received.mockClear();
        initial.trigger('update', { ...settled, id: 'retired-socket' });
        expect(received).not.toHaveBeenCalled();
        detach();
    });

    it('preserves caller-configured websocket-only transport', async () => {
        process.env.EXPO_PUBLIC_HAPPIER_SOCKET_FORCE_WEBSOCKET = '1';
        // Expo configuration is a boot-time environment boundary, unlike the
        // ordinary reconnect/configuration lifecycles in the neighboring cases.
        vi.resetModules();
        coldEnvironmentGraph = true;
        await boot();
        expect(ioSpy.mock.calls[0]?.[1]).toMatchObject({ transports: ['websocket'] });
    });

    it('replaces the concrete viewer when its Session target changes on the same Home and token', async () => {
        const { apiSocket, socket } = await boot({ clientType: 'session-scoped', sessionId: 'first-session' });
        const next = createSocketIoBoundaryStub();
        ioSpy.mockReturnValue(next.socket);
        const token = `e30.${Buffer.from(JSON.stringify({ sub: 'self' })).toString('base64')}.signature`;
        apiSocket.initialize({ endpoint: 'https://server.example.test/', token, serverId: 'socket-test-home',
            generation: 1, socketRole: { clientType: 'session-scoped', sessionId: 'second-session' },
            request: await createViewerRequest() }, null);
        await vi.waitFor(() => expect(next.socket.connected).toBe(true));
        expect(socket.connected).toBe(false);
        expect(ioSpy.mock.calls.at(-1)?.[1]).toMatchObject({
            auth: { clientType: 'session-scoped', sessionId: 'second-session' },
        });
    });

    it('opens a Session viewer without account presence or machine RPC receiver registration', async () => {
        const { replaceExternalSessionStatusDemandViewport, resetExternalSessionStatusDemandCoordinatorForTests } =
            await import('@/sync/runtime/orchestration/externalSessions/externalSessionStatusDemandCoordinator');
        replaceExternalSessionStatusDemandViewport('viewer-test', [{ serverId: 'socket-test-home',
            sessionId: 'viewed-session', machineId: 'machine-1', linkGeneration: 'generation-1', demand: 'open' }]);
        const { apiSocket, socket, trigger, listeners } = await boot({ clientType: 'session-scoped', sessionId: 'viewed-session' });
        expect(ioSpy.mock.calls[0]?.[1]).toMatchObject({ auth: { clientType: 'session-scoped', sessionId: 'viewed-session' } });
        const options: unknown = ioSpy.mock.calls[0]?.[1];
        const auth = (options as { auth: Record<string, unknown> }).auth;
        expect(auth).not.toHaveProperty('machineId');
        expect(listeners.has(SOCKET_RPC_EVENTS.REQUEST)).toBe(false);
        expect(listeners.has(SESSION_HUMAN_PRESENCE_SNAPSHOT_EVENT)).toBe(false);
        const update = { body: { t: 'new-message', delivery: 'full' as const, sid: 'viewed-session' } };
        const onUpdate = vi.fn();
        const detachUpdate = apiSocket.onMessage('update', onUpdate);
        trigger('update', update);
        expect(onUpdate).toHaveBeenCalledWith(update, { serverId: 'socket-test-home' });
        expect(onUpdate.mock.calls[0]?.[0]).toBe(update);
        const dispose = apiSocket.registerMachineScopedRpcHandler('machine-1', 'reverse-test', async () => ({}));
        const replacement = createSocketIoBoundaryStub();
        ioSpy.mockReturnValue(replacement.socket);
        vi.useFakeTimers();
        trigger('disconnect', 'transport close');
        await vi.advanceTimersByTimeAsync(DEFAULT_MANAGED_CONNECTION_POLICY.initialFastRetryDelayMs);
        expect(replacement.socket.connected).toBe(true);
        expect(socket.connected).toBe(false);
        expect(socket.emit.mock.calls.filter(([event]) => event === SOCKET_RPC_EVENTS.REGISTER)).toEqual([]);
        expect(socket.emitWithAck.mock.calls.filter(([event]) => event.startsWith('session-human-presence:'))).toEqual([]);
        expect(socket.emit.mock.calls.filter(([event]) => event === 'external-session-status-demand-v1')).toEqual([]);
        expect(replacement.socket.emit.mock.calls.filter(([event]) => event === SOCKET_RPC_EVENTS.REGISTER)).toEqual([]);
        expect(replacement.socket.emitWithAck.mock.calls.filter(([event]) => event.startsWith('session-human-presence:'))).toEqual([]);
        expect(replacement.socket.emit.mock.calls.filter(([event]) => event === 'external-session-status-demand-v1')).toEqual([]);
        dispose();
        expect(socket.emit.mock.calls.filter(([event]) => event === SOCKET_RPC_EVENTS.UNREGISTER)).toEqual([]);
        detachUpdate();
        resetExternalSessionStatusDemandCoordinatorForTests();
    });
});

// P03-TESTKIT-SERVER: the unconfigured test build seeds no Home; select one through the real owner.
beforeEach(async () => { await selectActiveTestHomeForTests(); });
