import 'fake-indexeddb/auto';
import { createElement } from 'react';
import { readFile } from 'node:fs/promises';
import { createServer, type RequestListener, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer, type ServerOptions } from 'node:https';
import { setTimeout as wait } from 'node:timers/promises';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { buildAccountIdentitiesChangeV1, CHANGES_AFTER_CURSOR_HTTP_HEADER, ChangesResponseSchema } from '@happier-dev/protocol/changes';
import { Server } from 'socket.io';
import { expect, it, vi } from 'vitest';
import { startInterruptibleTcpProxy } from '../../../../packages/tests/src/testkit/network/interruptibleTcpProxy';
import { createEphemeralTlsServerFixture } from '../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

let holdDeviceSettingsRead: (() => Promise<void>) | undefined;
vi.mock('@/auth/storage/deviceLocalStorage', async importOriginal => {
    const actual = await importOriginal<typeof import('@/auth/storage/deviceLocalStorage')>();
    return {
        ...actual,
        async readDeviceLocalStorageString(key: string) {
            if (key.startsWith('device-local-settings-secret-key:v1:')) await holdDeviceSettingsRead?.();
            return actual.readDeviceLocalStorageString(key);
        },
    };
});

const accountId = 'carrier-reconnect-account';
const serverIdentityId = 'srv_carrier_reconnect';

function answerChanges(response: ServerResponse, after: number, cursor: number, changedKv?: string) {
    response.writeHead(200, { 'content-type': 'application/json', [CHANGES_AFTER_CURSOR_HTTP_HEADER]: String(after) });
    response.end(JSON.stringify(ChangesResponseSchema.parse({
        changes: after < cursor ? [{
            cursor, changedAt: cursor,
            ...(changedKv
                ? { kind: 'kv', entityId: changedKv, hint: { keys: [changedKv] } }
                : buildAccountIdentitiesChangeV1()),
        }] : [],
        nextCursor: cursor,
    })));
}

async function listen(tls?: ServerOptions, socketGate?: Promise<void>) {
    let cursor = 0;
    let firstName = 'Initial';
    let changedKv: string | undefined;
    let pending: ReturnType<typeof createDeferred<{ response: ServerResponse; after: number }>> | undefined;
    const reads: number[] = [];
    const readsAfterSubscription: number[] = [];
    let pendingGetResponse: ReturnType<typeof createDeferred<ServerResponse>> | undefined;
    let getReads = 0;
    const reply: RequestListener = (request, response) => {
        const url = new URL(request.url ?? '/', 'http://127.0.0.1');
        if (url.pathname === '/v2/changes') {
            const after = Number(request.headers[CHANGES_AFTER_CURSOR_HTTP_HEADER] ?? url.searchParams.get('after'));
            reads.push(after);
            if (sockets.sockets.sockets.size > 0) readsAfterSubscription.push(after);
            if (pending) {
                pending.resolve({ response, after });
                pending = undefined;
            } else answerChanges(response, after, cursor, changedKv);
            return;
        }
        if (url.pathname === '/v1/reconnect-fixture') {
            getReads += 1;
            if (pendingGetResponse) {
                pendingGetResponse.resolve(response);
                pendingGetResponse = undefined;
            } else {
                response.writeHead(200, { 'content-type': 'application/json' });
                response.end(JSON.stringify({ route: tls ? 'https' : 'iroh' }));
            }
            return;
        }
        const payload = url.pathname === '/v1/account/profile'
            ? AccountProfileSchema.parse({ id: accountId, firstName })
            : { ok: true };
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(payload));
    };
    const http = tls ? createHttpsServer(tls, reply) : createServer(reply);
    const sockets = new Server(http, { path: '/v1/updates' });
    if (socketGate) sockets.use((_socket, next) => { void socketGate.then(() => next()); });
    sockets.on('connection', socket => {
        socket.on('ping', acknowledge => acknowledge({ ok: true }));
        socket.on('session-consumption-replace', (declaration, acknowledge) => acknowledge({ ok: true, ...declaration }));
        socket.on('session-human-presence:visible-replace', (_declaration, acknowledge) => acknowledge({ ok: true, v: 1 }));
    });
    await new Promise<void>((resolve, reject) => http.once('error', reject).listen(0, '127.0.0.1', resolve));
    const address = http.address();
    if (!address || typeof address === 'string') throw new Error('Missing loopback listener');
    return {
        origin: `${tls ? 'https' : 'http'}://127.0.0.1:${address.port}`,
        peers: sockets.sockets.sockets,
        reads,
        readsAfterSubscription,
        get getReads() { return getReads; },
        holdGet() {
            pendingGetResponse = createDeferred();
            return pendingGetResponse.promise;
        },
        holdChanges() {
            pending = createDeferred();
            return pending.promise;
        },
        update(nextName: string, nextCursor: number) { firstName = nextName; cursor = nextCursor; },
        commitKv(key: string, nextCursor: number) {
            changedKv = key;
            cursor = nextCursor;
        },
        async close() { http.closeAllConnections(); await sockets.close(); },
    };
}


