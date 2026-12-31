import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import type { Socket } from 'socket.io-client';
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from 'vitest';

import { transitionSessionArchiveStateInTx } from '../../../server/sources/app/session/archive/transitionSessionArchiveStateInTx';
import { createSessionPublisherPresence } from '../../../server/sources/app/presence/sessionPublisherPresence';
import { materializeNextPendingMessage } from '../../../server/sources/app/session/pending/materializeNextPendingMessage';
import { resolveAcceptedPendingDelivery } from '../../../server/sources/app/session/pending/pendingMessageService';
import { PENDING_INPUT_PROTOCOL_VERSION_V5 } from '@happier-dev/protocol/clientCompatibility/primitives';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { buildSessionMetadataEnvelopeCreateFields } from '../../../cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createTestMetadata } from '../../../cli/src/testkit/backends/sessionMetadata';
import { machinesRoutes } from '../../../server/sources/app/api/routes/machines/machinesRoutes';
import { createAuthenticatedTestApp } from '../../../server/sources/app/api/testkit/sqliteFastify';
import { sessionPendingRoutes } from '../../../server/sources/app/api/routes/session/pendingRoutes';
import { registerSessionMessageRoutes } from '../../../server/sources/app/api/routes/session/registerSessionMessageRoutes';
import { inTx } from '../../../server/sources/storage/inTx';
import { db } from '../../../server/sources/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '../../../server/sources/testkit/lightSqliteHarness';
import { getPendingMessageVisualState } from '@/components/sessions/pending/pendingMessageVisualState';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { serveAccountHomes, type ServedHomeRequest } from '@/dev/testkit/harness/actionHomesHttpHarness';
import {
    configureConnectedServerSocketBoundary,
    installDisconnectedServerSocketBoundary,
    settleInitialHomeReadsForTest,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { loadPendingOutboxForSession, removePendingOutboxMessage, savePendingOutboxMessage } from '@/sync/domains/state/pendingOutboxPersistence';

const originalHomeIdentity = 'srv_01234567890123456789012345678901';
let database: LightSqliteHarness;
beforeAll(async () => {
    database = await createLightSqliteHarness({ tempDirPrefix: 'happier-pending-offline-', initAuth: true, initEncrypt: true,
        env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_SERVER_IDENTITY_ID: originalHomeIdentity } });
});
afterAll(async () => { if (database) await database.close(); });

