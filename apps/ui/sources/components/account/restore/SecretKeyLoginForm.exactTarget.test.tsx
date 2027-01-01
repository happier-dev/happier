import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDeferred, renderScreen } from '@/dev/testkit';
import { stubBrowserEventWindowForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDirectoryHttpFixture } from '@/sync/ops/accountDirectory/accountDirectoryTestFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createKeyChallengeIssueFixture } from '@/dev/testkit/fixtures/keyChallengeFixtures';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { adoptHomeProfile, getActiveServerId, getActiveServerSnapshot, setActiveServerId } from '@/sync/domains/server/serverProfiles';
import { TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { AuthProvider, getCurrentAuth } from '@/auth/context/AuthContext';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { SecretKeyLoginEmbedded } from '@/components/onboarding/restore/SecretKeyLoginEmbedded';
import { WizardAuthReturnRouteContext } from '@/components/onboarding/state/wizardResume';
import { SecretKeyLoginForm } from './SecretKeyLoginForm';
import { t } from '@/text';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1, computeAccountRecoveryHistoryDigestV1, createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { sealAccountRecoveryHistoryV1 } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountSigningPublicKey } from '@/auth/flows/challenge';
import { AccountPqEnrollmentMutationRequestV1Schema, verifyAccountPqEnrollmentV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { createLegacyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import type { HomeCertificateBindingResolution } from '@/sync/runtime/homeClientCertificates/types';


installTokenStorageWebPlatformMocks();
// The network boundary: every request the real HTTP client issues, keyed by observed origin and path.
const boundary = { request: vi.fn() };
const nativeBoundary = vi.hoisted(() => ({ protectedOrigin: '' }));
const certificateListener = 'http://127.0.0.1:49173';
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    homeClientCertificateNative: {
        async prepareBinding(address: string): Promise<HomeCertificateBindingResolution> {
            return address === nativeBoundary.protectedOrigin
                ? { status: 'ready', bindingId: 'approved-restore-certificate' }
                : { status: 'unbound' };
        },
        async startEndpoint() { return { handle: 'restore-listener', port: 49173, capability: 'restore-admission' }; },
        async stopEndpoint() {},
        async isEndpointListening() { return true; },
    },
}));
const router = vi.hoisted(() => ({ dismissTo: vi.fn() }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router }).module);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
const modal = vi.hoisted(() => ({ confirm: vi.fn(async (..._args: unknown[]) => true) }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: modal }).module);

let restore: () => void;
let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
beforeEach(() => {
    restore = installLocalStorageMock().restore;
    router.dismissTo.mockClear();
    modal.confirm.mockClear().mockResolvedValue(true);
    boundary.request.mockReset();
    nativeBoundary.protectedOrigin = '';
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        return boundary.request(url.origin, url.pathname, init);
    });
});
afterEach(async () => { await screen?.unmount(); screen = undefined; vi.unstubAllEnvs(); vi.unstubAllGlobals(); resetRuntimeFetch(); restore(); });

it.each(['focused-unmount', 'exact-unmount', 'exact-retarget'] as const)(
    'retires %s authentication transport and never commits its late credential', async (retirement) => {
        const fixture = createDirectoryHttpFixture();
        const identity = `srv_cancel_${retirement}`;
        const origin = `https://cancel-${retirement}.test`;
        const home = await adoptHomeProfile({ descriptor: { ...fixture.home.connectionDescriptor,
            homeServerIdentityId: identity, canonicalServerUrl: origin, endpoints: [{ kind: 'https', url: origin }] },
            source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
        await setActiveServerId(home.id, { scope: 'device' });
        const response = createDeferred<Response>();
        let redemptionStarted = false;
        let requestSignal: AbortSignal | null | undefined;
        boundary.request.mockImplementation(async (_endpoint: string, path: string, init?: RequestInit) => {
            if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({ capabilities: {
                auth: { keyChallenge: { v2: true } },
                serverIdentity: { serverIdentityId: identity }, server: { canonicalServerUrl: origin },
            } }));
            if (path === '/v1/auth/challenge') return Response.json(createKeyChallengeIssueFixture(origin, identity));
            if (path === '/v1/auth') {
                redemptionStarted = true;
                requestSignal = init?.signal;
                // A late peer response must be ignored even when the IO boundary cannot cancel.
                return await response.promise;
            }
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            throw new Error(`Unexpected request: ${path}`);
        });
        const onAuthenticated = vi.fn();
        const onSuccess = vi.fn();
        const target = { endpointUrl: home.serverUrl, canonicalServerUrl: home.serverUrl,
            serverId: identity, serverIdentityId: identity };
        const form = retirement === 'focused-unmount'
            ? <SecretKeyLoginForm onSuccess={onSuccess} />
            : <SecretKeyLoginForm target={target} onAuthenticated={onAuthenticated} />;
        screen = await renderScreen(<AuthProvider initialCredentials={null}>{form}</AuthProvider>);
        await act(async () => { screen!.changeTextByTestId('restore-manual-secret-input', 'A'.repeat(43)); });
        let submission!: Promise<unknown>;
        act(() => { submission = screen!.findByTestId('restore-manual-submit')!.props.onPress(); });
        try {
            await act(async () => { await vi.waitFor(() => expect(redemptionStarted).toBe(true)); });
            if (retirement === 'focused-unmount') {
                // A second submit while the first proof is pending must not mint
                // another credential. This exercises the real form admission.
                await screen.pressByTestIdAsync('restore-manual-submit');
                expect(boundary.request.mock.calls.filter(([, path]) => path === '/v1/auth')).toHaveLength(1);
            }
            if (retirement === 'exact-retarget') {
                // Equivalent freshly-created target props must keep the original observation alive.
                await screen.update(<AuthProvider initialCredentials={null}>
                    <SecretKeyLoginForm target={{ ...target }} onAuthenticated={onAuthenticated} />
                </AuthProvider>);
                expect(requestSignal?.aborted).toBe(false);
                await screen.update(<AuthProvider initialCredentials={null}>
                    <SecretKeyLoginForm target={{ ...target, endpointUrl: 'https://successor-home.test',
                        canonicalServerUrl: 'https://successor-home.test', serverIdentityId: 'srv_successor', serverId: 'srv_successor' }}
                        onAuthenticated={onAuthenticated} />
                </AuthProvider>);
            } else {
                await screen.unmount();
                screen = undefined;
            }
            expect(requestSignal?.aborted).toBe(true);
        } finally {
            await act(async () => { response.resolve(Response.json({ token: fixture.token })); await submission; });
        }
        expect(onAuthenticated).not.toHaveBeenCalled();
        expect(onSuccess).not.toHaveBeenCalled();
        expect(await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: identity })).toBeNull();
    },
);

