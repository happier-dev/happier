import { createDirectoryEnrollmentFixture } from '@/dev/testkit/fixtures/directoryEnrollment';
import { NATIVE_AUTH_EMAIL_PROVISION_PATH_V1, NativeEmailPasswordProvisionRequestV1Schema } from '@happier-dev/protocol/auth/nativeAuthEmailRoutes';
import { Modal } from '@/modal';
import { installPasswordKdfWorkerBoundary } from '@/dev/testkit/mocks/passwordKdfWorker';
import { resolveNativeAppLinkHref } from '@/utils/url/nativeAppLink';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NativeAbortController, NativeAbortSignal } from '@/dev/testkit/fixtures/reactNativeFetchPrimitives';
import { installAbortSignalThrowIfAborted } from '@/boot/installAbortSignalThrowIfAborted';
import { installTokenStorageTestIsolation, installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock, installWebLockManagerMock, type LocalStorageMockHandle } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { buildServerFeaturesResponse } from '@/hooks/server/serverFeaturesTestUtils';
import { encodeBase64 } from '@/encryption/base64';
import { PASSWORD_ENVELOPE_WRITER_PROFILE_V1, createPasswordEnvelopeAadV1, encodePasswordCredentialFieldV1 } from '@happier-dev/protocol/auth/accountPasswordCredential';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1, computeAccountRecoveryHistoryDigestV1, createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { sealAccountRecoveryHistoryV1 } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { projectPrivateLabelForRecipientV1, sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { deriveAccountXWingDraft11PublicKey, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { deriveAccountSigningPublicKey } from '@/auth/flows/challenge';
import { deriveKey } from '@/encryption/deriveKey';
import { sealAes256GcmBytes } from '@/encryption/aes256GcmBytes';
import { sealRotatedPasswordEnvelope } from '@/auth/password/passwordEnvelope';

// The network and browser storage are the boundaries. Feature probing and decoding, the auth-entry
// client, the key challenge, the OAuth provider and TokenStorage custody all run their real owners.
// Node's global has no window events, and the credential owner listens for other tabs' storage changes.
function stubBrowserWindow() {
    vi.stubGlobal('addEventListener', () => {});
    vi.stubGlobal('removeEventListener', () => {});
    vi.stubGlobal('window', globalThis);
}
stubBrowserWindow();
installTokenStorageWebPlatformMocks();
installTokenStorageTestIsolation('account_directory_auth_client');
const {
    ACCOUNT_DIRECTORY_AUTH_CREDENTIALS_STORAGE_KEY,
    PENDING_ACCOUNT_DIRECTORY_AUTH_STORAGE_KEY,
    captureAccountDirectoryCredentialCustody,
    TokenStorage,
} = await import('@/auth/storage/tokenStorage');
type Route = (endpoint: string, path: string, init?: RequestInit) => Response | Promise<Response>;
const network = vi.hoisted(() => ({
    calls: [] as Array<{ endpoint: string; path: string; init?: RequestInit }>,
    routes: new Map<string, Route>(),
    fallback: null as Route | null,
}));
function routeRequest(endpoint: string, path: string, init?: RequestInit): Promise<Response> {
    network.calls.push({ endpoint, path, init });
    const route = network.routes.get(path.split('?')[0]!) ?? network.fallback;
    if (!route) throw new Error(`Unexpected request ${endpoint}${path}`);
    return Promise.resolve(route(endpoint, path, init));
}
vi.mock('@/utils/system/runtimeFetch', async (importOriginal) => {
    // Named first so the getter's `this` is this object, not vi.mock's Partial<unknown> factory type.
    const mocked = {
    ...await importOriginal<typeof import('@/utils/system/runtimeFetch')>(),
    runtimeFetch: (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        return routeRequest(url.origin, `${url.pathname}${url.search}`, init);
    },
    get runtimeFetchManualResponse(): typeof import('@/utils/system/runtimeFetch').runtimeFetchManualResponse { return this.runtimeFetch; },
};
    return mocked;
});

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const { accountDirectoryAuthClient, createVerifiedAccountServiceAuthority } = await import('./accountDirectoryAuthClient');
const { parseAuthenticatedAccountEntryRoute } = await import('@/components/navigation/accountEntry/authenticatedAccountEntryRoute');
const { checkAccountServiceEndpoint } = await import('@/sync/ops/accountDirectory/selectAccountServiceEndpoint');
const { Encryption } = await import('@/sync/encryption/encryption');
const { adoptHomeProfile, removeServerProfile, setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
const { createDirectoryHttpFixture } = await import('@/sync/ops/accountDirectory/accountDirectoryTestFixtures');

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
    status, headers: { 'Content-Type': 'application/json' },
});

function installNativeAbortSignals() {
    vi.stubGlobal('AbortController', NativeAbortController);
    vi.stubGlobal('AbortSignal', NativeAbortSignal);
    installAbortSignalThrowIfAborted();
}

/** The `/v1/features` payload an Account Service answers with. */
function accountServiceFeatures(serverIdentityId = 'srv_directory_1') {
    const features = buildServerFeaturesResponse();
    return {
        ...features,
        capabilities: {
            ...features.capabilities,
            accountDirectory: {
                version: 1 as const,
                homeDirectory: true,
                homeEnrollment: true,
                homeLoginAssertion: {
                    keyId: 'a'.repeat(64),
                    publicKeyBase64Url: 'A'.repeat(2603),
                },
            },
            server: { canonicalServerUrl: 'https://canonical-directory.example.test' },
            serverIdentity: { serverIdentityId },
            auth: {
                ...features.capabilities.auth,
                methods: [
                    { id: 'key_challenge', actions: [
                        { id: 'provision' as const, enabled: true, mode: 'keyed' as const },
                        { id: 'login' as const, enabled: true, mode: 'keyed' as const },
                    ] },
                    { id: 'github', actions: [{ id: 'provision' as const, enabled: true, mode: 'keyed' as const }] },
                    { id: 'email_password', actions: [{ id: 'login' as const, enabled: true, mode: 'keyless' as const }] },
                ],
                keyChallenge: { v2: true },
                signup: { methods: [] },
                login: { methods: [], requiredProviders: [] },
                recovery: { providerReset: { providers: [] } },
                ui: { autoRedirect: { enabled: false, providerId: null } },
                providers: {},
                misconfig: [],
            },
            oauth: { providers: { github: { configured: true, enabled: true } } },
        },
    };
}
type AccountServiceFeatures = ReturnType<typeof accountServiceFeatures>;
function withCapabilities(
    features: AccountServiceFeatures,
    capabilities: Partial<Record<keyof AccountServiceFeatures['capabilities'], unknown>>,
) {
    return { ...features, capabilities: { ...features.capabilities, ...capabilities } };
}
function serveFeatures(features: unknown) {
    network.routes.set('/v1/features', () => json(features));
}
function serveAuthEntry(projection: unknown) {
    network.routes.set('/v1/auth/entry', () => json(projection));
}
function oauthParamsRoute(service: Readonly<{ endpointUrl: string; serverIdentityId: string; canonicalServerUrl: string }>, onUrl?: (path: string) => void): Route {
    return (_endpoint, path) => {
        onUrl?.(path);
        return json({
            url: 'https://oauth.example.test/authorize',
            purpose: 'account_directory',
            credentialTarget: 'account_directory',
            endpointUrl: service.endpointUrl,
            endpointServerIdentityId: service.serverIdentityId,
            canonicalServerUrl: service.canonicalServerUrl,
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
        });
    };
}

async function expectRestartedDirectoryCustodyToOpen(
    target: Readonly<{ endpoint: string; serverIdentityId: string }>,
    secret: Uint8Array,
    dataKey: Uint8Array,
) {
    const source = await Encryption.create(secret);
    const encryptedDataKey = encodeBase64(await source.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'session' }), 'base64');
    const beforeRestart = captureAccountDirectoryCredentialCustody(target);
    const capturedCredentials = await beforeRestart.read();
    await expect(beforeRestart.decryptEncryptionKey!(encryptedDataKey)).resolves.toEqual(dataKey);
    vi.resetModules();
    const restarted = await import('@/auth/storage/tokenStorage');
    const custody = restarted.captureAccountDirectoryCredentialCustody(target);
    await expect(custody.read()).resolves.toEqual(capturedCredentials);
    expect(custody.decryptEncryptionKey).toBeTypeOf('function');
    await expect(custody.decryptEncryptionKey!(encryptedDataKey)).resolves.toEqual(dataKey);
}