async function restorePlainHome(
    standard: Awaited<ReturnType<typeof listen>>,
    savedCursor: number,
    options: Readonly<{
        afterSave?: () => void;
        beforeSettingsRead?: () => void | Promise<void>;
        fetchHome?: typeof fetch;
    }> = {},
) {
    return restoreServerAccountForTest({
        serverUrl: standard.origin, serverIdentityId, accountId,
        requestOwnsReachabilityProbes: true,
        prepareHome: async ({ id }) => {
            const { saveChangesCursor } = await import('@/sync/domains/state/persistence');
            const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
            saveChangesCursor(String(savedCursor), { serverScope: resolveServerProfileScopeIdForIdentifier(id), accountId });
            options.afterSave?.();
        },
        request: async (input, init) => {
            const { pathname } = new URL(String(input));
            if (['/v2/changes', '/v1/account/profile', '/v1/auth/ping', '/health'].includes(pathname)) return (options.fetchHome ?? fetch)(input, init);
            if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') {
                return Response.json(createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId } } }));
            }
            if (pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (pathname === '/v2/account/settings') {
                await options.beforeSettingsRead?.();
                return Response.json({ content: { t: 'plain', v: {} }, version: 0 });
            }
            return createEmptyAccountBootstrapHttpResponse(pathname, init);
        },
    });
}


it('catches up from the saved cursor on a quiet Home after cold restore', async () => {
    const standard = await listen();
    const cleanup: Array<() => void | Promise<void>> = [standard.close];
    const changedKey = 'workspace:tabs:v1';
    const settingsRead = vi.fn();
    const savedCursor = 1;
    const committedCursor = 2;
    const pendingPage = standard.holdChanges();
    try {
        const home = await restorePlainHome(standard, savedCursor, {
            // A second client commits while this App is closed. No push is sent.
            afterSave: () => standard.commitKv(changedKey, committedCursor),
            beforeSettingsRead: settingsRead,
        });
        cleanup.push(home.dispose);
        const { sync } = await import('@/sync/syncEngine');
        const { apiSocket } = await import('@/sync/api/session/apiSocket');
        const { storage } = await import('@/sync/domains/state/storage');
        const { subscribeKvPrefixChanges } = await import('@/sync/engine/socket/kvUpdateDispatcher');
        const kvChanged = vi.fn();
        cleanup.push(subscribeKvPrefixChanges('workspace:', kvChanged, {
            credentials: home.credentials, shouldContinue: () => true,
        }));

        await vi.waitFor(() => {
            expect(standard.peers.has(apiSocket.getSocketId())).toBe(true);
            expect(storage.getState().socketStatus).toBe('connected');
            expect(storage.getState().isDataReady).toBe(true);
            expect(storage.getState().profile).toMatchObject({ id: accountId, firstName: 'Initial' });
            expect(settingsRead).toHaveBeenCalled();
        }, { timeout: 10_000 });
        expect(sync.readAppliedAccountChangesCursor(home.serverId, accountId)).toBe(savedCursor);
        expect(kvChanged).not.toHaveBeenCalled();
        expect(storage.getState().lastSyncAt).toBeNull();

        await vi.waitFor(() => expect(standard.reads[0]).toBe(savedCursor), { timeout: 4_000 });
        const { response, after } = await pendingPage;
        answerChanges(response, after, committedCursor, changedKey);
        await vi.waitFor(() => {
            expect(kvChanged).toHaveBeenCalledWith([{ key: changedKey, version: null }]);
            expect(sync.readAppliedAccountChangesCursor(home.serverId, accountId)).toBe(committedCursor);
            expect(storage.getState().lastSyncAt).toEqual(expect.any(Number));
        });
        await vi.waitFor(() => expect(standard.readsAfterSubscription.length).toBeGreaterThanOrEqual(1));
        await wait(250);
        const quietStartReads = standard.reads.length;
        expect(quietStartReads).toBeLessThanOrEqual(2);
        await wait(250);
        expect(standard.reads).toHaveLength(quietStartReads);
        console.info(`Quiet saved-cursor start: ${quietStartReads} total changes reads, ${standard.readsAfterSubscription.length} after subscription`);
    } finally {
        for (const close of cleanup.reverse()) await close();
    }
});