it.each(['plain', 'e2ee', 'plain declined'] as const)('commits exact Home B %s credentials before completion while Stack and focus remain A', async (scenario) => {
    const mode = scenario === 'e2ee' ? 'e2ee' : 'plain';
    modal.confirm.mockResolvedValue(scenario !== 'plain declined');
    const fixture = createDirectoryHttpFixture();
    const homeA = await adoptHomeProfile({ descriptor: { ...fixture.home.connectionDescriptor,
        homeServerIdentityId: 'srv_home_a', canonicalServerUrl: 'https://home-a.test',
        endpoints: [{ kind: 'https', url: 'https://home-a.test' }] }, source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    const homeB = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor, source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    await setActiveServerId(homeA.id, { scope: 'device' });
    const activeHomeA = getActiveServerId();
    const credentialsA = { token: 'header.eyJzdWIiOiJhY2NvdW50LWEifQ.signature' };
    await TokenStorage.setCredentialsForServerUrl(homeA.serverUrl, { serverId: 'srv_home_a' }, credentialsA);
    vi.stubEnv('EXPO_PUBLIC_HAPPY_SERVER_CONTEXT', 'stack');
    vi.stubEnv('EXPO_PUBLIC_HAPPY_SERVER_URL', homeA.serverUrl);
    // Retire the preceding case under this case's adopted Home/Stack scope.
    await TokenStorage.removeCredentialsForServerUrl(homeB.serverUrl, { serverId: 'srv_home_b' });
    let release!: () => void;
    const responseGate = new Promise<void>((resolve) => { release = resolve; });
    let redemptionStarted = false;
    const features = FeaturesResponseSchema.parse(createRootLayoutFeaturesResponse({
        capabilities: { auth: { keyChallenge: { v2: true } },
            serverIdentity: { serverIdentityId: 'srv_home_b' }, server: { canonicalServerUrl: homeB.serverUrl } },
    }));
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (endpoint === homeA.serverUrl && path === '/v1/auth/ping') return Response.json({});
        if (endpoint !== homeB.serverUrl) throw new Error(`Wrong authentication destination: ${endpoint}`);
        if (path === '/v1/features') return new Response(JSON.stringify(features), { headers: { 'Content-Type': 'application/json' } });
        if (path === '/v1/auth/challenge') {
            expect(JSON.parse(String(init?.body))).toMatchObject({ expectedAccountId: 'account-b' });
            return new Response(JSON.stringify({ challengeId: 'challenge-b', nonce: 'nonce',
                issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                audience: { origin: homeB.serverUrl, serverIdentityId: 'srv_home_b' } }));
        }
        if (path === '/v1/auth') { redemptionStarted = true; await responseGate; return new Response(JSON.stringify({ token: fixture.token })); }
        if (path === '/v1/account/encryption/currentness') return new Response(null, { status: 404 });
        if (path === '/v1/account/encryption') return new Response(JSON.stringify({ mode, updatedAt: 0 }));
        throw new Error(`Unexpected request: ${path}`);
    });
    let completed: AuthCredentials | null = null;
    screen = await renderScreen(<AuthProvider initialCredentials={credentialsA}>
        <SecretKeyLoginForm target={{ endpointUrl: homeB.serverUrl, canonicalServerUrl: homeB.serverUrl,
            serverIdentityId: 'srv_home_b', serverId: 'srv_home_b', expectedAccountId: 'account-b' }}
            onAuthenticated={async (credentials) => {
                expect(await TokenStorage.getCredentialsForServerUrl(homeB.serverUrl, { serverId: 'srv_home_b' })).toEqual({ ...credentials,
                    ...(mode === 'e2ee' ? { encryptionOffAtMs: expect.any(Number) } : {}) });
                completed = credentials;
            }} />
    </AuthProvider>);
    await act(async () => { screen!.findByTestId('restore-manual-secret-input')!.props.onChangeText('A'.repeat(43)); });
    let submission!: Promise<unknown>;
    act(() => { submission = screen!.findByTestId('restore-manual-submit')!.props.onPress(); });
    try {
        await act(async () => { await vi.waitFor(() => expect(redemptionStarted, JSON.stringify(boundary.request.mock.calls)).toBe(true)); });
        expect(completed).toBeNull();
        expect(getActiveServerId()).toBe(activeHomeA);
        expect(await TokenStorage.getCredentialsForServerUrl(homeB.serverUrl, { serverId: 'srv_home_b' })).toBeNull();
    } finally { await act(async () => { release(); await submission; }); }
    expect(modal.confirm).toHaveBeenCalledTimes(mode === 'plain' ? 1 : 0);
    if (scenario === 'plain declined') {
        expect(completed).toBeNull();
        expect(await TokenStorage.getCredentialsForServerUrl(homeB.serverUrl, { serverId: 'srv_home_b' })).toBeNull();
        return;
    }
    await vi.waitFor(() => expect(completed).toEqual({ token: fixture.token, secret: 'A'.repeat(43),
        ...(mode === 'plain' ? { custody: 'historical' } : {}) }));
    expect(getActiveServerId()).toBe(activeHomeA);
    // The key just entered here is evidence the person holds it: Home B's reminder is done, Home A's untouched.
    await vi.waitFor(async () => expect(await TokenStorage.getRecoveryKeyReminderDismissed({ serverUrl: homeB.serverUrl, serverId: 'srv_home_b' })).toBe(true));
    expect(await TokenStorage.getRecoveryKeyReminderDismissed({ serverUrl: homeA.serverUrl, serverId: 'srv_home_a' })).toBe(false);
    expect(getCurrentAuth()?.credentials).toEqual(credentialsA);
    expect(await TokenStorage.getCredentialsForServerUrl(homeA.serverUrl, { serverId: 'srv_home_a' })).toEqual(credentialsA);
    const homeBPaths: string[] = [];
    for (const [origin, path, init] of boundary.request.mock.calls) {
        if (origin === homeB.serverUrl) {
            homeBPaths.push(path);
        } else {
            // Mount refresh can reuse a probe or retry it. Only Home A's authenticated ping is allowed off target.
            expect([origin, path, new Headers(init?.headers).get('Authorization')]).toEqual([
                homeA.serverUrl, '/v1/auth/ping', `Bearer ${credentialsA.token}`,
            ]);
        }
    }
    expect(homeBPaths).toEqual(expect.arrayContaining(['/v1/auth/challenge', '/v1/auth']));
});

