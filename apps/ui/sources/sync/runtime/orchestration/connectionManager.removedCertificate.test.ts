import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';

const LOCAL_PORT = 49_161;
const TRIAL_PORT = 49_162;
// The device's certificate store and the local endpoint it dials with: held outside the App.
const device = vi.hoisted(() => ({
    certificate: true,
    expired: false,
    unchanged: false,
    async prepareBinding(_origin: string, attempt: string | null) {
        if (attempt) return { status: 'ready', bindingId: device.unchanged ? 'trial' : 'approved' };
        if (device.expired) return { status: 'failed', code: 'client_certificate_expired' };
        return device.certificate ? { status: 'ready', bindingId: 'approved' } : { status: 'unbound' };
    },
    async startEndpoint(_origin: string, bindingId: string) {
        return bindingId === 'trial'
            ? { handle: 'trial', port: TRIAL_PORT, capability: 'trial-header' }
            : { handle: '1', port: LOCAL_PORT, capability: 'local-header' };
    },
    async stopEndpoint() {},
    async isEndpointListening() { return !device.expired; },
    async commitTrial() {
        if (device.unchanged) return { status: 'unchanged' };
        device.certificate = true;
        return { status: 'committed', previousBindingId: null,
            binding: { label: 'Approved', issuer: null, expiresAt: null, status: 'available', managed: false, locked: false } };
    },
    async removeBinding() {
        device.certificate = false;
        return { status: 'removed', previousBindingId: 'approved' };
    },
}));
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({ homeClientCertificateNative: device }));
vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const { installDisconnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { createHomeGovernanceHarness } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const homes = createHomeGovernanceHarness();
const connection = await import('./connectionManager');
const runtime = await import('@/sync/domains/server/serverRuntime');
const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
const { storage } = await import('@/sync/domains/state/storageStore');
const { homeClientCertificateEndpointActivity, removeHomeClientCertificate } = await import('@/sync/runtime/homeClientCertificates/runtime');
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');

beforeEach(async () => {
    vi.stubGlobal('__TAURI_INTERNALS__', createDesktopSecureStorageBoundary());
    device.certificate = true;
    device.expired = false;
    device.unchanged = false;
    await homes.reset();
});
afterEach(async () => {
    await connection.disconnectActiveServerConnection();
    const { resetServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
    await resetServerReachabilitySupervisors();
    await homes.reset();
});

it('keeps the active Iroh socket and draft when the Home gains an HTTPS certificate', async () => {
    const serverUrl = 'https://mixed-gateway.example.test';
    const homeServerIdentityId = 'srv_mixed';
    const endpointId = 'a'.repeat(64);
    const irohOrigin = 'http://127.0.0.1:49162';
    device.certificate = false;
    const lease = { leaseId: 'mixed-iroh', homeServerIdentityId, homeEndpointId: endpointId,
        runtimeOrigin: irohOrigin, carrier: 'iroh', observedPath: 'direct', startedAtMs: 1 };
    const storageBoundary = createDesktopSecureStorageBoundary();
    const starts = vi.fn(() => lease);
    const stops = vi.fn();
    vi.stubGlobal('__TAURI_INTERNALS__', { async invoke(command: string, args?: Readonly<Record<string, unknown>>) {
        if (command === 'iroh_ensure_home_tunnel') return starts();
        if (command === 'iroh_release_home_tunnel') return stops();
        if (command === 'iroh_get_tunnel_status') {
            return { active: true, connectionActive: true, observedPath: lease.observedPath };
        }
        return storageBoundary.invoke(command, args);
    } });
    const serverId = await homes.addHome({ name: 'Mixed', serverUrl, accountId: 'account-mixed', active: false });
    const descriptor = {
        v: 1, homeServerIdentityId, canonicalServerUrl: serverUrl, revision: 1, endpoints: [
            { kind: 'iroh', endpointId, relayUrls: ['https://relay.example.test/'] },
            { kind: 'https', url: serverUrl },
        ],
    } satisfies import('@happier-dev/protocol/auth/accountDirectory').HomeConnectionDescriptorV1;
    await adoptHomeProfile({ source: 'url', descriptor });
    const httpsTrial = vi.fn();
    const heldReadStarted = createDeferred<void>();
    const finishHeldRead = createDeferred<Response>();
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        if (url.origin === `http://127.0.0.1:${LOCAL_PORT}`) httpsTrial(url.pathname);
        if (url.origin === irohOrigin && url.searchParams.has('held')) {
            init?.signal?.addEventListener('abort', () => finishHeldRead.reject(init.signal?.reason), { once: true });
            heldReadStarted.resolve();
            return await finishHeldRead.promise;
        }
        if (url.pathname.startsWith('/v1/features')) {
            return Response.json(createRootLayoutFeaturesResponse({
                homeConnectionDescriptor: descriptor,
                capabilities: { serverIdentity: { serverIdentityId: homeServerIdentityId } },
            }));
        }
        return await homes.request(`${serverUrl}${url.pathname}${url.search}`, init);
    });

    const { configureConnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    const sockets: import('socket.io-client').Socket[] = [];
    installDisconnectedServerSocketBoundary((socket, socketUrl) => {
        if (socketUrl !== irohOrigin) return;
        sockets.push(socket);
        configureConnectedServerSocketBoundary(socket);
    });
    try {
        await runtime.setActiveServer({ serverId });
        await connection.switchConnectionToActiveServer();
        expect(runtime.getActiveServerSnapshot().carrier).toBe('iroh');
        const { prepareLocalSessionDraftScope, writeExistingSessionDraft, getExistingSessionDraftProjection } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
        const scope = { serverId, accountId: 'account-mixed' };
        await prepareLocalSessionDraftScope(scope);
        writeExistingSessionDraft({ scope, sessionId: 'session-mixed', patch: { text: 'Still writing' } });
        const draft = getExistingSessionDraftProjection(scope, 'session-mixed');
        expect(draft).not.toBeNull();

        const { serverFetch } = await import('@/sync/http/client');
        await vi.waitFor(async () => {
            expect(sockets.at(-1)?.connected).toBe(true);
            expect(runtime.getActiveServerSnapshot().runtimeOrigin).toBe(irohOrigin);
            await expect(serverFetch('/v1/auth/ping', undefined, { retry: 'none' })).resolves.toHaveProperty('ok', true);
        });
        const firstSocket = sockets.at(-1);
        if (!firstSocket) throw new Error('Expected the focused Iroh socket');
        const disconnectCount = vi.mocked(firstSocket.disconnect).mock.calls.length;
        const baseline = sockets.length;
        const heldRead = serverFetch('/v1/auth/ping?held=1', undefined, { retry: 'none' });
        await Promise.race([
            heldReadStarted.promise,
            heldRead.then(() => { throw new Error('The held auth ping completed without reaching the Iroh listener'); }),
        ]);
        const startCount = starts.mock.calls.length;
        const stopCount = stops.mock.calls.length;

        const { replaceSavedHomeCertificate } = await import('@/sync/ops/home/replaceSavedHomeCertificate');
        const { createHomeCertificateAttempt } = await import('@/sync/runtime/homeClientCertificates/selection');
        await expect(replaceSavedHomeCertificate(serverUrl, createHomeCertificateAttempt(serverUrl, 'trial'))).resolves.toBeNull();
        expect(httpsTrial).toHaveBeenCalledWith('/health');
        finishHeldRead.resolve(Response.json({ ok: true }));
        await expect(heldRead).resolves.toHaveProperty('ok', true);
        // A subsequent request over the published Iroh transport must still reach the Home.
        await expect(serverFetch('/v1/auth/ping')).resolves.toHaveProperty('ok', true);
        expect(firstSocket.disconnect).toHaveBeenCalledTimes(disconnectCount);
        expect(firstSocket.connected).toBe(true);
        expect(sockets).toHaveLength(baseline);
        expect(starts).toHaveBeenCalledTimes(startCount);
        expect(stops).toHaveBeenCalledTimes(stopCount);
        expect(getExistingSessionDraftProjection(scope, 'session-mixed')).toEqual(draft);
    } finally {
        finishHeldRead.resolve(Response.json({ ok: true }));
        installDisconnectedServerSocketBoundary();
    }
});

async function openProtectedHome({ iroh, onHeldRead, onPing }: {
    iroh: boolean;
    onHeldRead?: (signal: AbortSignal | null | undefined) => Promise<Response>;
    onPing?: () => Response | undefined;
}) {
    const serverUrl = 'https://gateway.example.test';
    const serverId = await homes.addHome({ name: 'gateway', serverUrl, accountId: 'account-gateway', active: false });
    const homeServerIdentityId = 'srv_gateway';
    // A Home that also offers Iroh proves itself again over HTTPS before it is used.
    await adoptHomeProfile({ source: 'url', descriptor: {
        v: 1, homeServerIdentityId, canonicalServerUrl: serverUrl, revision: 1, endpoints: [
            { kind: 'https', url: serverUrl },
            ...(iroh ? [{ kind: 'iroh' as const, endpointId: 'a'.repeat(64), relayUrls: ['https://relay.example.test/'] }] : []),
        ],
    } });
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        if (url.origin === `http://127.0.0.1:${LOCAL_PORT}` || url.origin === `http://127.0.0.1:${TRIAL_PORT}`) {
            if (url.port === String(LOCAL_PORT) && url.pathname === '/v1/auth/ping') {
                const response = onPing?.();
                if (response) return response;
            }
            if (url.searchParams.has('held') && onHeldRead) return await onHeldRead(init?.signal);
            if (url.pathname.startsWith('/v1/features')) {
                return Response.json(createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: homeServerIdentityId } } }));
            }
            return await homes.request(`${serverUrl}${url.pathname}${url.search}`, init);
        }
        if (url.origin !== serverUrl) return await homes.request(input, init);
        return new Response('<html><body><h1>400 Bad Request</h1>No required SSL certificate was sent</body></html>',
            { status: 400, headers: { 'Content-Type': 'text/html' } });
    });
    await runtime.setActiveServer({ serverId });
    await connection.switchConnectionToActiveServer();
    expect(connection.isAppliedActiveServerRuntimeAvailable()).toBe(true);
    return serverUrl;
}

