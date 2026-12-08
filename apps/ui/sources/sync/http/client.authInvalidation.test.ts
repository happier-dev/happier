import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// The real Sync lifecycle also reaches browser record storage; replace only IndexedDB.
import 'fake-indexeddb/auto';
import { ACCOUNT_ENCRYPTION_FIRST_KEY_PENDING_TTL_MS, TokenStorage } from '@/auth/storage/tokenStorage';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDeferred } from '@/dev/testkit';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance, type HomeGovernanceHarness } from '@/dev/testkit/harness/homeGovernanceHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { isServerFetchConnectivityProbeRequest } from '@/dev/testkit/mocks/serverFetch';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { getActiveServerSnapshot, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { subscribeAuthCredentialsInvalidation, type AuthCredentialsInvalidationEvent } from '@/sync/runtime/orchestration/authCredentialsInvalidation';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

installTokenStorageWebPlatformMocks();
await initializeRealAppRuntimeForTests();

const rejectedToken = createAccountTokenForTests('auth-account');
// Renewed credentials retain the same Account while changing the opaque bearer.
const replacementToken = rejectedToken.replace(/\.signature$/, '.signature-refreshed');
let storageBoundary: ReturnType<typeof installLocalStorageMock>;
let locksBoundary: ReturnType<typeof installWebLockManagerMock>;
let unsubscribe: () => void;
const events: AuthCredentialsInvalidationEvent[] = [];
let preparedHomeHarness: HomeGovernanceHarness | null = null;

beforeEach(async () => {
    storageBoundary = installLocalStorageMock();
    locksBoundary = installWebLockManagerMock();
    await upsertAndActivateServer({ serverUrl: 'http://localhost:3012', name: 'Authentication Home' });
    events.length = 0;
    unsubscribe = subscribeAuthCredentialsInvalidation((event) => { events.push(event); });
});

