import { ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';
import { createServer } from 'node:http';
import { Server as SocketServer } from 'socket.io';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { createAddressTakeoverHarness, credentials, HOME, STRANGER } from '@/dev/testkit/harness/addressTakeoverHarness';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';

const appState = vi.hoisted(() => ({ handlers: new Set<(state: string) => void>() }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    AppState: { currentState: 'active', addEventListener: (_event: string, handler: (state: string) => void) => {
        appState.handlers.add(handler);
        return { remove: () => { appState.handlers.delete(handler); } };
    } },
}));

const { ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS, createAccountTokenForTests } = await import('@/dev/testkit/fixtures/accountToken');
const takeover = await createAddressTakeoverHarness();
const serverRuntime = await import('@/sync/domains/server/serverRuntime');
const { adoptHomeProfile, getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
const { createConcurrentServerSocketTransport } = await import('@/sync/runtime/orchestration/concurrentServerConnections/createConcurrentServerSocketTransport');
const { createServerRequestForExplicitServerScope } = await import('@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope');
const { createServerScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { createServerFetchAtEndpoint } = await import('@/sync/http/client');
const { apiSocket } = await import('@/sync/api/session/apiSocket');
const { sync } = await import('@/sync/syncEngine');
const { runtimeFetchWithServerReachability } = await import('@/sync/runtime/connectivity/serverReachabilityRuntimeFetch');
const { acquireServerReachabilitySupervisor, invalidateAllServerReachabilitySupervisors, peekServerReachabilityState } =
    await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');

/** A machine with a real HTTP and Socket.IO server. It counts sign-ins it was sent and never keeps one. */
async function startSocketMachine(identity: string, port: number, options: Readonly<{
    refuses?: true; renewedToken?: string; /** Instead of a Home that names itself. */ features?: 'login page' | 'names no identity';
}> = {}) {
    const { refuses = false, renewedToken } = options;
    let held: Promise<void> | null = null;
    let heldPing: Promise<void> | null = null;
    let pings = 0;
    let signIns = 0;
    let requests = 0;
    const http = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => chunks.push(chunk));
        request.on('end', async () => {
            requests += 1;
            const signed = [request.url, ...request.rawHeaders, Buffer.concat(chunks).toString('utf8')]
                .some((part) => part?.includes(credentials.token));
            if (signed) signIns += 1;
            const path = new URL(request.url ?? '/', 'http://machine').pathname;
            const renewed = renewedToken !== undefined && request.headers.authorization === `Bearer ${renewedToken}`;
            const renewal = renewedToken !== undefined && path === ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1;
            const refused = refuses && !renewed && !renewal && !path.startsWith('/v1/features');
            if (path === '/v1/auth/ping') {
                pings += 1;
                await heldPing;
            }
            if (path.startsWith('/v1/features')) {
                await held;
                if (options.features === 'login page') {
                    response.writeHead(200, { 'content-type': 'text/html' }).end('<html>Sign in to the cafe network</html>');
                    return;
                }
            }
            response.writeHead(refused ? 401 : 200, { 'content-type': 'application/json' }).end(JSON.stringify(
                refused ? { error: 'invalid_token' } : renewal ? { token: renewedToken, refreshCredential: 'renewed-refresh-credential' } : path.startsWith('/v1/features')
                    ? createRootLayoutFeaturesResponse({ capabilities: options.features === 'names no identity' ? {} : { serverIdentity: { serverIdentityId: identity } } })
                    : path.startsWith('/v1/account/encryption') ? createPlainAccountEncryptionCurrentnessFixture() : { ok: true }));
        });
    });
    const sockets = new SocketServer(http, { path: '/v1/updates/', cors: { origin: '*' } });
    sockets.on('connection', (socket) => {
        if (socket.handshake.auth.token === credentials.token) signIns += 1;
    });
    await new Promise<void>((resolve, reject) => http.once('error', reject).listen(port, '127.0.0.1', resolve));
    let closed = false;
    const bound = http.address();
    if (!bound || typeof bound === 'string') throw new Error('Missing loopback address');
    return {
        address: `http://127.0.0.1:${bound.port}`,
        signIns: () => signIns,
        requests: () => requests,
        /** Holds every identity answer until the returned function is called. */
        holdIdentityAnswers: () => { let release = () => {}; held = new Promise((resolve) => { release = resolve; }); return () => release(); },
        /** Holds every readiness ping; `pings` counts those that arrived. */
        holdPings: () => { let release = () => {}; heldPing = new Promise((resolve) => { release = resolve; }); return () => release(); },
        pings: () => pings,
        dropSockets: () => { for (const socket of sockets.sockets.sockets.values()) socket.conn.close(); },
        openWebSockets: () => [...sockets.sockets.sockets.values()].filter((socket) => socket.conn.transport.name === 'websocket').length,
        /** The machine leaves the network without closing its socket: new connections reach whoever has the address next. */
        leaveNetwork: () => new Promise<void>((resolve) => { http.close(); http.closeIdleConnections(); setImmediate(resolve); }),
        async close() {
            if (closed) return;
            closed = true;
            http.closeAllConnections();
            await sockets.close().catch(() => {});
        },
    };
}