describe('accountDirectoryAuthClient', () => {
    let storage: LocalStorageMockHandle;
    let restoreLocks: () => void;
    let directory: ReturnType<typeof createDirectoryHttpFixture>;
    const storedDirectoryKeys = () => [...storage.store.keys()].filter((key) => (
        key.includes(ACCOUNT_DIRECTORY_AUTH_CREDENTIALS_STORAGE_KEY) || key.includes(PENDING_ACCOUNT_DIRECTORY_AUTH_STORAGE_KEY)
    ));

    beforeEach(() => {
        installPasswordKdfWorkerBoundary();
        stubBrowserWindow();
        storage = installLocalStorageMock();
        restoreLocks = installWebLockManagerMock().restore;
        directory = createDirectoryHttpFixture();
        network.calls.length = 0;
        network.routes.clear();
        network.fallback = directory.request;
        serveFeatures(accountServiceFeatures());
        // Older Account Services have no auth-entry projection; discovery then reads the features catalog.
        network.routes.set('/v1/auth/entry', () => json({ error: 'not_found' }, 404));
    });
    afterEach(() => {
        restoreLocks();
        storage.restore();
        delete (NativeAbortSignal.prototype as Partial<AbortSignal>).throwIfAborted;
        vi.unstubAllGlobals();
    });

    it.each([true, false, undefined])('admits a deep-linked Account service according to the organization lock (%s)', async (locked) => {
        vi.stubGlobal('isTauri', true);
        vi.stubGlobal('document', {});
        vi.stubGlobal('window', { __HAPPIER_WEB_RUNTIME_CONFIG__: locked === undefined ? {} : {
            organizationPolicyJson: JSON.stringify({ schemaVersion: 1, organization: 'Example',
                accountService: { url: 'https://managed.example.test', locked } }),
        } });
        const link = new URL('happier://homes/sign-in');
        link.searchParams.set('accountServiceEndpoint', 'https://foreign.example.test');
        link.searchParams.set('accountServiceIdentity', 'srv_directory_1');
        link.searchParams.set('accountIntent', JSON.stringify({ kind: 'refresh' }));
        link.searchParams.set('accountEntryReturnTo', '/settings/account');
        const href = resolveNativeAppLinkHref(link.href);
        expect(href).not.toBeNull();
        const route = new URL(href!, 'https://app.example.test');
        const request = parseAuthenticatedAccountEntryRoute(Object.fromEntries(route.searchParams));
        expect(request).not.toBeNull();
        const discovery = await accountDirectoryAuthClient.discoverAuthenticationMethods({
            endpointUrl: request!.service.endpointUrl,
            expectedServerIdentityId: request!.service.serverIdentityId,
        });
        expect(discovery.kind).toBe(locked === true ? 'organization_policy_locked' : 'supported_account_service');
        const foreignRequests = network.calls.filter(({ endpoint }) => endpoint === 'https://foreign.example.test');
        if (locked === true) expect(foreignRequests).toEqual([]);
        else expect(foreignRequests.length).toBeGreaterThan(0);

        network.calls.length = 0;
        expect((await checkAccountServiceEndpoint('https://foreign.example.test', { signal: new AbortController().signal })).kind)
            .toBe(locked === true ? 'organization_policy_locked' : 'verified');
        if (locked === true) expect(network.calls).toEqual([]);

        // Locking a service must still allow that service's real discovery path.
        expect((await accountDirectoryAuthClient.discoverAuthenticationMethods({ endpointUrl: 'https://managed.example.test' })).kind)
            .toBe('supported_account_service');
    });

    it('constructs authority only from supported identity-checked discovery fields', async () => {
        const features = accountServiceFeatures('srv_directory_authority');
        serveFeatures(features);
        const discovery = await accountDirectoryAuthClient.discoverAuthenticationMethods({
            endpointUrl: 'https://accounts.example.test',
        });
        expect(discovery.kind).toBe('supported_account_service');
        if (discovery.kind !== 'supported_account_service') return;

        expect(createVerifiedAccountServiceAuthority(discovery)).toEqual({
            endpointUrl: 'https://accounts.example.test',
            serverIdentityId: 'srv_directory_authority',
            canonicalServerUrl: 'https://canonical-directory.example.test',
            capability: features.capabilities.accountDirectory,
            snapshot: discovery.snapshot,
        });
    });

    it('refuses key, password and OAuth sign-in to an unapproved service before sending credentials', async () => {
        const discovery = await accountDirectoryAuthClient.discoverAuthenticationMethods({ endpointUrl: 'https://foreign.example.test' });
        expect(discovery.kind).toBe('supported_account_service');
        if (discovery.kind !== 'supported_account_service') throw new Error('Account-service fixture must be available');
        vi.stubGlobal('isTauri', true);
        vi.stubGlobal('document', {});
        vi.stubGlobal('window', { __HAPPIER_WEB_RUNTIME_CONFIG__: {
            organizationPolicyJson: JSON.stringify({ schemaVersion: 1, organization: 'Example',
                accountService: { url: 'https://managed.example.test', locked: true } }),
        } });
        network.calls.length = 0;
        const target = {
            endpointUrl: discovery.endpointUrl,
            endpointServerIdentityId: discovery.serverIdentityId,
            canonicalServerUrl: discovery.canonicalServerUrl,
            verifiedServerFeaturesSnapshot: discovery.snapshot,
        };
        await expect(accountDirectoryAuthClient.loginWithKey({ ...target, secret: new Uint8Array(32).fill(1) }))
            .rejects.toMatchObject({ code: 'organization_policy_locked' });
        await expect(accountDirectoryAuthClient.loginWithPassword({ ...target, email: 'person@example.test', password: 'test-only' }))
            .rejects.toMatchObject({ code: 'organization_policy_locked' });
        await expect(accountDirectoryAuthClient.startOAuth({ ...target, providerId: 'github', mode: 'keyless',
            entryIntent: { kind: 'refresh' }, returnTo: '/homes/sign-in' }))
            .rejects.toMatchObject({ code: 'organization_policy_locked' });
        expect(network.calls).toEqual([]);
    });

    it('discovers explicit endpoint methods with another Home focused without active credential or focus dependence', async () => {
        const focused = await adoptHomeProfile({
            descriptor: { v: 1, homeServerIdentityId: 'srv_home_a', canonicalServerUrl: 'https://home-a.example.test', revision: 1,
                endpoints: [{ kind: 'https', url: 'https://home-a.example.test' }] },
            source: 'manual', descriptorAuthority: 'current_connection_observation',
        });
        await setActiveServerId(focused.id, { scope: 'device' });
        serveFeatures(accountServiceFeatures('srv_directory_b'));

        await expect(accountDirectoryAuthClient.discoverAuthenticationMethods({
            endpointUrl: 'https://accounts-b.example.test/',
            requestedMethod: { kind: 'oauth', providerId: 'github' },
        })).resolves.toMatchObject({
            kind: 'supported_account_service',
            endpointUrl: 'https://accounts-b.example.test',
            serverIdentityId: 'srv_directory_b',
            canonicalServerUrl: 'https://canonical-directory.example.test',
            keyLoginAvailable: true,
            oauthProviderIds: ['github'],
            preferredProvisionProviderId: 'github',
            authenticationActions: [
                {
                    execution: { kind: 'generated_key' },
                    method: { id: 'key_challenge' },
                    action: { id: 'provision', mode: 'keyed' },
                },
                {
                    execution: { kind: 'key_entry' },
                    method: { id: 'key_challenge' },
                    action: { id: 'login', mode: 'keyed' },
                },
                {
                    execution: { kind: 'oauth', providerId: 'github', mode: 'keyed' },
                    method: { id: 'github' },
                    action: { id: 'provision', mode: 'keyed' },
                },
                {
                    // The service's email sign-in is an account-service way in too.
                    execution: { kind: 'email_password', action: 'login', mode: 'keyless' },
                    method: { id: 'email_password' },
                    action: { id: 'login', mode: 'keyless' },
                },
            ],
        });

        // Only the explicit endpoint is asked, never the focused Home, and nothing is stored.
        expect(network.calls.map(({ endpoint, path }) => `${endpoint}${path}`)).toEqual([
            'https://accounts-b.example.test/v1/features',
            'https://accounts-b.example.test/v1/auth/entry',
        ]);
        expect(storedDirectoryKeys()).toEqual([]);
    });

    it.each([
        { code: 'not_account_service', kind: 'not_account_service' },
        { code: 'authentication_policy_unavailable', kind: 'authentication_unavailable' },
        { code: 'client_update_required', kind: 'authentication_unavailable' },
    ])('keeps the exact service refusal $code after an earlier positive feature read', async ({ code, kind }) => {
        serveAuthEntry({
            v: 1,
            state: code === 'client_update_required' ? 'update_required' : 'unavailable',
            scope: { kind: 'home' },
            reason: code,
            autoRedirect: null,
        });
        const result = await accountDirectoryAuthClient.discoverAuthenticationMethods({
            endpointUrl: 'https://accounts.example.test',
        });
        expect(result).toMatchObject(kind === 'not_account_service' ? { kind } : { kind, refusal: { reason: code } });
    });

    it('uses the Account Service auth-entry projection for dynamic methods', async () => {
        serveAuthEntry({
            v: 1,
            state: 'ready',
            scope: { kind: 'home' },
            actions: [{
                kind: 'authenticate',
                methodId: 'acme',
                action: 'provision',
                mode: 'keyed',
                origin: 'home',
                presentation: { displayName: 'Acme Workforce' },
            }],
            autoRedirect: null,
        });

        await expect(accountDirectoryAuthClient.discoverAuthenticationMethods({
            endpointUrl: 'https://accounts.example.test',
        })).resolves.toMatchObject({
            kind: 'supported_account_service',
            oauthProviderIds: ['acme'],
            preferredProvisionProviderId: 'acme',
            authenticationActions: [expect.objectContaining({
                method: expect.objectContaining({ presentation: { displayName: 'Acme Workforce' } }),
                execution: { kind: 'oauth', providerId: 'acme', mode: 'keyed' },
            })],
        });
        const entryRequest = network.calls.find(({ path }) => path === '/v1/auth/entry');
        expect(entryRequest?.endpoint).toBe('https://accounts.example.test');
        expect(JSON.parse(String(entryRequest?.init?.body))).toMatchObject({ purpose: 'account_service' });
    });

    it.each(['self', 'disabled'] as const)('uses the advertised OAuth return for signup with Home sign-in service %s', async (mode) => {
        serveAuthEntry({
            v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null,
            signInService: { v: 1, mode },
            actions: [
                { kind: 'authenticate', methodId: 'github', origin: 'home', action: 'login', mode: 'keyless', presentation: { displayName: 'Provider' } },
                { kind: 'authenticate', methodId: 'github', origin: 'home', action: 'provision', mode: 'keyed', presentation: { displayName: 'Provider' } },
                { kind: 'authenticate', methodId: 'github', origin: 'home', action: 'provision', mode: 'keyless', presentation: { displayName: 'Provider' } },
            ],
        });
        const discovered = await accountDirectoryAuthClient.discoverAuthenticationMethods({
            endpointUrl: 'https://accounts.example.test',
        });
        if (discovered.kind !== 'supported_account_service') throw new Error('Expected the account service');
        expect(discovered.authenticationActions.filter(({ action }) => action.id === 'provision').map(({ execution }) => execution))
            .toEqual((mode === 'self' ? ['keyless'] : ['keyed', 'keyless']).map(executionMode => (
                { kind: 'oauth', providerId: 'github', mode: executionMode }
            )));
    });

    it('offers the Account Service certificate action and its automatic entry at the admitted mount', async () => {
        network.routes.set('/directory/v1/features', () => json(accountServiceFeatures()));
        network.routes.set('/directory/v1/auth/entry', () => json({
            v: 1, state: 'ready', scope: { kind: 'home' },
            actions: [{
                kind: 'authenticate', methodId: 'mtls', action: 'login', mode: 'keyless', origin: 'home',
                presentation: { displayName: 'Certificate' },
            }],
            autoRedirect: { methodId: 'mtls', action: 'login', mode: 'keyless' },
        }));

        const endpointUrl = 'https://accounts.example.test/directory';
        const certificate = expect.objectContaining({
            method: expect.objectContaining({ id: 'mtls' }),
            execution: { kind: 'mtls' },
        });
        await expect(accountDirectoryAuthClient.discoverAuthenticationMethods({ endpointUrl })).resolves.toMatchObject({
            kind: 'supported_account_service',
            endpointUrl,
            authenticationActions: [certificate],
            automaticAuthenticationAction: certificate,
        });
        expect(network.calls.some(({ endpoint, path }) =>
            endpoint + path.split('?')[0] === endpointUrl + '/v1/auth/entry')).toBe(true);
    });

    it('offers email and password sign-in and creation on an account service, never attaching it to an existing Account', async () => {
        serveAuthEntry({
            v: 1,
            state: 'ready',
            scope: { kind: 'home' },
            actions: [
                { kind: 'authenticate', methodId: 'email_password', action: 'login', mode: 'either', origin: 'home',
                    passwordReset: 'email', presentation: { displayName: 'Email and password' } },
                { kind: 'authenticate', methodId: 'email_password', action: 'provision', mode: 'keyed', origin: 'home',
                    recommendedProvisionMode: 'e2ee', presentation: { displayName: 'Email and password' } },
                { kind: 'authenticate', methodId: 'email_password', action: 'connect', mode: 'either', origin: 'home',
                    presentation: { displayName: 'Email and password' } },
            ],
            autoRedirect: null,
        });

        const discovered = await accountDirectoryAuthClient.discoverAuthenticationMethods({
            endpointUrl: 'https://accounts.example.test',
        });
        expect(discovered).toMatchObject({ kind: 'supported_account_service' });
        if (discovered.kind !== 'supported_account_service') throw new Error('expected a supported service');
        expect(discovered.authenticationActions.map(({ execution }) => execution)).toEqual([
            { kind: 'email_password', action: 'login', mode: 'either', passwordReset: 'email' },
            { kind: 'email_password', action: 'provision', mode: 'keyed', recommendedProvisionMode: 'e2ee' },
        ]);
    });

    it('threads exact transport and cancellation into discovery without storing them in authority', async () => {
        const viaOrigin = await accountDirectoryAuthClient.discoverAuthenticationMethods({
            endpointUrl: 'https://accounts-b.example.test',
            runtimeOrigin: 'http://127.0.0.1:43123',
        });
        expect(viaOrigin.kind).toBe('supported_account_service');
        expect(viaOrigin).not.toHaveProperty('runtimeOrigin');
        expect(network.calls.map(({ endpoint, path }) => `${endpoint}${path}`)).toEqual([
            'http://127.0.0.1:43123/v1/features',
            'http://127.0.0.1:43123/v1/auth/entry',
        ]);

        network.calls.length = 0;
        const carried: string[] = [];
        const homeCarrier = {
            endpointId: 'iroh-directory',
            readObservedPath: () => 'relay' as const,
            request: async (url: string, init: RequestInit) => {
                const parsed = new URL(url);
                carried.push(`${parsed.origin}${parsed.pathname}`);
                return await network.routes.get(parsed.pathname)!(parsed.origin, parsed.pathname, init);
            },
            createWebSocket: () => ({}),
        };
        const viaCarrier = await accountDirectoryAuthClient.discoverAuthenticationMethods({
            endpointUrl: 'https://accounts-b.example.test',
            homeCarrier,
        });
        expect(viaCarrier.kind).toBe('supported_account_service');
        expect(viaCarrier).not.toHaveProperty('homeCarrier');
        expect(carried).toEqual([
            'https://accounts-b.example.test/v1/features',
            'https://accounts-b.example.test/v1/auth/entry',
        ]);
        expect(network.calls).toEqual([]);

        const controller = new AbortController();
        const cancelled = accountDirectoryAuthClient.discoverAuthenticationMethods({
            endpointUrl: 'https://accounts-c.example.test',
            signal: controller.signal,
        });
        controller.abort();
        await expect(cancelled).resolves.toMatchObject({
            kind: 'endpoint_unavailable',
            reason: 'probe_failed',
            snapshot: { status: 'error', reason: 'network' },
        });
        expect(network.calls).toEqual([]);
    });

    it.each([
        '',
        'not a URL',
        'ftp://accounts.example.test',
        'https://user:pass@accounts.example.test',
        'https://accounts.example.test?tenant=other',
    ])('fails a malformed explicit endpoint closed before probing: %j', async (endpointUrl) => {
        await expect(accountDirectoryAuthClient.discoverAuthenticationMethods({
            endpointUrl,
        })).resolves.toMatchObject({
            kind: 'endpoint_unavailable',
            endpointUrl: '',
            reason: 'invalid_endpoint',
        });
        expect(network.calls).toEqual([]);
    });

    it.each([
        ['endpoint_unavailable', 'network failure', () => { throw new TypeError('network down'); }],
        ['endpoint_unavailable', 'missing features endpoint', () => json({ error: 'not_found' }, 404)],
    ] as const)('returns %s for an unreachable or unsupported endpoint (%s)', async (kind, _label, route) => {
        network.routes.set('/v1/features', route);

        await expect(accountDirectoryAuthClient.discoverAuthenticationMethods({
            endpointUrl: 'https://accounts.example.test',
        })).resolves.toMatchObject({ kind, endpointUrl: 'https://accounts.example.test' });
    });

    it('returns identity_mismatch before exposing methods when a pinned endpoint observes a different identity', async () => {
        serveFeatures(accountServiceFeatures('srv_directory_other'));

        await expect(accountDirectoryAuthClient.discoverAuthenticationMethods({
            endpointUrl: 'https://accounts.example.test',
            expectedServerIdentityId: 'srv_directory_1',
        })).resolves.toMatchObject({
            kind: 'identity_mismatch',
            endpointUrl: 'https://accounts.example.test',
            expectedServerIdentityId: 'srv_directory_1',
            observedServerIdentityId: 'srv_directory_other',
        });
        expect(network.calls.map(({ path }) => path)).toEqual(['/v1/features']);
        expect(storedDirectoryKeys()).toEqual([]);
    });

    it('returns not_account_service when endpoint capabilities lack Account Directory support', async () => {
        serveFeatures(withCapabilities(accountServiceFeatures(), { accountDirectory: undefined }));

        await expect(accountDirectoryAuthClient.discoverAuthenticationMethods({
            endpointUrl: 'https://home-only.example.test',
        })).resolves.toMatchObject({
            kind: 'not_account_service',
            endpointUrl: 'https://home-only.example.test',
            serverIdentityId: 'srv_directory_1',
        });
    });

    it('offers direct Home connection for a verified Home entered as an Account Service', async () => {
        serveFeatures(withCapabilities(accountServiceFeatures('srv_home_only'), { accountDirectory: undefined }));

        await expect(checkAccountServiceEndpoint('https://home-only.example.test', {
            signal: new AbortController().signal,
        })).resolves.toEqual({
            kind: 'home_endpoint',
            homeServerIdentityId: 'srv_home_only',
            homeUrl: 'https://canonical-directory.example.test',
        });
    });

    it('requires an advertised canonical URL for a supported Account Service', async () => {
        serveFeatures(withCapabilities(accountServiceFeatures(), { server: {} }));

        await expect(accountDirectoryAuthClient.discoverAuthenticationMethods({
            endpointUrl: 'https://accounts.example.test',
        })).resolves.toMatchObject({
            kind: 'not_account_service',
            endpointUrl: 'https://accounts.example.test',
        });
    });

    it('projects structured OAuth and certificate methods over legacy configured flags', async () => {
        const features = accountServiceFeatures();
        serveFeatures(withCapabilities(features, {
            auth: {
                ...features.capabilities.auth,
                methods: [
                    { id: 'github', actions: [{ id: 'provision', enabled: true, mode: 'keyed' }] },
                    { id: 'gitlab', actions: [{ id: 'provision', enabled: true, mode: 'keyed' }] },
                    { id: 'google', actions: [{ id: 'login', enabled: true, mode: 'keyless' }] },
                    { id: 'oidc', actions: [{ id: 'provision', enabled: true, mode: 'either' }] },
                    { id: 'mtls', actions: [{ id: 'login', enabled: true, mode: 'keyless' }] },
                ],
            },
            oauth: {
                providers: {
                    github: { configured: true, enabled: true },
                    gitlab: { configured: false, enabled: true },
                    google: { configured: true, enabled: true },
                    oidc: { configured: true, enabled: false },
                },
            },
        }));

        const discovered = await accountDirectoryAuthClient.discoverAuthenticationMethods({
            endpointUrl: 'https://accounts.example.test',
        });
        expect(discovered).toMatchObject({
            kind: 'supported_account_service',
            oauthProviderIds: ['github', 'gitlab', 'google', 'oidc'],
            preferredProvisionProviderId: 'github',
        });
        if (discovered.kind !== 'supported_account_service') return;
        expect(discovered.authenticationActions).toContainEqual(expect.objectContaining({
            method: expect.objectContaining({ id: 'mtls' }),
            execution: { kind: 'mtls' },
        }));
    });

    it('uses the provenance-bounded legacy adapter when structured methods are absent', async () => {
        serveFeatures(withCapabilities(accountServiceFeatures(), {
            auth: {
                keyChallenge: { v2: false },
                signup: { methods: [{ id: 'github', enabled: true }] },
                login: { methods: [], requiredProviders: [] },
                recovery: { providerReset: { providers: [] } },
                ui: { autoRedirect: { enabled: false, providerId: null } },
                providers: {},
                misconfig: [],
            },
            oauth: { providers: { github: { configured: true, enabled: true } } },
        }));

        await expect(accountDirectoryAuthClient.discoverAuthenticationMethods({
            endpointUrl: 'https://accounts.example.test',
            requestedMethod: { kind: 'oauth', providerId: 'github' },
        })).resolves.toMatchObject({
            kind: 'supported_account_service',
            endpointUrl: 'https://accounts.example.test',
            keyLoginAvailable: false,
            oauthProviderIds: ['github'],
            preferredProvisionProviderId: 'github',
        });
        expect(storedDirectoryKeys()).toEqual([]);
    });

    it('does not resurrect legacy methods from an explicitly empty structured catalog', async () => {
        const features = accountServiceFeatures();
        serveFeatures(withCapabilities(features, {
            auth: {
                ...features.capabilities.auth,
                methods: [],
                keyChallenge: { v2: false },
                signup: { methods: [{ id: 'github', enabled: true }] },
            },
            oauth: { providers: { github: { configured: true, enabled: true } } },
        }));

        await expect(accountDirectoryAuthClient.discoverAuthenticationMethods({
            endpointUrl: 'https://accounts.example.test',
            requestedMethod: { kind: 'oauth', providerId: 'github' },
        })).resolves.toMatchObject({
            kind: 'requested_method_unavailable',
            authenticationCatalog: { provenance: 'structured', methods: [] },
            authenticationActions: [],
            oauthProviderIds: [],
        });
    });

    function serveDirectoryKeyChallenge() {
        const { service } = directory;
        network.routes.set('/v1/auth/account-directory/challenge', () => json({
            challengeId: 'directory-challenge', nonce: 'nonce', issuedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            audience: { origin: service.canonicalServerUrl, serverIdentityId: service.serverIdentityId },
        }));
        network.routes.set('/v1/auth/account-directory', () => json({ token: 'restricted-directory-token' }));
        network.routes.set('/v1/account-directory/me', (_endpoint, _path, init) => {
            expect(new Headers(init?.headers).get('authorization')).toBe('Bearer restricted-directory-token');
            return json({ v: 1, accountId: 'encrypted-directory-account', encryptionMode: 'e2ee', displayName: 'é'.repeat(65), avatar: null, linkedAuthenticationMethods: [] });
        });
    }

    it.each(['standard', 'native'] as const)('logs in by key with a %s signal and retains only the derived Directory content key', async (signalKind) => {
        const { service } = directory;
        serveDirectoryKeyChallenge();
        // React Native's installed AbortSignal predates throwIfAborted and reason.
        if (signalKind === 'native') installNativeAbortSignals();
        const controller = new AbortController();

        await expect(accountDirectoryAuthClient.loginWithKey({
            endpointUrl: `${service.endpointUrl}/`,
            endpointServerIdentityId: service.serverIdentityId,
            canonicalServerUrl: `${service.canonicalServerUrl}/`,
            secret: new Uint8Array(32).fill(11),
            verifiedServerFeaturesSnapshot: service.snapshot,
            signal: controller.signal,
        })).resolves.toEqual({ token: 'restricted-directory-token' });

        const redeem = network.calls.find(({ path }) => path === '/v1/auth/account-directory');
        expect(JSON.parse(String(redeem?.init?.body))).toMatchObject({
            challengeId: 'directory-challenge', proofSuite: 'ml-dsa-65', signature: expect.stringMatching(/^.{4412}$/),
        });
        // The verified discovery snapshot is reused, and the minted Directory bearer reads its own mode.
        expect(network.calls.map(({ endpoint, path }) => `${endpoint}${path}`)).toEqual([
            `${service.endpointUrl}/v1/auth/account-directory/challenge`,
            `${service.endpointUrl}/v1/auth/account-directory`,
            `${service.endpointUrl}/v1/account-directory/me`,
        ]);
        const target = { endpoint: service.endpointUrl, serverIdentityId: service.serverIdentityId };
        await expect(TokenStorage.accountDirectoryAuthCredentials.get(target))
            .resolves.toEqual({ token: 'restricted-directory-token' });
        await expect(TokenStorage.getPendingAccountDirectoryAuth(target)).resolves.toBeNull();
        expect(storedDirectoryKeys()).toHaveLength(1);
        await expectRestartedDirectoryCustodyToOpen(target, new Uint8Array(32).fill(11), new Uint8Array(32).fill(71));
    });

    it('signs in with an existing key and keeps explicit generated-key signup available', async () => {
        const { service } = directory;
        serveDirectoryKeyChallenge();
        const { authenticateSelectedAccountServiceWithGeneratedKey, authenticateSelectedAccountServiceWithKey } =
            await import('./accountDirectoryKeyAuth');
        const target = { endpoint: service.endpointUrl, serverIdentityId: service.serverIdentityId };
        const authority = {
            endpointUrl: service.endpointUrl, serverIdentityId: service.serverIdentityId,
            canonicalServerUrl: service.canonicalServerUrl, capability: service.capability, snapshot: service.snapshot,
        };
        const enrollment = createDirectoryEnrollmentFixture(service.serverIdentityId, 'encrypted-directory-account', 'restricted-directory-token');
        network.routes.set('/v1/account/encryption', (_endpoint, _path, init) => enrollment.request(init));
        const requests: { requireExistingAccount?: boolean; proofSuite: string }[] = [];
        network.routes.set('/v1/auth/account-directory', (_endpoint, _path, init) => {
            const { requireExistingAccount, proofSuite, publicKey } = JSON.parse(String(init?.body));
            requests.push({ requireExistingAccount, proofSuite });
            if (!requireExistingAccount) enrollment.created(publicKey);
            return json({ token: 'restricted-directory-token' });
        });

        const signedIn = await authenticateSelectedAccountServiceWithKey({
            service: authority, secret: new Uint8Array(32).fill(11),
        });
        expect(signedIn.kind).toBe('authenticated');
        const provisioned = await authenticateSelectedAccountServiceWithGeneratedKey({ service: authority });
        expect(provisioned.kind).toBe('authenticated');
        await expect(TokenStorage.accountDirectoryAuthCredentials.get(target))
            .resolves.toEqual({ token: 'restricted-directory-token' });

        expect(requests).toHaveLength(2);
        expect(requests[0]).toMatchObject({ requireExistingAccount: true });
        expect(requests[1]).toMatchObject({ proofSuite: 'ed25519' });
        expect(requests[1]?.requireExistingAccount).toBeUndefined();
    });

    it.each([
        { accountMode: 'plain', refuseEnrollment: false },
        { accountMode: 'e2ee', refuseEnrollment: false },
        { accountMode: 'e2ee', refuseEnrollment: true },
    ] as const)('completes $accountMode Directory email sign-up (enrollment refused: $refuseEnrollment)', async ({ accountMode, refuseEnrollment }) => {
        const { service, directoryToken, state } = directory;
        const accountId = state.me.accountId;
        const enrollment = createDirectoryEnrollmentFixture(service.serverIdentityId, accountId, directoryToken);
        serveFeatures(service.snapshot.features);
        network.routes.set('/health', () => json({ status: 'ok' }));
        network.routes.set('/v1/auth/challenge', () => json({
            challengeId: 'native-email-signup', nonce: 'cHJvb2Y',
            issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
            audience: { origin: service.canonicalServerUrl, serverIdentityId: service.serverIdentityId },
        }));
        network.routes.set(NATIVE_AUTH_EMAIL_PROVISION_PATH_V1, (_endpoint, _path, init) => {
            const body = NativeEmailPasswordProvisionRequestV1Schema.parse(JSON.parse(String(init?.body)));
            expect(body.credentialTarget).toBe('account_directory');
            expect(body.account.mode).toBe(accountMode);
            if (body.account.mode === 'e2ee') enrollment.created(body.account.proof.publicKey);
            return json({ token: directoryToken, accountId, teamId: null });
        });
        network.routes.set('/v1/account/encryption', (_endpoint, _path, init) => refuseEnrollment
            ? json({ error: 'temporary_unavailable' }, 503)
            : enrollment.request(init));
        const showBackup = vi.mocked(Modal.show);
        showBackup.mockClear();
        const disclosedKeys: Uint8Array[] = [];
        showBackup.mockImplementation(modal => {
            const props = modal.props as { secret: Uint8Array; onSaved: () => Promise<void> };
            disclosedKeys.push(props.secret.slice());
            void props.onSaved();
            return 'recovery-backup';
        });
        const { provisionEmailPasswordAccount } = await import('@/auth/password/provisionEmailPasswordAccount');
        const signUp = provisionEmailPasswordAccount({
            target: { ...service, serverId: service.serverIdentityId, addressAnchorUrl: service.canonicalServerUrl },
            email: 'new-account@example.test', password: 'a fresh account password',
            admission: { kind: 'native_email_verification', token: 'v'.repeat(43) },
            accountMode, credentialTarget: 'account_directory',
        });
        try {
            if (refuseEnrollment) {
                await expect(signUp).rejects.toThrow('Account proof enrollment returned HTTP 503');
                expect(disclosedKeys).toHaveLength(1);
                expect(disclosedKeys[0]).toHaveLength(32);
            } else {
                const result = await signUp;
                try {
                    expect(result.accountId).toBe(accountId);
                    expect(result.recoverySecret !== null).toBe(accountMode === 'e2ee');
                    expect(enrollment.read() !== null).toBe(accountMode === 'e2ee');
                    expect(disclosedKeys).toHaveLength(0);
                    if (accountMode === 'plain') {
                        expect(network.calls.some(({ path }) => path === '/v1/account/encryption')).toBe(false);
                    }
                } finally {
                    result.recoverySecret?.fill(0);
                }
            }
        } finally {
            for (const key of disclosedKeys) key.fill(0);
            showBackup.mockReset();
        }
    });

    it('links a Home after recovery-key sign-in to a Plain Account Service', async () => {
        const { service, home } = directory;
        const accountId = 'plain-directory-account';
        const token = `header.${btoa(JSON.stringify({ sub: accountId }))}.signature`;
        serveDirectoryKeyChallenge();
        network.routes.set('/v1/auth/account-directory', () => json({ token }));
        network.routes.set('/v1/account-directory/me', (_endpoint, _path, init) => {
            expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${token}`);
            return json({ v: 1, accountId, encryptionMode: 'plain', displayName: null, avatar: null, linkedAuthenticationMethods: [] });
        });
        network.routes.set('/v1/account-directory/private-labels/recipient-census', () => json({
            contentEncryptionMode: 'plain', recipients: [],
        }));
        network.routes.set(`/v1/account-directory/homes/${home.homeServerIdentityId}`, (_endpoint, _path, init) => {
            const body = JSON.parse(String(init?.body));
            expect(init?.method).toBe('PUT');
            expect(body.label).toEqual({ content: { t: 'plain', v: home.label }, recipients: [] });
            return json({ ...home, label: { content: body.label.content, recipientEnvelope: null } });
        });

        const target = { endpoint: service.endpointUrl, serverIdentityId: service.serverIdentityId };
        await accountDirectoryAuthClient.loginWithKey({
            endpointUrl: service.endpointUrl, endpointServerIdentityId: service.serverIdentityId,
            canonicalServerUrl: service.canonicalServerUrl, secret: new Uint8Array(32).fill(72),
            verifiedServerFeaturesSnapshot: service.snapshot,
        });

        const { createAccountDirectoryClient } = await import('@/sync/api/accountDirectory/accountDirectoryClient');
        await expect(createAccountDirectoryClient(target).putHome(home)).resolves.toMatchObject({
            homeServerIdentityId: home.homeServerIdentityId, label: home.label,
        });
    });

    it('preserves active Directory custody when key sign-in reports an unverified downgrade', async () => {
        const { service } = directory;
        const input = {
            endpointUrl: service.endpointUrl, endpointServerIdentityId: service.serverIdentityId,
            canonicalServerUrl: service.canonicalServerUrl, secret: new Uint8Array(32).fill(72),
            verifiedServerFeaturesSnapshot: service.snapshot,
        };
        const target = { endpoint: service.endpointUrl, serverIdentityId: service.serverIdentityId };
        serveDirectoryKeyChallenge();
        await accountDirectoryAuthClient.loginWithKey(input);
        network.routes.set('/v1/auth/account-directory', () => json({ token: 'replacement-directory-token' }));
        network.routes.set('/v1/account-directory/me', () => json({
            v: 1, accountId: 'encrypted-directory-account', encryptionMode: 'plain', displayName: null,
            avatar: null, linkedAuthenticationMethods: [],
        }));

        await expect(accountDirectoryAuthClient.loginWithKey(input)).rejects.toMatchObject({
            code: 'account_mode_downgrade_unverified',
        });
        await expect(TokenStorage.accountDirectoryAuthCredentials.get(target)).resolves.toEqual({ token: 'restricted-directory-token' });
    });

    it('logs in by password with a native signal and stores only Directory credentials', async () => {
        installNativeAbortSignals();
        const controller = new AbortController();
        const { service } = directory;
        network.routes.set('/v1/auth/email/prelogin', () => json({ v: 1, kind: 'password_sign_in', kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" } }));
        network.routes.set('/v1/auth/email/login', (_endpoint, _path, init) => {
            expect(JSON.parse(String(init?.body))).toEqual({
                v: 1, email: 'person@example.test', authKey: expect.any(String), credentialTarget: 'account_directory',
            });
            return json({ token: 'password-directory-token' });
        });

        await expect(accountDirectoryAuthClient.loginWithPassword({
            endpointUrl: service.endpointUrl,
            endpointServerIdentityId: service.serverIdentityId,
            canonicalServerUrl: service.canonicalServerUrl,
            email: 'person@example.test', password: 'exact native password',
            verifiedServerFeaturesSnapshot: service.snapshot,
            signal: controller.signal,
        })).resolves.toEqual({ credentials: { token: 'password-directory-token' }, keyAuthSecret: null });
        await expect(TokenStorage.accountDirectoryAuthCredentials.get({
            endpoint: service.endpointUrl, serverIdentityId: service.serverIdentityId,
        })).resolves.toEqual({ token: 'password-directory-token' });
        const source = await Encryption.create(new Uint8Array(32).fill(44));
        const encryptedDataKey = encodeBase64(await source.encryptEncryptionKey(new Uint8Array(32).fill(72), { suite: 'legacy', purpose: 'session' }), 'base64');
        const custody = captureAccountDirectoryCredentialCustody({
            endpoint: service.endpointUrl, serverIdentityId: service.serverIdentityId,
        });
        await expect(custody.decryptEncryptionKey!(encryptedDataKey)).resolves.toBeNull();
    });

    it.each(['password', 'key'] as const)('contacts the entered service for %s sign-in despite an advisory automatic address', async (method) => {
        const { service } = directory;
        const advisory = 'https://automatic-sign-in.example.test';
        const profile = await adoptHomeProfile({
            descriptor: { v: 1, homeServerIdentityId: service.serverIdentityId, canonicalServerUrl: service.canonicalServerUrl,
                revision: 1, endpoints: [{ kind: 'https', url: advisory }] },
            source: 'qr', descriptorAuthority: 'advisory',
            addressSelection: { serverIdentityId: service.serverIdentityId, canonicalServerUrl: service.canonicalServerUrl,
                enteredUrl: advisory, useCanonical: false, selectedBy: 'automatic' },
        });
        try {
            const target = {
                endpointUrl: service.endpointUrl,
                endpointServerIdentityId: service.serverIdentityId,
                canonicalServerUrl: service.canonicalServerUrl,
                verifiedServerFeaturesSnapshot: service.snapshot,
            };
            if (method === 'password') {
                network.routes.set('/v1/auth/email/prelogin', () => json({ v: 1, kind: 'password_sign_in',
                    kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: 'AAAAAAAAAAAAAAAAAAAAAA' } }));
                network.routes.set('/v1/auth/email/login', () => json({ token: 'password-directory-token' }));
                await expect(accountDirectoryAuthClient.loginWithPassword({
                    ...target, email: 'person@example.test', password: 'local test password',
                })).resolves.toMatchObject({ credentials: { token: 'password-directory-token' } });
            } else {
                serveDirectoryKeyChallenge();
                await expect(accountDirectoryAuthClient.loginWithKey({
                    ...target, secret: new Uint8Array(32).fill(11),
                })).resolves.toEqual({ token: 'restricted-directory-token' });
            }
            expect(network.calls.map(({ endpoint }) => endpoint)).not.toContain(advisory);
            expect(network.calls.map(({ endpoint, path }) => [endpoint, path])).toContainEqual([
                service.endpointUrl, method === 'password' ? '/v1/auth/email/login' : '/v1/auth/account-directory',
            ]);
        } finally {
            await removeServerProfile(profile.id);
        }
    });

    it.each(['classic', 'rotated'] as const)('opens a %s Directory label after encrypted password login and restart', async (kind) => {
        const { service } = directory;
        serveFeatures(service.snapshot.features);
        const accountId = 'encrypted-account';
        const homeId = service.serverIdentityId;
        const directoryToken = `header.${btoa(JSON.stringify({ sub: accountId }))}.signature`;
        const password = 'exact encrypted password';
        const root = new Uint8Array(32).fill(9);
        const secret = new Uint8Array(32).fill(4);
        const wrapKey = await deriveKey(root, 'Happier Password Envelope', ['v1', 'wrap']);
        const authKey = await deriveKey(root, 'Happier Password Envelope', ['v1', 'auth']);
        const kdf = {
            algorithm: 'argon2id13', salt: encodePasswordCredentialFieldV1(new Uint8Array(16)),
            opsLimit: 3, memLimitBytes: 64 * 1024 * 1024, outputBytes: 32,
        } as const;
        const header = {
            v: 1,
            accountSigningPublicKey: encodePasswordCredentialFieldV1(deriveAccountSigningPublicKey(secret)),
            kdf,
            cipher: { algorithm: 'aes256gcm', nonce: encodePasswordCredentialFieldV1(new Uint8Array(12)) },
        } as const;
        const ciphertext = await sealAes256GcmBytes({
            key: wrapKey,
            nonce: new Uint8Array(12),
            aad: createPasswordEnvelopeAadV1(header),
            plaintext: secret,
        });
        let envelope: unknown = { ...header, cipher: { ...header.cipher, ciphertext: encodePasswordCredentialFieldV1(ciphertext) } };
        const predecessorSecret = kind === 'rotated' ? new Uint8Array(32).fill(3) : secret;
        const randomBytes = (size: number) => crypto.getRandomValues(new Uint8Array(size));
        const currentRoot = deriveAccountContentRootV2(secret);
        const recipientPublicKey = await deriveAccountXWingDraft11PublicKey(currentRoot);
        if (kind === 'rotated') {
            const locator = deriveAccountSigningPublicKey(predecessorSecret);
            const signingSeed = deriveAccountSigningSeedV2(secret);
            const mlDsa65Pk = encodePasswordCredentialFieldV1(await deriveAccountMlDsa65PublicKey(signingSeed));
            envelope = await sealRotatedPasswordEnvelope({ homeId, accountId, locator, mlDsa65Pk, secret, wrapKey, kdf, nonce: new Uint8Array(12) });
            const predecessorRoot = deriveAccountContentRootV2(predecessorSecret);
            const history = sealAccountRecoveryHistoryV1({ scope: { homeId, accountId, locator }, recoverySecret: secret,
                legacyContentKey: deriveAccountMachineKeyFromRecoverySecret(predecessorSecret), legacySecretboxKey: predecessorSecret,
                predecessorContentRoots: [predecessorRoot], randomBytes });
            const binding = { v: 2 as const, homeId, accountId, ed25519Pk: encodePasswordCredentialFieldV1(locator), mlDsa65Pk,
                xWingDraft11Pk: encodePasswordCredentialFieldV1(recipientPublicKey), previousBindingDigest: computeAccountRecoveryHistoryDigestV1(predecessorRoot),
                historyDigest: computeAccountRecoveryHistoryDigestV1(history), expectedPasswordRevision: null, passwordEnvelopeDigest: null };
            const possessionSignature = encodePasswordCredentialFieldV1(await signAccountMlDsa65(
                createAccountRecoveryRotationPossessionSigningInputV1(binding), signingSeed, randomBytes));
            network.routes.set(ACCOUNT_RECOVERY_HISTORY_PATH_V1, (_endpoint, _path, init) => {
                expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ordinary-home-token');
                return json({ binding, possessionSignature, historyCapsule: encodePasswordCredentialFieldV1(history) });
            });
            network.routes.set('/v1/auth', () => json({ token: 'ordinary-home-token' }));
        }
        const challenge = {
            challengeId: 'password-directory-challenge', nonce: 'password-directory-nonce',
            issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
            audience: { origin: service.canonicalServerUrl, serverIdentityId: service.serverIdentityId },
        } as const;
        vi.stubGlobal('Worker', class {
            onmessage: ((event: { data: unknown }) => void) | null = null;
            onerror = null;
            onmessageerror = null;
            postMessage(input: { password: Uint8Array }) {
                expect(input.password).toEqual(new TextEncoder().encode(password));
                queueMicrotask(() => this.onmessage?.({ data: { ok: true, key: root.slice() } }));
            }
            terminate() {}
        });
        network.routes.set('/v1/auth/email/prelogin', () => json({ v: 1, kind: 'e2ee_password_unlock', kdf }));
        network.routes.set('/v1/auth/email/unlock', (_endpoint, _path, init) => {
            expect(JSON.parse(String(init?.body))).toEqual({
                v: 1, email: 'person@example.test', authKey: encodePasswordCredentialFieldV1(authKey), credentialTarget: 'account_directory',
            });
            return json({ envelope, expectedAccountId: accountId, challenge, directoryChallenge: challenge, ...(kind === 'rotated' ? { proofSuite: 'ml-dsa-65' } : {}) });
        });
        network.routes.set('/v1/auth/account-directory', (_endpoint, _path, init) => {
            expect(JSON.parse(String(init?.body))).toMatchObject({
                expectedAccountId: 'encrypted-account', challengeId: challenge.challengeId, requireExistingAccount: true,
            });
            return json({ token: directoryToken });
        });

        await expect(accountDirectoryAuthClient.loginWithPassword({
            endpointUrl: service.endpointUrl,
            endpointServerIdentityId: service.serverIdentityId,
            canonicalServerUrl: service.canonicalServerUrl,
            email: 'person@example.test',
            password,
            verifiedServerFeaturesSnapshot: service.snapshot,
        })).resolves.toEqual({
            credentials: { token: directoryToken },
            keyAuthSecret: secret,
            ...(kind === 'rotated' ? { keyAuthLocator: deriveAccountSigningPublicKey(predecessorSecret) } : {}),
        });
        vi.stubGlobal('Worker', undefined);
        await expectRestartedDirectoryCustodyToOpen(
            { endpoint: service.endpointUrl, serverIdentityId: service.serverIdentityId },
            predecessorSecret,
            new Uint8Array(32).fill(73),
        );
        if (kind === 'rotated') {
            const homeServerIdentityId = 'srv_private_home';
            const value = 'Private Home after rotation';
            const dataKey = new Uint8Array(32).fill(73);
            const encryptedDataKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: 'other', purpose: 'private-label',
                recipientPublicKey, kem: await loadXWingDraft11(), dataKey, randomBytes }), 'base64');
            const stored = sealPrivateLabelV1({ mode: 'e2ee', binding: { entity: 'account_directory_home', field: 'label', id: homeServerIdentityId },
                value, dataKey, randomBytes, recipients: [{ accountId, envelope: { encryptedDataKey,
                    recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(recipientPublicKey) } }] });
            const canonicalServerUrl = 'https://private-home.test';
            network.routes.set('/v1/account-directory/homes', () => json({ v: 1, preferredHomeServerIdentityId: null,
                homes: [{ v: 1, homeServerIdentityId, canonicalServerUrl, preferred: false, createdAtMs: 1, updatedAtMs: 1,
                    connectionDescriptor: { v: 1, homeServerIdentityId, canonicalServerUrl, revision: 1,
                        endpoints: [{ kind: 'https', url: canonicalServerUrl }] },
                    label: projectPrivateLabelForRecipientV1({ stored, recipientAccountId: accountId }) }] }));
            network.routes.set('/v1/account-directory/me', () => json({ v: 1, accountId, encryptionMode: 'e2ee',
                displayName: null, avatar: null, linkedAuthenticationMethods: [], recoveryKey: 'key_only' }));
            const { createAccountDirectoryClient } = await import('@/sync/api/accountDirectory/accountDirectoryClient');
            await expect(createAccountDirectoryClient({ endpoint: service.endpointUrl, serverIdentityId: homeId }).listHomes())
                .resolves.toMatchObject({ homes: [{ label: value }] });
        }
    });

    it.each(['key', 'password'] as const)('refuses %s login before network or storage when a native signal is aborted', async (method) => {
        installNativeAbortSignals();
        const controller = new AbortController();
        controller.abort();
        const { service } = directory;
        const input = {
            endpointUrl: service.endpointUrl,
            endpointServerIdentityId: service.serverIdentityId,
            canonicalServerUrl: service.canonicalServerUrl,
            verifiedServerFeaturesSnapshot: service.snapshot,
            signal: controller.signal,
        };
        const pending = method === 'key'
            ? accountDirectoryAuthClient.loginWithKey({ ...input, secret: new Uint8Array(32).fill(11) })
            : accountDirectoryAuthClient.loginWithPassword({ ...input, email: 'person@example.test', password: 'exact native password' });
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        expect(network.calls).toEqual([]);
        expect(storedDirectoryKeys()).toEqual([]);
    });

    it('fails key login when restricted credential persistence fails', async () => {
        const { service } = directory;
        serveDirectoryKeyChallenge();
        storage.setItemMock.mockImplementation((key, value) => {
            if (key.includes(ACCOUNT_DIRECTORY_AUTH_CREDENTIALS_STORAGE_KEY)) throw new Error('credential storage unavailable');
            storage.store.set(key, value);
        });

        await expect(accountDirectoryAuthClient.loginWithKey({
            endpointUrl: service.endpointUrl,
            endpointServerIdentityId: service.serverIdentityId,
            canonicalServerUrl: service.canonicalServerUrl,
            secret: new Uint8Array(32).fill(12),
            verifiedServerFeaturesSnapshot: service.snapshot,
        })).rejects.toThrow('persist Account Service credentials');
    });

    it('starts OAuth against the explicit known-identity endpoint and persists only Directory pending state', async () => {
        const { service } = directory;
        const paramsPaths: string[] = [];
        network.routes.set('/v1/auth/external/github/params', oauthParamsRoute(service, (path) => paramsPaths.push(path)));

        const result = await accountDirectoryAuthClient.startOAuth({
            endpointUrl: service.endpointUrl,
            endpointServerIdentityId: service.serverIdentityId,
            canonicalServerUrl: service.canonicalServerUrl,
            providerId: 'github',
            mode: 'keyless',
            entryIntent: { kind: 'refresh' },
            returnTo: '/settings/account',
        });
        expect(network.calls.map(({ endpoint }) => endpoint)).toEqual([service.endpointUrl]);
        expect(paramsPaths).toHaveLength(1);
        const params = new URL(`https://params.test${paramsPaths[0]}`).searchParams;
        expect(params.get('mode')).toBe('keyless');
        expect(params.get('proofHash')).toBeTruthy();
        expect(params.get('purpose')).toBe('account_directory');
        expect(params.get('canonicalServerUrl')).toBe(service.canonicalServerUrl);
        expect(result).toMatchObject({
            url: 'https://oauth.example.test/authorize',
            pending: {
                endpoint: service.endpointUrl,
                serverIdentityId: service.serverIdentityId,
                provider: 'github',
                purpose: 'account_directory',
                credentialTarget: 'account_directory',
                entryIntent: { kind: 'refresh' },
                canonicalServerUrl: service.canonicalServerUrl,
                proof: expect.any(String),
                returnTo: '/settings/account',
            },
        });

        const persisted = await TokenStorage.getPendingAccountDirectoryAuth({
            endpoint: service.endpointUrl, serverIdentityId: service.serverIdentityId,
        });
        expect(persisted).toEqual(result.pending);
        expect(persisted).not.toHaveProperty('secret');
        expect(persisted).not.toHaveProperty('pending');
        await expect(TokenStorage.accountDirectoryAuthCredentials.get({
            endpoint: service.endpointUrl, serverIdentityId: service.serverIdentityId,
        })).resolves.toBeNull();
    });

    it('starts keyed Account Directory creation with a bound local signing key', async () => {
        const { service } = directory;
        const paramsPaths: string[] = [];
        network.routes.set('/v1/auth/external/github/params', oauthParamsRoute(service, (path) => paramsPaths.push(path)));

        await expect(accountDirectoryAuthClient.startOAuth({
            endpointUrl: service.endpointUrl,
            endpointServerIdentityId: service.serverIdentityId,
            canonicalServerUrl: service.canonicalServerUrl,
            providerId: 'github',
            mode: 'keyed',
            entryIntent: { kind: 'enter', target: { kind: 'automatic' } },
            returnTo: '/setup/wizard',
        })).resolves.toMatchObject({
            url: 'https://oauth.example.test/authorize',
            pending: {
                mode: 'keyed',
                canonicalServerUrl: service.canonicalServerUrl,
                secret: expect.any(String),
            },
        });
        const params = new URL(`https://params.test${paramsPaths[0]}`).searchParams;
        expect(params.get('mode')).toBe('keyed');
        expect(params.get('publicKey')).toBeTruthy();
        expect(params.get('canonicalServerUrl')).toBe(service.canonicalServerUrl);
        expect(params.has('proofHash')).toBe(false);

        const persisted = await TokenStorage.getPendingAccountDirectoryAuth({
            endpoint: service.endpointUrl, serverIdentityId: service.serverIdentityId,
        });
        expect(persisted).toMatchObject({ mode: 'keyed', canonicalServerUrl: service.canonicalServerUrl, secret: expect.any(String) });
        expect(persisted).not.toHaveProperty('proof');
    });

    it('persists the captured authenticated Home identity intent without credential or descriptor material', async () => {
        const { service } = directory;
        network.routes.set('/v1/auth/external/github/params', oauthParamsRoute(service));

        await expect(accountDirectoryAuthClient.startOAuth({
            endpointUrl: service.endpointUrl,
            endpointServerIdentityId: service.serverIdentityId,
            canonicalServerUrl: service.canonicalServerUrl,
            providerId: 'github',
            mode: 'keyed',
            entryIntent: { kind: 'link', homeServerIdentityId: 'srv_home_a' },
            returnTo: '/setup/wizard',
        })).resolves.toMatchObject({
            url: 'https://oauth.example.test/authorize',
            pending: {
                linkHomeServerIdentityId: 'srv_home_a',
            },
        });

        const persisted = await TokenStorage.getPendingAccountDirectoryAuth({
            endpoint: service.endpointUrl, serverIdentityId: service.serverIdentityId,
        });
        expect(persisted).toMatchObject({
            endpoint: service.endpointUrl,
            serverIdentityId: service.serverIdentityId,
            canonicalServerUrl: service.canonicalServerUrl,
            linkHomeServerIdentityId: 'srv_home_a',
        });
        expect(Object.keys(persisted ?? {})).not.toContain('credentials');
        expect(Object.keys(persisted ?? {})).not.toContain('connectionDescriptor');
    });

    it('refuses to start Account Directory OAuth without a known endpoint identity', async () => {
        const { service } = directory;

        await expect(accountDirectoryAuthClient.startOAuth({
            endpointUrl: service.endpointUrl,
            endpointServerIdentityId: ' ',
            returnTo: '/setup/wizard',
            canonicalServerUrl: service.canonicalServerUrl,
            providerId: 'github',
            mode: 'keyless',
            entryIntent: { kind: 'enter', target: { kind: 'automatic' } },
        })).rejects.toThrow('requires a known endpoint identity');
        expect(network.calls).toEqual([]);
        expect(storedDirectoryKeys()).toEqual([]);
    });
});
