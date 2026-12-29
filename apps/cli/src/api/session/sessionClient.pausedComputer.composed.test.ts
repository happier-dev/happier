import { createServer as createHttpServer } from 'node:http';
import { connect as connectTcp, createServer as createTcpServer, type AddressInfo, type Socket as TcpSocket } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Server as SocketServer } from 'socket.io';
import fastify from 'fastify';
import type { Socket } from 'socket.io-client';
import { ExecutionRunMachineActivityV1Schema, type ExecutionRunMachineActivityV1 } from '@happier-dev/protocol/execution/runs/activityV1';
import type { ManagedConnectionTransport } from '@happier-dev/connection-supervisor';
import { SESSION_PENDING_ADMISSION_SETTLEMENT_EVENT_V1, SessionPendingAdmissionSettlementRequestV1Schema } from '@happier-dev/protocol/sessions/messages/sessionPendingAdmissionSettlementV1';

import { MessageQueue2 } from '@/agent/runtime/modeMessageQueue';
import { waitForNextPermissionModeMessage } from '@/agent/runtime/waitForNextPermissionModeMessage';
import axios from '@/api/client/credentialAxios';
import { ApiMachineClient } from '@/api/apiMachine';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readOrCreateInstallationIdentitySync } from '@/daemon/identity/store';
import { prepareDaemonHomeIrohTransport } from '@/daemon/peer/iroh/daemonHomeIrohTransport';
import { getDirectHttpAgents } from '@/utils/proxy/agents';
import type { ClientToServerEvents, ServerToClientEvents } from '@/api/types';
import { createApiSessionSocketStub, createSessionRuntimeActivityHomeStub, resolveApiSessionSocketDefaultAck } from '@/testkit/backends/apiSessionSocketHarness';
import { createAccountEncryptionCurrentnessFixture, createMockSession, createPlainSessionFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { addRestrictedSessionRuntimeCallProof } from './client/transport/restrictedSessionRuntimeCallProof';
import { ApiSessionClient } from './sessionClient';

/** A Home behind a network that can forget the connections of a computer that was paused. */
async function createHomeBehindNetwork(
    closeFeaturesConnection: boolean,
    serveMachineSocket = false,
    readPausedSession?: (pathname: string) => unknown,
) {
    let signedFeatureReads = 0;
    const home = createHttpServer({ keepAliveTimeout: 72_000 }, (request, response) => {
        response.setHeader('content-type', 'application/json');
        const pathname = new URL(request.url ?? '/', 'http://home').pathname;
        if (pathname === '/v1/features' && request.headers.authorization) signedFeatureReads += 1;
        if (closeFeaturesConnection && pathname === '/v1/features') {
            response.setHeader('connection', 'close');
        }
        const body = pathname === '/v1/features' ? {
            features: readPausedSession ? { sharing: { pendingQueueV2: { enabled: true } } } : {},
            capabilities: { session: {
                runtimeActivity: { protocolVersion: 2 }, pendingInput: { protocolVersion: readPausedSession ? 3 : 1 }, publisherAuthority: { protocolVersion: 1 },
            } },
        } : readPausedSession?.(pathname) ?? {};
        response.end(JSON.stringify(body));
    });
    const io = serveMachineSocket
        ? new SocketServer(home, { path: '/v1/updates', pingInterval: 150, pingTimeout: 1_000 })
        : undefined;
    const runUpdates: ExecutionRunMachineActivityV1[] = [];
    let heartbeats = 0;
    io?.on('connection', socket => {
        socket.conn.on('heartbeat', () => { heartbeats += 1; });
        socket.onAny((event, ...args: unknown[]) => {
            if (event === 'execution-run-updated') runUpdates.push(ExecutionRunMachineActivityV1Schema.parse(args[0]));
            const acknowledge = args.at(-1);
            if (typeof acknowledge === 'function') acknowledge({ v: 1, result: 'success', version: 1, revision: 1 });
        });
    });
    await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
    const connections = new Set<{ guest: TcpSocket; home: TcpSocket; forgotten: boolean }>();
    const forgottenRequests: string[] = [];
    const network = createTcpServer({ allowHalfOpen: true }, guest => {
        const connection = { guest, home: connectTcp((home.address() as AddressInfo).port, '127.0.0.1'), forgotten: false };
        connections.add(connection);
        // The computer's own writes are taken, and nothing ever comes back: no data, no close, no reset.
        guest.on('data', data => {
            if (!connection.forgotten) {
                connection.home.write(data);
                return;
            }
            const path = /^GET ([^ ]+) HTTP\/1\.1\r\n/u.exec(data.toString('latin1'))?.[1];
            if (path) forgottenRequests.push(path);
        });
        connection.home.on('data', data => { if (!connection.forgotten) guest.write(data); });
        guest.on('close', () => { connections.delete(connection); connection.home.destroy(); });
        connection.home.on('close', () => { if (!connection.forgotten) guest.destroy(); });
        guest.on('error', () => {});
        connection.home.on('error', () => {});
    });
    await new Promise<void>(resolve => network.listen(0, '127.0.0.1', resolve));
    return {
        url: `http://127.0.0.1:${(network.address() as AddressInfo).port}`,
        forgottenRequests,
        runUpdates,
        heartbeats: () => heartbeats,
        signedFeatureReads: () => signedFeatureReads,
        lose: (how: 'the computer hears it' | 'the computer hears nothing') => {
            for (const connection of connections) {
                if (how === 'the computer hears it') connection.guest.destroy();
                else { connection.forgotten = true; connection.home.destroy(); }
            }
        },
        close: async () => {
            for (const connection of connections) { connection.guest.destroy(); connection.home.destroy(); }
            await Promise.all([
                new Promise(resolve => network.close(resolve)),
                io ? io.close() : new Promise(resolve => home.close(resolve)),
            ]);
        },
    };
}

/** Ensure both clients can select an idle socket from before the simulated pause. */
async function warmHomePools(url: string) {
    await (await fetch(`${url}/v1/features`)).json();
    await axios.get(`${url}/v1/auth/ping`, { headers: { Authorization: 'Bearer test-token' } });
    const agent = getDirectHttpAgents().httpAgent;
    const { hostname, port } = new URL(url);
    const poolKey = agent.getName({ host: hostname, port });
    await vi.waitFor(() => expect(agent.freeSockets[poolKey]?.length).toBeGreaterThan(0));
}

describe('a computer that comes back from a pause', () => {
    const cleanups: Array<() => Promise<unknown>> = [];
    afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });

    it.each([
        { currentStorageState: 'snapshot_complete', mode: 'plain', selectedModel: 'guestbed/fixture' },
        { currentStorageState: 'snapshot_complete', mode: 'e2ee', selectedModel: 'guestbed/fixture-alt' },
        { currentStorageState: 'machine_only', mode: 'plain', selectedModel: 'guestbed/fixture-alt' },
        { currentStorageState: 'hosted', mode: 'plain', selectedModel: 'guestbed/fixture-alt' },
        { currentStorageState: 'hosted', mode: 'e2ee', selectedModel: 'guestbed/fixture-alt', scoped: true },
    ] as const)('settles a selected model before dispatch in $currentStorageState ($mode, $selectedModel)', async (fixture) => {
        const { currentStorageState, mode, selectedModel } = fixture;
        const scoped = 'scoped' in fixture;
        const id = scoped ? 'scoped-selected-model' : 'selected-model';
        const token = scoped ? 'machine-token' : 'test-token';
        const proof = { 'x-fixture-session-proof': 'signed' };
        const machineId = 'machine-1';
        const home = fastify();
        let featuresRead = false;
        home.get('/v1/features', async () => {
            featuresRead = true;
            return { features: {}, capabilities: { session: { publisherAuthority: { protocolVersion: 1 } } } };
        });
        let dividerWrites = 0;
        home.post(`/v2/sessions/${id}/agent-transition/cutover/route-model`, async (request, reply) => {
            if (scoped && (request.headers.authorization !== `Bearer ${token}` || request.headers['x-fixture-session-proof'] !== 'signed')) {
                return reply.code(403).send({ error: 'credential_scope_denied' });
            }
            if (currentStorageState !== 'hosted') return reply.code(400).send({ error: 'invalid-params' });
            dividerWrites++;
            return { success: true, dividerSeq: 1 };
        });
        cleanups.push(() => home.close());
        const serverUrl = await home.listen({ host: '127.0.0.1', port: 0 });
        if (scoped) addRestrictedSessionRuntimeCallProof({ sessionId: id, serverUrl, token, proof });
        const activity = createSessionRuntimeActivityHomeStub({ machineId });
        const socket = createApiSessionSocketStub({
            connected: false,
            emitWithAck: (event, payload) => activity.answer(event, payload) ?? resolveApiSessionSocketDefaultAck(event, payload),
        });
        const metadata = createTestMetadata({ machineId });
        const session = {
            ...(mode === 'plain' ? createPlainSessionFixture({ id, metadata }) : createMockSession({ id, metadata })),
            currentStorageState,
            ...(currentStorageState === 'snapshot_complete' ? { externalLinkedRuntimeBound: true as const } : {}),
        };
        const client = new ApiSessionClient(token, session, {
            transport: {
                serverId: 'selected-model-home',
                serverUrl,
                ...(scoped ? { sessionDetailProof: async () => proof } : {}),
                createSessionSocketTransport: () => ({
                    socket: socket as unknown as Socket<ServerToClientEvents, ClientToServerEvents>,
                    transport: {
                        connect: async () => { socket.connected = true; },
                        disconnect: async () => { socket.connected = false; },
                        destroy: async () => {},
                        isConnected: () => socket.connected,
                        onConnected: () => () => {},
                        onDisconnected: () => () => {},
                        onError: () => () => {},
                    },
                }),
            },
            metadataAuthority: scoped ? { kind: 'shared_editor' } : { kind: 'owner', credentials: { token, encryption: null } },
            localMachineId: machineId,
            durableMutationDeliveryInitiallyActive: false,
        });
        cleanups.unshift(() => client.close());
        await vi.waitFor(() => expect(featuresRead).toBe(true));
        const agentTargetKey = 'agent:happier.agent.opencode/opencode';
        await client.commitRouteModelTransitionDivider('selected-model-input', {
            v: 2,
            kind: 'route_model',
            agentId: 'opencode',
            from: { agentTargetKey, providerConnectionId: null, modelId: 'guestbed/fixture' },
            to: { source: 'native', agentTargetKey, modelId: selectedModel },
        }, new AbortController().signal);
        expect(dividerWrites).toBe(currentStorageState === 'hosted' ? 1 : 0);
    });

    it.each([
        { how: 'the computer hears it', closeFeaturesConnection: false },
        { how: 'the computer hears nothing', closeFeaturesConnection: false },
        { how: 'the computer hears nothing', closeFeaturesConnection: true },
    ] as const)('reconnects a Session when $how (Home closes features connections: $closeFeaturesConnection)', async ({ how, closeFeaturesConnection }) => {
        const network = await createHomeBehindNetwork(closeFeaturesConnection);
        cleanups.push(network.close);
        let connects = 0;
        let onDisconnected: Parameters<ManagedConnectionTransport['onDisconnected']>[0] | undefined;
        const activityHome = createSessionRuntimeActivityHomeStub({ machineId: 'machine-1' });
        const socket = createApiSessionSocketStub({
            connected: false,
            emitWithAck: (event, payload) => activityHome.answer(event, payload) ?? resolveApiSessionSocketDefaultAck(event, payload),
        });
        const client = new ApiSessionClient('test-token', createPlainSessionFixture({
            id: `paused-computer-${how.length}`, metadata: createTestMetadata({ machineId: 'machine-1' }),
        }), {
            transport: {
                serverId: 'paused-computer',
                serverUrl: network.url,
                createSessionSocketTransport: () => ({
                    // The canonical testkit stands in for Socket.IO; every HTTP request is real.
                    socket: socket as unknown as Socket<ServerToClientEvents, ClientToServerEvents>,
                    transport: {
                        connect: async () => { connects += 1; socket.connected = true; },
                        disconnect: async () => { socket.connected = false; },
                        destroy: async () => {},
                        isConnected: () => socket.connected,
                        onConnected: () => () => {},
                        onDisconnected: listener => { onDisconnected = listener; return () => { onDisconnected = undefined; }; },
                        onError: () => () => {},
                    },
                }),
            },
            metadataAuthority: { kind: 'owner', credentials: { token: 'test-token', encryption: null } },
            durableMutationDeliveryInitiallyActive: false,
        });
        cleanups.unshift(() => client.close());
        await vi.waitFor(() => expect(connects).toBe(1), { timeout: 20_000 });
        await vi.waitFor(() => expect(network.signedFeatureReads()).toBe(1));
        await warmHomePools(network.url);

        network.lose(how);
        socket.connected = false;
        onDisconnected?.({ reason: 'ping timeout' });

        await vi.waitFor(() => expect(connects, `Requests on discarded connections: ${JSON.stringify(network.forgottenRequests)}`).toBe(2), { timeout: 15_000, interval: 100 });
        await vi.waitFor(() => expect(network.signedFeatureReads()).toBe(2));
        expect(network.forgottenRequests).toEqual([]);
    }, 60_000);

    it('delivers an input queued during silent loss without a Pending push', async () => {
        const sessionId = 'paused-computer-pending-input';
        const localId = 'input-sent-during-pause';
        const content = 'message sent during the pause';
        const metadata = createTestMetadata({ machineId: 'machine-1' });
        let pendingCount = 0;
        let changesReads = 0;
        const network = await createHomeBehindNetwork(true, false, pathname => {
            if (pathname === `/v2/sessions/${sessionId}`) {
                return { session: createSessionRecordFixture({
                    id: sessionId, encryptionMode: 'plain', metadata: JSON.stringify(metadata),
                    pendingCount, pendingBlockedCount: 0, pendingVersion: pendingCount + 1,
                }) };
            }
            if (pathname === '/v2/changes') {
                // Account catch-up can complete without a change for this Session.
                changesReads += 1;
                return { changes: [], nextCursor: 0, full: false };
            }
            if (pathname === `/v1/sessions/${sessionId}/messages`) return { messages: [] };
            return {};
        });
        cleanups.push(network.close);
        const activityHome = createSessionRuntimeActivityHomeStub({ machineId: 'machine-1' });
        const socket = createApiSessionSocketStub({
            connected: false,
            emitWithAck: (event, payload) => {
                if (event === 'pending-materialize-next' && pendingCount > 0) {
                    return {
                        ok: true, didMaterialize: true, didWrite: false, localId,
                        pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 3,
                        message: {
                            id: null, seq: null, localId, providerAction: 'send', messageRole: 'user',
                            inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' },
                            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: content } } },
                            createdAt: 1, updatedAt: 1, deliveryState: { mode: 'provider', unresolved: true },
                        },
                    };
                }
                if (event === SESSION_PENDING_ADMISSION_SETTLEMENT_EVENT_V1) {
                    const { localId } = SessionPendingAdmissionSettlementRequestV1Schema.parse(payload);
                    return { v: 1, result: { status: 'accepted', localId } };
                }
                return activityHome.answer(event, payload) ?? resolveApiSessionSocketDefaultAck(event, payload);
            },
        });
        let onDisconnected: Parameters<ManagedConnectionTransport['onDisconnected']>[0] | undefined;
        const client = new ApiSessionClient('test-token', createPlainSessionFixture({ id: sessionId, metadata }), {
            authenticatedAccountId: 'paused-computer-account',
            readAccountEncryptionCurrentnessForRead: async () => createAccountEncryptionCurrentnessFixture(),
            transport: {
                serverId: 'paused-computer',
                serverUrl: network.url,
                createSessionSocketTransport: () => ({
                    socket: socket as unknown as Socket<ServerToClientEvents, ClientToServerEvents>,
                    transport: {
                        connect: async () => { socket.connected = true; },
                        disconnect: async () => { socket.connected = false; },
                        destroy: async () => {},
                        isConnected: () => socket.connected,
                        onConnected: () => () => {},
                        onDisconnected: listener => { onDisconnected = listener; return () => { onDisconnected = undefined; }; },
                        onError: () => () => {},
                    },
                }),
            },
            metadataAuthority: { kind: 'owner', credentials: { token: 'test-token', encryption: null } },
            localMachineId: 'machine-1',
            durableMutationDeliveryInitiallyActive: false,
        });
        cleanups.unshift(() => client.close());
        await vi.waitFor(() => expect(changesReads).toBe(1), { timeout: 15_000 });
        await client.refreshSessionSnapshotFromServerRequired({ reason: 'startup-drain' });
        expect(client.getPendingQueueState()).toMatchObject({ pendingCount: 0, pendingVersion: 1 });
        const queue = new MessageQueue2<string>(() => 'default');
        client.onUserMessage(message => { queue.pushImmediate(message.content.text, 'default'); return true; });
        const lifetime = new AbortController();
        let delivered: string | undefined;
        const input = waitForNextPermissionModeMessage({ session: client, messageQueue: queue, abortSignal: lifetime.signal })
            .then(batch => { delivered = batch?.message; });
        try {
            await warmHomePools(network.url);
            network.lose('the computer hears nothing');
            pendingCount = 1;
            socket.connected = false;
            onDisconnected?.({ reason: 'ping timeout' });

            await vi.waitFor(() => expect(changesReads).toBe(2), { timeout: 15_000 });
            await vi.waitFor(() => expect(delivered).toBe(content), { timeout: 3_000 });
            expect(network.forgottenRequests).toEqual([]);
        } finally {
            lifetime.abort();
            await input.catch(() => undefined);
        }
    }, 60_000);

    it('reconnects the daemon Machine after a silent loss on a real WebSocket', async () => {
        const network = await createHomeBehindNetwork(false, true);
        cleanups.push(network.close);
        await runWithServerHttpBaseUrl(network.url, async () => {
            const { installationId } = readOrCreateInstallationIdentitySync();
            const token = 'test-token';
            const home = await prepareDaemonHomeIrohTransport({ runtime: null, profile: { serverUrl: network.url }, token });
            cleanups.unshift(() => home.release());
            const client = new ApiMachineClient(token, {
                id: 'machine-1', encryptionMode: 'plain', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
            }, {
                runtimeId: 'runtime', cliVersion: '0.0.0-test', publicReleaseChannel: 'dev', startupSource: 'manual', serviceManaged: false,
            });
            cleanups.unshift(() => client.shutdown());
            let connects = 0;
            client.connect({
                prepareServerTransportForReconnect: () => home.reacquire(),
                onConnect: () => { connects += 1; },
            });
            await vi.waitFor(() => expect(connects).toBe(1), { timeout: 15_000 });
            await warmHomePools(network.url);
            client.emitExecutionRunSourceUpdated('before-pause');
            const update = (runId: string) => ({ machineId: 'machine-1', installationId, runId });
            await vi.waitFor(() => expect(network.runUpdates).toEqual([update('before-pause')]));

            const heartbeatsAtDelivery = network.heartbeats();
            await vi.waitFor(() => expect(network.heartbeats()).toBeGreaterThanOrEqual(heartbeatsAtDelivery + 2), { timeout: 5_000 });
            const stopObserving = client.onConnectionStateChange(() => {
                if (client.readServerTransportIdentity() !== null) return;
                stopObserving();
                client.emitExecutionRunSourceUpdated('finished-after-disconnect');
            });
            network.lose('the computer hears nothing');
            expect(client.readServerTransportIdentity()).not.toBeNull();
            client.emitExecutionRunSourceUpdated('finished-before-disconnect', 'admitted-run-proof');

            await vi.waitFor(() => expect(connects, `Requests on discarded connections: ${JSON.stringify(network.forgottenRequests)}`)
                .toBe(2), { timeout: 15_000, interval: 100 });
            await vi.waitFor(() => expect(network.runUpdates).toHaveLength(3));
            expect(network.runUpdates.slice(1)).toEqual(expect.arrayContaining([
                { ...update('finished-before-disconnect'), executionAuthorizationToken: 'admitted-run-proof' },
                update('finished-after-disconnect'),
            ]));
            expect(network.forgottenRequests).toEqual([]);
        });
    }, 60_000);
});