it.each(['before bootstrap', 'during bootstrap'] as const)(
    'repairs the commit between an early recovery read and first subscription %s',
    async subscriptionTiming => {
        const socketGate = createDeferred<void>();
        const diskReadStarted = createDeferred<void>();
        const diskRead = createDeferred<void>();
        const settingsReadStarted = createDeferred<void>();
        const settingsRead = createDeferred<void>();
        const standard = await listen(undefined, socketGate.promise);
        const savedCursor = 1;
        const committedCursor = 2;
        const changedKey = 'workspace:tabs:v1';
        const firstPage = standard.holdChanges();
        let heldPage: Awaited<typeof firstPage> | undefined;
        holdDeviceSettingsRead = async () => {
            diskReadStarted.resolve();
            await diskRead.promise;
        };
        const restoring = restorePlainHome(standard, savedCursor, {
            afterSave: () => standard.update('Initial', savedCursor),
            beforeSettingsRead: async () => {
                settingsReadStarted.resolve();
                await settingsRead.promise;
            },
        });
        let unsubscribe: (() => void) | undefined;
        try {
            await diskReadStarted.promise;
            const { sync } = await import('@/sync/syncEngine');
            const { storage } = await import('@/sync/domains/state/storage');
            const { subscribeKvPrefixChanges } = await import('@/sync/engine/socket/kvUpdateDispatcher');
            // Deliver the endpoint-recovery signal while restore is still waiting on disk.
            sync.onEndpointOnline();
            await vi.waitFor(() => expect(standard.reads).toEqual([savedCursor]), { timeout: 4_000 });
            heldPage = await firstPage;
            expect(standard.peers.size).toBe(0);
            standard.commitKv(changedKey, committedCursor);

            if (subscriptionTiming === 'during bootstrap') {
                diskRead.resolve();
                await settingsReadStarted.promise;
            }
            socketGate.resolve();
            await vi.waitFor(() => expect(storage.getState().socketStatus).toBe('connected'));
            expect(standard.peers.size).toBe(1);
            if (subscriptionTiming === 'before bootstrap') {
                diskRead.resolve();
                await settingsReadStarted.promise;
            }
            expect(standard.readsAfterSubscription).toEqual([]);

            const home = await restoring;
            const kvChanged = vi.fn();
            unsubscribe = subscribeKvPrefixChanges('workspace:', kvChanged, {
                credentials: home.credentials, shouldContinue: () => true,
            });
            settingsRead.resolve();
            answerChanges(heldPage.response, heldPage.after, savedCursor);
            await vi.waitFor(() => {
                expect(standard.readsAfterSubscription).toEqual([savedCursor]);
                expect(kvChanged).toHaveBeenCalledWith([{ key: changedKey, version: null }]);
                expect(sync.readAppliedAccountChangesCursor(home.serverId, accountId)).toBe(committedCursor);
            }, { timeout: 4_000 });
            console.info(`Early recovery, subscription ${subscriptionTiming}: ${standard.reads.length} total changes reads`);
        } finally {
            holdDeviceSettingsRead = undefined;
            diskRead.resolve();
            socketGate.resolve();
            settingsRead.resolve();
            heldPage?.response.destroy();
            unsubscribe?.();
            try { await (await restoring).dispose(); }
            finally { await standard.close(); }
        }
    },
);