async function openHome() {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const anotherAccount = await db.account.create({ data: { encryptionMode: 'plain' } });
    const machineMetadata = {
        host: 'outbox', platform: 'linux', happyCliVersion: 'test', homeDir: tmpdir(), happyHomeDir: tmpdir(),
    };
    const installationId = randomUUID();
    const machine = await db.machine.create({ data: {
        accountId: owner.id, id: randomUUID(), active: true, lastActiveAt: new Date(), installationId,
        metadata: encodePlainMachineStoredContent(machineMetadata),
        dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
        operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2, 3] } },
    } });
    const metadata = createTestMetadata({ machineId: machine.id, path: tmpdir() });
    const stored = buildSessionMetadataEnvelopeCreateFields({
        writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
        credentials: { token: 'unused', encryption: null }, accountEncryptionMode: 'plain', storedContentMode: 'plain',
        metadata, agentState: null,
    });
    const row = await db.session.create({ data: {
        accountId: owner.id, tag: randomUUID(), active: true, lastActiveAt: new Date(), encryptionMode: 'plain',
        metadataLayoutVersion: stored.metadataLayoutVersion, metadata: stored.sharedMetadata.ciphertext,
        ownerMetadata: JSON.stringify(stored.ownerMetadata), agentState: stored.agentState,
    } });
    const sessionId = row.id;
    await db.accessKey.create({ data: { accountId: owner.id, sessionId, machineId: machine.id, data: 'test-key' } });
    await db.session.update({ where: { id: sessionId }, data: { runtimeMachineTarget: {
        homeId: originalHomeIdentity, accountId: owner.id, sessionId, machineId: machine.id, installationId,
    } } });
    const sessionPath = `/v2/sessions/${sessionId}`;
    const pendingPath = `${sessionPath}/pending`;
    const transcriptLookupPath = `${sessionPath}/messages/by-local-id/`;
    const snapshot = createSessionFixture({ id: sessionId, ownerAccountId: owner.id,
        metadata: { path: metadata.path, host: metadata.host, homeDir: metadata.homeDir, machineId: machine.id }, active: true, activeAt: row.lastActiveAt.getTime(),
        pendingVersion: 0, pendingCount: 0 });
    const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user', signIn: 'new' });
    const app = createAuthenticatedTestApp({ authentication: 'real' });
    sessionPendingRoutes(app);
    registerSessionMessageRoutes(app);
    machinesRoutes(app);
    await app.ready();
    onTestFinished(() => app.close());
    let socket: Socket | undefined;
    let socketReachable = true;
    const socketBoundary = installDisconnectedServerSocketBoundary(peer => {
        configureConnectedServerSocketBoundary(peer);
        if (typeof peer.auth === 'object' && peer.auth.clientPurpose === 'sync') {
            socket = peer;
            const connect = peer.connect;
            peer.connect = () => socketReachable ? connect.call(peer) : peer;
        }
    });
    onTestFinished(socketBoundary.dispose);
    let link: 'up' | 'down' | 'lose_ack' = 'up';
    let pendingPostFailure: number | null = null;
    let pendingReadsAvailable = false;
    let pendingReadsBlocked = false;
    let pendingReadStatus: number | null = null;
    let withdrawRouteAvailable = true;
    const acceptedBodies: unknown[] = [];
    const enqueueRefusals: string[] = [];
    const transcriptLookups: (number | 'disconnected')[] = [];
    let transcriptLinksAvailable = true;
    let pendingPostGate: { entered: ReturnType<typeof createDeferred<void>>;
        release: ReturnType<typeof createDeferred<void>>; fail: boolean; reachesHome: boolean } | undefined;
    const injectHome = async (request: ServedHomeRequest) => {
        const response = await app.inject({
            method: request.method as 'GET' | 'POST' | 'DELETE' | 'PATCH' | 'PUT',
            url: request.url.pathname + request.url.search,
            headers: Object.fromEntries(request.headers),
            ...(request.body === undefined ? {} : { payload: JSON.stringify(request.body) }),
        });
        return response;
    };
    const homes = await serveAccountHomes({
        homes: [
            { key: 'other', serverUrl: `https://${anotherAccount.id}.other-outbox.test`, accountId: anotherAccount.id, currentAccount: true },
            { key: 'original', serverUrl: `https://${owner.id}.outbox.test`, accountId: owner.id, currentAccount: true,
                serverIdentityId: originalHomeIdentity,
                credentials: { token }, settings: { sessionMessageSendMode: 'server_pending', sessionInactiveResumePolicy: 'manual' } },
        ],
        route: async request => {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') {
                const features = createRootLayoutFeaturesResponse();
                if (request.home === 'original') features.capabilities.serverIdentity = { serverIdentityId: originalHomeIdentity };
                features.capabilities.session.pendingInput = { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V5 };
                return Response.json(features);
            }
            if (request.path === sessionPath && request.accountId === owner.id) {
                return Response.json(createPlainSessionByIdResponseFixture(snapshot));
            }
            if (request.home === 'original' && request.path.startsWith(transcriptLookupPath)) {
                if (!transcriptLinksAvailable) {
                    transcriptLookups.push('disconnected');
                    throw new TypeError('Failed to fetch');
                }
                const response = await injectHome(request);
                transcriptLookups.push(response.statusCode);
                return new Response(response.body || null, { status: response.statusCode, headers: { 'Content-Type': 'application/json' } });
            }
            if (request.path === pendingPath || request.path.startsWith(`${pendingPath}/`)) {
                if (request.method === 'GET' ? pendingReadsBlocked || link === 'down' && !pendingReadsAvailable : link === 'down') {
                    throw new TypeError('Failed to fetch');
                }
                if (request.method === 'GET' && request.path === pendingPath && pendingReadStatus !== null) {
                    return Response.json({}, { status: pendingReadStatus });
                }
                if (!withdrawRouteAvailable && request.method === 'POST' && request.path.endsWith('/withdraw')) {
                    return Response.json({ error: 'Not found', path: request.path, method: request.method }, { status: 404 });
                }
                if (link === 'up' && request.method === 'POST' && request.path === pendingPath && pendingPostGate) {
                    const gate = pendingPostGate;
                    pendingPostGate = undefined;
                    if (gate.reachesHome) {
                        expect((await injectHome(request)).statusCode).toBe(200);
                        acceptedBodies.push(request.body);
                    }
                    gate.entered.resolve();
                    await new Promise<void>((resolve, reject) => {
                        void gate.release.promise.then(resolve);
                        request.signal?.addEventListener('abort', () => reject(new TypeError('Failed to fetch')), { once: true });
                    });
                    if (gate.fail) throw new TypeError('Failed to fetch');
                }
                if (request.method === 'POST' && request.path.startsWith(pendingPath) && pendingPostFailure !== null) {
                    return Response.json({ error: 'machine_reach_denied' }, { status: pendingPostFailure });
                }
                const response = await injectHome(request);
                if (request.method === 'POST' && request.path === pendingPath && response.statusCode >= 400) {
                    const { code } = response.json<{ code?: string }>();
                    if (code) enqueueRefusals.push(code);
                }
                if (request.method === 'POST' && request.path === pendingPath && response.statusCode === 200) {
                    acceptedBodies.push(request.body);
                    if (link === 'lose_ack') {
                        link = 'down';
                        throw new TypeError('Failed to fetch');
                    }
                }
                return new Response(response.body || null, { status: response.statusCode, headers: { 'Content-Type': 'application/json' } });
            }
            if (request.home === 'original' && /^\/v[123]\/machines(?:\/|$)/.test(request.path)) {
                const response = await injectHome(request);
                return new Response(response.body || null, { status: response.statusCode, headers: { 'Content-Type': 'application/json' } });
            }
            return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method, headers: request.headers,
                ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) }) ?? undefined;
        },
    });
    onTestFinished(homes.dispose);
    const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    setRuntimeFetch(homes.fetch);
    await settleInitialHomeReadsForTest();
    const { sync } = await import('@/sync/sync');
    const { apiSocket } = await import('@/sync/api/session/apiSocket');
    const { storage } = await import('@/sync/domains/state/storage');
    const connection = await import('@/sync/runtime/orchestration/connectionManager');
    const runtime = await import('@/sync/domains/server/serverRuntime');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const scope = { serverId: homes.homes.original!.id, accountId: owner.id };
    storage.getState().applySessions([{ ...snapshot, serverId: scope.serverId }]);
    await publishMachineInventoryForTest(scope, [createMachineFixture({
        id: machine.id, active: true, activeAt: Date.now(), installationId, metadata: machineMetadata,
        storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
        access: { custodian: { accountId: owner.id, displayName: 'Machine owner' }, role: 'manage',
            resourceMode: 'plain', accessState: 'ready', effectiveAccessClass: 'restricted', sessionStart: 'scoped' },
    })]);
    const localId = randomUUID();
    const send = async (submissionLocalId = localId, text = 'keep this message', recipient?: { kind: 'execution_run'; runId: string }) => {
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the signed-in Home Account');
        const result = await sync.submitMessage(sessionId, text, undefined, undefined, {
            serverId: scope.serverId, accountLifetime, localId: submissionLocalId,
            ...(recipient ? { recipient } : {}),
        });
        expect(result).toMatchObject({ localId: submissionLocalId, persistence: 'pending' });
    };
    const visualState = () => {
        const message = storage.getState().sessionPending[sessionId]?.messages.find(message => message.localId === localId);
        return message && getPendingMessageVisualState(message);
    };
    return {
        sessionId, localId, sync, send, scope, connection, homes,
        runRecipient: { kind: 'execution_run' as const, runId: randomUUID() },
        allowPendingReads() { pendingReadsAvailable = true; },
        blockPendingReads() { pendingReadsBlocked = true; },
        failPendingReads(status: number) { pendingReadStatus = status; },
        useReleasedWithdrawRoutes() { withdrawRouteAvailable = false; },
        deletes: () => homes.httpRequests.filter(request => request.path.startsWith(pendingPath) && request.method === 'DELETE'),
        acceptedBodies, enqueueRefusals, transcriptLookups,
        setTranscriptLink(available: boolean) { transcriptLinksAvailable = available; },
        archive: () => inTx(tx => transitionSessionArchiveStateInTx({ tx, sessionId, accountId: owner.id,
            wasArchived: false, archivedAt: new Date() })),
        delivered: () => db.sessionMessage.count({ where: { sessionId, localId } }),
        activeScope: () => captureActiveServerAccountScopeLifetime()?.scope ?? null,
        holdNextPost(fail = false, reachesHome = false) {
            const entered = createDeferred<void>();
            const release = createDeferred<void>();
            onTestFinished(() => release.resolve());
            pendingPostGate = { entered, release, fail, reachesHome };
            return { entered: entered.promise, release: () => release.resolve() };
        },
        async settleAtHome(expectedLocalIds: readonly string[] = [localId]) {
            const binding = { accountId: owner.id, machineId: machine.id, sessionId };
            const publisher = await createSessionPublisherPresence().registerPublisher({ socket: {}, binding,
                completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
            if (publisher.status !== 'registered') throw new Error('Expected the Home to register the Session publisher');
            const publisherAuthority = { ...binding, committedFence: publisher.committedFence };
            const take = () => materializeNextPendingMessage({ actorUserId: owner.id, sessionId, publisherAuthority,
                deliveryTiming: 'after_foreground_ready', deliveryState: 'provider', foregroundState: 'ready' });
            for (const expectedLocalId of expectedLocalIds) {
                await expect(take()).resolves.toMatchObject({
                    ok: true, didMaterialize: true, message: { localId: expectedLocalId },
                });
                await expect(resolveAcceptedPendingDelivery({
                    actorUserId: owner.id, sessionId, localId: expectedLocalId, publisherAuthority,
                })).resolves.toMatchObject({ ok: true });
                expect(await db.sessionMessage.count({ where: { sessionId, localId: expectedLocalId } })).toBe(1);
            }
            await expect(take()).resolves.toMatchObject({ ok: true, didMaterialize: false });
        },
        async changeAccount() { await homes.switchAccount('original', anotherAccount.id); },
        async signOut() {
            const serverUrl = homes.homes.original!.serverUrl;
            expect(await TokenStorage.removeCredentialsForServerUrl(serverUrl, {
                serverId: scope.serverId, expectedCredentials: { token }, deliberateSignOut: true,
            })).toBe(true);
            await connection.switchConnectionToActiveServer();
        },
        rows: () => db.sessionPendingMessage.findMany({ where: { sessionId }, select: { localId: true } }),
        queuedRows: () => db.sessionPendingMessage.findMany({
            where: { sessionId, status: 'queued' }, select: { localId: true },
        }),
        outbox: () => loadPendingOutboxForSession(sessionId, scope),
        writes: () => homes.httpRequests.filter(request => request.path === pendingPath && request.method === 'POST'),
        status: () => visualState()?.kind,
        reason: () => visualState()?.deliveryBlockedPresentation?.labelKey,
        disconnect(mode: 'down' | 'lose_ack' = 'down') {
            link = mode;
            socketReachable = false;
            if (socket?.connected) {
                socket.connected = false;
                for (const listener of socket.listeners('disconnect')) listener('transport close');
            }
        },
        async reconnect(coldOpen = false) {
            let connected = false;
            const onConnected = () => {
                link = 'up';
                connected = true;
            };
            const unsubscribe = coldOpen
                ? apiSocket.onStatusChange(status => { if (status === 'connected') onConnected(); })
                : apiSocket.onReconnected(onConnected);
            try {
                socketReachable = true;
                // The supervisor owns redial after it retires a timed-out Socket.IO peer.
                if (socket?.listeners('connect').length) socket.connect();
                await vi.waitFor(() => expect(connected).toBe(true), { timeout: 33_000 });
            } finally {
                unsubscribe();
            }
        },
        restoreLink() { link = 'up'; },
        failPendingPosts(status: number | null) { pendingPostFailure = status; },
        async changeHome() {
            await runtime.setActiveServer({ serverId: homes.homes.other!.profileId });
            await connection.switchConnectionToActiveServer();
        },
    };
}

function controlRetryClock() {
    // Let SQLite and IndexedDB perform their real asynchronous I/O.
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    onTestFinished(() => { vi.useRealTimers(); });
}

async function drainReconnectReads() {
    // Reconnect also restarts the singleton Account queues. Drain those reads before dropping their clock.
    let readsSettled = false;
    const settling = settleInitialHomeReadsForTest().then(() => { readsSettled = true; });
    await vi.waitFor(() => expect(readsSettled).toBe(true), { timeout: 10_000 });
    await settling;
}

const backoffsBeforeFinalAttempt = [1_250, 2_250, 4_250, 8_250, 16_250];
async function elapseRetryBackoffs(outage: 'short' | 'long' = 'long') {
    const intervals = outage === 'short' ? backoffsBeforeFinalAttempt : [...backoffsBeforeFinalAttempt, 30_250, 60_000];
    for (const interval of intervals) await vi.advanceTimersByTimeAsync(interval);
}

it('queues one message through the online composer control', async () => {
    const home = await openHome();
    await home.send();
    expect(await home.rows()).toEqual([{ localId: home.localId }]);
    expect(await home.outbox()).toEqual([]);
    await home.settleAtHome();
});

it.each(['short', 'long', 'ack lost'] as const)('settles one original send at reconnect (%s)', async (outage) => {
    const home = await openHome();
    controlRetryClock();
    // In the lost-response case, the next successful mutation must replay the original submission.
    if (outage === 'ack lost') home.blockPendingReads();
    home.disconnect(outage === 'ack lost' ? 'lose_ack' : 'down');
    await home.send();
    expect(await home.rows()).toEqual(outage === 'ack lost' ? [{ localId: home.localId }] : []);
    expect(home.status()).toBe('send_unconfirmed');
    if (outage === 'ack lost') expect(home.acceptedBodies).toHaveLength(1);
    await elapseRetryBackoffs(outage === 'short' ? 'short' : 'long');
    expect.soft(home.status()).toBe('send_unconfirmed');

    await home.reconnect();
    await vi.advanceTimersByTimeAsync(0);
    // Link recovery should wake this operation ahead of its sleeping retry.
    await vi.waitFor(async () => {
        expect(await home.outbox()).toEqual([]);
    }, { timeout: 500 });
    expect(await home.rows()).toEqual([{ localId: home.localId }]);
    expect(home.status()).not.toBe('send_failed');
    if (outage === 'ack lost') {
        expect(home.acceptedBodies).toEqual([home.acceptedBodies[0], home.acceptedBodies[0]]);
    } else {
        expect(home.acceptedBodies).toHaveLength(1);
    }
    await home.settleAtHome();
});

it('restores a waiting message after closing and reopening the Account', async () => {
    const home = await openHome();
    home.disconnect();
    await home.send();
    await home.connection.disconnectActiveServerConnection();
    expect(await home.outbox()).toEqual([expect.objectContaining({ localId: home.localId })]);
    home.allowPendingReads();
    await home.homes.restoreActiveConnection();
    await home.sync.fetchPendingMessages(home.sessionId, home.scope);
    expect(home.status()).toBe('send_unconfirmed');
    await home.reconnect(true);
    await vi.waitFor(async () => {
        expect(await home.rows()).toEqual([{ localId: home.localId }]);
        expect(await home.outbox()).toEqual([]);
    }, { timeout: 5_000 });
    await home.settleAtHome();
});

it.each(['before admission', 'ack lost'] as const)('settles an offline removal on reconnect (%s)', async (outage) => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect(outage === 'ack lost' ? 'lose_ack' : 'down');
    await home.send();
    expect(await home.rows()).toEqual(outage === 'ack lost' ? [{ localId: home.localId }] : []);

    const withdrawal = await home.sync.withdrawPendingMessage(home.sessionId, home.localId, {
        serverId: home.scope.serverId,
    }).catch(() => undefined);
    expect(withdrawal).not.toBe('removed');
    expect(home.status()).toBeDefined();
    expect.soft(await home.outbox()).toEqual([expect.objectContaining({ localId: home.localId, operation: 'cancel' })]);

    await home.reconnect();
    if (outage === 'ack lost') {
        await vi.waitFor(async () => expect(await home.outbox()).toEqual([]), { timeout: 500 });
        expect(home.status()).toBeUndefined();
    } else {
        await vi.waitFor(async () => expect(await home.outbox()).toEqual([]), { timeout: 500 });
        expect(home.status()).toBeUndefined();
    }
    expect(await home.queuedRows()).toEqual([]);
    await home.settleAtHome([]);
});

