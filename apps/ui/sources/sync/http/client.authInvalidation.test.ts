import tweetnacl from 'tweetnacl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAccountEncryptionMigrateRequestBindingDigestV1 } from '@happier-dev/protocol/account/encryptionMigrate';
import { ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';
// The real Sync lifecycle also reaches browser record storage; replace only IndexedDB.
import 'fake-indexeddb/auto';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDeferred } from '@/dev/testkit';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance, type HomeGovernanceHarness } from '@/dev/testkit/harness/homeGovernanceHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { isServerFetchConnectivityProbeRequest } from '@/dev/testkit/mocks/serverFetch';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createAccountEncryptionFirstKeyFixture } from '@/dev/testkit/fixtures/accountEncryptionFirstKey';
import { getActiveServerSnapshot, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { subscribeAuthCredentialsInvalidation, type AuthCredentialsInvalidationEvent } from '@/sync/runtime/orchestration/authCredentialsInvalidation';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const { Platform } = await import('react-native');
const { ACCOUNT_ENCRYPTION_FIRST_KEY_PENDING_TTL_MS, TokenStorage } = await import('@/auth/storage/tokenStorage');
await initializeRealAppRuntimeForTests();

const rejectedToken = createAccountTokenForTests('auth-account');
// Renewed credentials retain the same Account while changing the opaque bearer.
const replacementToken = rejectedToken.replace(/\.signature$/, '.signature-refreshed');
let storageBoundary: ReturnType<typeof installLocalStorageMock>;
let locksBoundary: ReturnType<typeof installWebLockManagerMock>;
let browser: Awaited<ReturnType<typeof installBrowserRuntimeForTests>> | undefined;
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
    if (preparedHomeHarness) {
        // A tested credential departure can clear the active Account scope before
        // the harness can use it to identify and disconnect the prepared runtime.
        const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
        await disconnectActiveServerConnection();
        await preparedHomeHarness.reset();
        preparedHomeHarness = null;
    }
    const { resetServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
    await resetServerReachabilitySupervisors();
    const { stopAllEndpointSupervisorsForTests } = await import('@/sync/runtime/connectivity/endpointSupervisorPool');
    await stopAllEndpointSupervisorsForTests();
    unsubscribe();
    resetRuntimeFetch();
    browser?.restore();
    browser = undefined;
    locksBoundary.restore();
    storageBoundary.restore();
    vi.restoreAllMocks();
});

function homeRejectsBearer(): Response {
    return Response.json({ error: 'invalid_token' }, { status: 401 });
}

function installRejectedBearerBoundary(onRequest?: (init: RequestInit | undefined, path: string) => Promise<Response>) {
    const requests: (RequestInit & { path: string })[] = [];
    setRuntimeFetch(async (input, init) => {
        const path = new URL(String(input)).pathname;
        if (isServerFetchConnectivityProbeRequest(input)) return Response.json({});
        if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({
            features: { auth: { login: { keyChallenge: { enabled: false } } } },
        }));
        requests.push({ ...init, path, headers: new Headers(init?.headers) });
        if (onRequest) return await onRequest(init, path);
        return path === ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1
            ? Response.json({ error: 'invalid_refresh_credential' }, { status: 401 })
            : homeRejectsBearer();
    });
    return requests;
}

async function persistBrowserCredential(
    runtime: Awaited<ReturnType<typeof installBrowserRuntimeForTests>>,
    target: { serverId: string; serverUrl: string },
    credentials: AuthCredentials,
) {
    expect(Platform.OS).toBe('web');
    expect(window.localStorage).toBe(runtime.storage);
    expect(await TokenStorage.setCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId }, credentials)).toBe(true);
    expect(await TokenStorage.getCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId })).toEqual(credentials);
    const raw = JSON.stringify(credentials);
    const keys = Array.from({ length: runtime.storage.length }, (_, index) => runtime.storage.key(index));
    const credentialKeys = keys.filter((key): key is string => key !== null && key.startsWith('auth_credentials')
        && runtime.storage.getItem(key) === raw);
    expect(credentialKeys).toHaveLength(1);
    return { key: credentialKeys[0]!, raw };
}