it('coalesces repeated transport drops during a held changes read into one trailing pass', async () => {
    const standard = await listen();
    const savedCursor = 1;
    const home = await restorePlainHome(standard, savedCursor, {
        afterSave: () => standard.update('Initial', savedCursor),
    });
    try {
        const { sync } = await import('@/sync/syncEngine');
        const { apiSocket } = await import('@/sync/api/session/apiSocket');
        const { storage } = await import('@/sync/domains/state/storage');
        await vi.waitFor(() => {
            expect(standard.readsAfterSubscription.length).toBeGreaterThanOrEqual(1);
            expect(storage.getState().lastSyncAt).toEqual(expect.any(Number));
        });
        await wait(250);
        const previousReadCount = standard.reads.length;
        const previousSync = storage.getState().lastSyncAt!;
        const firstPage = standard.holdChanges();
        sync.onEndpointOnline();
        await vi.waitFor(() => expect(standard.reads).toHaveLength(previousReadCount + 1));
        const first = await firstPage;
        const nextPage = standard.holdChanges();

        for (let flap = 0; flap < 3; flap++) {
            const previousSocketId = apiSocket.getSocketId();
            const peer = standard.peers.get(previousSocketId);
            if (!peer) throw new Error('Expected the subscribed transport');
            peer.conn.close();
            await vi.waitFor(() => {
                const socketId = apiSocket.getSocketId();
                expect(socketId).not.toBe(previousSocketId);
                expect(standard.peers.has(socketId)).toBe(true);
                expect(storage.getState().socketStatus).toBe('connected');
            }, { timeout: 10_000 });
        }
        expect(standard.reads).toHaveLength(previousReadCount + 1);
        answerChanges(first.response, first.after, savedCursor);
        await vi.waitFor(() => expect(standard.reads).toHaveLength(previousReadCount + 2));
        const trailing = await nextPage;
        answerChanges(trailing.response, trailing.after, savedCursor);
        await vi.waitFor(() => expect(storage.getState().lastSyncAt).toBeGreaterThan(previousSync));
        await wait(250);
        expect(standard.reads).toHaveLength(previousReadCount + 2);
        console.info('Held pass with 3 socket drops: 1 held changes read and 1 trailing read');
    } finally {
        try { await home.dispose(); }
        finally { await standard.close(); }
    }
});

