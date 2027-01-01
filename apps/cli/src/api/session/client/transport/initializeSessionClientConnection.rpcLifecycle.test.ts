import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import type { Socket } from 'socket.io-client';
import { afterEach, expect, it, vi } from 'vitest';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { SESSION_SYNC_PROTOCOL_VERSION_RUNTIME_ACTIVITY } from '@happier-dev/protocol/clientCompatibility/primitives';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { initializeSessionClientConnection } from './initializeSessionClientConnection';

afterEach(() => { vi.unstubAllGlobals(); });

it.each([
    { failure: 'disconnect', batchSupported: true },
    { failure: 'disconnect', batchSupported: false },
    { failure: 'auth_failed', batchSupported: true },
] as const)(
    'republishes Run handlers after $failure (batch supported: $batchSupported)',
    async ({ failure, batchSupported }) => {
        // Only the HTTP/socket transport is simulated; supervision, compatibility
        // resolution and the RPC registration/receipt owner run unchanged.
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
            features: {}, capabilities: { session: {
                runtimeActivity: { protocolVersion: SESSION_SYNC_PROTOCOL_VERSION_RUNTIME_ACTIVITY },
                pendingInput: { protocolVersion: 1 }, publisherAuthority: { protocolVersion: 1 },
            } },
        }), { status: 200 })));
        // The readiness check decides whether the Home refuses the sign-in, so the Home answers it here.
        let signInRefused = false;
        const home = createServer((_request, response) => {
            response.writeHead(signInRefused ? 401 : 200, { 'content-type': 'application/json' });
            response.end(JSON.stringify(signInRefused ? { error: 'invalid_token' } : {}));
        });
        home.listen(0, '127.0.0.1');
        await once(home, 'listening');
        const address = home.address();
        if (!address || typeof address === 'string') throw new Error('Missing Home endpoint');
        const events = new EventEmitter();
        let connected = true;
        let connectedListener = () => {};
        let disconnectedListener = (_event: { intentional: boolean }) => {};
        const published: string[] = [];
        const socketBoundary = {
            get connected() { return connected; },
            on: (event: string, listener: (...args: unknown[]) => void) => { events.on(event, listener); return socketBoundary; },
            emit: (event: string, payload: { method: string; batch?: { v: 1; remainingMethods: string[] } }) => {
                if (event === SOCKET_RPC_EVENTS.REGISTER) {
                    published.push(payload.method);
                    if (payload.batch && batchSupported) {
                        events.emit(SOCKET_RPC_EVENTS.REGISTERED_BATCH, {
                            v: 1, registered: [payload.method, ...payload.batch.remainingMethods], rejected: [], zzNewField: true,
                        });
                    } else {
                        events.emit(SOCKET_RPC_EVENTS.REGISTERED, { method: payload.method });
                    }
                }
                return socketBoundary;
            },
            emitWithAck: async () => ({ ok: true, capability: 'session-transcript-observation-v1' }),
        };
        // A narrowed fake of Socket.IO is the external boundary, not a domain mock.
        const socket = socketBoundary as unknown as Socket;
        const rpc = new RpcHandlerManager({ scopePrefix: 'run-host', encryptionMode: 'plain', logger: () => {} });
        const expectedFrames = batchSupported ? 1 : 3;
        const methods = [SESSION_RPC_METHODS.EXECUTION_RUN_START, SESSION_RPC_METHODS.EXECUTION_RUN_STOP,
            SESSION_RPC_METHODS.EXECUTION_RUN_SEND];
        for (const method of methods) rpc.registerHandler(method, async () => ({ ok: true }));
        let epoch = 0;
        let releaseInvalidation!: () => void;
        const invalidation = new Promise<void>(resolve => { releaseInvalidation = resolve; });
        let invalidationStarted!: () => void;
        const started = new Promise<void>(resolve => { invalidationStarted = resolve; });
        let connectionReady!: () => void;
        let ready = new Promise<void>(resolve => { connectionReady = resolve; });
        const connection = initializeSessionClientConnection({
            token: 'test-token',
            transport: {
                serverId: 'run-host-home', serverUrl: `http://127.0.0.1:${address.port}`,
                createSessionSocketTransport: () => ({ socket, transport: {
                    connect: async () => { connected = true; connectedListener(); },
                    disconnect: async () => { connected = false; }, destroy: async () => {},
                    isConnected: () => connected,
                    onConnected: listener => { connectedListener = listener; return () => {}; },
                    onDisconnected: listener => { disconnectedListener = listener; return () => {}; },
                    onError: () => () => {},
                } }),
            },
            sessionId: 'run-host', localMachineId: 'machine', userScopedAccountUpdates: false,
            getMetadataSnapshot: () => null, setSessionSocket: () => {}, rpcHandlerManager: rpc,
            handleUserScopedUpdate: () => {}, installSessionSocketEventHandlers: () => {},
            classifyTransportErrorToProbeResult: undefined, onStateChange: () => {},
            shouldKeepUserSocketConnected: () => false, kickUserSocketConnect: () => {},
            syncChangesOnConnect: async () => {}, shouldSyncSessionSnapshotOnConnect: () => false,
            syncSessionSnapshotFromServer: async () => {},
            flushDurableSessionMutationsOnReconnect: async () => {},
            markConnected: () => ({ reason: epoch === 0 ? 'connect' : 'reconnect', epoch: ++epoch }),
            setSessionSyncPendingInputServerContractResult: async result => {
                if (result?.mode === 'indeterminate') { invalidationStarted(); await invalidation; }
            },
            onSessionFollowInvalidated: () => connectionReady(),
        });
        try {
            await connection.sessionConnectionSupervisor.start();
            await ready;
            expect(published).toHaveLength(expectedFrames);
            expect(methods.every(method => rpc.isHandlerRegistrationAcknowledged(method))).toBe(true);
            let failed: Promise<unknown> | undefined;
            if (failure === 'disconnect') disconnectedListener({ intentional: true });
            else {
                signInRefused = true;
                failed = Promise.resolve(connection.sessionConnectionSupervisor.reportProbeResult?.({
                    status: 'auth_failed', statusCode: 401, errorMessage: 'Authentication failed',
                }, connection.sessionConnectionSupervisor.captureProbeReportScope?.()));
            }
            await started;
            signInRefused = false;
            ready = new Promise<void>(resolve => { connectionReady = resolve; });
            connected = true;
            if (failure === 'auth_failed') await connection.sessionConnectionSupervisor.start();
            else connectedListener();
            await ready;
            const countAfterReconnect = published.length;
            expect(countAfterReconnect).toBe(2 * expectedFrames);
            releaseInvalidation();
            await failed;
            await Promise.resolve();
            expect(methods.every(method => rpc.isHandlerRegistrationAcknowledged(method))).toBe(true);
            rpc.registerHandler(SESSION_RPC_METHODS.EXECUTION_RUN_GET, async () => ({ ok: true }));
            expect(published.slice(countAfterReconnect)).toEqual([`run-host:${SESSION_RPC_METHODS.EXECUTION_RUN_GET}`]);
            await expect(rpc.invokeLocal(SESSION_RPC_METHODS.EXECUTION_RUN_START, {})).resolves.toEqual({ ok: true });
        } finally {
            releaseInvalidation();
            await connection.sessionConnectionSupervisor.stop();
            home.closeAllConnections();
            home.close();
        }
    },
);