it('keeps the original send waiting when manual Retry also loses transport', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.send();
    await expect(home.sync.retryPendingMessageSend(home.sessionId, home.localId, {
        serverId: home.scope.serverId,
    })).resolves.toBe(true);
    expect(await home.outbox()).toEqual([expect.objectContaining({ localId: home.localId, operation: 'enqueue' })]);
    expect(home.status()).toBe('send_unconfirmed');
    expect(await home.rows()).toEqual([]);

    await home.reconnect();
    await vi.waitFor(async () => {
        expect(await home.outbox()).toEqual([]);
        expect(await home.rows()).toEqual([{ localId: home.localId }]);
    }, { timeout: 500 });
    await home.settleAtHome();
});

it('parks repeated Home 503s as Waiting and wakes on endpoint-online without a socket reconnect', async () => {
    const home = await openHome();
    controlRetryClock();
    home.failPendingPosts(503);
    await home.send();
    await elapseRetryBackoffs();
    expect(home.status()).toBe('send_unconfirmed');
    const attempts = home.writes().length;
    expect(attempts).toBeGreaterThan(1);
    expect(attempts).toBeLessThanOrEqual(7);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(home.writes()).toHaveLength(attempts);

    home.failPendingPosts(null);
    home.sync.onEndpointOnline();
    await vi.waitFor(async () => expect(await home.outbox()).toEqual([]), { timeout: 500 });
    expect(home.acceptedBodies).toHaveLength(1);
    await home.settleAtHome();
});