describe('a focused plain-HTTP Home whose connection is lost and started again', () => {
    const machines: Array<Awaited<ReturnType<typeof startSocketMachine>>> = [];
    const start = async (...args: Parameters<typeof startSocketMachine>) => {
        const machine = await startSocketMachine(...args);
        machines.push(machine);
        return machine;
    };
    let status = '';
    let stopStatus = () => {};

    beforeEach(() => {
        takeover.prepare();
        stopStatus = apiSocket.onStatusChange((next) => { status = next; });
    });
    afterEach(async () => {
        stopStatus();
        apiSocket.disconnect();
        await Promise.all(machines.splice(0).map((machine) => machine.close()));
        await takeover.dispose();
    });

    async function connectAtHome() {
        // The harness saves the Home and frees its port; the machines below own the address from here.
        const { address, machine } = await takeover.saveHome('the Home', { focused: true });
        await machine.close();
        const port = machine.port;
        const home = await start(HOME, port);
        const target = serverRuntime.captureActiveServerRuntimeTarget();
        expect(serverRuntime.publishActiveServerRuntimeOrigin({ target, leaseId: 'first-connect', runtimeOrigin: address, carrier: 'https' })).toBe(true);
        const { generation } = serverRuntime.getActiveServerSnapshot();
        apiSocket.initialize({ endpoint: address, token: credentials.token, credentials, serverId: HOME, generation,
            runtimeOrigin: address, carrier: 'https' }, null);
        await vi.waitFor(() => expect(status).toBe('connected'), { timeout: 10_000 });
        return { address, port, home };
    }

    const signedRequest = (address: string, signIn: AuthCredentials = credentials) => createServerFetchAtEndpoint({
        endpointUrl: address, runtimeOrigin: address, serverId: HOME, credentials: signIn, recoverStoredCredentials: true,
    })('/v2/cursor', undefined, { retry: 'none', recoveryRead: false });

    it.each(['a network change', 'only the lost socket'] as const)(
        'sends no sign-in to another machine after %s, and comes back by itself at the right Home', async (signal) => {
            const { address, port, home } = await connectAtHome();
            await home.close();
            const stranger = await start(STRANGER, port, { refuses: true });
            if (signal === 'a network change') await invalidateAllServerReachabilitySupervisors();

            await vi.waitFor(() => expect(peekServerReachabilityState(address, credentials.token)?.failure?.code)
                .toBe('home-identity-mismatch'), { timeout: 10_000 });
            const refused = await signedRequest(address).catch((error: unknown) => error);
            expect(refused).toMatchObject({ code: 'home-identity-mismatch' });
            await new Promise((resolve) => setTimeout(resolve, 500));

            expect(stranger.requests()).toBeGreaterThan(0);
            expect(stranger.signIns()).toBe(0);
            const kept = await TokenStorage.getCredentialsForServerUrl(address, { serverId: HOME });
            expect(kept?.token === credentials.token).toBe(true);
            expect(getServerProfileById(HOME)?.serverIdentityId).toBe(HOME);
            expect(getServerProfileById(STRANGER)).toBeNull();

            await stranger.close();
            const again = await start(HOME, port);
            // Nothing nudges it: the normal retry finds the Home again.
            await vi.waitFor(() => expect(status).toBe('connected'), { timeout: 60_000, interval: 250 });
            await vi.waitFor(() => expect(again.signIns()).toBeGreaterThan(0));
            expect((await signedRequest(address)).status).toBe(200);
        }, 90_000);

    // The address moves while the socket is connected; no network event is reported. The dropped socket dials again at once.
    it.each(['has just been checked', 'was checked a while ago'] as const)(
        'asks who answers before a dropped socket connects again when the Home %s', async (checked) => {
            const { address, port, home } = await connectAtHome();
            await vi.waitFor(() => expect(home.openWebSockets()).toBe(1), { timeout: 10_000 });
            if (checked === 'has just been checked') await invalidateAllServerReachabilitySupervisors();
            else await new Promise((resolve) => setTimeout(resolve, 400));
            const signedAtHome = home.signIns();
            expect(signedAtHome).toBeGreaterThan(0);
            await home.leaveNetwork();
            const stranger = await start(STRANGER, port);
            home.dropSockets();

            await vi.waitFor(() => expect(stranger.requests() + stranger.signIns()).toBeGreaterThan(0), { timeout: 10_000 });
            await new Promise((resolve) => setTimeout(resolve, 500));
            expect(stranger.signIns()).toBe(0);
            expect(stranger.requests()).toBeGreaterThan(0);
            expect(peekServerReachabilityState(address, credentials.token)?.failure?.code).toBe('home-identity-mismatch');
        }, 30_000);

    const saveAddress = (canonical: string, enteredUrl: string) => adoptHomeProfile({ source: 'url',
        descriptor: { serverUrl: canonical, canonicalServerUrl: canonical, homeServerIdentityId: HOME },
        addressSelection: { serverIdentityId: HOME, enteredUrl, canonicalServerUrl: canonical, useCanonical: false } });

    it('asks at the new address when the saved address of an online Home changes and a socket dials at once', async () => {
        const { address } = await takeover.saveHome('the Home', { focused: true });
        const stranger = await start(STRANGER, 0);
        // The entry holds no address of its own and follows the saved one.
        const lease = await acquireServerReachabilitySupervisor({ serverUrl: address, token: credentials.token, homeCarrier: null });
        try {
            await vi.waitFor(() => expect(peekServerReachabilityState(address, credentials.token)?.phase).toBe('online'));
            await invalidateAllServerReachabilitySupervisors();
            await saveAddress(address, stranger.address);
            const { transport } = createConcurrentServerSocketTransport({ serverUrl: address, runtimeOrigin: stranger.address,
                carrier: 'https', token: credentials.token });
            const outcome = await transport.connect().catch((error: unknown) => error);
            await transport.destroy();
            expect(stranger.signIns()).toBe(0);
            expect(outcome).toMatchObject({ code: 'home-identity-mismatch' });
            expect(stranger.requests()).toBeGreaterThan(0);
        } finally { await lease.release(); }
    }, 30_000);

    it('asks at the old address when a socket opened there drops after the Home moved', async () => {
        const { address, machine } = await takeover.saveHome('the Home', { focused: true });
        await machine.close();
        const before = await start(HOME, machine.port);
        const pool = createServerScopedRpcSocketPool();
        const open = (serverUrl: string) => pool.acquire({ serverUrl, reachabilityServerUrl: address, homeIdentityId: HOME,
            token: credentials.token, timeoutMs: 10_000 });
        try {
            const old = await open(address);
            // A live subscription: the pool reconnects this socket by itself.
            old.on('connect', () => {});
            const moved = await start(HOME, 0);
            await saveAddress(address, moved.address);
            await open(moved.address);
            expect(moved.signIns()).toBeGreaterThan(0);

            await before.leaveNetwork();
            const stranger = await start(STRANGER, machine.port);
            before.dropSockets();
            await vi.waitFor(() => expect(stranger.requests() + stranger.signIns()).toBeGreaterThan(0), { timeout: 10_000 });
            await new Promise((resolve) => setTimeout(resolve, 1_000));
            expect(stranger.signIns()).toBe(0);
            // The Home at its new address keeps its connection.
            expect(peekServerReachabilityState(address, credentials.token)?.phase).toBe('online');
        } finally { await pool.stopAll(); }
    }, 60_000);

    /** Work that keeps the address it started with, such as an export of all transcripts. */
    const scopedRead = (canonical: string, runtimeOrigin: string) => createServerRequestForExplicitServerScope({ serverUrl: canonical,
        runtimeOrigin, token: credentials.token, serverId: HOME, credentials, timeoutMs: 10_000 })('/v2/cursor', undefined, { recoveryRead: false })
        .catch((error: unknown) => error);

    describe('requests that still use the old address after the Home moved', () => {
        let pool: ReturnType<typeof createServerScopedRpcSocketPool>;
        afterEach(async () => { await pool.stopAll(); });

        async function moveHome() {
            const { address, machine } = await takeover.saveHome('the Home', { focused: true });
            await machine.close();
            const before = await start(HOME, machine.port);
            pool = createServerScopedRpcSocketPool();
            const open = (serverUrl: string) => pool.acquire({ serverUrl, reachabilityServerUrl: address, homeIdentityId: HOME,
                token: credentials.token, timeoutMs: 10_000 });
            await open(address);
            const moved = await start(HOME, 0);
            await saveAddress(address, moved.address);
            await open(moved.address);
            await before.close();
            const stranger = await start(STRANGER, machine.port);
            expect(peekServerReachabilityState(address, credentials.token)?.phase).toBe('online');
            return { address, moved, stranger };
        }

        it('asks at the old address before a request without retry', async () => {
            const { address, stranger } = await moveHome();
            const outcome = await signedRequest(address).catch((error: unknown) => error);
            expect(stranger.signIns()).toBe(0);
            expect(stranger.requests()).toBeGreaterThan(0);
            expect(outcome).toMatchObject({ code: 'home-identity-mismatch' });
        }, 30_000);

        it('waits for the answer from the old address before scoped requests, also those that arrive meanwhile', async () => {
            const { address, stranger } = await moveHome();
            const answer = stranger.holdIdentityAnswers();
            const reads = [scopedRead(address, address), scopedRead(address, address)];
            await vi.waitFor(() => expect(stranger.requests()).toBeGreaterThan(0), { timeout: 10_000 });
            await new Promise((resolve) => setTimeout(resolve, 500));
            expect(stranger.signIns()).toBe(0);
            answer();
            for (const outcome of await Promise.all(reads)) expect(outcome).toMatchObject({ code: 'home-identity-mismatch' });
            expect(stranger.signIns()).toBe(0);
        }, 30_000);

        it('still reads at the new address', async () => {
            const { address, moved, stranger } = await moveHome();
            expect(await scopedRead(address, moved.address)).toMatchObject({ status: 200 });
            expect(stranger.requests()).toBe(0);
        }, 30_000);
    });

    const supervisedRead = (canonical: string, runtimeOrigin: string) => createServerFetchAtEndpoint({ endpointUrl: canonical,
        runtimeOrigin, serverId: HOME, credentials, superviseReachability: true })('/v2/cursor', undefined, { recoveryRead: false })
        .catch((error: unknown) => error);

    it.each([['scoped', scopedRead], ['supervised', supervisedRead]] as const)(
        'asks at the old address before a %s request that was already waiting there when the Home moved', async (_kind, read) => {
            const { address, machine } = await takeover.saveHome('the Home', { focused: true });
            await machine.close();
            const waiting = read(address, address);
            await vi.waitFor(() => expect(peekServerReachabilityState(address, credentials.token)?.phase).toBe('offline'), { timeout: 10_000 });
            const moved = await start(HOME, 0);
            const answer = moved.holdIdentityAnswers();
            await saveAddress(address, moved.address);
            const connection = acquireServerReachabilitySupervisor({ serverUrl: address, runtimeOrigin: moved.address, token: credentials.token });
            try {
                await vi.waitFor(() => expect(moved.requests()).toBeGreaterThan(0), { timeout: 10_000 });
                const stranger = await start(STRANGER, machine.port);
                answer();
                const outcome = await waiting;
                expect(stranger.signIns()).toBe(0);
                expect(outcome).toMatchObject({ code: 'home-identity-mismatch' });
                expect(stranger.requests()).toBeGreaterThan(0);
            } finally { answer(); await (await connection).release(); }
        }, 30_000);

    it.each([['scoped', scopedRead], ['supervised', supervisedRead]] as const)(
        'asks nothing extra before a %s request while the connection and address are unchanged', async (_kind, read) => {
            const { address, home } = await connectAtHome();
            await new Promise((resolve) => setTimeout(resolve, 300));
            const before = home.requests();
            for (let count = 0; count < 3; count += 1) expect(await read(address, address)).toMatchObject({ status: 200 });
            expect(home.requests() - before).toBe(3);
        }, 30_000);

    // The address stays the same here; only the machine behind it changes.
    it('holds a scoped request while a lost connection is being checked', async () => {
        const { address, port, home } = await connectAtHome();
        await vi.waitFor(() => expect(home.openWebSockets()).toBe(1), { timeout: 10_000 });
        await home.leaveNetwork();
        const stranger = await start(STRANGER, port);
        const answer = stranger.holdIdentityAnswers();
        home.dropSockets();
        await vi.waitFor(() => expect(stranger.requests()).toBeGreaterThan(0), { timeout: 10_000 });
        const read = scopedRead(address, address);
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(stranger.signIns()).toBe(0);
        answer();
        expect(await read).toMatchObject({ code: 'home-identity-mismatch' });
        expect(stranger.signIns()).toBe(0);
    }, 30_000);

    it('stops a series of scoped requests at the first refusal when the takeover was not noticed', async () => {
        const { address, port, home } = await connectAtHome();
        await vi.waitFor(() => expect(home.openWebSockets()).toBe(1), { timeout: 10_000 });
        await home.leaveNetwork();
        const stranger = await start(STRANGER, port, { refuses: true });
        for (let read = 0; read < 4; read += 1) expect(await scopedRead(address, address)).toMatchObject({ code: 'home-identity-mismatch' });
        // The first one is the accepted gap: nothing had told the App yet.
        expect(stranger.signIns()).toBe(1);
    }, 30_000);

    it('asks who answers before requests resume when the App returns with its socket kept', async () => {
        const { address, port, home } = await connectAtHome();
        await vi.waitFor(() => expect(home.openWebSockets()).toBe(1), { timeout: 10_000 });
        expect(appState.handlers.size).toBeGreaterThan(0);
        // This suite connects the socket without starting a Sync Account, which would mirror its status here.
        Reflect.set(sync, 'socketStatus', 'connected');
        for (const notify of [...appState.handlers]) notify('background');
        await home.leaveNetwork();
        const stranger = await start(STRANGER, port, { refuses: true });
        expect(home.openWebSockets()).toBe(1);

        for (const notify of [...appState.handlers]) notify('active');
        const resumed = await signedRequest(address).catch((error: unknown) => error);
        expect(resumed).toMatchObject({ code: 'home-identity-mismatch' });
        expect(stranger.requests()).toBeGreaterThan(0);
        expect(stranger.signIns()).toBe(0);
    }, 30_000);

    it('keeps a waiting read waiting when its check is replaced by a newer one', async () => {
        const { address, port, home } = await connectAtHome();
        await vi.waitFor(() => expect(home.openWebSockets()).toBe(1), { timeout: 10_000 });
        Reflect.set(sync, 'socketStatus', 'connected');
        for (const notify of [...appState.handlers]) notify('background');
        await home.leaveNetwork();
        const stranger = await start(STRANGER, port);
        const answer = stranger.holdIdentityAnswers();

        for (const notify of [...appState.handlers]) notify('active');
        const read = createServerFetchAtEndpoint({ endpointUrl: address, runtimeOrigin: address, serverId: HOME, credentials,
            superviseReachability: true })('/v2/cursor', undefined, { recoveryRead: false }).catch((error: unknown) => error);
        await vi.waitFor(() => expect(stranger.requests()).toBe(1));
        const replacement = invalidateAllServerReachabilitySupervisors();
        await vi.waitFor(() => expect(stranger.requests()).toBe(2));
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(stranger.signIns()).toBe(0);

        answer();
        await replacement;
        expect(await read).toMatchObject({ code: 'home-identity-mismatch' });
        expect(stranger.signIns()).toBe(0);
    }, 30_000);

    it('keeps a socket dial waiting when a newer check replaces the one it started', async () => {
        const { address, port, home } = await connectAtHome();
        await vi.waitFor(() => expect(home.openWebSockets()).toBe(1), { timeout: 10_000 });
        // Past the window in which a dial joins the check that has just admitted it.
        await new Promise((resolve) => setTimeout(resolve, 400));
        const releasePing = home.holdPings();
        const before = home.pings();
        home.dropSockets();
        // The dial's own check: the Home named itself, and the signed ping hangs.
        await vi.waitFor(() => expect(home.pings()).toBe(before + 1), { timeout: 10_000 });
        await home.leaveNetwork();
        const stranger = await start(STRANGER, port);
        const answer = stranger.holdIdentityAnswers();
        const replacement = invalidateAllServerReachabilitySupervisors();
        await vi.waitFor(() => expect(stranger.requests()).toBe(1), { timeout: 10_000 });
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(stranger.signIns()).toBe(0);

        answer();
        await replacement;
        releasePing();
        expect(peekServerReachabilityState(address, credentials.token)?.failure?.code).toBe('home-identity-mismatch');
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(stranger.signIns()).toBe(0);
    }, 30_000);

    it('leaves the retry of a Home already known to be away alone', async () => {
        const { address, port, home } = await connectAtHome();
        await home.close();
        await start(STRANGER, port, { refuses: true });
        await invalidateAllServerReachabilitySupervisors();
        await vi.waitFor(() => expect(peekServerReachabilityState(address, credentials.token)?.phase).toBe('offline'));
        const { nextRetryAt, attempt } = peekServerReachabilityState(address, credentials.token)!;
        expect(await signedRequest(address).catch((error: unknown) => error)).toMatchObject({ code: 'home-identity-mismatch' });
        expect(peekServerReachabilityState(address, credentials.token)).toMatchObject({ phase: 'offline', nextRetryAt, attempt });
    }, 30_000);

    it.each(['login page', 'names no identity'] as const)('sends nothing signed to a machine that names no Home, and calls it unreachable (%s)', async (features) => {
        const { address, port, home } = await connectAtHome();
        await home.close();
        const other = await start(STRANGER, port, { features });
        await invalidateAllServerReachabilitySupervisors();
        await vi.waitFor(() => expect(other.requests()).toBeGreaterThan(0), { timeout: 10_000 });
        await vi.waitFor(() => expect(peekServerReachabilityState(address, credentials.token)?.phase).toBe('offline'));
        expect(await signedRequest(address).catch((error: unknown) => error)).toMatchObject({ code: 'transport_unavailable' });
        expect(peekServerReachabilityState(address, credentials.token)?.failure).toBeUndefined();
        expect(other.signIns()).toBe(0);
    }, 30_000);

    it('does not read another machine\'s 401 as this Home asking to sign in again', async () => {
        const { address, port, home } = await connectAtHome();
        apiSocket.disconnect();
        const lease = await acquireServerReachabilitySupervisor({ serverUrl: address, token: credentials.token, runtimeOrigin: address });
        try {
            await vi.waitFor(() => expect(peekServerReachabilityState(address, credentials.token)?.phase).toBe('online'));
            await home.close();
            const stranger = await start(STRANGER, port, { refuses: true });
            // Node's fetch keeps connections open. Let it see that these were closed, or it reuses a dead one and nothing arrives.
            await new Promise((resolve) => setTimeout(resolve, 100));
            // The App has not noticed the change yet, so this one request still goes out (the accepted gap).
            const outcome = await runtimeFetchWithServerReachability({ serverUrl: address, runtimeOrigin: address,
                token: credentials.token, url: `${address}/v2/cursor`, init: { method: 'GET',
                    headers: { Authorization: `Bearer ${credentials.token}` } }, recoveryRead: false }).catch((error: unknown) => error);
            expect(outcome).toMatchObject({ code: 'home-identity-mismatch' });
            expect(peekServerReachabilityState(address, credentials.token)?.phase).not.toBe('auth_failed');
            const sent = stranger.signIns();
            expect(await signedRequest(address).catch((error: unknown) => error)).toMatchObject({ code: 'home-identity-mismatch' });
            expect(stranger.signIns()).toBe(sent);
            const kept = await TokenStorage.getCredentialsForServerUrl(address, { serverId: HOME });
            expect(kept?.token === credentials.token).toBe(true);
        } finally { await lease.release(); }
    }, 30_000);

    it('asks once who refused, and rechecks once, when several requests are refused together', async () => {
        const { address, port, home } = await connectAtHome();
        apiSocket.disconnect();
        const lease = await acquireServerReachabilitySupervisor({ serverUrl: address, token: credentials.token, runtimeOrigin: address });
        try {
            await vi.waitFor(() => expect(peekServerReachabilityState(address, credentials.token)?.phase).toBe('online'));
            await home.close();
            const stranger = await start(STRANGER, port, { refuses: true });
            await new Promise((resolve) => setTimeout(resolve, 100));
            const answerWhoRefused = stranger.holdIdentityAnswers();
            const request = createServerFetchAtEndpoint({ endpointUrl: address, runtimeOrigin: address, serverId: HOME, credentials,
                recoverStoredCredentials: true });
            const refused = [1, 2, 3, 4, 5].map((read) => request(`/v2/cursor?read=${read}`, undefined, { retry: 'none', recoveryRead: false })
                .catch((error: unknown) => error));
            await vi.waitFor(() => expect(stranger.signIns()).toBe(5));
            await new Promise((resolve) => setTimeout(resolve, 200));
            // Everything unsigned here is an identity question.
            expect(stranger.requests() - stranger.signIns()).toBe(1);
            const answerRecheck = stranger.holdIdentityAnswers();
            answerWhoRefused();
            for (const outcome of await Promise.all(refused)) expect(outcome).toMatchObject({ code: 'home-identity-mismatch' });
            await new Promise((resolve) => setTimeout(resolve, 300));
            expect(stranger.requests() - stranger.signIns()).toBe(2);
            answerRecheck();
            await vi.waitFor(() => expect(peekServerReachabilityState(address, credentials.token)?.phase).toBe('offline'));
            expect(stranger.signIns()).toBe(5);
        } finally { await lease.release(); }
    }, 30_000);

    it('still removes the sign-in when the person\'s own Home refuses it', async () => {
        const { address, port, home } = await connectAtHome();
        apiSocket.disconnect();
        await home.close();
        await start(HOME, port, { refuses: true });
        expect((await signedRequest(address)).status).toBe(401);
        expect(await TokenStorage.getCredentialsForServerUrl(address, { serverId: HOME }) === null).toBe(true);
    }, 30_000);

    it('still renews the sign-in when the person\'s own Home refuses an expired one', async () => {
        const { address, port, home } = await connectAtHome();
        apiSocket.disconnect();
        await home.close();
        // A renewal keeps the sign-in and changes only its expiry.
        const signIn = { currentAccount: true, signInId: 'alice-laptop' };
        const saved = { token: createAccountTokenForTests('alice', signIn), refreshCredential: 'saved-refresh-credential' };
        const renewedToken = createAccountTokenForTests('alice', { ...signIn, expiresAtSeconds: ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS + 1 });
        expect(renewedToken === saved.token).toBe(false);
        await TokenStorage.setCredentialsForServerUrl(address, { serverId: HOME }, saved);
        await start(HOME, port, { refuses: true, renewedToken });
        expect((await signedRequest(address, saved)).status).toBe(200);
        const stored = await TokenStorage.getCredentialsForServerUrl(address, { serverId: HOME });
        expect(stored?.token === renewedToken).toBe(true);
    }, 30_000);

    it('asks nothing more of a Home whose connection is unbroken', async () => {
        const { address, home } = await connectAtHome();
        await new Promise((resolve) => setTimeout(resolve, 300));
        const before = home.requests();
        await signedRequest(address);
        await signedRequest(address);
        expect(home.requests() - before).toBe(2);
    });
});
