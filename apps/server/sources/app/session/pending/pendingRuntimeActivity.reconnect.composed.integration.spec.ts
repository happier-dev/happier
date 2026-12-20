import { createDeferred } from '@/testkit/createDeferred';
import { randomUUID } from 'node:crypto';
import { Server, type Socket } from 'socket.io';
import { io as connect } from 'socket.io-client';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { AgentSessionRuntime, AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION, V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT, SessionRuntimeActivitySnapshotRequestSchema } from '@happier-dev/protocol/sessions/runtime/activity/transport';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import { decodeBase64 } from 'privacy-kit';

import { auth } from '@/app/auth/auth';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAccountProfileRoute } from '@/app/api/routes/account/registerAccountProfileRoute';
import { registerAuthPingRoute } from '@/app/api/routes/auth/registerAuthPingRoute';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { registerSessionMessageRoutes } from '@/app/api/routes/session/registerSessionMessageRoutes';
import { sessionUpdateHandler } from '@/app/api/socket/sessionUpdateHandler';
import { eventRouter, type ClientConnection } from '@/app/events/eventRouter';
import { resolveSessionProtocolCapabilitiesFeature } from '@/app/features/sessionProtocolCapabilitiesFeature';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { ApiSessionClient } from '../../../../../cli/src/api/session/sessionClient';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '../../../../../cli/src/api/clientCompatibility/cliClientCompatibility';
import { createHostRuntimeActivityProjection } from '../../../../../cli/src/agent/runtime/session/activity/createHostRuntimeActivityProjection';
import { MessageQueue2 } from '../../../../../cli/src/agent/runtime/modeMessageQueue';
import { combinePermissionModeQueuedPrompts, type PermissionModeQueuedPrompt, type PermissionModeQueuedPromptMode } from '../../../../../cli/src/agent/runtime/permissions/queuedPrompt';
import { registerPermissionModeMessageQueueBinding } from '../../../../../cli/src/agent/runtime/permissions/bindModeQueue';
import { createNativeAgentSessionOperations } from '../../../../../cli/src/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { bindSessionProviderInputOutcome, createSessionProviderInputOutcomeBinding } from '../../../../../cli/src/agent/runtime/session/input/providerInputOutcome';
import { waitForNextPermissionModeMessage } from '../../../../../cli/src/agent/runtime/waitForNextPermissionModeMessage';
import { createPlainSessionFixture } from '../../../../../cli/src/testkit/backends/sessionFixtures';
import { createTestMetadata } from '../../../../../cli/src/testkit/backends/sessionMetadata';

let harness: LightSqliteHarness;
beforeAll(async () => {
    const setupStarted = performance.now();
    harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-pending-activity-reconnect-', initAuth: true,
        observeSetup: phase => process.stderr.write(`[f6-sqlite] ${phase} after ${Math.round(performance.now() - setupStarted)}ms\n`),
        env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', AUTH_REQUIRED_LOGIN_PROVIDERS: '' } });
}, 120_000);
afterAll(async () => { await harness?.close(); });