it('fails a never-arrived replay after a plain Home refusal and does not replay it from Pending', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.send();
    home.restoreLink();
    home.failPendingPosts(403);

    await home.reconnect();
    await vi.waitFor(() => expect(home.status()).toBe('send_failed'), { timeout: 500 });
    expect(home.transcriptLookups).toEqual([404]);
    const writesAfterRefusal = home.writes().length;
    expect(writesAfterRefusal).toBeGreaterThan(0);
    await home.sync.fetchPendingMessages(home.sessionId, home.scope);
    expect(home.status()).toBe('send_failed');
    expect(home.writes()).toHaveLength(writesAfterRefusal);
    expect(await home.outbox()).toHaveLength(1);
});

it('settles a replay refused plainly when the first send is already in the transcript', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect('lose_ack');
    await home.send();
    await home.settleAtHome();
    home.restoreLink();
    home.failPendingPosts(403);

    await home.reconnect();
    await vi.waitFor(async () => expect(await home.outbox()).toEqual([]), { timeout: 500 });
    expect(home.transcriptLookups).toEqual([200]);
    expect(home.writes()).toHaveLength(2);
    expect(home.status()).toBeUndefined();
    expect(await home.delivered()).toBe(1);
});

it('keeps a plain refusal Waiting when the arrival check is unreadable', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.send();
    home.restoreLink();
    home.setTranscriptLink(false);
    home.failPendingPosts(403);

    await home.reconnect();
    await vi.waitFor(() => expect(home.transcriptLookups).toEqual(['disconnected']), { timeout: 500 });
    expect(home.status()).toBe('send_unconfirmed');
    expect(await home.outbox()).toHaveLength(1);
});