it.each([
    { route: 'Manual Restore over ordinary HTTPS', entry: 'manual', requiresCertificate: false },
    { route: 'Manual Restore over protected HTTPS', entry: 'manual', requiresCertificate: true },
    { route: 'Welcome recovery over a protected saved address', entry: 'welcome', requiresCertificate: true },
])('restores a Plain Account and retains its previous keys as history from $route', async ({ entry, requiresCertificate }) => {
    const fixture = createDirectoryHttpFixture();
    const descriptor = fixture.home.connectionDescriptor;
    const identity = fixture.home.homeServerIdentityId;
    const enteredUrl = 'https://kept-restore-address.test';
    const home = await adoptHomeProfile({
        descriptor, source: 'account-directory', descriptorAuthority: 'current_connection_observation',
        ...(entry === 'welcome' ? { addressSelection: {
            serverIdentityId: identity, canonicalServerUrl: descriptor.canonicalServerUrl,
            enteredUrl, useCanonical: false,
        } } : {}),
    });
    if (entry === 'welcome') await setActiveServerId(home.id, { scope: 'device' });
    const key = 'A'.repeat(43);
    if (requiresCertificate) nativeBoundary.protectedOrigin = entry === 'welcome' ? enteredUrl : home.serverUrl;
    // A sibling device switched the Account to Plain; this device still holds its genuine keys as active.
    await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: identity }, { token: fixture.token, secret: key });
    const features = createRootLayoutFeaturesResponse({ capabilities: { auth: { keyChallenge: { v2: true } },
        serverIdentity: { serverIdentityId: identity }, server: { canonicalServerUrl: home.serverUrl } } });
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (path === '/v1/auth/ping') return Response.json({});
        if (requiresCertificate && (endpoint !== certificateListener
            || new Headers(init?.headers).get('x-happier-home-client-certificate-admission') !== 'restore-admission')) {
            return new Response(null, { status: 400 });
        }
        expect(endpoint).toBe(requiresCertificate ? certificateListener : home.serverUrl);
        if (path === '/v1/features') return Response.json(features);
        if (path === '/v1/auth/challenge') return Response.json({ challengeId: 'plain-restore', nonce: 'nonce',
            issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
            audience: { origin: home.serverUrl, serverIdentityId: identity } });
        if (path === '/v1/auth') return Response.json({ token: fixture.token });
        if (path === '/v1/account/encryption/currentness') return new Response(null, { status: 404 });
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
        throw new Error(`Unexpected request: ${path}`);
    });
    let completed = false;
    screen = await renderScreen(<AuthProvider initialCredentials={{ token: fixture.token, secret: key }}>
        {entry === 'welcome' ? <SecretKeyLoginEmbedded /> : (
            <SecretKeyLoginForm target={{ endpointUrl: home.serverUrl, canonicalServerUrl: home.serverUrl,
                serverIdentityId: identity, serverId: identity }}
                onAuthenticated={async () => { completed = true; }} />
        )}
    </AuthProvider>);
    await act(async () => { screen!.findByTestId('restore-manual-secret-input')!.props.onChangeText(key); });
    let submission: Promise<void> | undefined;
    act(() => { submission = screen!.findByTestId('restore-manual-submit')!.props.onPress(); });
    const restoreRequests = () => boundary.request.mock.calls.filter(([, path]) => (
        path === '/v1/features' || path === '/v1/auth/challenge' || path === '/v1/auth'
    ));
    await vi.waitFor(() => expect(restoreRequests().length).toBeGreaterThan(0));
    if (requiresCertificate) {
        const [endpoint, , init] = restoreRequests()[0]!;
        expect(endpoint).toBe(certificateListener);
        expect(new Headers(init?.headers).get('x-happier-home-client-certificate-admission')).toBe('restore-admission');
    }
    await act(async () => { await submission; });
    expect(entry === 'welcome' ? router.dismissTo.mock.calls.length > 0 : completed).toBe(true);
    const stored = await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: identity });
    expect(stored).toMatchObject({ token: fixture.token, secret: key, custody: 'historical' });
    expect(modal.confirm).toHaveBeenCalledOnce();
});