afterEach(async () => {
    await preparedHomeHarness?.reset();
    preparedHomeHarness = null;
    const { resetServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
    await resetServerReachabilitySupervisors();
    const { stopAllEndpointSupervisorsForTests } = await import('@/sync/runtime/connectivity/endpointSupervisorPool');
    await stopAllEndpointSupervisorsForTests();
    unsubscribe();
    resetRuntimeFetch();
    locksBoundary.restore();
    storageBoundary.restore();
    vi.restoreAllMocks();
});

function installRejectedBearerBoundary(onRequest?: (init?: RequestInit) => Promise<Response>) {
    const requests: (RequestInit & { path: string })[] = [];
    setRuntimeFetch(async (input, init) => {
        const path = new URL(String(input)).pathname;
        if (isServerFetchConnectivityProbeRequest(input)) return Response.json({});
        if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
        requests.push({ ...init, path, headers: new Headers(init?.headers) });
        return onRequest ? await onRequest(init) : new Response(null, { status: 401 });
    });
    return requests;
}

async function restorePreparedSocketHome() {
    const harness = createHomeGovernanceHarness();
    preparedHomeHarness = harness;
    installHomeGovernanceBoundaries(harness);
    const serverUrl = 'http://localhost:3012';
    const serverId = await harness.addHome({
        name: 'Authentication Home', serverUrl, accountId: 'auth-account',
        credentials: { token: rejectedToken },
    });
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    await restoreConnectionToActiveServer({ token: rejectedToken });
    const { apiSocket } = await import('@/sync/api/session/apiSocket');
    return { harness, serverId, serverUrl, apiSocket };
}

describe('serverFetch auth invalidation', () => {
    it('renews an expiring bearer before a non-idempotent write is issued', async () => {
        const parts = rejectedToken.split('.');
        const payload = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'));
        const expiring = `${parts[0]}.${Buffer.from(JSON.stringify({ ...payload,
            exp: Math.floor(Date.now() / 1000) + 60 })).toString('base64url')}.${parts[2]}`;
        await TokenStorage.setCredentials({ token: expiring, refreshCredential: 'hpr1.signin.secret' });
        const requests: string[] = [];
        setRuntimeFetch(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (isServerFetchConnectivityProbeRequest(input)) return Response.json({});
            if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
            requests.push(path);
            if (path === '/v1/auth/refresh-credential') {
                return Response.json({ token: replacementToken, refreshCredential: 'hpr1.signin.next' });
            }
            return new Response(null, { status: new Headers(init?.headers).get('authorization')
                === `Bearer ${replacementToken}` ? 200 : 401 });
        });
        const { serverFetch } = await import('./client');
        expect((await serverFetch('/v1/account/settings', { method: 'POST', body: '{}' })).status).toBe(200);
        expect(requests).toEqual(['/v1/auth/refresh-credential', '/v1/account/settings']);
        expect(await TokenStorage.getCredentials()).toEqual({ token: replacementToken,
            refreshCredential: 'hpr1.signin.next' });
    });
    it('renews a paired device on 401 before removing its sign-in', async () => {
        await TokenStorage.setCredentials({ token: rejectedToken, refreshCredential: 'hpr1.signin.secret' });
        const requests: string[] = [];
        setRuntimeFetch(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (isServerFetchConnectivityProbeRequest(input)) return Response.json({});
            if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
            requests.push(path);
            if (path === '/v1/auth/refresh-credential') return Response.json({ token: replacementToken, refreshCredential: 'hpr1.signin.new-secret' });
            return new Response(null, { status: new Headers(init?.headers).get('authorization') === `Bearer ${replacementToken}` ? 200 : 401 });
        });
        const { serverFetch } = await import('./client');
        expect((await serverFetch('/v1/machines')).status).toBe(200);
        expect(requests).toEqual(['/v1/machines', '/v1/auth/refresh-credential', '/v1/machines']);
        expect(await TokenStorage.getCredentials()).toEqual({ token: replacementToken, refreshCredential: 'hpr1.signin.new-secret' });
        expect(events).toEqual([]);
    });
    it('retains the refresh credential when renewal is temporarily unavailable', async () => {
        const credentials = { token: rejectedToken, refreshCredential: 'hpr1.signin.secret' };
        await TokenStorage.setCredentials(credentials);
        setRuntimeFetch(async (input) => {
            const path = new URL(String(input)).pathname;
            if (isServerFetchConnectivityProbeRequest(input)) return Response.json({});
            if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/auth/refresh-credential') return new Response(null, { status: 503 });
            return new Response(null, { status: 401 });
        });
        const { serverFetch } = await import('./client');
        expect((await serverFetch('/v1/machines')).status).toBe(401);
        expect(await TokenStorage.getCredentials()).toEqual(credentials);
        expect(events).toEqual([]);
    });
    it.each([
        { transport: 'endpoint', recoverStoredCredentials: true },
        { transport: 'endpoint', recoverStoredCredentials: false },
        { transport: 'captured', recoverStoredCredentials: true },
    ])('retires a $transport bearer with recovery=$recoverStoredCredentials independently of reachability supervision', async ({ transport, recoverStoredCredentials }) => {
        await TokenStorage.setCredentials({ token: rejectedToken });
        installRejectedBearerBoundary();
        const { serverId, serverUrl } = getActiveServerSnapshot();
        const { createServerFetchAtEndpoint } = await import('./client');
        const request = createServerFetchAtEndpoint({ endpointUrl: serverUrl, serverId,
            credentials: { token: rejectedToken }, recoverStoredCredentials });
        const { createCapturedServerReadTransport } = await import('@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport');
        const status = transport === 'endpoint'
            ? (await request('/v1/machines', undefined, { retry: 'none' })).status
            : await createCapturedServerReadTransport({ serverId, profile: { serverUrl }, credentials: { token: rejectedToken } })
                .read('/v1/machines', undefined, { retry: 'none' }, async response => response.status);
        expect(status).toBe(401);
        expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId }))
            .toEqual(recoverStoredCredentials ? null : { token: rejectedToken });
        expect(events).toMatchObject(recoverStoredCredentials ? [{ kind: 'credentials_removed', serverId, serverUrl }] : []);
    });

    it('retains marked first-key custody and credential bytes without retrying the rejected bearer', async () => {
        const { serverId, serverUrl } = getActiveServerSnapshot();
        const createdAt = Date.now();
        const markedCustody = {
            provider: 'github', proof: 'proof-a', secret: 'secret-a', serverId, serverUrl,
            accountEncryptionFirstKey: {
                accountId: 'auth-account', requestDigest: `aemrb1_${'A'.repeat(43)}`,
                requestJson: '{}', pending: 'pending-a', createdAt,
                expiresAt: createdAt + ACCOUNT_ENCRYPTION_FIRST_KEY_PENDING_TTL_MS, migrationSubmissionAttempted: true as const,
            },
        };
        expect(await TokenStorage.setCredentials({ token: rejectedToken, secret: 'secret-a' })).toBe(true);
        expect(await TokenStorage.setPendingExternalAuth(markedCustody)).toBe(true);
        const { guardAccountEncryptionFirstKeyCredentialMutation } = await import('@/sync/ops/account/accountEncryptionFirstKeyExternalAuth');
        expect(await guardAccountEncryptionFirstKeyCredentialMutation({ serverId, serverUrl }))
            .toMatchObject({ kind: 'finish_encryption_setup', recovery: { pending: markedCustody } });
        const requests = installRejectedBearerBoundary(async (init) => new Response(null, {
            status: new Headers(init?.headers).get('authorization') === `Bearer ${replacementToken}` ? 200 : 401,
        }));
        const { serverFetch } = await import('./client');
        expect((await serverFetch('/v1/machines')).status).toBe(401);
        expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId })).toEqual({ token: rejectedToken, secret: 'secret-a' });
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({ kind: 'first_key_recovery_required', serverId, serverUrl,
            recovery: { pending: { accountEncryptionFirstKey: { migrationSubmissionAttempted: true,
                rejectedCredentialTokenDigest: expect.any(String) } } } });
        const { peekServerReachabilityToken } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        expect(peekServerReachabilityToken(serverUrl, null)).toBeNull();

        expect((await serverFetch('/v1/machines')).status).toBe(401);
        expect((await serverFetch('/v1/machines', { headers: { Authorization: `Bearer ${rejectedToken}` } }, { includeAuth: false })).status).toBe(401);
        expect(requests.map(request => ({ path: request.path, authorization: new Headers(request.headers).get('authorization') })))
            .toEqual([
                { path: '/v1/machines', authorization: `Bearer ${rejectedToken}` },
                { path: '/v1/machines', authorization: null },
                { path: '/v1/machines', authorization: null },
            ]);
        expect(events).toHaveLength(1);

        expect(await TokenStorage.setCredentials({ token: replacementToken, secret: 'secret-a' })).toBe(true);
        expect((await serverFetch('/v1/machines')).status).toBe(200);
        expect((await serverFetch('/v1/machines', { method: 'POST', headers: { Authorization: `Bearer ${rejectedToken}` } }, { includeAuth: false, retry: 'none' })).status).toBe(401);
        expect((await serverFetch('/v1/machines', undefined, { retry: 'none' })).status).toBe(200);
        expect(new Headers(requests[3]?.headers).get('authorization')).toBe(`Bearer ${replacementToken}`);
        expect(new Headers(requests[5]?.headers).get('authorization')).toBe(`Bearer ${replacementToken}`);
        expect(events).toHaveLength(1);
        expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId })).toEqual({ token: replacementToken, secret: 'secret-a' });
    });

    it('retains requester credentials for a typed daemon invalid_token refusal', async () => {
        await TokenStorage.setCredentials({ token: rejectedToken });
        // Home has authenticated the bearer; this HTTP boundary represents a
        // refused daemon proof, not rejection of that bearer.
        installRejectedBearerBoundary(async () => Response.json(
            { error: 'invalid_request', code: 'invalid_token' }, { status: 400 },
        ));
        const { serverId, serverUrl } = getActiveServerSnapshot();
        const { createServerFetchAtEndpoint } = await import('./client');
        const request = createServerFetchAtEndpoint({ endpointUrl: serverUrl, serverId,
            credentials: { token: rejectedToken }, recoverStoredCredentials: true });
        const response = await request('/v1/actions/machines.services.list', { method: 'POST' });
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'invalid_request', code: 'invalid_token' });
        expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId })).toMatchObject({ token: rejectedToken });
        expect(events).toEqual([]);
    });

    it('invalidates stored credentials when the server returns 401 for an authenticated request', async () => {
        await TokenStorage.setCredentials({ token: rejectedToken });
        const requests = installRejectedBearerBoundary();
        const { serverFetch } = await import('./client');
        expect((await serverFetch('/v1/machines')).status).toBe(401);
        const { serverId, serverUrl } = getActiveServerSnapshot();
        expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId })).toBeNull();
        expect(requests).toHaveLength(1);
        expect(events).toMatchObject([{ kind: 'credentials_removed', serverId, serverUrl }]);
    });

    it('invalidates stored credentials when includeAuth=false but an Authorization header is present', async () => {
        await TokenStorage.setCredentials({ token: rejectedToken });
        installRejectedBearerBoundary();
        const { serverFetch } = await import('./client');
        expect((await serverFetch('/v1/machines', { headers: { Authorization: `Bearer ${rejectedToken}` } }, { includeAuth: false })).status).toBe(401);
        const { serverId, serverUrl } = getActiveServerSnapshot();
        expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId })).toBeNull();
        expect(events).toMatchObject([{ kind: 'credentials_removed', serverId, serverUrl }]);
    });

    it('retries idempotent requests once with a refreshed credential without invalidating its replacement', async () => {
        await TokenStorage.setCredentials({ token: rejectedToken });
        let requestCount = 0;
        const requests = installRejectedBearerBoundary(async () => {
            if (++requestCount === 1) {
                // A response arrives after another sign-in has published its real
                // credential; conditional invalidation must retain that replacement.
                await TokenStorage.setCredentials({ token: replacementToken });
                return new Response(null, { status: 401 });
            }
            return new Response(null, { status: 200 });
        });
        const { serverFetch } = await import('./client');
        expect((await serverFetch('/v1/account/profile', { method: 'GET', headers: { Authorization: `Bearer ${rejectedToken}` } }, { includeAuth: false })).status).toBe(200);
        expect(requests).toHaveLength(2);
        expect(new Headers(requests[0]?.headers).get('authorization')).toBe(`Bearer ${rejectedToken}`);
        expect(new Headers(requests[1]?.headers).get('authorization')).toBe(`Bearer ${replacementToken}`);
        expect(await TokenStorage.getCredentials()).toEqual({ token: replacementToken });
        expect(events).toHaveLength(0);
    });

    it('does not emit an auth-credential invalidation notification when the stored credentials were not invalidated', async () => {
        await TokenStorage.setCredentials({ token: replacementToken });
        const requests = installRejectedBearerBoundary(async (init) => new Response(null, {
            status: new Headers(init?.headers).get('authorization') === `Bearer ${replacementToken}` ? 200 : 401,
        }));
        const { serverFetch } = await import('./client');
        expect((await serverFetch('/v1/machines', { headers: { Authorization: `Bearer ${rejectedToken}` } }, { includeAuth: false })).status).toBe(200);
        const { serverId, serverUrl } = getActiveServerSnapshot();
        expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId })).toEqual({ token: replacementToken });
        expect(events).toHaveLength(0);
        expect(requests.map(request => new Headers(request.headers).get('authorization')))
            .toEqual([`Bearer ${rejectedToken}`, `Bearer ${replacementToken}`]);
    });

    it('does not retire replacement credentials when a write rejects an explicit old bearer', async () => {
        await TokenStorage.setCredentials({ token: replacementToken });
        const requests = installRejectedBearerBoundary(async (init) => new Response(null, {
            status: new Headers(init?.headers).get('authorization') === `Bearer ${replacementToken}` ? 200 : 401,
        }));
        const { serverFetch } = await import('./client');
        expect((await serverFetch('/v1/machines', { method: 'POST', headers: { Authorization: `Bearer ${rejectedToken}` } }, { includeAuth: false })).status).toBe(401);
        const { serverId, serverUrl } = getActiveServerSnapshot();
        expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId })).toEqual({ token: replacementToken });
        expect(events).toHaveLength(0);
        expect(requests.map(request => new Headers(request.headers).get('authorization'))).toEqual([`Bearer ${rejectedToken}`]);
    });

    it('preserves an empty prepared write 401 after its own rejected credential is retired', async () => {
        const { harness, serverId, serverUrl, apiSocket } = await restorePreparedSocketHome();
        const path = '/v1/account/encryption/migrate';
        harness.answer(serverId, `POST ${path}`, { status: 401, body: { rejectedBody: 'must not escape retired authority' } });

        const response = await apiSocket.request(path, { method: 'POST', body: '{}' }, { retry: 'none' });
        expect(response.status).toBe(401);
        expect(await response.text()).toBe('');
        expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId })).toBeNull();
        expect(harness.requestsFor(path)).toHaveLength(1);
        expect(events).toMatchObject([{ kind: 'credentials_removed', serverId, serverUrl }]);
    });

    it('rejects a prepared write after replacement credentials retire its captured authority', async () => {
        const { harness, serverId, serverUrl, apiSocket } = await restorePreparedSocketHome();
        const path = '/v1/account/encryption/migrate';
        const responseReady = createDeferred<void>();
        harness.answer(serverId, `POST ${path}`, { status: 401, body: { rejectedBody: 'old authority' }, respondAfter: responseReady.promise });
        const pending = apiSocket.request(path, { method: 'POST', body: '{}' }, { retry: 'none' });
        const rejected = expect(pending).rejects.toMatchObject({ name: 'StaleServerGenerationError', retryable: false });
        try {
            await waitForHomeGovernance(() => expect(harness.requestsFor(path)).toHaveLength(1));
            expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, { token: replacementToken })).toBe(true);
            responseReady.resolve();
            await rejected;
            expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId })).toEqual({ token: replacementToken });
            expect(harness.requestsFor(path)).toHaveLength(1);
            expect(events).toHaveLength(0);
        } finally {
            responseReady.resolve();
        }
    });
});