it('fails a Run replay on an unsupported Home without an arrival read', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.send();
    const original = (await home.outbox())[0]!;
    const body = JSON.parse(original.request.body) as Record<string, unknown>;
    await removePendingOutboxMessage(home.sessionId, home.localId, home.scope, 'enqueue');
    await savePendingOutboxMessage({
        ...original,
        operation: 'enqueue',
        request: {
            v: 1,
            recipient: home.runRecipient,
            body: JSON.stringify({
                v: 1,
                localId: home.localId,
                content: body.content,
                usageTimingV1: body.usageTimingV1,
                messageRole: 'user',
                requestedAction: body.requestedAction,
            }),
        },
    }, home.scope);
    home.restoreLink();
    home.failPendingPosts(404);
    await home.sync.retryPendingMessageSend(home.sessionId, home.localId, { serverId: home.scope.serverId });
    await vi.waitFor(() => expect(home.status()).toBe('send_failed'), { timeout: 500 });
    expect(home.transcriptLookups).toEqual([]);
    expect(await home.outbox()).toHaveLength(1);
});

it('does not turn a lost acknowledgement into Failed when Home refuses Retry', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect('lose_ack');
    await home.send();
    expect(await home.rows()).toEqual([{ localId: home.localId }]);
    home.restoreLink();
    home.failPendingPosts(403);

    await expect(home.sync.retryPendingMessageSend(home.sessionId, home.localId, {
        serverId: home.scope.serverId,
    })).resolves.toBe(true);
    expect(home.status()).toBe('queued');
    expect(await home.outbox()).toEqual([]);
    expect(home.transcriptLookups).toEqual([]);
    expect(home.acceptedBodies).toHaveLength(1);
    await home.settleAtHome();
});