it('reopens the original content key after redeeming a tagged backup on the selected Home', async () => {
    const fixture = createDirectoryHttpFixture();
    const home = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor,
        source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    const homeId = fixture.home.homeServerIdentityId;
    const accountId = 'account-home';
    const previous = fixture.homeRecoverySecret;
    const current = new Uint8Array(32).fill(17);
    const locator = deriveAccountSigningPublicKey(previous);
    const legacyContentKey = deriveAccountMachineKeyFromRecoverySecret(previous);
    const signingSeed = deriveAccountSigningSeedV2(current);
    const randomBytes = (size: number) => crypto.getRandomValues(new Uint8Array(size));
    const encode = (bytes: Uint8Array) => encodeBase64(bytes, 'base64url');
    const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(current)));
    const capsule = sealAccountRecoveryHistoryV1({ scope: { homeId, accountId, locator }, recoverySecret: current,
        legacyContentKey, legacySecretboxKey: previous, predecessorContentRoots: [deriveAccountContentRootV2(previous)], randomBytes });
    const binding = { v: 2 as const, homeId, accountId, ed25519Pk: encode(locator),
        mlDsa65Pk: encode(await deriveAccountMlDsa65PublicKey(signingSeed)), xWingDraft11Pk: encode(recipient.publicKey),
        previousBindingDigest: encode(new Uint8Array(32).fill(8)), historyDigest: computeAccountRecoveryHistoryDigestV1(capsule),
        expectedPasswordRevision: 1, passwordEnvelopeDigest: encode(new Uint8Array(32).fill(9)) };
    const possessionSignature = encode(await signAccountMlDsa65(
        createAccountRecoveryRotationPossessionSigningInputV1(binding), signingSeed, randomBytes));
    const features = createRootLayoutFeaturesResponse({ capabilities: { auth: { keyChallenge: { v2: true } },
        serverIdentity: { serverIdentityId: homeId }, server: { canonicalServerUrl: home.serverUrl } } });
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (path === '/v1/auth/ping') return Response.json({});
        expect(endpoint).toBe(home.serverUrl);
        if (path === '/v1/features') return Response.json(features);
        if (path === '/v1/auth/challenge') return Response.json({ challengeId: 'rotated-challenge', nonce: 'rotated-nonce',
            issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
            audience: { origin: home.serverUrl, serverIdentityId: homeId } });
        if (path === '/v1/auth') {
            expect(JSON.parse(String(init?.body))).toMatchObject({ challengeId: 'rotated-challenge', requireExistingAccount: true });
            return Response.json({ token: fixture.token });
        }
        if (path === '/v1/account/encryption/currentness') {
            return Response.json(createLegacyAccountEncryptionCurrentnessFixture({ secret: previous }));
        }
        if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 0 });
        if (path === ACCOUNT_RECOVERY_HISTORY_PATH_V1) {
            expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${fixture.token}`);
            expect(JSON.parse(String(init?.body))).toEqual({ homeId, accountId, locator: binding.ed25519Pk });
            return Response.json({ binding, possessionSignature, historyCapsule: encode(capsule) });
        }
        throw new Error(`Unexpected request: ${path}`);
    });
    const onAuthenticated = vi.fn();
    screen = await renderScreen(<AuthProvider initialCredentials={null}>
        <SecretKeyLoginForm target={{ endpointUrl: home.serverUrl, canonicalServerUrl: home.serverUrl,
            serverId: home.id, serverIdentityId: homeId }} onAuthenticated={onAuthenticated} />
    </AuthProvider>);
    await act(async () => { screen!.changeTextByTestId('restore-manual-secret-input', formatRecoveryKey(current, locator)); });
    await screen.pressByTestIdAsync('restore-manual-submit');
    await vi.waitFor(() => expect(onAuthenticated).toHaveBeenCalledWith({ token: fixture.token, secret: encode(current),
        recoveryLocator: binding.ed25519Pk, legacyContentKey: encode(legacyContentKey) }));
    expect(await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: home.id })).toEqual({ ...onAuthenticated.mock.calls[0]?.[0], encryptionOffAtMs: expect.any(Number) });
});

it.each([
    { failure: 'signup', message: 'errors.signupDisabled' },
    { failure: 'disabled', message: 'errors.accountDisabled' },
    { failure: 'permission', message: 'errors.permissionDenied' },
    { failure: 'authentication', message: 'errors.authenticationFailed' },
    { failure: 'network', message: 'welcome.serverUnavailableTitle' },
] as const)('retains the key draft and presents safe $failure recovery without committing credentials', async ({ failure, message }) => {
    const fixture = createDirectoryHttpFixture();
    const home = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor,
        source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    const features = createRootLayoutFeaturesResponse({ capabilities: { auth: { keyChallenge: { v2: true } },
        serverIdentity: { serverIdentityId: fixture.home.homeServerIdentityId }, server: { canonicalServerUrl: home.serverUrl } } });
    boundary.request.mockImplementation(async (endpoint: string, path: string) => {
        expect(endpoint).toBe(home.serverUrl);
        if (path === '/v1/features') return new Response(JSON.stringify(features), { headers: { 'Content-Type': 'application/json' } });
        if (path === '/v1/auth/challenge') return new Response(JSON.stringify({ challengeId: 'challenge-b', nonce: 'nonce',
            issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
            audience: { origin: home.serverUrl, serverIdentityId: fixture.home.homeServerIdentityId } }));
        if (path === '/v1/auth') {
            if (failure === 'network') throw new TypeError('private transport diagnostics');
            return new Response(JSON.stringify({ error: failure === 'signup' ? 'signup-disabled' : failure === 'disabled' ? 'account-disabled' : 'invalid-request', message: 'private server diagnostics' }),
                { status: failure === 'authentication' ? 401 : 403 });
        }
        throw new Error(`Unexpected request: ${path}`);
    });
    const onAuthenticated = vi.fn();
    screen = await renderScreen(<AuthProvider initialCredentials={null}><SecretKeyLoginForm
        target={{ endpointUrl: home.serverUrl, canonicalServerUrl: home.serverUrl, serverId: fixture.home.homeServerIdentityId,
            serverIdentityId: fixture.home.homeServerIdentityId }}
        onAuthenticated={onAuthenticated} /></AuthProvider>);
    const previous = await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: fixture.home.homeServerIdentityId });
    await act(async () => { screen!.findByTestId('restore-manual-secret-input')!.props.onChangeText('A'.repeat(43)); });
    await screen.pressByTestIdAsync('restore-manual-submit');
    await vi.waitFor(() => expect(screen!.findByTestId('restore-manual-secret-error')?.props.children).toBeTruthy());
    expect(boundary.request.mock.calls.some(([, path]) => path === '/v1/auth'), JSON.stringify(boundary.request.mock.calls.map(([endpoint, path]) => ({ endpoint, path })))).toBe(true);
    expect(screen.findByTestId('restore-manual-secret-error')?.props.children).toBe(message === 'errors.accountDisabled'
        ? t('errors.accountDisabled', { home: home.serverUrl })
        : t(message));
    expect(screen.findByTestId('restore-manual-secret-input')?.props.value).toBe('A'.repeat(43));
    expect(onAuthenticated).not.toHaveBeenCalled();
    expect(await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: fixture.home.homeServerIdentityId })).toEqual(previous);
});

it.each(['partial', 'unenrolled', 'contradicting'] as const)(
    'handles a %s recipient binding before completing an exact Home recovery sign-in',
    async (layout) => {
    const fixture = createDirectoryHttpFixture();
    const home = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor,
        source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    const homeId = fixture.home.homeServerIdentityId;
    await TokenStorage.removeCredentialsForServerUrl(home.serverUrl, { serverId: homeId });
    const recoverySecret = new Uint8Array(32).fill(25);
    const facts = { homeId, accountId: 'account-home',
        ed25519Pk: encodeBase64(deriveAccountSigningPublicKey(recoverySecret), 'base64url'), predecessorInstallations: [] };
    const ops: string[] = [];
    let signInActive = false;
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (path === '/v1/auth/ping') return Response.json({});
        expect(endpoint).toBe(home.serverUrl);
        if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({
            capabilities: { auth: { keyChallenge: { v2: true } }, serverIdentity: { serverIdentityId: homeId },
                server: { canonicalServerUrl: home.serverUrl } },
        }));
        if (path === '/v1/auth/challenge') return Response.json({ challengeId: 'repair-account', nonce: 'nonce',
            issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
            audience: { origin: home.serverUrl, serverIdentityId: homeId } });
        if (path === '/v1/auth') {
            const body = JSON.parse(String(init?.body));
            expect(body).toMatchObject({ expectedAccountId: facts.accountId });
            if (layout === 'unenrolled' && body.proofSuite === 'ml-dsa-65') {
                return Response.json({ error: 'Invalid signature' }, { status: 401 });
            }
            expect(body.proofSuite).toBe(layout === 'unenrolled' ? 'ed25519' : 'ml-dsa-65');
            signInActive = true;
            return Response.json({ token: fixture.token });
        }
        if (path === ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1 && init?.method === 'POST') {
            expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${fixture.token}`);
            expect(signInActive).toBe(true);
            signInActive = false;
            return Response.json({ status: 'signed_out' });
        }
        if (path === '/v1/account/encryption/currentness') {
            ops.push('currentness');
            return Response.json({ ...createLegacyAccountEncryptionCurrentnessFixture({ secret: recoverySecret }),
                ...(layout !== 'unenrolled' ? { pqEnrollmentAvailable: true } : {}) });
        }
        if (path === '/v1/account/encryption' && init?.method === 'GET') return Response.json({ mode: 'e2ee', updatedAt: 0 });
        if (path === '/v1/account/encryption' && init?.method === 'PATCH') {
            expect(new Headers(init.headers).get('authorization')).toBe(`Bearer ${fixture.token}`);
            expect(await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: homeId })).toBeNull();
            const body = AccountPqEnrollmentMutationRequestV1Schema.parse(JSON.parse(String(init.body)));
            ops.push(body.operation);
            if (layout === 'contradicting') {
                return Response.json({ error: 'recipient_key_unavailable', reason: 'encryption_inconsistent' }, { status: 409 });
            }
            if (body.operation === 'prepare_pq_enrollment') return Response.json({ status: 'ready', ...facts });
            if (body.operation !== 'enroll_pq') throw new Error(`Unexpected enrollment: ${body.operation}`);
            const { mlDsa65Pk, xWingDraft11Pk, incumbentSignature, possessionSignature } = body;
            const enrollment = { binding: { v: 1, ...facts, mlDsa65Pk, xWingDraft11Pk }, incumbentSignature, possessionSignature };
            expect(await verifyAccountPqEnrollmentV1(enrollment, facts)).not.toBeNull();
            return Response.json({ status: 'enrolled', enrollment });
        }
        throw new Error(`Unexpected request: ${init?.method} ${path}`);
    });
    const onAuthenticated = vi.fn();
    screen = await renderScreen(<AuthProvider initialCredentials={null}><SecretKeyLoginForm
        target={{ endpointUrl: home.serverUrl, canonicalServerUrl: home.serverUrl, serverId: homeId,
            serverIdentityId: homeId, expectedAccountId: facts.accountId }}
        onAuthenticated={onAuthenticated} /></AuthProvider>);
    await act(async () => { screen!.changeTextByTestId('restore-manual-secret-input', formatRecoveryKey(recoverySecret)); });
    await act(async () => { await screen!.findByTestId('restore-manual-submit')!.props.onPress(); });
    if (layout === 'contradicting') {
        await vi.waitFor(() => expect(Boolean(screen!.findByTestId('restore-manual-secret-error'))).toBe(true));
        expect(ops).toEqual(['currentness', 'prepare_pq_enrollment']);
        expect(onAuthenticated).not.toHaveBeenCalled();
        expect(await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: homeId })).toBeNull();
        expect(screen.findByTestId('restore-manual-secret-error')?.props.children).toBe(t('connect.recoveryKeyContactHomeOperator'));
        expect(signInActive).toBe(false);
    } else {
        await vi.waitFor(() => expect(onAuthenticated).toHaveBeenCalledOnce());
        expect(ops).toEqual(['currentness', 'prepare_pq_enrollment', 'enroll_pq']);
        expect(signInActive).toBe(true);
    }
});