it('republishes settled Idle after a second publisher loss and delivers the next input once', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const machineId = randomUUID();
    const metadata = createTestMetadata({ machineId });
    await db.machine.create({ data: { id: machineId, accountId: owner.id, installationId: randomUUID(),
        metadata: encodePlainMachineStoredContent({}), dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } },
        operationProtocolCapabilitiesRevision: 1 } });
    const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(),
        metadata: JSON.stringify(metadata), encryptionMode: 'plain' } });
    const sessionId = session.id;
    await db.accessKey.create({ data: { accountId: owner.id, machineId, sessionId, data: 'opaque' } });
    const token = await auth.createToken(owner.id, undefined, { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } });
    const homeId = await getOrCreateServerIdentityId();
    const features = FeaturesResponseSchema.parse({ features: {}, capabilities: {
        ...resolveSessionProtocolCapabilitiesFeature().capabilities,
        serverIdentity: { serverIdentityId: homeId },
        encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain' },
    } });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    app.get('/v1/features', async () => features);
    registerAuthPingRoute(app);
    registerAccountProfileRoute(app);
    registerAccountEncryptionRoutes(app);
    registerSessionListingRoutes(app);
    registerSessionMessageRoutes(app);
    sessionPendingRoutes(app);

    const sockets = new Server(app.server, { path: '/v1/updates', transports: ['websocket'] });
    const presence = createSessionPublisherPresence();
    const disconnects: Promise<unknown>[] = [];
    const connections = [
        createDeferred<Socket>(),
        createDeferred<Socket>(),
        createDeferred<Socket>(),
    ] as const;
    const allowFirstReconnect = createDeferred<void>();
    const allowSecondReconnect = createDeferred<void>();
    const lostIdle = createDeferred<void>();
    // Keep each reconnect behind its predecessor's committed disconnect transition.
    const reconnectGates = [undefined, allowFirstReconnect.promise, allowSecondReconnect.promise];
    let connectionCount = 0;
    sockets.use((_socket, next) => {
        const gate = reconnectGates[connectionCount];
        if (gate) void gate.then(() => next());
        else next();
    });
    sockets.on('connection', socket => {
        const connectionIndex = connectionCount++;
        // Socket authentication is the fixture boundary. The publisher, disconnect,
        // SQLite Activity projection and Pending claim handlers run on every socket.
        Object.assign(socket.data, { userId: owner.id, clientType: 'session-scoped', sessionId, machineId,
            authAuthority: 'present_user' });
        const connection: ClientConnection = { connectionType: 'session-scoped', socket, userId: owner.id, sessionId };
        eventRouter.addConnection(owner.id, connection);
        sessionUpdateHandler(owner.id, socket, connection, { presence, binding: { accountId: owner.id, machineId, sessionId } });
        socket.on('disconnect', () => {
            eventRouter.removeConnection(owner.id, connection);
            disconnects.push(presence.forgetDisconnectedPublisher({ socket }));
        });
        if (connectionIndex === 0) {
            socket.use(([event, payload], next) => {
                if (event === SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT
                    && SessionRuntimeActivitySnapshotRequestSchema.parse(payload).snapshot.state === 'idle') {
                    // Fail before Home writes Idle, through a real Engine.IO transport close.
                    socket.conn.close();
                    lostIdle.resolve();
                    return;
                }
                next();
            });
        }
        connections[connectionIndex]?.resolve(socket);
    });

    const abort = new AbortController();
    let client: ApiSessionClient | undefined;
    let activity: ReturnType<typeof createHostRuntimeActivityProjection> | undefined;
    try {
        const url = await app.listen({ host: '127.0.0.1', port: 0 });
        const runner = new ApiSessionClient(token, createPlainSessionFixture({ id: sessionId, metadata,
            pendingCount: 0, pendingVersion: 0 }), {
            localMachineId: machineId, durableMutationDeliveryInitiallyActive: true,
            metadataAuthority: { kind: 'owner', credentials: { token, encryption: null } },
            transport: { serverId: homeId, serverUrl: url, createSessionSocketTransport: () => {
                const socket = connect(url, { path: '/v1/updates', transports: ['websocket'], autoConnect: false, reconnection: false });
                return { socket, transport: createSocketTransportAdapter(socket) };
            } },
        });
        client = runner;
        const projection = createHostRuntimeActivityProjection({ sessionId, agentRuntimeApplicability: 'supported',
            enqueueRegisteredSessionStateFieldMutation: mutation => runner.enqueueRegisteredSessionStateFieldMutation(mutation) });
        activity = projection;
        const agent = projection.bindAgentRuntime({ applicability: 'supported' });
        const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
            mode => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts });
        registerPermissionModeMessageQueueBinding({ session: runner, queue,
            getCurrentPermissionMode: () => 'default', setCurrentPermissionMode: () => {} });
        const signedHeaders = { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), authorization: `Bearer ${token}` };
        const readActivity = async () => {
            const response = await app.inject({
                method: 'GET', url: `/v2/sessions/${sessionId}?projection=${SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION}`,
                headers: signedHeaders,
            });
            expect(response.statusCode, response.body).toBe(200);
            const { session: view } = V2SessionByIdResponseSchema.parse(response.json());
            const { runtimeActivityState, runtimeActivityRevision, pendingCount } = view;
            if (runtimeActivityRevision === undefined) throw new Error('Home omitted the Activity revision');
            return { runtimeActivityState, runtimeActivityRevision, pendingCount };
        };
        const waitForReplayedIdle = async (afterRevision: number, phase: string) => {
            try {
                await vi.waitFor(() => {
                    const tail = runner.readRuntimeActivitySnapshotTail();
                    expect(tail.custody, phase).toBeNull();
                    expect(tail.settlement?.desiredValue, phase).toEqual({ state: 'idle', activeCount: 0 });
                    expect(tail.settlement?.committedRevision, phase).toBeGreaterThan(afterRevision);
                }, { timeout: 15_000 });
            } catch (error) {
                const home = await readActivity();
                throw new Error(`${phase} did not settle Idle after revision ${afterRevision}. Home reports ${home.runtimeActivityState} at revision ${home.runtimeActivityRevision}.`, { cause: error });
            }
            const recovered = await readActivity();
            expect(recovered).toMatchObject({ runtimeActivityState: 'idle', pendingCount: 0 });
            expect(recovered.runtimeActivityRevision).toBe(runner.readRuntimeActivitySnapshotTail().settlement?.committedRevision);
            return recovered;
        };

        const first = await connections[0].promise;
        await agent.observeEvent({ kind: 'runtime-activity-snapshot', sessionId, sequence: 1,
            emittedAtMs: Date.now(), state: 'active', activeCount: 1 });
        const before = await readActivity();
        expect(before).toMatchObject({ runtimeActivityState: 'active', pendingCount: 0 });
        const completed = agent.observeEvent({ kind: 'runtime-activity-snapshot', sessionId, sequence: 2,
            emittedAtMs: Date.now(), state: 'idle', activeCount: 0 });
        void completed.catch(() => undefined);
        await lostIdle.promise;
        await Promise.all(disconnects);
        const firstLoss = await readActivity();
        expect(firstLoss.runtimeActivityState).toBe('unknown');
        expect(firstLoss.runtimeActivityRevision).toBeGreaterThan(before.runtimeActivityRevision);

        allowFirstReconnect.resolve();
        const second = await connections[1].promise;
        const firstRecovery = await waitForReplayedIdle(firstLoss.runtimeActivityRevision, 'first publisher reconnect');
        await completed;

        // This time there is no queued Activity write or new Agent observation to replay.
        const secondDisconnected = createDeferred<void>();
        second.once('disconnect', () => secondDisconnected.resolve());
        second.conn.close();
        await secondDisconnected.promise;
        await Promise.all(disconnects);
        const secondLoss = await readActivity();
        expect(secondLoss.runtimeActivityState).toBe('unknown');
        expect(secondLoss.runtimeActivityRevision).toBeGreaterThan(firstRecovery.runtimeActivityRevision);

        allowSecondReconnect.resolve();
        const third = await connections[2].promise;
        expect(new Set([first.id, second.id, third.id]).size).toBe(3);
        const secondRecovery = await waitForReplayedIdle(secondLoss.runtimeActivityRevision, 'second publisher reconnect');

        let nextPrompt: PermissionModeQueuedPrompt | undefined;
        const wait = waitForNextPermissionModeMessage({ session: runner, messageQueue: queue, abortSignal: abort.signal,
            pendingQueueDeliveryTiming: 'after_runtime_idle' }).then(input => {
                nextPrompt = input?.message;
                return input;
            });
        void wait.catch(() => undefined);
        const localId = randomUUID();
        const text = 'Distinct input sent after the second publisher reconnect';
        const queued = await app.inject({ method: 'POST', url: `/v2/sessions/${sessionId}/pending`,
            headers: signedHeaders, payload: { localId, requestedAction: { v: 1, kind: 'enqueue' },
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text } } } } });
        expect(queued.statusCode, queued.body).toBe(200);
        expect(queued.json()).toMatchObject({ didWrite: true, pending: { localId } });
        await vi.waitFor(() => expect(nextPrompt).toMatchObject({ text, localId }), { timeout: 15_000 });
        const input = await wait;
        if (!input) throw new Error('Pending input never reached the provider queue');

        const turnId = randomUUID();
        let publish: ((event: AgentSessionRuntimeEvent) => void) | undefined;
        let sequence = 0;
        const send = vi.fn<AgentSessionRuntime['send']>(async request => {
            expect(request.inputIds).toEqual([localId]);
            expect(request.input.text).toBe(text);
            expect(request.delivery).toEqual({ kind: 'newTurn', turnId });
            publish?.({ kind: 'input-accepted', sessionId, inputIds: request.inputIds,
                delivery: request.delivery, sequence: ++sequence, emittedAtMs: Date.now() });
            return { status: 'admitted' };
        });
        const provider: AgentSessionRuntime = {
            send,
            watch(listener) { publish = listener; return { dispose() { publish = undefined; } }; },
            dispose() {},
        };
        const runtime = createNativeAgentSessionOperations(provider, sessionId, undefined, undefined, undefined, undefined, undefined, {
            context: { signal: abort.signal } as AgentSessionRuntimeContext, cwd: '/tmp/project', connectedAccounts: [],
            capabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
            cancellation: { declared: false }, configuration: { declared: false }, compaction: { capability: null },
        });
        const outcomes = createSessionProviderInputOutcomeBinding({ getTarget: () => runner });
        let providerSettlement: Promise<void> | undefined;
        outcomes.registerProviderAcceptedEffect(localId, settlement => { providerSettlement = settlement; });
        const unbind = bindSessionProviderInputOutcome({ runtime, observe: outcomes.observeProviderInputOutcome,
            wakePendingMaterialization: () => runner.wakePendingMaterialization() });
        try {
            await runner.enqueueSessionTurnMutation({ v: 1, action: 'begin', sessionId, turnId,
                startingInputId: localId, mutationId: randomUUID(), observedAt: Date.now() });
            await runner.awaitTurnPublication(turnId, abort.signal);
            runner.markPendingProviderInputDispatched([localId]);
            await runtime.sendTurnPrompt(input.message.text, { localId: input.message.localId, turnId });
            expect(providerSettlement).toBeDefined();
            await providerSettlement;
            expect(send).toHaveBeenCalledOnce();
            expect(await readActivity()).toEqual({ ...secondRecovery, pendingCount: 0 });
            expect(connectionCount).toBe(3);
            expect(await db.sessionPendingMessage.count({ where: { sessionId, localId } })).toBe(0);
            expect(await db.sessionMessage.count({ where: { sessionId, localId } })).toBe(1);
        } finally {
            unbind();
            await runtime.resetOrDisposeRuntime();
        }
    } finally {
        abort.abort();
        allowFirstReconnect.resolve();
        allowSecondReconnect.resolve();
        activity?.dispose();
        await client?.close();
        await sockets.close();
        await Promise.all(disconnects);
        await app.close();
    }
});
