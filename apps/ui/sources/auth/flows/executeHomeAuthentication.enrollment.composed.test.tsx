import React from 'react';
import { act } from 'react-test-renderer';
import { View } from 'react-native';
import { afterAll, expect, it, vi } from 'vitest';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { NATIVE_AUTH_EMAIL_PROVISION_PATH_V1, NativeEmailPasswordProvisionRequestV1Schema } from '@happier-dev/protocol/auth/nativeAuthEmailRoutes';
import { AccountPqEnrollmentMutationRequestV1Schema, verifyAccountPqEnrollmentV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { ArtifactReadBatchHttpInputV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { buildHomeHubArtifactIdV1 } from '@happier-dev/protocol/home';

import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { projectAuthEntryMethodCapabilities } from '@/auth/capabilities/authMethodCapabilities';
import { finishLaunchCurtain, holdLaunchCurtain } from '@/boot/launchCurtain';
import type { WelcomeAuthenticationMethod } from '@/components/onboarding/preAuth/composeWelcomeEntryModel';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { initializeAuthRouteRuntimeForTests } from '@/dev/testkit/harness/authRouteRuntimeHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { installPasswordKdfWorkerBoundary } from '@/dev/testkit/mocks/passwordKdfWorker';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import type { HomeCertificateBindingResolution } from '@/sync/runtime/homeClientCertificates/types';

const navigation = vi.hoisted(() => ({ params: {} as Record<string, string> }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router'))
    .createExpoRouterMock({ params: () => navigation.params }).module);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);
const nativeCertificate = vi.hoisted(() => ({ protectedOrigin: '' }));
const certificateListener = 'http://127.0.0.1:49174';
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    homeClientCertificateNative: {
        async prepareBinding(address: string): Promise<HomeCertificateBindingResolution> {
            return address === nativeCertificate.protectedOrigin
                ? { status: 'ready', bindingId: 'sign-up-certificate' } : { status: 'unbound' };
        },
        async startEndpoint() { return { handle: 'sign-up-listener', port: 49174, capability: 'sign-up-admission' }; },
        async stopEndpoint() {},
        async isEndpointListening() { return true; },
    },
}));
installTokenStorageWebPlatformMocks();
const browserStorage = installLocalStorageMock();
const browserStorageBackend = globalThis.localStorage;
afterAll(() => browserStorage.restore());
await initializeAuthRouteRuntimeForTests();