it('refuses an unknown recovery key on a signup-enabled Home and creates an Account only when the person chooses to', async () => {
    const fixture = createDirectoryHttpFixture();
    const home = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor,
        source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    const homeId = fixture.home.homeServerIdentityId;
    const features = createRootLayoutFeaturesResponse({ capabilities: { auth: { keyChallenge: { v2: true } },
        serverIdentity: { serverIdentityId: homeId }, server: { canonicalServerUrl: home.serverUrl } } });
    const provisioned: string[] = [];
    // The Home boundary mirrors the key-challenge route for a key it has never seen on a
    // signup-enabled Home: an ML-DSA proof has no enrolled verifier, an Ed25519 restore proof is
    // refused with the typed cause, and only an Ed25519 proof without the restore intent provisions.
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (path === '/v1/auth/ping') return Response.json({});
        expect(endpoint).toBe(home.serverUrl);
        if (path === '/v1/features') return Response.json(features);
        if (path === '/v1/auth/challenge') return Response.json({ challengeId: `challenge-${boundary.request.mock.calls.length}`,
            nonce: 'nonce', issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
            audience: { origin: home.serverUrl, serverIdentityId: homeId } });
        if (path === '/v1/auth') {
            const body = JSON.parse(String(init?.body)) as { proofSuite?: string; requireExistingAccount?: true; publicKey: string };
            if (body.proofSuite === 'ml-dsa-65') return Response.json({ error: 'Invalid signature' }, { status: 401 });
            if (body.requireExistingAccount) return Response.json({ error: 'account-not-found' }, { status: 401 });
            provisioned.push(body.publicKey);
            return Response.json({ success: true, token: fixture.token });
        }
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
        throw new Error(`Unexpected request: ${path}`);
    });
    const onAuthenticated = vi.fn();
    const previous = await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: homeId });
    screen = await renderScreen(<AuthProvider initialCredentials={null}><SecretKeyLoginForm
        target={{ endpointUrl: home.serverUrl, canonicalServerUrl: home.serverUrl, serverId: homeId,
            serverIdentityId: homeId }}
        onAuthenticated={onAuthenticated} /></AuthProvider>);
    await act(async () => { screen!.changeTextByTestId('restore-manual-secret-input', 'A'.repeat(43)); });
    await screen.pressByTestIdAsync('restore-manual-submit');
    await vi.waitFor(() => expect(screen!.findByTestId('restore-manual-secret-error')?.props.children)
        .toBe(t('errors.recoveryKeyAccountNotFound', { home: home.serverUrl })));
    expect(provisioned).toEqual([]);
    expect(onAuthenticated).not.toHaveBeenCalled();
    expect(await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: homeId })).toEqual(previous);
    expect(screen.findByTestId('restore-manual-secret-input')?.props.value).toBe('A'.repeat(43));

    // The typed key becomes an earlier key only after the person accepts an unencrypted Account.
    const answer = createDeferred<boolean>();
    modal.confirm.mockImplementation(() => answer.promise);
    let creation!: Promise<unknown>;
    act(() => { creation = screen!.findByTestId('restore-manual-create-account')!.props.onPress(); });
    await act(async () => { await vi.waitFor(() => expect(modal.confirm).toHaveBeenCalledTimes(1)); });
    // This device held no keys, so the question doesn't speak of keys or history on it.
    expect(modal.confirm).toHaveBeenCalledWith(t('server.homes.accountModeDowngradeUnverifiedTitle'),
        t('server.homes.accountModeDowngradeUnverifiedDescription'), expect.anything());
    expect(provisioned).toHaveLength(1);
    expect(onAuthenticated).not.toHaveBeenCalled();
    expect(await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: homeId })).toEqual(previous);
    await act(async () => { answer.resolve(true); await creation; });
    await vi.waitFor(() => expect(onAuthenticated).toHaveBeenCalledWith({ token: fixture.token, secret: 'A'.repeat(43), custody: 'historical' }));
});