it('says a certificate is needed after the person removes the one the open Home requires', async () => {
    const serverUrl = await openProtectedHome({ iroh: true });

    await expect(removeHomeClientCertificate(serverUrl)).resolves.toBeNull();

    await vi.waitFor(() => expect(storage.getState().homeAdmission?.verdict).toEqual({
        kind: 'refused', code: 'client_certificate_required', retryable: false,
    }));
    expect(connection.isAppliedActiveServerRuntimeAvailable()).toBe(false);
});

it.each([true, false])('says the certificate has expired when that happened while the App was away (also offers Iroh: %s)', async (iroh) => {
    await openProtectedHome({ iroh });

    homeClientCertificateEndpointActivity.markSuspended();
    device.expired = true;
    await homeClientCertificateEndpointActivity.markForeground();

    await vi.waitFor(() => expect(storage.getState().homeAdmission?.verdict).toEqual({
        kind: 'refused', code: 'client_certificate_expired', retryable: false,
    }));
    expect(connection.isAppliedActiveServerRuntimeAvailable()).toBe(false);
});

it('publishes the first certificate on the connected HTTPS Home for both socket and requests', async () => {
    const serverUrl = 'https://open-gateway.example.test';
    device.certificate = false;
    const serverId = await homes.addHome({ name: 'Open', serverUrl, accountId: 'account-open', active: false });
    const loopbackOrigin = `http://127.0.0.1:${LOCAL_PORT}`;
    const fetches = vi.fn();
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        if (url.origin === loopbackOrigin || url.origin === serverUrl) {
            fetches(url.origin, url.pathname);
            return await homes.request(`${serverUrl}${url.pathname}${url.search}`, init);
        }
        return await homes.request(input, init);
    });
    const { configureConnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    const dial = vi.fn();
    installDisconnectedServerSocketBoundary((socket, socketUrl) => {
        if (socketUrl !== loopbackOrigin && socketUrl !== serverUrl) return;
        dial(socketUrl);
        configureConnectedServerSocketBoundary(socket);
    });
    try {
        await runtime.setActiveServer({ serverId });
        await connection.switchConnectionToActiveServer();
        await vi.waitFor(() => expect(dial).toHaveBeenLastCalledWith(serverUrl));
        const { replaceSavedHomeCertificate } = await import('@/sync/ops/home/replaceSavedHomeCertificate');
        const { createHomeCertificateAttempt } = await import('@/sync/runtime/homeClientCertificates/selection');
        await expect(replaceSavedHomeCertificate(serverUrl, createHomeCertificateAttempt(serverUrl, 'trial'))).resolves.toBeNull();
        await vi.waitFor(() => expect(dial).toHaveBeenLastCalledWith(loopbackOrigin));
        const { serverFetch } = await import('@/sync/http/client');
        fetches.mockClear();
        await expect(serverFetch('/v1/auth/ping')).resolves.toHaveProperty('ok', true);
        expect(fetches).toHaveBeenCalledWith(loopbackOrigin, '/v1/auth/ping');
        expect(fetches).not.toHaveBeenCalledWith(serverUrl, '/v1/auth/ping');
    } finally {
        installDisconnectedServerSocketBoundary();
    }
});