it.each(['ordinary', 'held changes', 'held GET', 'first subscription', 'cold handshake'] as const)(
    'catches up from the admitted HTTPS replacement after native Iroh (%s)',
    async (scenario) => {
    const tls = await createEphemeralTlsServerFixture();
    const previousCertificates = getCACertificates();
    const cleanup: Array<() => Promise<void>> = [];
    try {
        const [key, cert, ca] = await Promise.all([
            readFile(tls.privateKeyPath), readFile(tls.leafCertificatePath), readFile(tls.caCertificatePath, 'utf8'),
        ]);
        setDefaultCACertificates([...previousCertificates, ca]);
        const socketGate = scenario === 'first subscription' || scenario === 'cold handshake' ? createDeferred<void>() : undefined;
        const standard = await listen({ key, cert }, scenario === 'cold handshake' ? socketGate?.promise : undefined);
        cleanup.push(standard.close);
        const native = await listen(undefined, scenario === 'first subscription' ? socketGate?.promise : undefined);
        cleanup.push(native.close, async () => { socketGate?.resolve(); });
        let settingsRead = false;
        const home = await restoreServerAccountForTest({
            serverUrl: standard.origin, serverIdentityId, accountId,
            additionalRequestOrigins: [native.origin], requestOwnsReachabilityProbes: true,
            request: async (input, init) => {
                const { pathname } = new URL(String(input));
                if (['/v2/changes', '/v1/account/profile', '/v1/auth/ping', '/health', '/v1/reconnect-fixture'].includes(pathname)) return fetch(input, init);
                if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') {
                    return Response.json(createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId } } }));
                }
                if (pathname === '/v2/account/settings') {
                    settingsRead = true;
                    return Response.json({ content: { t: 'plain', v: {} }, version: 0 });
                }
                if (pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
                if (pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                return createEmptyAccountBootstrapHttpResponse(pathname, init);
            },
        });
        cleanup.push(home.dispose);
        const { sync, syncSwitchServer } = await import('@/sync/syncEngine');
        const { apiSocket } = await import('@/sync/api/session/apiSocket');
        const { storage } = await import('@/sync/domains/state/storage');
        if (scenario === 'cold handshake' && socketGate) {
            await vi.waitFor(() => {
                expect(storage.getState().isDataReady).toBe(true);
                expect(settingsRead).toBe(true);
                expect(storage.getState().profile).toMatchObject({ id: accountId, firstName: 'Initial' });
                expect(sync.readAppliedAccountChangesCursor(home.serverId, accountId)).toBe(0);
            });
            expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);
            expect(storage.getState().socketStatus).not.toBe('connected');
            expect(storage.getState().lastSyncAt).toBeNull();

            const { renderScreen, pressTestInstanceAsync } = await import('@/dev/testkit');
            const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
            const { ConnectionStatusControl } = await import('@/components/navigation/ConnectionStatusControl');
            const details = await renderScreen(createElement(InjectedAuthProvider, {
                credentials: home.credentials,
                children: createElement(ConnectionStatusControl, { variant: 'fullScreen' }),
            }));
            cleanup.push(() => details.unmount());
            await pressTestInstanceAsync(details.findByTestId('connection-details-disclosure'));

            standard.update('Committed before handshake', 1);
            expect(details.getTextContent()).toContain('Last sync');
            const catchUp = standard.holdChanges();
            socketGate.resolve();
            let held: Awaited<typeof catchUp> | undefined;
            void catchUp.then(value => { held = value; });
            await vi.waitFor(() => {
                expect(storage.getState().socketStatus).toBe('connected');
                expect(standard.peers.has(apiSocket.getSocketId())).toBe(true);
                expect(held?.after, `changes reads: ${standard.reads.join(', ')}`).toBe(0);
            }, { timeout: 10_000 });
            expect(details.getTextContent()).toContain('Last sync');
            expect(storage.getState().lastSyncAt).toBeNull();
            expect(storage.getState().profile.firstName).toBe('Initial');

            answerChanges(held!.response, held!.after, 1);
            await vi.waitFor(() => {
                expect(storage.getState().profile.firstName).toBe('Committed before handshake');
                expect(sync.readAppliedAccountChangesCursor(home.serverId, accountId)).toBe(1);
                expect(details.getTextContent()).toContain('Synced just now');
            });
            return;
        }
        const runtime = await import('@/sync/domains/server/serverRuntime');
        const target = runtime.captureActiveServerRuntimeTarget();
        const initialFocus = runtime.getActiveServerSnapshot();
        const publishCarrier = (carrier: 'iroh' | 'https', runtimeOrigin: string) => {
            expect(runtime.publishActiveServerRuntimeOrigin({ target, leaseId: carrier, carrier, runtimeOrigin })).toBe(true);
            expect(runtime.getActiveServerSnapshot()).toMatchObject({
                serverId: target.serverId, serverUrl: initialFocus.serverUrl, generation: initialFocus.generation, carrier, runtimeOrigin,
            });
            expect(runtime.getActiveServerHomeCarrier()).toBeNull();
        };
        if (socketGate) {
            await syncSwitchServer(null);
            expect(storage.getState().lastSyncAt).toBeNull();
        }
        publishCarrier('iroh', native.origin);
        // Enter the real Sync Account transport after native acquisition. The
        // native byte tunnel is represented by its real loopback HTTP listener.
        await syncSwitchServer(home.credentials, { ...runtime.getActiveServerSnapshot(), homeCarrier: null });
        if (socketGate) {
            const reconnected = vi.fn();
            const stopReconnect = apiSocket.onReconnected(reconnected);
            cleanup.push(async () => { stopReconnect(); });
            expect(storage.getState().socketStatus).not.toBe('connected');
            let retired: Awaited<ReturnType<typeof native.holdChanges>> | undefined;
            void native.holdChanges().then(value => { retired = value; });
            sync.onEndpointOnline();
            await vi.waitFor(() => expect(retired).toBeDefined());
            standard.update('HTTPS caught up', 2);
            standard.reads.length = 0;
            publishCarrier('https', standard.origin);
            await vi.waitFor(() => {
                expect(standard.peers.has(apiSocket.getSocketId())).toBe(true);
                expect(storage.getState().socketStatus).toBe('connected');
            }, { timeout: 10_000 });
            expect(reconnected).not.toHaveBeenCalled();
            await vi.waitFor(() => {
                expect(standard.reads).toContain(0);
                expect(storage.getState().profile).toMatchObject({ firstName: 'HTTPS caught up' });
                expect(sync.readAppliedAccountChangesCursor(home.serverId, accountId)).toBe(2);
            }, { timeout: 4_000 });
            answerChanges(retired!.response, retired!.after, 99);
            return;
        }
        const nativePeer = await vi.waitFor(() => {
            const socket = native.peers.get(apiSocket.getSocketId());
            expect(socket).toBeDefined();
            return socket!;
        }, { timeout: 10_000 });
        const publishChanges = (sequence: number) => nativePeer.emit('update', {
            id: `carrier-catchup-${sequence}`, seq: sequence, createdAt: sequence,
            body: { t: 'account-change' },
        });
        native.update('Native control', 1);
        publishChanges(1);
        await vi.waitFor(() => {
            expect(native.reads).toContain(0);
            expect(storage.getState().profile).toMatchObject({ id: accountId, firstName: 'Native control' });
            expect(sync.readAppliedAccountChangesCursor(home.serverId, accountId)).toBe(1);
        });

        let oldPage: Awaited<ReturnType<typeof native.holdChanges>> | undefined;
        let oldGet: Promise<unknown> | undefined;
        let oldGetResponse: ServerResponse | undefined;
        const newPage = scenario === 'held changes' ? standard.holdChanges() : undefined;
        let details: Awaited<ReturnType<typeof import('@/dev/testkit').renderScreen>> | undefined;
        const previousSyncAt = storage.getState().lastSyncAt;
        if (scenario === 'held changes') {
            expect(previousSyncAt).toEqual(expect.any(Number));
            const { renderScreen, pressTestInstanceAsync } = await import('@/dev/testkit');
            const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
            const { ConnectionStatusControl } = await import('@/components/navigation/ConnectionStatusControl');
            details = await renderScreen(createElement(InjectedAuthProvider, {
                credentials: home.credentials,
                children: createElement(ConnectionStatusControl, { variant: 'fullScreen' }),
            }));
            const shown = details;
            cleanup.push(() => shown.unmount());
            await pressTestInstanceAsync(shown.findByTestId('connection-details-disclosure'));
            await vi.waitFor(() => expect(shown.getTextContent()).toContain('Synced just now'));

            const awaiting = native.holdChanges();
            publishChanges(2);
            oldPage = await awaiting;
            expect(oldPage.after).toBe(1);
            expect(storage.getState().lastSyncAt).toBe(previousSyncAt);
        }
        if (scenario === 'held GET') {
            const awaiting = native.holdGet();
            oldGet = apiSocket.request('/v1/reconnect-fixture').catch(error => error);
            await vi.waitFor(() => expect(native.getReads).toBe(1));
            oldGetResponse = await awaiting;
        }
        standard.update('HTTPS caught up', 2);
        standard.reads.length = 0;
        // The live publisher replaces the transport at the same Home and generation.
        publishCarrier('https', standard.origin);
        await vi.waitFor(() => {
            expect(standard.peers.has(apiSocket.getSocketId())).toBe(true);
            expect(storage.getState().socketStatus).toBe('connected');
        }, { timeout: 10_000 });
        if (oldGet && oldGetResponse) {
            const readsBeforeFreshRequest = standard.getReads;
            const fresh = apiSocket.request('/v1/reconnect-fixture').then(response => response.json(), error => error);
            await vi.waitFor(() => expect(standard.getReads).toBeGreaterThan(readsBeforeFreshRequest));
            expect(await fresh).toMatchObject({ route: 'https' });
            oldGetResponse.writeHead(200, { 'content-type': 'application/json' });
            oldGetResponse.end(JSON.stringify({ route: 'iroh' }));
            expect(await oldGet).toMatchObject({ name: 'StaleServerGenerationError' });
        }
        if (newPage && oldPage && details) {
            const shown = details;
            await vi.waitFor(() => expect(standard.reads).toContain(1), { timeout: 4_000 });
            const replacement = await newPage;
            expect(oldPage.response.writableEnded).toBe(false);
            expect(replacement.response.writableEnded).toBe(false);
            expect(storage.getState().lastSyncAt).toBe(previousSyncAt);
            expect(sync.readAppliedAccountChangesCursor(home.serverId, accountId)).toBe(1);
            answerChanges(replacement.response, replacement.after, 2);
            await vi.waitFor(() => {
                expect(storage.getState().lastSyncAt).toBeGreaterThan(previousSyncAt!);
                expect(shown.getTextContent()).toContain('Synced just now');
            });
            answerChanges(oldPage.response, oldPage.after, 99);
        }
        // No update frame, focus switch or manual retry is sent to the HTTPS socket.
        await vi.waitFor(() => {
            expect(standard.reads).toContain(1);
            expect(storage.getState().profile).toMatchObject({ id: accountId, firstName: 'HTTPS caught up' });
            expect(sync.readAppliedAccountChangesCursor(home.serverId, accountId)).toBe(2);
        }, { timeout: 4_000 });
        expect(standard.reads.every(cursor => cursor <= 2)).toBe(true);
    } finally {
        for (const close of cleanup.reverse()) await close();
        setDefaultCACertificates(previousCertificates);
        await tls.cleanup();
    }
});