it.each([
    { label: 'standalone', destination: 'settings' },
    { label: 'root-owned onboarding', destination: 'root' },
    { label: 'remote assistant consent', destination: 'consent' },
])('hands off $label recovery-key sign-in to the navigation owner', async ({ destination }) => {
    const fixture = createDirectoryHttpFixture();
    const home = await adoptHomeProfile({
        descriptor: fixture.home.connectionDescriptor,
        source: 'account-directory',
        descriptorAuthority: 'current_connection_observation',
    });
    await setActiveServerId(home.id, { scope: 'device' });
    boundary.request.mockImplementation(async (_endpoint: string, path: string, init?: RequestInit) => {
        if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({ capabilities: {
            auth: { keyChallenge: { v2: true } },
            serverIdentity: { serverIdentityId: fixture.home.homeServerIdentityId },
            server: { canonicalServerUrl: home.serverUrl },
        } }));
        if (path === '/v1/auth/challenge') return Response.json(
            createKeyChallengeIssueFixture(home.serverUrl, fixture.home.homeServerIdentityId));
        if (path === '/v1/auth') return JSON.parse(String(init?.body)).proofSuite === 'ml-dsa-65'
            ? Response.json({ error: 'Invalid signature' }, { status: 401 })
            : Response.json({ token: fixture.token });
        if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
        throw new Error(`Unexpected request: ${path}`);
    });
    const authorize = new URL('/oauth/mcp/authorize', home.serverUrl);
    authorize.searchParams.set('client_id', 'https://assistant.test/client.json');
    authorize.searchParams.set('state', 'request-from-assistant');
    const consentQuery = new URLSearchParams({ returnTo: authorize.href }).toString();
    if (destination === 'consent') stubBrowserEventWindowForTests(`https://web.test/?${consentQuery}`);
    const form = destination === 'root' ? (
        <WizardAuthReturnRouteContext.Provider value={{
            returnTo: '/?onboardingDestination=admitted-at-root',
        }}>
            <SecretKeyLoginEmbedded />
        </WizardAuthReturnRouteContext.Provider>
    ) : destination === 'consent' ? <SecretKeyLoginEmbedded /> : <SecretKeyLoginForm returnTo="/settings/account" />;
    screen = await renderScreen(<AuthProvider initialCredentials={null}>{form}</AuthProvider>);
    await act(async () => { screen!.changeTextByTestId('restore-manual-secret-input', 'A'.repeat(43)); });
    await screen.pressByTestIdAsync('restore-manual-submit');
    await vi.waitFor(() => expect(getCurrentAuth()?.credentials?.token).toBe(fixture.token));
    if (destination === 'root') {
        expect(router.dismissTo).not.toHaveBeenCalled();
    } else if (destination === 'consent') {
        expect(router.dismissTo).toHaveBeenCalledWith(`/?${consentQuery}`);
    } else {
        expect(router.dismissTo).toHaveBeenCalledWith('/settings/account');
    }
});