it('shows the archive refusal once when the first send did not reach Home', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.send();
    expect(await home.rows()).toEqual([]);
    await home.archive();

    await home.reconnect();
    await vi.waitFor(() => {
        expect(home.status()).toBe('send_failed');
        expect(home.reason()).toBe('session.pendingMessages.admissionRejected.archived');
    }, { timeout: 500 });
    expect(home.transcriptLookups).toEqual([404]);
    expect(home.enqueueRefusals).toEqual(['session_input_archived']);

    await home.sync.fetchPendingMessages(home.sessionId, home.scope);
    expect(home.status()).toBe('send_failed');
    expect(home.reason()).toBe('session.pendingMessages.admissionRejected.archived');
    home.disconnect();
    await home.reconnect();
    await elapseRetryBackoffs();
    expect(home.enqueueRefusals).toEqual(['session_input_archived']);
    expect(home.status()).toBe('send_failed');
    expect(await home.outbox()).toHaveLength(1);
    expect(await home.delivered()).toBe(0);
});

it('settles an archived send already in the transcript despite a lost reply', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect('lose_ack');
    await home.send();
    await home.settleAtHome();
    await home.archive();

    await home.reconnect();
    await vi.waitFor(async () => expect(await home.outbox()).toEqual([]), { timeout: 500 });
    expect(home.transcriptLookups).toEqual([200]);
    expect(home.enqueueRefusals).toEqual(['session_input_archived']);
    expect(home.status()).toBeUndefined();
    expect(await home.delivered()).toBe(1);
});