it('verifies an unchanged selection while the focused Home keeps its in-flight request', async () => {
    const started = createDeferred<void>();
    const reply = createDeferred<Response>();
    const serverUrl = await openProtectedHome({ iroh: false, onHeldRead: signal => {
        signal?.addEventListener('abort', () => reply.reject(signal.reason), { once: true });
        started.resolve();
        return reply.promise;
    } });
    const { serverFetch } = await import('@/sync/http/client');
    const { replaceSavedHomeCertificate } = await import('@/sync/ops/home/replaceSavedHomeCertificate');
    const { createHomeCertificateAttempt } = await import('@/sync/runtime/homeClientCertificates/selection');
    const pending = serverFetch('/v1/auth/ping?held=1', undefined, { retry: 'none' });
    const outcome = pending.catch((error: unknown) => error);
    try {
        await started.promise;
        device.unchanged = true;
        await expect(replaceSavedHomeCertificate(serverUrl, createHomeCertificateAttempt(serverUrl, 'trial'))).resolves.toBeNull();
        reply.resolve(Response.json({ ok: true }));
        await expect(outcome).resolves.toHaveProperty('ok', true);
    } finally {
        reply.resolve(Response.json({ ok: true }));
        await outcome;
    }
});

it('reopens the refused focused Home after the saved certificate is selected unchanged', async () => {
    const serverUrl = await openProtectedHome({ iroh: false });
    homeClientCertificateEndpointActivity.markSuspended();
    device.expired = true;
    await homeClientCertificateEndpointActivity.markForeground();
    await vi.waitFor(() => expect(storage.getState().homeAdmission?.verdict).toMatchObject({
        kind: 'refused', code: 'client_certificate_expired',
    }));
    expect(connection.isAppliedActiveServerRuntimeAvailable()).toBe(false);

    device.expired = false;
    device.unchanged = true;
    const { replaceSavedHomeCertificate } = await import('@/sync/ops/home/replaceSavedHomeCertificate');
    const { createHomeCertificateAttempt } = await import('@/sync/runtime/homeClientCertificates/selection');
    await expect(replaceSavedHomeCertificate(serverUrl, createHomeCertificateAttempt(serverUrl, 'trial'))).resolves.toBeNull();
    await vi.waitFor(() => expect(connection.isAppliedActiveServerRuntimeAvailable()).toBe(true));
    const { serverFetch } = await import('@/sync/http/client');
    await expect(serverFetch('/v1/auth/ping')).resolves.toHaveProperty('ok', true);
});