it.each([
    ['the welcome step', 'claims another address'], ['/restore/manual', 'claims another address'],
    ['the welcome step', 'claims its own address'], ['/restore/manual', 'claims its own address'],
] as const)('sends the recovery key sign-in only where the link leads (%s, a link that %s)', async (place, link) => {
    const fixture = createDirectoryHttpFixture();
    const identity = `srv_linked_${place === '/restore/manual' ? 'manual' : 'step'}_${link === 'claims its own address' ? 'own' : 'other'}`;
    const reached = `https://${identity.replaceAll('_', '-')}.test`;
    const claimed = link === 'claims its own address' ? reached : `https://claimed-${identity.replaceAll('_', '-')}.test`;
    const home = await adoptHomeProfile({ descriptor: { ...fixture.home.connectionDescriptor, homeServerIdentityId: identity,
        canonicalServerUrl: claimed, endpoints: [{ kind: 'https', url: reached }] }, source: 'qr', descriptorAuthority: 'advisory' });
    await setActiveServerId(home.id, { scope: 'device' });
    // Whoever holds the claimed address passes everything on to the real Home.
    boundary.request.mockImplementation(async (_origin: string, path: string) => {
        if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({ capabilities: {
            auth: { keyChallenge: { v2: true } },
            serverIdentity: { serverIdentityId: identity }, server: { canonicalServerUrl: reached },
        } }));
        if (path === '/v1/auth/challenge') return Response.json(createKeyChallengeIssueFixture(reached, identity));
        if (path === '/v1/auth') return Response.json({ token: fixture.token });
        if (path === '/v1/account/encryption/currentness') return new Response(null, { status: 404 });
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
        return Response.json({});
    });
    screen = await renderScreen(<AuthProvider initialCredentials={null}>
        {place === '/restore/manual' ? <SecretKeyLoginForm /> : <SecretKeyLoginEmbedded />}
    </AuthProvider>);
    await act(async () => { screen!.changeTextByTestId('restore-manual-secret-input', 'A'.repeat(43)); });
    await screen.pressByTestIdAsync('restore-manual-submit');
    const paths = (origin: string) => boundary.request.mock.calls.filter(([at]) => at === origin).map(([, path]) => path);
    if (claimed !== reached) expect(paths(claimed)).toEqual([]);
    expect(paths(reached)).toContain('/v1/auth/challenge');
    if (link === 'claims its own address') {
        expect(paths(reached)).toContain('/v1/auth');
        await vi.waitFor(async () => expect(await TokenStorage.getCredentialsForServerUrl(claimed, { serverId: identity }))
            .toMatchObject({ token: fixture.token }));
    }
});

it('says a Home is needed before the recovery key can be used on a fresh device', async () => {
    vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_DEFAULT_PROFILE_JSON', '{}');
    vi.stubEnv('EXPO_PUBLIC_HAPPY_PRECONFIGURED_SERVERS', '');
    vi.stubEnv('EXPO_PUBLIC_HAPPIER_SERVER_URL', '');
    vi.stubEnv('EXPO_PUBLIC_HAPPY_SERVER_URL', '');
    vi.stubEnv('EXPO_PUBLIC_SERVER_URL', '');
    expect(getActiveServerSnapshot().serverUrl).toBe('');
    screen = await renderScreen(<AuthProvider initialCredentials={null}><SecretKeyLoginForm /></AuthProvider>);
    await act(async () => { screen!.changeTextByTestId('restore-manual-secret-input', 'A'.repeat(43)); });
    await screen.pressByTestIdAsync('restore-manual-submit');
    expect(screen.findByTestId('restore-manual-secret-error')?.props.children).toBe(t('connect.recoveryKeyHomeRequired'));
    expect(boundary.request.mock.calls.filter(([, path]) => path.startsWith('/v1/auth'))).toHaveLength(0);
});