it('waits when the archive refusal cannot resolve arrival and retries on reconnect', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.send();
    await home.archive();
    home.setTranscriptLink(false);

    await home.reconnect();
    await vi.waitFor(() => expect(home.transcriptLookups).toEqual(['disconnected']), { timeout: 500 });
    expect(home.status()).toBe('send_unconfirmed');
    expect(await home.outbox()).toHaveLength(1);

    home.disconnect();
    home.setTranscriptLink(true);
    await home.reconnect();
    await vi.waitFor(() => expect(home.status()).toBe('send_failed'), { timeout: 500 });
    expect(home.reason()).toBe('session.pendingMessages.admissionRejected.archived');
    expect(home.transcriptLookups).toEqual(['disconnected', 404]);
    expect(home.enqueueRefusals).toEqual(['session_input_archived', 'session_input_archived']);
    expect(await home.delivered()).toBe(0);

    await drainReconnectReads();
});

it('delivers several retained messages exactly once in their original order', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    const localIds = [home.localId, randomUUID(), randomUUID()];
    for (const [index, localId] of localIds.entries()) {
        await home.send(localId, `message ${index + 1}`);
        await vi.advanceTimersByTimeAsync(1);
    }
    expect(await home.rows()).toEqual([]);
    const retainedIds = (await home.outbox()).map(row => row.localId);
    expect(retainedIds).toHaveLength(localIds.length);
    expect(retainedIds).toEqual(expect.arrayContaining(localIds));

    await elapseRetryBackoffs();
    await home.reconnect();
    await vi.waitFor(async () => {
        expect(await home.outbox()).toEqual([]);
        expect(await home.queuedRows()).toHaveLength(localIds.length);
    }, { timeout: 500 });
    await home.settleAtHome(localIds);
});

it('reserves one reconnect wake while the older attempt still has no result', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.send();
    home.restoreLink();
    const held = home.holdNextPost(true);
    await vi.advanceTimersByTimeAsync(1_250);
    await held.entered;
    try {
        await home.reconnect();
    } finally {
        held.release();
    }

    await vi.waitFor(async () => expect(await home.outbox()).toEqual([]), { timeout: 500 });
    expect(home.acceptedBodies).toHaveLength(1);
    await home.settleAtHome();
});

it.each([
    ['first send', false], ['first send', true], ['retry', false], ['retry', true],
] as const)('delivers once and at once on a new connection while the older %s hangs (at Home: %s)', async (attempt, reachesHome) => {
    const home = await openHome();
    controlRetryClock();
    if (attempt === 'retry') {
        home.disconnect();
        await home.send();
        home.restoreLink();
    }
    const held = home.holdNextPost(false, reachesHome);
    const sending = attempt === 'retry' ? vi.advanceTimersByTimeAsync(1_250) : home.send();
    await held.entered;
    if (attempt === 'first send') home.disconnect();
    await home.reconnect();
    const connectedAt = Date.now();

    await vi.waitFor(async () => expect(await home.outbox()).toEqual([]), { timeout: 500 });
    expect(Date.now() - connectedAt).toBeLessThan(1_000);
    await sending;
    // The App repeats the same send, or reads first that the Home already has it.
    for (const body of home.acceptedBodies) expect(body).toEqual(home.acceptedBodies[0]);
    expect(await home.rows()).toEqual([{ localId: home.localId }]);
    await home.settleAtHome();
    await drainReconnectReads();
});