async function restorePreparedSocketHome(credentials: AuthCredentials = { token: rejectedToken }) {
    const harness = createHomeGovernanceHarness();
    preparedHomeHarness = harness;
    installHomeGovernanceBoundaries(harness);
    const serverUrl = 'http://localhost:3012';
    const serverId = await harness.addHome({
        name: 'Authentication Home', serverUrl, accountId: 'auth-account',
        credentials,
    });
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    await restoreConnectionToActiveServer(credentials);
    const { apiSocket } = await import('@/sync/api/session/apiSocket');
    const active = getActiveServerSnapshot();
    const prepared = apiSocket.getPreparedAccountCredentials({ endpoint: active.serverUrl, serverId, generation: active.generation });
    expect(prepared?.token === credentials.token).toBe(true);
    return { harness, serverId, serverUrl, apiSocket };
}

describe('serverFetch auth invalidation', () => {
    describe.each(['plain', 'encrypted'] as const)('saved %s sign-in', (mode) => {
        it.each([
            { source: 'HTML gateway', body: '<html>Sign in</html>', type: 'text/html', refused: false },
            { source: 'JSON gateway', body: '{"error":"access_denied"}', type: 'application/json', refused: false },
            { source: 'empty gateway', body: null, type: 'text/plain', refused: false },
            { source: 'Home effect refusal', body: '{"error":"invalid_token","authorizationRefusal":"effect_family"}', type: 'application/json', refused: false },
            { source: 'Home authentication fault', body: '{"error":"Authentication failed"}', type: 'application/json', refused: false },
            { source: 'current Home', body: '{"error":"invalid_token"}', type: 'application/json', refused: true },
            { source: '0.2 Home', body: '{"error":"Invalid token","code":"invalid-token"}', type: 'application/json', refused: true },
            { source: 'older Home', body: '{"error":"Invalid token"}', type: 'application/json', refused: true },
            { source: 'Home with deleted Account', body: '{"error":"Invalid token","code":"account-not-found"}', type: 'application/json', refused: true },
        ])('uses the $source verdict before retiring a sign-in', async ({ body, type, refused }) => {
            const credentials = mode === 'plain' ? { token: rejectedToken } : {
                token: rejectedToken, secret: Buffer.alloc(32, 7).toString('base64url'),
            };
            const { serverId, serverUrl } = getActiveServerSnapshot();
            await TokenStorage.setCredentials(credentials);
            expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId })).toEqual(credentials);
            installRejectedBearerBoundary(async () => new Response(body, {
                status: 401, headers: { 'Content-Type': type },
            }));
            const { serverFetch } = await import('./client');
            const response = await serverFetch('/v1/machines');
            expect(response.status).toBe(401);
            expect(await response.text()).toBe(body ?? '');
            const removed = refused && mode === 'plain';
            expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId })).toEqual(removed ? null : credentials);
            expect(events.map(event => event.kind)).toEqual(removed ? ['credentials_removed'] : []);
        });
    });

    it.each([
        { source: 'gateway', answer: () => new Response('<html>Sign in</html>', { status: 401 }), removed: false },
        { source: 'Home', answer: () => Response.json({ error: 'invalid_refresh_credential' }, { status: 401 }), removed: true },
    ])('uses the $source renewal response after the Home rejects an access token', async ({ answer, removed }) => {
        const credentials = { token: rejectedToken, refreshCredential: 'hpr1.original-sign-in.secret' };
        await TokenStorage.setCredentials(credentials);
        installRejectedBearerBoundary(async (_init, path) => path === ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1
            ? answer()
            : Response.json({ error: 'invalid_token' }, { status: 401 }));
        const { serverFetch } = await import('./client');
        if (removed) expect((await serverFetch('/v1/machines')).status).toBe(401);
        else await expect(serverFetch('/v1/machines')).rejects.toMatchObject({ name: 'HomeSignInRenewalUnavailableError' });
        expect(await TokenStorage.getCredentials()).toEqual(removed ? null : credentials);
    });

    it('renews an expiring bearer before a non-idempotent write is issued', async () => {
        const signedScope = { currentAccount: true, signInId: 'original-sign-in' };
        const expiring = createAccountTokenForTests('auth-account', {
            ...signedScope, expiresAtSeconds: Math.floor(Date.now() / 1000) + 60,
        });
        const renewed = createAccountTokenForTests('auth-account', signedScope);
        await TokenStorage.setCredentials({ token: expiring, refreshCredential: 'hpr1.signin.secret' });
        const requests: string[] = [];
        setRuntimeFetch(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (isServerFetchConnectivityProbeRequest(input)) return Response.json({});
            if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
            requests.push(path);
            if (path === '/v1/auth/refresh-credential') {
                return Response.json({ token: renewed, refreshCredential: 'hpr1.signin.next' });
            }
            return new Headers(init?.headers).get('authorization') === `Bearer ${renewed}`
                ? new Response(null, { status: 200 }) : homeRejectsBearer();
        });
        const { serverFetch } = await import('./client');
        expect((await serverFetch('/v1/account/settings', { method: 'POST', body: '{}' })).status).toBe(200);
        expect(requests).toEqual(['/v1/auth/refresh-credential', '/v1/account/settings']);
        expect(await TokenStorage.getCredentials()).toEqual({ token: renewed,
            refreshCredential: 'hpr1.signin.next' });
    });
    it('renews a paired device on 401 before removing its sign-in', async () => {
        const pairedToken = createAccountTokenForTests('auth-account', { currentAccount: true, signInId: 'signin' });
        const renewedToken = pairedToken.replace(/\.signature$/, '.signature-renewed');
        await TokenStorage.setCredentials({ token: pairedToken, refreshCredential: 'hpr1.signin.secret' });
        const requests: string[] = [];
        setRuntimeFetch(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (isServerFetchConnectivityProbeRequest(input)) return Response.json({});
            if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
            requests.push(path);
            if (path === '/v1/auth/refresh-credential') return Response.json({ token: renewedToken, refreshCredential: 'hpr1.signin.new-secret' });
            return new Headers(init?.headers).get('authorization') === `Bearer ${renewedToken}`
                ? new Response(null, { status: 200 }) : homeRejectsBearer();
        });
        const { serverFetch } = await import('./client');
        expect((await serverFetch('/v1/machines')).status).toBe(200);
        expect(requests).toEqual(['/v1/machines', '/v1/auth/refresh-credential', '/v1/machines']);
        expect(await TokenStorage.getCredentials()).toEqual({ token: renewedToken, refreshCredential: 'hpr1.signin.new-secret' });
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
            return homeRejectsBearer();
        });
        const { serverFetch } = await import('./client');
        await expect(serverFetch('/v1/machines')).rejects.toMatchObject({ name: 'HomeSignInRenewalUnavailableError' });
        expect(await TokenStorage.getCredentials()).toEqual(credentials);
        expect(events).toEqual([]);
    });

    it.each([
        { entry: 'focused', when: 'before the refresh refusal', winner: 'another Account' },
        { entry: 'focused', when: 'before the refresh refusal', winner: 'a new sign-in' },
        { entry: 'focused', when: 'before the refresh refusal', winner: 'the same sign-in' },
        { entry: 'focused', when: 'after the refresh vault read', winner: 'another Account' },
        { entry: 'focused', when: 'after the refresh vault read', winner: 'the same sign-in' },
        { entry: 'qualified', when: 'before the refresh refusal', winner: 'another Account' },
        { entry: 'qualified', when: 'before the refresh refusal', winner: 'the same sign-in' },
        { entry: 'qualified', when: 'after the refresh vault read', winner: 'a new sign-in' },
    ] as const)('settles a $entry authenticated read when $winner wins $when', async ({ entry, when, winner }) => {
        browser = await installBrowserRuntimeForTests({ url: 'https://read-continuity-app.test' });
        const { storage: browserStorage } = browser;
        const serverUrl = 'http://localhost:3012';
        await upsertAndActivateServer({ serverUrl, name: 'Authentication Home' });
        const { serverId } = getActiveServerSnapshot();
        const originalScope = { currentAccount: true, signInId: 'original-sign-in' };
        const original = {
            token: createAccountTokenForTests('auth-account', originalScope),
            refreshCredential: 'hpr1.original-sign-in.original',
        };
        const sameSignIn = winner === 'the same sign-in';
        const replacement = {
            token: sameSignIn
                ? original.token.replace(/\.signature$/, '.signature-renewed')
                : createAccountTokenForTests(winner === 'another Account' ? 'other-account' : 'auth-account', {
                    currentAccount: true, signInId: 'replacement-sign-in',
                }),
            refreshCredential: sameSignIn ? 'hpr1.original-sign-in.renewed' : 'hpr1.replacement-sign-in.issued',
        };
        const { key: credentialKey, raw: originalRaw } = await persistBrowserCredential(browser, { serverId, serverUrl }, original);

        const service = { pluginId: 'acme.connected-accounts-conformance', localId: 'vault' };
        const qualifiedList = { service, accounts: [] };
        const readPath = entry === 'focused' ? '/v1/account/profile' : '/v4/connect/qualified/accounts';
        const refreshPath = ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1;
        const releaseRefresh = createDeferred<void>();
        const requests = installRejectedBearerBoundary(async (init, path) => {
            if (path === refreshPath) {
                await releaseRefresh.promise;
                return Response.json({ error: 'invalid_refresh_credential' }, { status: 401 });
            }
            const bearer = new Headers(init?.headers).get('authorization');
            return bearer === `Bearer ${replacement.token}`
                ? Response.json(qualifiedList) : homeRejectsBearer();
        });
        const { serverFetch } = await import('./client');
        const pending = entry === 'focused'
            ? serverFetch(readPath, undefined, { retry: 'none' }).then(response => ({ status: response.status }))
            : import('@/sync/api/account/apiQualifiedConnectedAccountsV4').then(async ({ listQualifiedConnectedAccountsV4 }) => ({
                value: await listQualifiedConnectedAccountsV4(original, { service, retry: 'none' }),
            }));
        const settled = pending.catch((error: unknown) => ({ error }));
        let restoreReadBoundary: (() => void) | undefined;
        let readOriginalVault = false;
        try {
            await vi.waitFor(() => expect(requests.map(request => request.path)).toEqual([readPath, refreshPath]));
            expect(new Headers(requests[0]?.headers).get('authorization')).toBe(`Bearer ${original.token}`);
            expect(JSON.parse(String(requests[1]?.body))).toEqual({ refreshCredential: original.refreshCredential });
            const publishSibling = () => browserStorage.setItem(credentialKey, JSON.stringify(replacement));
            if (when === 'before the refresh refusal') {
                publishSibling();
            } else {
                // This read has already captured the old bytes when the sibling commits.
                // The new bytes first become visible to the later 401 fallback.
                const storagePrototype: Storage = browser.window.Storage.prototype;
                const getItem = storagePrototype.getItem;
                const readBoundary = vi.spyOn(storagePrototype, 'getItem').mockImplementation(function (this: Storage, key: string) {
                    const value = getItem.call(this, key);
                    if (key === credentialKey && value === originalRaw && !readOriginalVault) {
                        readOriginalVault = true;
                        publishSibling();
                    }
                    return value;
                });
                restoreReadBoundary = () => readBoundary.mockRestore();
            }

            releaseRefresh.resolve();
            const result = await settled;
            if (when === 'after the refresh vault read') expect(readOriginalVault).toBe(true);
            expect(requests.map(request => request.path)).toEqual(sameSignIn
                ? [readPath, refreshPath, readPath] : [readPath, refreshPath]);
            if (sameSignIn) {
                expect(result).toEqual(entry === 'focused' ? { status: 200 } : { value: qualifiedList });
                expect(new Headers(requests[2]?.headers).get('authorization')).toBe(`Bearer ${replacement.token}`);
            } else {
                expect(result).toMatchObject({ error: { name: 'StaleServerGenerationError', retryable: false } });
            }
            expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId })).toEqual(replacement);
            expect(events).toEqual([]);
        } finally {
            releaseRefresh.resolve();
            restoreReadBoundary?.();
        }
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
        const fixture = await createAccountEncryptionFirstKeyFixture({ accountId: 'auth-account', token: rejectedToken });
        const { currentCredentials, proposedCredentials } = fixture;
        const createdAt = Date.now();
        const markedCustody = {
            provider: 'github', proof: 'proof-a', secret: proposedCredentials.secret, serverId, serverUrl,
            accountEncryptionFirstKey: {
                accountId: fixture.accountId,
                requestDigest: createAccountEncryptionMigrateRequestBindingDigestV1({
                    request: fixture.request, accountId: fixture.accountId, sourceMode: 'plain',
                }),
                requestJson: JSON.stringify(fixture.request), pending: 'pending-a', createdAt,
                expiresAt: createdAt + ACCOUNT_ENCRYPTION_FIRST_KEY_PENDING_TTL_MS, migrationSubmissionAttempted: true as const,
            },
        };
        // First-key submission retains the current token-only sign-in and keeps the proposed key in pending custody.
        expect(await TokenStorage.setCredentials(currentCredentials)).toBe(true);
        expect(await TokenStorage.setPendingExternalAuth(markedCustody)).toBe(true);
        const { guardAccountEncryptionFirstKeyCredentialMutation } = await import('@/sync/ops/account/accountEncryptionFirstKeyExternalAuth');
        expect(await guardAccountEncryptionFirstKeyCredentialMutation({ serverId, serverUrl }))
            .toMatchObject({ kind: 'finish_encryption_setup', recovery: { pending: markedCustody } });
        const requests = installRejectedBearerBoundary(async init => new Headers(init?.headers).get('authorization') === `Bearer ${replacementToken}`
            ? new Response(null, { status: 200 }) : homeRejectsBearer());
        const { serverFetch } = await import('./client');
        expect((await serverFetch('/v1/machines')).status).toBe(401);
        expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId })).toEqual(currentCredentials);
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({ kind: 'first_key_recovery_required', serverId, serverUrl,
            recovery: { pending: { accountEncryptionFirstKey: { migrationSubmissionAttempted: true,
                rejectedCredentialTokenDigest: expect.any(String) } } } });
        const { peekServerReachabilityToken } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        // Rejecting a bearer must not create an idle anonymous reachability monitor.
        expect(peekServerReachabilityToken(serverUrl, null)).toBeUndefined();

        expect((await serverFetch('/v1/machines')).status).toBe(401);
        expect((await serverFetch('/v1/machines', { headers: { Authorization: `Bearer ${rejectedToken}` } }, { includeAuth: false })).status).toBe(401);
        expect(requests.map(request => ({ path: request.path, authorization: new Headers(request.headers).get('authorization') })))
            .toEqual([
                { path: '/v1/machines', authorization: `Bearer ${rejectedToken}` },
                { path: '/v1/machines', authorization: null },
                { path: '/v1/machines', authorization: null },
            ]);
        expect(events).toHaveLength(1);

        const replacementCredentials = { ...proposedCredentials, token: replacementToken };
        expect(await TokenStorage.setCredentials(replacementCredentials)).toBe(true);
        expect((await serverFetch('/v1/machines')).status).toBe(200);
        expect((await serverFetch('/v1/machines', { method: 'POST', headers: { Authorization: `Bearer ${rejectedToken}` } }, { includeAuth: false, retry: 'none' })).status).toBe(401);
        expect((await serverFetch('/v1/machines', undefined, { retry: 'none' })).status).toBe(200);
        expect(new Headers(requests[3]?.headers).get('authorization')).toBe(`Bearer ${replacementToken}`);
        expect(new Headers(requests[5]?.headers).get('authorization')).toBe(`Bearer ${replacementToken}`);
        expect(events).toHaveLength(1);
        expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId })).toEqual(replacementCredentials);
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

    it.each([
        { title: 'refuses it', reject: homeRejectsBearer, status: 401 },
        { title: 'fails', reject: () => new Response(null, { status: 503 }), status: 503 },
        { title: 'cannot be reached', reject: () => { throw new TypeError('Failed to fetch'); }, status: null },
    ])('keeps the recovery key of a released sign-in when its Home $title, without trading the sign-in', async ({ reject, status }) => {
        const released = { token: rejectedToken, secret: Buffer.alloc(32, 7).toString('base64url') };
        await TokenStorage.setCredentials(released);
        const requests = installRejectedBearerBoundary(async () => reject());
        const { serverFetch } = await import('./client');
        const { serverId, serverUrl } = getActiveServerSnapshot();
        for (let read = 0; read < 2; read++) {
            const answer = await serverFetch('/v1/machines', undefined, { retry: 'none' }).then(response => response.status, () => null);
            expect(answer).toBe(status);
        }
        expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId })).toEqual(released);
        // A sign-in the Home revoked is never exchanged for a new one.
        expect(requests.every(request => request.path === '/v1/machines')).toBe(true);
        expect(events).toEqual([]);
    });

    it.each(['a carried-over 0.2 sign-in', 'a paired device', 'a device given a changed key'] as const)(
        'keeps the key of %s after a refused sign-in, for the same Account only', async (device) => {
        const pair = tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(7));
        const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
        const signIn = { token: createAccountTokenForTests('auth-account', { currentAccount: true, signInId: 'refused-sign-in' }),
            refreshCredential: 'hpr1.refused-sign-in.secret' };
        const held: AuthCredentials = device === 'a carried-over 0.2 sign-in'
            ? { token: rejectedToken, secret: Buffer.alloc(32, 7).toString('base64url') }
            : device === 'a paired device'
                ? { ...signIn, encryption: { publicKey: base64(pair.publicKey), machineKey: base64(pair.secretKey) } }
                : { ...signIn, rotatedContent: { contentRoot: base64(new Uint8Array(32).fill(7)), recoveryLocator: base64(new Uint8Array(32).fill(6)) } };
        const { resolveAccountScopedCryptoMaterialFromCredentials } = await import('@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials');
        const { admitAccountWritePolicy, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
        const material = (credentials: AuthCredentials) => resolveAccountScopedCryptoMaterialFromCredentials(credentials, true, true);
        const ciphertext = sealAccountScopedBlobCiphertext({ kind: 'account_settings', material: material(held), payload: { note: 'before the refusal' },
            randomBytes: length => new Uint8Array(length).fill(5),
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: device === 'a device given a changed key' ? 1 : null }) });
        const read = (credentials: AuthCredentials) => openAccountScopedBlobCiphertext({ kind: 'account_settings', material: material(credentials), ciphertext })?.value;

        const { serverId, serverUrl } = getActiveServerSnapshot();
        const stored = () => TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId });
        const signInAgain = (accountId: string) => {
            const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true, signInId: 'next-sign-in' }), refreshCredential: 'hpr1.next-sign-in.secret' };
            return TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId, preserveHistoricalEncryption: true }, credentials).then(() => credentials);
        };
        // The Home refuses the sign-in and its renewal.
        const requests = installRejectedBearerBoundary();
        const { serverFetch } = await import('./client');
        const refuse = async () => {
            expect(await TokenStorage.setCredentials(held)).toBe(true);
            requests.length = 0;
            expect((await serverFetch('/v1/machines', undefined, { retry: 'none' })).status).toBe(401);
            expect(requests.map(request => request.path)).toEqual(['/v1/machines',
                ...(held.refreshCredential ? [ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1] : [])]);
            expect(await stored()).toEqual(held);
        };

        await refuse();
        const next = await signInAgain('auth-account');
        const reopened = await stored();
        expect(reopened).toEqual({ ...held, ...next });
        expect(read(reopened!)).toEqual({ note: 'before the refusal' });

        await refuse();
        const other = await signInAgain('other-account');
        expect(await stored()).toEqual(other);
        expect(() => read(other)).toThrow();
    });

    it('keeps a held key when the refused request does not know which Home it belongs to', async () => {
        const pair = tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(7));
        const held = { token: rejectedToken, encryption: { publicKey: Buffer.from(pair.publicKey).toString('base64'),
            machineKey: Buffer.from(pair.secretKey).toString('base64') } };
        await TokenStorage.setCredentials(held);
        const { serverId, serverUrl } = getActiveServerSnapshot();
        installRejectedBearerBoundary();
        const { createServerFetchAtEndpoint } = await import('./client');
        const request = createServerFetchAtEndpoint({ endpointUrl: serverUrl, credentials: held, recoverStoredCredentials: true });
        expect((await request('/v1/machines', undefined, { retry: 'none' })).status).toBe(401);
        expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId })).toEqual(held);
        expect(events).toEqual([]);
    });

    it('invalidates stored credentials when the Home rejects an authenticated request', async () => {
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

    it('recovers an explicit read with a same-sign-in renewal already in the vault', async () => {
        const original = createAccountTokenForTests('auth-account', { currentAccount: true, signInId: 'same-sign-in' });
        const renewed = original.replace(/\.signature$/, '.signature-renewed');
        await TokenStorage.setCredentials({ token: renewed });
        const requests = installRejectedBearerBoundary(async init => new Headers(init?.headers).get('authorization') === `Bearer ${renewed}`
            ? new Response(null, { status: 200 }) : homeRejectsBearer());
        const { serverFetch } = await import('./client');
        expect((await serverFetch('/v1/account/profile', { method: 'GET', headers: { Authorization: `Bearer ${original}` } }, { includeAuth: false })).status).toBe(200);
        expect(requests).toHaveLength(2);
        expect(new Headers(requests[0]?.headers).get('authorization')).toBe(`Bearer ${original}`);
        expect(new Headers(requests[1]?.headers).get('authorization')).toBe(`Bearer ${renewed}`);
        expect(await TokenStorage.getCredentials()).toEqual({ token: renewed });
        expect(events).toHaveLength(0);
    });

    it('refuses explicit read recovery from stale same-sign-in bytes after observed sign-out', async () => {
        browser = await installBrowserRuntimeForTests({ url: 'https://explicit-read-signout-app.test' });
        const serverUrl = 'http://localhost:3012';
        await upsertAndActivateServer({ serverUrl, name: 'Authentication Home' });
        const { serverId } = getActiveServerSnapshot();
        const original = createAccountTokenForTests('auth-account', { currentAccount: true, signInId: 'departed-sign-in' });
        const renewed = original.replace(/\.signature$/, '.signature-renewed');
        const { readHomeAccountDepartures } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { key, raw } = await persistBrowserCredential(browser, { serverId, serverUrl }, { token: renewed });
        const before = readHomeAccountDepartures(serverId);
        expect(await TokenStorage.removeCredentialsForServerUrl(serverUrl, { serverId })).toBe(true);
        expect(readHomeAccountDepartures(serverId)).toBe(before + 1);
        // The departed sign-in is still visible to one vault read in another browser realm.
        browser.storage.setItem(key, raw);

        const requests = installRejectedBearerBoundary(async init => new Headers(init?.headers).get('authorization') === `Bearer ${renewed}`
            ? new Response(null, { status: 200 }) : homeRejectsBearer());
        const { serverFetch } = await import('./client');
        await expect(serverFetch('/v1/account/profile', { headers: { Authorization: `Bearer ${original}` } }, {
            includeAuth: false, retry: 'none',
        })).rejects.toMatchObject({ name: 'StaleServerGenerationError', retryable: false });
        expect(requests.map(request => new Headers(request.headers).get('authorization'))).toEqual([`Bearer ${original}`]);
        expect(events).toHaveLength(0);
    });

    it('keeps an independent endpoint read on its own bearer after refusal', async () => {
        await TokenStorage.setCredentials({ token: replacementToken });
        const requests = installRejectedBearerBoundary(async (init) => new Response(null, {
            status: new Headers(init?.headers).get('authorization') === `Bearer ${replacementToken}` ? 200 : 401,
        }));
        const { serverId, serverUrl } = getActiveServerSnapshot();
        const { createServerFetchAtEndpoint } = await import('./client');
        const request = createServerFetchAtEndpoint({ endpointUrl: serverUrl, serverId, recoverStoredCredentials: false });
        expect((await request('/v1/machines', { headers: { Authorization: `Bearer ${rejectedToken}` } }, { includeAuth: false })).status).toBe(401);
        expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId })).toEqual({ token: replacementToken });
        expect(events).toHaveLength(0);
        expect(requests.map(request => new Headers(request.headers).get('authorization')))
            .toEqual([`Bearer ${rejectedToken}`]);
    });

    it('issues a write with its explicit bearer and preserves replacement credentials after refusal', async () => {
        const explicitBearer = createAccountTokenForTests('auth-account', {
            currentAccount: true, signInId: 'explicit-sign-in', expiresAtSeconds: Math.floor(Date.now() / 1000) + 60,
        });
        await TokenStorage.setCredentials({ token: replacementToken });
        const requests = installRejectedBearerBoundary(async (init) => new Response(null, {
            status: new Headers(init?.headers).get('authorization') === `Bearer ${replacementToken}` ? 200 : 401,
        }));
        const { serverFetch } = await import('./client');
        expect((await serverFetch('/v1/machines', { method: 'POST', headers: { Authorization: `Bearer ${explicitBearer}` } }, { includeAuth: false })).status).toBe(401);
        const { serverId, serverUrl } = getActiveServerSnapshot();
        expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId })).toEqual({ token: replacementToken });
        expect(events).toHaveLength(0);
        expect(requests.map(request => new Headers(request.headers).get('authorization'))).toEqual([`Bearer ${explicitBearer}`]);
    });

    it.each([
        { entry: 'prepared', sibling: 'sign-out', refreshStatus: 200 },
        { entry: 'prepared', sibling: 'sign-out', refreshStatus: 401 },
        { entry: 'prepared', sibling: 'sign-out after local renewal', refreshStatus: 401 },
        { entry: 'prepared', sibling: 'fresh sign-in', refreshStatus: 200 },
        { entry: 'prepared', sibling: 'same sign-in renewal', refreshStatus: 200 },
        { entry: 'prepared', sibling: 'unreadable', refreshStatus: 401 },
        { entry: 'focused', sibling: 'sign-out', refreshStatus: 200 },
        { entry: 'focused', sibling: 'fresh sign-in', refreshStatus: 200 },
    ] as const)('settles a $entry write after sibling $sibling during refresh ($refreshStatus)', async ({ entry, sibling, refreshStatus }) => {
        browser = await installBrowserRuntimeForTests({ url: 'https://refresh-withdrawal-app.test' });
        const { storage: browserStorage } = browser;
        const signedScope = { currentAccount: true, signInId: 'original-sign-in' };
        const original = {
            token: createAccountTokenForTests('auth-account', signedScope),
            refreshCredential: 'hpr1.signin.original',
        };
        const { harness, serverId, serverUrl, apiSocket } = await restorePreparedSocketHome(original);
        const expiring = {
            ...original,
            token: createAccountTokenForTests('auth-account', {
                ...signedScope, expiresAtSeconds: Math.floor(Date.now() / 1000) + 60,
            }),
        };
        const { key: credentialKey } = await persistBrowserCredential(browser, { serverId, serverUrl }, expiring);
        const refreshPath = '/v1/auth/refresh-credential';
        const writePath = '/v1/account/encryption/migrate';
        const refreshReady = createDeferred<void>();
        const renewed = { ...original, refreshCredential: 'hpr1.signin.local-response' };
        const siblingWinner = sibling === 'same sign-in renewal'
            ? { token: original.token.replace(/\.signature$/, '.signature-sibling'), refreshCredential: 'hpr1.signin.sibling-response' }
            : {
                token: createAccountTokenForTests('auth-account', { currentAccount: true, signInId: 'fresh-sign-in' }),
                refreshCredential: 'hpr1.other.sibling-response',
            };
        harness.answer(serverId, `POST ${refreshPath}`, {
            status: refreshStatus,
            body: refreshStatus === 200 ? renewed : { error: 'invalid_refresh_credential' },
            respondAfter: refreshReady.promise,
        });
        // The Home may still accept the old bearer, so an incorrectly issued
        // write can commit even though this browser already left the sign-in.
        harness.answer(serverId, `POST ${writePath}`, { status: 204 });
        const { serverFetch } = await import('./client');
        const init = { method: 'POST', body: '{}' };
        const options = { retry: 'none' } as const;
        const storagePrototype: Storage = browser.window.Storage.prototype;
        const getItem = storagePrototype.getItem;
        let restoreReadBoundary: (() => void) | undefined;
        const operation = entry === 'prepared' ? apiSocket.request(writePath, init, options) : serverFetch(writePath, init, options);
        const settled = operation.then(response => ({ status: response.status }), (error: unknown) => ({
            error: error instanceof Error ? error.name : undefined,
        }));
        try {
            await waitForHomeGovernance(() => expect(harness.requestsFor(refreshPath)).toMatchObject([
                { method: 'POST', input: { refreshCredential: expiring.refreshCredential } },
            ]));
            if (sibling === 'unreadable') {
                const unreadableRead = vi.spyOn(storagePrototype, 'getItem').mockImplementation(function (this: Storage, requestedKey: string) {
                    if (requestedKey === credentialKey) throw new Error('test vault temporarily unreadable');
                    return getItem.call(this, requestedKey);
                });
                restoreReadBoundary = () => unreadableRead.mockRestore();
            } else if (sibling.startsWith('sign-out')) {
                if (sibling === 'sign-out after local renewal') {
                    expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, renewed)).toBe(true);
                }
                // A sibling tab changed the shared vault without a mutation
                // publication in the realm running this request.
                browserStorage.removeItem(credentialKey);
            } else {
                browserStorage.setItem(credentialKey, JSON.stringify(siblingWinner));
            }
            refreshReady.resolve();
            const result = await settled;
            const writes = harness.requestsFor(writePath);
            expect(harness.requestsFor(refreshPath)).toHaveLength(1);
            if (sibling === 'same sign-in renewal' || sibling === 'unreadable') {
                expect(writes).toHaveLength(1);
                expect(writes[0]?.token === (sibling === 'unreadable' ? expiring.token : siblingWinner.token)).toBe(true);
                expect(result).toEqual({ status: 204 });
            } else {
                expect(writes).toHaveLength(0);
                expect(result).toEqual({ error: 'StaleServerGenerationError' });
            }
            if (sibling.startsWith('sign-out') && entry === 'prepared') {
                const readPath = '/v1/account/profile';
                const priorReads = harness.requestsFor(readPath).length;
                await expect(apiSocket.request(readPath, undefined, options)).rejects.toMatchObject({ code: 'not_authenticated' });
                expect(harness.requestsFor(readPath)).toHaveLength(priorReads);
            }
        } finally {
            refreshReady.resolve();
            restoreReadBoundary?.();
        }
    });

    it('preserves an empty prepared write 401 after its own rejected credential is retired', async () => {
        const { harness, serverId, serverUrl, apiSocket } = await restorePreparedSocketHome();
        const path = '/v1/account/encryption/migrate';
        harness.answer(serverId, `POST ${path}`, { status: 401, body: { error: 'invalid_token' } });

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