it('wakes a waiting Home on browser foreground or Retry during a TCP outage', async () => {
    const { installBrowserRuntimeForTests } = await import('@/dev/testkit/harness/browserRuntimeHarness');
    const browser = await installBrowserRuntimeForTests({ url: 'http://localhost:3000' });
    const visibility = vi.spyOn(browser.document, 'visibilityState', 'get').mockReturnValue('visible');
    const standard = await listen();
    const proxy = await startInterruptibleTcpProxy(standard.origin);
    const cleanup: Array<() => void | Promise<void>> = [browser.restore, standard.close, proxy.close];
    const attempts: number[] = [];
    try {
        const home = await restorePlainHome({ ...standard, origin: proxy.baseUrl }, 1, {
            afterSave: () => standard.update('Initial', 1),
            fetchHome: (input, init) => {
                const { pathname } = new URL(String(input));
                if (pathname === '/health' || pathname === '/v1/auth/ping') attempts.push(Date.now());
                return fetch(input, init);
            },
        });
        cleanup.push(home.dispose);
        const { peekServerReachabilityState } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        const { storage } = await import('@/sync/domains/state/storage');
        const { retryActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');

        const accountSocketIds = () => [...standard.peers.values()]
            .filter(peer => peer.handshake.auth.clientPurpose === 'sync')
            .map(peer => peer.id);
        const waitForNewAccountSocket = (previousIds: readonly string[]) => vi.waitFor(() => {
            expect(accountSocketIds().some(id => !previousIds.includes(id))).toBe(true);
            expect(storage.getState().socketStatus).toBe('connected');
        }, { timeout: 20_000 });
        await waitForNewAccountSocket([]);
        const moveVisibility = (visibilityState: 'visible' | 'hidden') => {
            visibility.mockReturnValue(visibilityState);
            browser.document.dispatchEvent(new browser.window.Event('visibilitychange'));
        };
        const remainingPause = () => {
            const state = peekServerReachabilityState(proxy.baseUrl, home.credentials.token);
            return state?.phase === 'offline' ? (state.nextRetryAt ?? 0) - Date.now() : 0;
        };
        for (const signal of ['visibility', 'window focus', 'Retry', 'no signal']) {
            const previousIds = accountSocketIds();
            await proxy.refuse();
            if (signal === 'visibility' || signal === 'window focus') await wait(20_000);
            await vi.waitFor(() => expect(remainingPause()).toBeGreaterThan(2_500), { timeout: 20_000, interval: 20 });
            const pauseAtReturn = remainingPause();
            if (signal === 'visibility' || signal === 'window focus') browser.window.dispatchEvent(new browser.window.Event('blur'));
            if (signal === 'visibility') moveVisibility('hidden');

            await proxy.listenAgain();
            const attemptCount = attempts.length;
            const restoredAt = Date.now();
            if (signal === 'visibility') moveVisibility('visible');
            if (signal === 'visibility' || signal === 'window focus') browser.window.dispatchEvent(new browser.window.Event('focus'));
            const retry = signal === 'Retry' ? retryActiveServerConnection() : undefined;
            try {
                if (signal === 'no signal') {
                    await wait(750);
                    expect(attempts).toHaveLength(attemptCount);
                } else {
                    await vi.waitFor(() => expect(attempts.length).toBeGreaterThan(attemptCount), { timeout: 1_000, interval: 20 });
                }
                await waitForNewAccountSocket(previousIds);
                console.info(`${signal}: remaining pause ${pauseAtReturn}ms, first probe ${attempts[attemptCount]! - restoredAt}ms, socket ${Date.now() - restoredAt}ms`);
            } catch (error) {
                console.info(`${signal}: remaining pause ${pauseAtReturn}ms, probes since signal ${attempts.length - attemptCount}`);
                throw error;
            } finally {
                await retry;
            }
        }

        // Ordinary focus on a healthy window doesn't add readiness traffic.
        const healthyAttemptCount = attempts.length;
        browser.window.dispatchEvent(new browser.window.Event('blur'));
        browser.window.dispatchEvent(new browser.window.Event('focus'));
        await wait(350);
        expect(attempts).toHaveLength(healthyAttemptCount);
    } finally {
        for (const close of cleanup.reverse()) await close();
    }
}, 110_000);