it.each([
    ['generated-key', 'switch'],
    ['generated-key', 'cold'],
    ['generated-key', 'same-Home descriptor reapply'],
    ['email-password', 'switch'],
    ['oauth', 'return'],
    ['generated-key', 'certificate'],
    ['email-password', 'certificate'],
    ['oauth', 'certificate return'],
] as const)('enrolls the %s Account once on its exact Home (%s)', async (method, entry) => {
    const oauth = method === 'oauth';
    const hasPreviousAccount = entry === 'switch' || oauth;
    const reapplyDescriptor = entry === 'same-Home descriptor reapply';
    const requiresCertificate = entry.startsWith('certificate');
    const journey = `${method}-${reapplyDescriptor ? 'descriptor-reapply' : entry.replaceAll(' ', '-')}`;
    const homeId = `srv_first_create_${journey.replaceAll('-', '_')}`;
    const serverUrl = `https://first-create-${journey}.example.test`;
    const accountId = `created-${journey}`;
    const token = createAccountTokenForTests(accountId, { currentAccount: true, signInId: 'created-sign-in' });
    const previousAccountId = 'previous-account';
    const previous = { token: createAccountTokenForTests(previousAccountId) };
    const previousHomeUrl = oauth ? 'https://previous-oauth-home.example.test' : serverUrl;
    const previousHomeId = oauth ? 'srv_previous_oauth_home' : homeId;
    const authorizeUrl = 'https://oauth.example.test/authorize';
    const provision = { id: 'provision', mode: 'keyed' } as const;
    const target = { kind: 'descriptor', authority: 'trusted_enrollment', descriptor: {
        v: 1, homeServerIdentityId: homeId, canonicalServerUrl: serverUrl, revision: 1,
        endpoints: [{ kind: 'https', url: serverUrl }],
    } } as const;
    const request = {
        method: { id: 'key_challenge', enabledActions: [provision] }, action: provision,
        execution: { kind: 'generated_key' }, authority: { purpose: 'home', target }, intendedHome: target,
    } satisfies WelcomeAuthenticationMethod;
    type RegisteredKeys = { publicKey: string; contentPublicKey: string };
    let registered: RegisteredKeys | undefined;
    let prepareRequestCount = 0;
    let enrollRequestCount = 0;
    let verifiedEnrollment = false;
    const layoutArtifactId = buildHomeHubArtifactIdV1(accountId);
    let layoutReads = 0;
    const releasePrepare = createDeferred<void>();
    const replyToAuthenticatedFeatures = createDeferred<void>();
    const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    setRuntimeFetch(async (input, init) => {
        const requested = new URL(String(input));
        const { pathname } = requested;
        const admitted = requested.origin === certificateListener
            && new Headers(init?.headers).get('x-happier-home-client-certificate-admission') === 'sign-up-admission';
        // A certificate-only Home answers nothing that arrives without the certificate.
        if (requiresCertificate && requested.origin === serverUrl) return new Response(null, { status: 400 });
        const origin = admitted ? serverUrl : requested.origin;
        if (origin !== serverUrl && origin !== previousHomeUrl) return new Response('{}', { status: 404 });
        const previousSignIn = new Headers(init?.headers).get('authorization') === `Bearer ${previous.token}`;
        if (pathname === '/health' || pathname === '/v1/auth/ping') return Response.json({ ok: true });
        if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') {
            const deliversExactDescriptor = reapplyDescriptor && !previousSignIn
                && pathname === '/v1/features/authenticated'
                && new Headers(init?.headers).get('authorization') === `Bearer ${token}`;
            if (deliversExactDescriptor) await replyToAuthenticatedFeatures.promise;
            return Response.json(createRootLayoutFeaturesResponse({
                ...(deliversExactDescriptor ? { homeConnectionDescriptor: { ...target.descriptor, revision: 2 } } : {}),
                features: {
                    encryption: { plaintextStorage: { enabled: true } },
                    e2ee: { keylessAccounts: { enabled: true } },
                    ...(oauth ? { sharing: { session: { enabled: true } } } : {}),
                },
                capabilities: { auth: { keyChallenge: { v2: true } },
                    serverIdentity: { serverIdentityId: origin === serverUrl ? homeId : previousHomeId } },
            }));
        }
        if (pathname === '/v1/auth/challenge') {
            return Response.json({ challengeId: 'first-create', nonce: 'first-create-nonce',
                issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                audience: { origin: serverUrl, serverIdentityId: homeId } });
        }
        if (pathname === '/v1/auth') {
            const body = JSON.parse(String(init?.body)) as RegisteredKeys;
            registered = { publicKey: body.publicKey, contentPublicKey: body.contentPublicKey };
            return Response.json({ token });
        }
        if (pathname === NATIVE_AUTH_EMAIL_PROVISION_PATH_V1) {
            const body = NativeEmailPasswordProvisionRequestV1Schema.parse(JSON.parse(String(init?.body)));
            if (body.account.mode !== 'e2ee') throw new Error('Expected the verified mailbox to provision an encrypted Account');
            registered = body.account.proof;
            return Response.json({ token, accountId, teamId: null });
        }
        if (origin === serverUrl && pathname === '/v1/auth/external/github/params') return Response.json({ url: authorizeUrl });
        if (origin === serverUrl && pathname === '/v1/auth/external/github/finalize') {
            const body = JSON.parse(String(init?.body)) as RegisteredKeys & { proofSuite: string };
            if (body.proofSuite === 'ml-dsa-65') return Response.json({ error: 'invalid-signature' }, { status: 400 });
            registered = body;
            return Response.json({ success: true, token, accountCreated: true });
        }
        if (pathname === '/v1/account/encryption/currentness') {
            if (previousSignIn) return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (!registered) return new Response('{}', { status: 404 });
            return Response.json({
                mode: 'e2ee', version: 1, updatedAt: 1,
                signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(decodeBase64(registered.publicKey)),
                contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(decodeBase64(registered.contentPublicKey)),
                recipientEnvelopeReadiness: { status: 'available' },
            });
        }
        if (pathname === '/v1/account/encryption') {
            if (init?.method !== 'PATCH') return Response.json({ mode: previousSignIn ? 'plain' : 'e2ee', updatedAt: 1 });
            if (!registered) throw new Error('Enrollment ran before the Home registered the Account');
            expect(origin).toBe(serverUrl);
            expect(new Headers(init.headers).get('authorization') === `Bearer ${token}`).toBe(true);
            const body = AccountPqEnrollmentMutationRequestV1Schema.parse(JSON.parse(String(init.body)));
            const facts = { homeId, accountId, ed25519Pk: encodeBase64(decodeBase64(registered.publicKey), 'base64url'), predecessorInstallations: [] };
            if (body.operation === 'prepare_pq_enrollment') {
                prepareRequestCount += 1;
                await releasePrepare.promise;
                return Response.json({ status: 'ready', ...facts });
            }
            if (body.operation !== 'enroll_pq') throw new Error(`Unexpected enrollment: ${body.operation}`);
            const enrollment = {
                binding: { v: 1, ...facts, mlDsa65Pk: body.mlDsa65Pk, xWingDraft11Pk: body.xWingDraft11Pk },
                incumbentSignature: body.incumbentSignature,
                possessionSignature: body.possessionSignature,
            };
            enrollRequestCount += 1;
            verifiedEnrollment = Boolean(await verifyAccountPqEnrollmentV1(enrollment, facts));
            return Response.json({ status: 'enrolled', enrollment });
        }
        if (pathname === '/v1/artifacts/read' && init?.method === 'POST') {
            const { artifactIds } = ArtifactReadBatchHttpInputV1Schema.parse(JSON.parse(String(init.body)));
            if (artifactIds.includes(layoutArtifactId)) layoutReads++;
            return Response.json({ items: artifactIds.map(artifactId => ({
                artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false,
            })) });
        }
        if (pathname === `/v1/artifacts/${layoutArtifactId}` && init?.method !== 'POST') {
            layoutReads++;
            return Response.json({ error: 'artifact_not_found' }, { status: 404 });
        }
        if (pathname === '/v1/account/profile') return Response.json({ id: previousSignIn ? previousAccountId : accountId });
        if (pathname === '/v1/account/settings') return Response.json({ settings: null, settingsVersion: 0 });
        if (pathname === '/v2/account/settings') return Response.json({ content: null, version: 0 });
        return createEmptyAccountBootstrapHttpResponse(pathname, init) ?? new Response('{}', { status: 404 });
    });

    nativeCertificate.protectedOrigin = requiresCertificate ? serverUrl : '';
    vi.stubGlobal('localStorage', browserStorageBackend);
    const hasLaunchCurtain = method === 'generated-key' && entry === 'switch';
    if (hasLaunchCurtain) {
        vi.stubGlobal('document', { documentElement: { classList: {
            contains: (name: string) => name === 'launch-planet', remove: () => {},
        } } });
    }
    if (oauth) {
        vi.stubGlobal('document', Object.assign(new EventTarget(), {
            documentElement: { classList: { contains: () => false, remove: () => {} } },
        }));
    }
    const releaseLaunch = holdLaunchCurtain();
    const profiles = await import('@/sync/domains/server/serverProfiles');
    const connection = await import('@/sync/runtime/orchestration/connectionManager');
    const { AuthProvider, getCurrentAuth, useAuth } = await import('@/auth/context/AuthContext');
    const { useHomeHubArtifactLayout } = await import('@/components/hub/layout/useHomeHubArtifactLayout');
    function ObserveHomeLayout() {
        const auth = useAuth();
        const layout = useHomeHubArtifactLayout(auth.isAuthenticated);
        return layout.status === 'ready' && layout.hasSnapshot ? <View testID="home-layout-ready" /> : null;
    }
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { executeHomeAuthentication } = await import('./executeHomeAuthentication');
    await profiles.upsertServerProfile({ serverUrl });
    const home = await profiles.setServerProfileIdentityForUrl(serverUrl, homeId);
    if (!home) throw new Error('Expected the Home profile to retain its identity');
    const previousHome = oauth
        ? await profiles.adoptHomeProfile({
            descriptor: {
                v: 1, homeServerIdentityId: previousHomeId, canonicalServerUrl: previousHomeUrl, revision: 1,
                endpoints: [{ kind: 'https', url: previousHomeUrl }],
            }, source: 'qr',
        })
        : home;
    await profiles.setActiveServerId(previousHome.id, { scope: 'device' });
    if (hasPreviousAccount) {
        expect(await TokenStorage.setCredentialsForServerUrl(previousHomeUrl, { serverId: previousHome.id }, previous)).toBe(true);
        await connection.restoreConnectionToActiveServer(previous);
    }

    const onAuthenticated = vi.fn();
    let authSurface: React.ReactElement | null = null;
    if (oauth) {
        const { default: OAuthProviderReturn } = await import('@/app/(app)/oauth/[provider]');
        const assign = vi.fn();
        const tabStorage = new Map<string, string>();
        vi.stubGlobal('sessionStorage', {
            getItem: (key: string) => tabStorage.get(key) ?? null,
            setItem: (key: string, value: string) => tabStorage.set(key, value),
            removeItem: (key: string) => tabStorage.delete(key),
        });
        vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { assign } }));
        await executeHomeAuthentication({
            request: { ...request, method: { id: 'github', enabledActions: [provision] },
                execution: { kind: 'oauth', providerId: 'github', mode: 'keyed' } },
            loginWithCredentials: async () => { throw new Error('OAuth start cannot adopt credentials'); },
            returnTo: '/',
        });
        expect(assign).toHaveBeenCalledWith(authorizeUrl);
        expect(profiles.getActiveServerSnapshot().serverId).toBe(previousHomeId);
        navigation.params = { provider: 'github', flow: 'auth', pending: 'provider-handle' };
        authSurface = <OAuthProviderReturn />;
    } else if (method === 'email-password') {
        installPasswordKdfWorkerBoundary();
        const { HomeAuthenticationFlow } = await import('@/components/account/auth/HomeAuthenticationFlow');
        const { ModalProvider } = await import('@/modal');
        const { authenticationActions } = projectAuthEntryMethodCapabilities({
            v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null,
            actions: [{ kind: 'authenticate', methodId: 'email_password', action: 'provision', mode: 'keyed',
                origin: 'home', presentation: { displayName: 'Email and password' } }],
        });
        authSurface = <ModalProvider><HomeAuthenticationFlow target={target} actions={authenticationActions} returnTo="/"
            nativeAdmission={{ kind: 'native_email_verification', token: 'V'.repeat(43) }}
            onAuthenticated={onAuthenticated} onBack={() => {}} /></ModalProvider>;
    }
    const screen = await renderScreen(<AuthProvider initialCredentials={hasPreviousAccount ? previous : null}>
        {authSurface}
        {reapplyDescriptor && <ObserveHomeLayout />}
    </AuthProvider>);
    try {
        if (oauth) {
            await vi.waitFor(async () => {
                expect(profiles.getActiveServerSnapshot().serverId).toBe(homeId);
                expect(getCurrentAuth()?.credentials?.token).toBe(token);
                expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toBeNull();
            }, { timeout: 5_000 });
        } else if (method === 'email-password') {
            await screen.pressByTestIdAsync('home-auth-email_password-provision-keyed');
            await act(async () => {
                screen.changeTextByTestId('email-password-email', 'person@example.test');
                screen.changeTextByTestId('email-password-password', 'a sufficiently long password');
                screen.changeTextByTestId('email-password-confirm', 'a sufficiently long password');
            });
            await screen.pressByTestIdAsync('email-password-create');
            await vi.waitFor(() => expect(registered, 'The native provision request must reach the Home').toBeDefined());
            await vi.waitFor(() => expect(screen.findByTestId('recovery-key-later')).not.toBeNull());
            await screen.pressByTestIdAsync('recovery-key-later');
            await vi.waitFor(() => expect(onAuthenticated).toHaveBeenCalledOnce());
        }
        if (!oauth) await act(async () => {
            const auth = getCurrentAuth();
            if (!auth) throw new Error('Expected the signed-out App to mount');
            if (method === 'generated-key') {
                await executeHomeAuthentication({ request, loginWithCredentials: auth.loginWithCredentials, returnTo: '/' });
            }
            await connection.switchConnectionToActiveServer();
        });
        expect(getCurrentAuth()?.credentials?.token === token).toBe(true);
        if (hasLaunchCurtain) expect(prepareRequestCount).toBe(0);
        finishLaunchCurtain();
        if (reapplyDescriptor) {
            // Let launch work reach its HTTP boundary even while exact Features is held.
            await vi.dynamicImportSettled();
            const first = connection.getAppliedActiveServerSnapshot();
            expect(first).toMatchObject({
                serverId: profiles.getActiveServerSnapshot().serverId,
                generation: profiles.getActiveServerSnapshot().generation,
            });
            replyToAuthenticatedFeatures.resolve();
            await act(async () => {
                await vi.waitFor(() => {
                    expect(profiles.getActiveServerSnapshot().connectionDescriptorRevision).toBe(2);
                    expect(connection.getAppliedActiveServerSnapshot()).toMatchObject({
                        serverId: first.serverId,
                        serverUrl: first.serverUrl,
                        generation: profiles.getActiveServerSnapshot().generation,
                    });
                    expect(connection.getAppliedActiveServerSnapshot().generation).toBeGreaterThan(first.generation);
                });
            });
        } else {
            await vi.waitFor(() => expect(prepareRequestCount).toBeGreaterThan(0));
        }
        releasePrepare.resolve();
        await vi.waitFor(() => expect(verifiedEnrollment).toBe(true));
        expect({ prepare: prepareRequestCount, enroll: enrollRequestCount }).toEqual({ prepare: 1, enroll: 1 });
        if (reapplyDescriptor) {
            await vi.waitFor(() => expect(screen.findByTestId('home-layout-ready')).not.toBeNull());
            expect(layoutReads).toBe(1);
        }
    } finally {
        replyToAuthenticatedFeatures.resolve();
        finishLaunchCurtain();
        releaseLaunch();
        releasePrepare.resolve();
        await screen.unmount();
        await connection.disconnectActiveServerConnection();
        navigation.params = {};
        nativeCertificate.protectedOrigin = '';
        vi.unstubAllGlobals();
    }
});