it('serializes manual Retry behind an already in-flight automatic attempt', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.send();
    home.restoreLink();
    const held = home.holdNextPost();
    await vi.advanceTimersByTimeAsync(1_250);
    await expect(vi.waitFor(async () => {
        expect(home.writes()).toHaveLength(2);
        await held.entered;
    })).resolves.toBeUndefined();
    const manual = home.sync.retryPendingMessageSend(home.sessionId, home.localId, { serverId: home.scope.serverId });
    held.release();
    await expect(manual).resolves.toBe(true);
    await elapseRetryBackoffs();
    expect(await home.rows()).toEqual([{ localId: home.localId }]);
    expect(await home.outbox()).toEqual([]);
    expect(home.status()).not.toBe('send_failed');
    expect(home.writes()).toHaveLength(2);
});

it('keeps Failed visible when Retry waits behind an automatic refusal', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.send();
    home.restoreLink();
    const held = home.holdNextPost();
    await vi.advanceTimersByTimeAsync(1_250);
    await held.entered;

    const retry = home.sync.retryPendingMessageSend(home.sessionId, home.localId, { serverId: home.scope.serverId });
    home.failPendingPosts(403);
    held.release();
    await retry;
    expect(home.status()).toBe('send_failed');
    await home.sync.fetchPendingMessages(home.sessionId, home.scope);
    expect(home.status()).toBe('send_failed');
    expect(home.writes()).toHaveLength(2);
    expect(await home.delivered()).toBe(0);
});

it('keeps withdrawal unknown when its Pending presence read returns 503', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.send();
    home.restoreLink();
    home.failPendingReads(503);

    await expect(home.sync.withdrawPendingMessage(home.sessionId, home.localId, {
        serverId: home.scope.serverId,
    })).resolves.toBe('delivery_unknown');
    expect(await home.outbox()).toEqual([]);
    expect(await home.queuedRows()).toEqual([]);
    expect(await home.delivered()).toBe(0);
});

it.each([true, false])('uses released Home DELETE only for saved withdrawal (saved row: %s)', async saved => {
    const home = await openHome();
    controlRetryClock();
    if (saved) home.disconnect('lose_ack');
    await home.send();
    home.restoreLink();
    home.useReleasedWithdrawRoutes();
    expect(await home.queuedRows()).toEqual([{ localId: home.localId }]);
    expect(await home.outbox()).toHaveLength(saved ? 1 : 0);

    await expect(home.sync.withdrawPendingMessage(home.sessionId, home.localId, {
        serverId: home.scope.serverId,
    })).resolves.toBe(saved ? 'removed' : 'delivery_unknown');
    expect(home.deletes()).toHaveLength(saved ? 1 : 0);
    expect(await home.queuedRows()).toEqual(saved ? [] : [{ localId: home.localId }]);
    expect(await home.outbox()).toEqual([]);
});

it('records Remove durably while the previous send still awaits a response', async () => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.send();
    home.restoreLink();
    const held = home.holdNextPost();
    await vi.advanceTimersByTimeAsync(1_250);
    await held.entered;

    const withdrawal = home.sync.withdrawPendingMessage(home.sessionId, home.localId, { serverId: home.scope.serverId });
    try {
        await vi.waitFor(async () => {
            expect(await home.outbox()).toEqual([expect.objectContaining({ localId: home.localId, operation: 'cancel' })]);
        }, { timeout: 500 });
        expect(home.status()).toBe('cancelling');
    } finally {
        held.release();
    }

    await expect(withdrawal).resolves.toBe('removed');
    expect(await home.outbox()).toEqual([]);
    await home.settleAtHome([]);
});

it.each(['sign out', 'another Account', 'another Home'] as const)('keeps waiting work scoped after %s', async move => {
    const home = await openHome();
    controlRetryClock();
    home.disconnect();
    await home.send();
    if (move === 'another Home') await home.changeHome();
    else if (move === 'another Account') await home.changeAccount();
    else await home.signOut();
    expect(home.activeScope()).not.toEqual(home.scope);
    home.restoreLink();
    await elapseRetryBackoffs();
    expect(await home.outbox()).toEqual([expect.objectContaining({ localId: home.localId })]);
    for (const write of home.writes()) {
        expect({ home: write.home, accountId: write.accountId }).toEqual({ home: 'original', accountId: home.scope.accountId });
    }
    expect(await home.rows()).toEqual([]);
});