it.each([
    { body: 'The SSL certificate error', code: 'client_certificate_rejected' },
    { body: 'Bad Request', code: 'http_bad_request' },
])('reopens the held focused Home after the gateway returns $code', async ({ body, code }) => {
    const { configureConnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);
    try {
        let gatewayRefuses = false;
        const serverUrl = await openProtectedHome({ iroh: false, onPing: () =>
            gatewayRefuses ? new Response(body, { status: 400, headers: { 'Content-Type': 'text/html' } }) : undefined });
        const endpoint = runtime.getActiveServerCertificateEndpoint();
        expect(endpoint).not.toBeNull();
        const { readHomeCredentialObservation } = await import('./homeAccountChange');
        const token = readHomeCredentialObservation(runtime.getActiveServerSnapshot().serverId)?.token;
        expect(token).toBeTruthy();
        const reachability = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        const state = () => reachability.peekServerReachabilityState(serverUrl, token, runtime.getActiveServerCertificateEndpoint() ?? undefined);
        await vi.waitFor(() => expect(state()?.phase).toBe('online'));

        gatewayRefuses = true;
        await reachability.invalidateAllServerReachabilitySupervisors();
        await vi.waitFor(() => expect(state()).toMatchObject({ phase: 'offline', failure: { code } }));
        expect(runtime.getActiveServerCertificateEndpoint()).toBe(endpoint);
        gatewayRefuses = false;

        device.unchanged = true;
        const { replaceSavedHomeCertificate } = await import('@/sync/ops/home/replaceSavedHomeCertificate');
        const { createHomeCertificateAttempt } = await import('@/sync/runtime/homeClientCertificates/selection');
        await expect(replaceSavedHomeCertificate(serverUrl, createHomeCertificateAttempt(serverUrl, 'trial'))).resolves.toBeNull();
        await vi.waitFor(() => expect(state()?.phase).toBe('online'));
        const { serverFetch } = await import('@/sync/http/client');
        await expect(serverFetch('/v1/auth/ping', undefined, { retry: 'none' })).resolves.toHaveProperty('ok', true);
    } finally {
        installDisconnectedServerSocketBoundary();
    }
});
