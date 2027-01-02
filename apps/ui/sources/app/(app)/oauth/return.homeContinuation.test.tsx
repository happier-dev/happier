import { AccountEncryptionMigrateRequestSchema, createAccountEncryptionMigrateRequestBindingDigestV1 } from '@happier-dev/protocol/account/encryptionMigrate';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { IrohError } from '@happier-dev/iroh-native';
import * as SecureStore from 'expo-secure-store';
import * as React from 'react';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { createDeferred, renderScreen } from '@/dev/testkit';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { installTokenStorageTestIsolation, installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDirectoryHttpFixture } from '@/sync/ops/accountDirectory/accountDirectoryTestFixtures';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { adoptHomeProfile, clearTabActiveServerId, getActiveServerId, getDeviceDefaultServerId, setActiveServerId, setServerProfileIdentityForUrl, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { AuthProvider, getCurrentAuth } from '@/auth/context/AuthContext';
import { subscribeActiveServer } from '@/sync/domains/server/serverRuntime';
import { consumeAccountServiceOAuthReturn } from '@/sync/ops/accountDirectory/consumeAccountServiceOAuthReturn';
import { router } from 'expo-router';
import { Modal } from '@/modal';
import { SecretKeyBackupModal } from '@/components/account/SecretKeyBackupModal';
import { createDirectoryEnrollmentFixture } from '@/dev/testkit/fixtures/directoryEnrollment';
import { t } from '@/text';
import { deriveAccountSigningPublicKey } from '@/auth/flows/challenge';
import { buildContentKeyBinding } from '@/auth/oauth/contentKeyBinding';
import { executeHomeAuthentication } from '@/auth/flows/executeHomeAuthentication';
import type { AuthEntryProjectionV1 } from '@happier-dev/protocol/auth/entry';
import { initializeAuthRouteRuntimeForTests } from '@/dev/testkit/harness/authRouteRuntimeHarness';
import { installBrowserIrohSharedWorkerBoundary } from '@/dev/testkit/mocks/browserIrohSharedWorker';
import { resetPackagedBrowserIrohEndpointClientForTests } from '@/sync/runtime/browserIroh/endpointClient';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { disposeIrohHomeTunnelRuntime, getIrohHomeTunnelRuntime } from '@/sync/runtime/nativeIrohTunnels/runtime';
import { HomeClientCertificateTransportError } from '@/sync/runtime/homeClientCertificates/types';
import { setActiveServerAndSwitch } from '@/sync/domains/server/activeServerSwitch';
import { getTempData, storeTempData } from '@/utils/sessions/tempDataStore';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { UNAUTH_BACK_TEST_ID } from '@/components/onboarding/unauthShell/stepBack';
import { buildHomeRecoveryHref } from '@/components/settings/server/navigation/serverSettingsRouteParams';
import { buildNewSessionDraftContinueRoute } from '@/components/sessions/drafts/newSessionDraftNavigation';

installTokenStorageWebPlatformMocks();
installTokenStorageTestIsolation('auth-home-return', { preserveGenerations: true });
const boundary = vi.hoisted(() => ({ request: vi.fn(), entryParams: undefined as Record<string, string> | undefined, params: {
    provider: 'github', flow: 'auth', pending: 'provider-handle', purpose: '', admissionReference: '', accountMode: 'plain', provisioning: '', provisioningModes: '', code: 'mtls-code', error: '', error_description: '',
    status: '', username: '', teamId: '', target: '', mode: '', credentialTarget: '', endpointUrl: '', endpointServerIdentityId: '', canonicalServerUrl: '',
} }));
vi.mock('socket.io-client', async original => (await import('@/dev/testkit/harness/serverAccountConnectionHarness'))
    .createSocketIoClientBoundary(original));
vi.mock('expo-router', async () => ({
    ...(await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
    useLocalSearchParams: () => boundary.entryParams
        ? Object.fromEntries(Object.entries(boundary.entryParams).map(([name, value]) => [name, decodeURIComponent(value)]))
        : boundary.params,
}));
vi.mock('expo-router/build/react-navigation/native/index', async (original) => ({
    ...await original<typeof import('expo-router/build/react-navigation/native/index')>(),
    useRoute: () => ({ params: boundary.entryParams }),
    useIsFocused: () => true,
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

await initializeAuthRouteRuntimeForTests();
const { default: OAuthProviderReturn } = await import('./[provider]');
const { default: MtlsCallbackScreen } = await import('../mtls');
const { default: TeamSignInRoute } = await import('../teams/[teamId]/sign-in');
const { HomesSignInRoute } = await import('@/components/navigation/accountEntry/HomesSignInRoute');
const { AuthenticatedAccountEntryRouteSurface } = await import('@/components/navigation/accountEntry/AuthenticatedAccountEntryRouteSurface');
const { AccountServiceContinuation } = await import('@/components/account/auth/AccountServiceContinuation');

vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('@/utils/web/reactDomCjs', async (original) => ({
    ...await original<typeof import('@/utils/web/reactDomCjs')>(),
    requireReactDOM: () => ({ createPortal: (children: React.ReactNode) => children }),
}));

beforeEach(() => {
    restore = installLocalStorageMock().restore;
    // Observe the physical HTTP destination below the real scoped client and carrier policy.
    setRuntimeFetch(async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        return await boundary.request(url.origin, `${url.pathname}${url.search}`, init);
    });
});

let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
let restore: (() => void) | undefined;
let restoreBrowser: (() => void) | undefined;
let createdCredentialTarget: Readonly<{ serverUrl: string; serverId: string }> | undefined;
afterEach(async () => {
    await screen?.unmount();
    screen = undefined;
    if (createdCredentialTarget) {
        await TokenStorage.removeCredentialsForServerUrl(createdCredentialTarget.serverUrl, { serverId: createdCredentialTarget.serverId });
        createdCredentialTarget = undefined;
    }
    restoreBrowser?.();
    restoreBrowser = undefined;
    restore?.();
    restore = undefined;
    boundary.entryParams = undefined;
    boundary.params.provider = 'github';
    boundary.params.flow = 'auth';
    boundary.params.pending = 'provider-handle';
    boundary.params.purpose = '';
    boundary.params.admissionReference = '';
    boundary.params.accountMode = 'plain';
    boundary.params.provisioning = '';
    boundary.params.provisioningModes = '';
    boundary.params.code = 'mtls-code';
    boundary.params.error = '';
    boundary.params.error_description = '';
    boundary.params.teamId = '';
    boundary.params.target = '';
    Object.assign(boundary.params, { status: '', username: '', mode: '', credentialTarget: '', endpointUrl: '', endpointServerIdentityId: '', canonicalServerUrl: '' });
    vi.unstubAllGlobals();
    vi.clearAllMocks();
});

it('waits for the OS browser again when an Account Service return requires keyed authentication', async () => {
    const fixture = createDirectoryHttpFixture();
    const { endpointUrl, serverIdentityId, canonicalServerUrl } = fixture.service;
    const target = { endpoint: endpointUrl, serverIdentityId };
    const entryIntent = { kind: 'enter', target: { kind: 'automatic' } } as const;
    const returnTo = '/setup/wizard';
    const providerId = 'corp-oidc';
    const invoke = vi.fn(createDesktopSecureStorageBoundary().invoke);
    onTestFinished(installWebLockManagerMock().restore);
    vi.stubGlobal('HTMLElement', class {});
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    Object.assign(boundary.params, {
        provider: providerId, mode: 'keyless', purpose: 'account_directory', credentialTarget: 'account_directory',
        endpointUrl, endpointServerIdentityId: serverIdentityId, canonicalServerUrl,
    });
    expect(await TokenStorage.setPendingAccountDirectoryAuth({
        ...target, canonicalServerUrl, provider: providerId, mode: 'keyless', proof: 'test-proof',
        credentialTarget: 'account_directory', purpose: 'account_directory', entryIntent, returnTo,
        createdAt: Date.now(), expiresAt: Date.now() + 60_000,
    })).toBe(true);
    const url = 'https://idp.example.test/authorize';
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (path.endsWith(`/external/${providerId}/finalize-keyless`)) {
            return Response.json({ error: 'keyed-authentication-required' }, { status: 403 });
        }
        if (path.startsWith(`/v1/auth/external/${providerId}/params?`)) {
            return Response.json({ url, purpose: 'account_directory', credentialTarget: 'account_directory',
                endpointUrl, endpointServerIdentityId: serverIdentityId, canonicalServerUrl,
                expiresAt: new Date(Date.now() + 60_000).toISOString(), desktopAttemptId: 'keyed-attempt',
            });
        }
        return fixture.request(endpoint, path, init);
    });
    screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
    await vi.waitFor(() => expect(screen?.findByTestId('oauth-browser-wait-title'), screen?.getTextContent()).toBeTruthy());
    expect(invoke).toHaveBeenCalledWith('plugin:opener|open_url', { url });
    expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toMatchObject({ desktopAttemptId: 'keyed-attempt', mode: 'keyed' });
    await screen.pressByTestIdAsync('oauth-browser-wait-back');
    expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toBeNull();
    expect(router.replace).toHaveBeenCalledWith(returnTo);
});

const linkedWelcome = `/?${new URLSearchParams({
    server: 'https://home.example.test:3005',
    onboardingDestination: JSON.stringify(['/session/shared-1', 'home-b', true, null]),
})}`;

it('goes back to Welcome with the opened link after canceling at the sign-in service', async () => {
    const { service } = createDirectoryHttpFixture();
    const target = { endpoint: service.endpointUrl, serverIdentityId: service.serverIdentityId };
    onTestFinished(installWebLockManagerMock().restore);
    Object.assign(boundary.params, {
        mode: 'keyless', purpose: 'account_directory', credentialTarget: 'account_directory', error: 'access_denied',
        endpointUrl: service.endpointUrl, endpointServerIdentityId: service.serverIdentityId, canonicalServerUrl: service.canonicalServerUrl,
    });
    expect(await TokenStorage.setPendingAccountDirectoryAuth({
        ...target, canonicalServerUrl: service.canonicalServerUrl, provider: 'github', mode: 'keyless', proof: 'test-proof',
        credentialTarget: 'account_directory', purpose: 'account_directory', entryIntent: { kind: 'enter', target: { kind: 'automatic' } },
        returnTo: '/homes/sign-in', accountEntryReturnTo: linkedWelcome, createdAt: Date.now(), expiresAt: Date.now() + 60_000,
    })).toBe(true);
    screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
    await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith(linkedWelcome));
});

/** The person saves every recovery key the page shows. */
function saveShownRecoveryKeys(): Uint8Array[] {
    onTestFinished(() => { vi.mocked(Modal.show).mockReset(); });
    const shownKeys: Uint8Array[] = [];
    vi.mocked(Modal.show).mockImplementation(({ component, props }) => {
        if (component !== SecretKeyBackupModal) return 'other-modal';
        const { secret, onSaved } = props as React.ComponentProps<typeof SecretKeyBackupModal>;
        if (!(secret instanceof Uint8Array)) throw new Error('Expected the recovery key bytes');
        shownKeys.push(secret.slice());
        queueMicrotask(() => { void onSaved?.(); });
        return 'recovery-key';
    });
    return shownKeys;
}

it.each(['enrolled_home', 'welcome_home', 'encryption_setup'] as const)(
    'follows a successful Account Service provider callback through account entry (%s)',
    async (journey) => {
        if (journey === 'enrolled_home') {
            restoreBrowser = (await installBrowserRuntimeForTests({ url: 'https://app.happier.dev/' })).restore;
        } else {
            onTestFinished(installWebLockManagerMock().restore);
        }
        const directoryRecoverySecret = journey === 'enrolled_home' ? undefined : new Uint8Array(32).fill(23);
        const fixture = createDirectoryHttpFixture({ sameServiceHome: journey !== 'welcome_home', directoryRecoverySecret });
        fixture.state.approval = 'approved';
        const { endpointUrl, serverIdentityId, canonicalServerUrl } = fixture.service;
        const entryIntent = journey === 'welcome_home'
            ? { kind: 'enter', target: { kind: 'explicit', homeServerIdentityId: fixture.home.homeServerIdentityId } } as const
            : { kind: 'enroll', homeServerIdentityId: fixture.home.homeServerIdentityId } as const;
        const accountEntryReturnTo = journey === 'welcome_home' ? linkedWelcome : '/';
        const creatingAccount = journey !== 'enrolled_home';
        const mode = creatingAccount ? 'keyed' : 'keyless';
        const origin = 'https://invoking-home.test';
        const invoking = await adoptHomeProfile({ descriptor: { canonicalServerUrl: origin, serverUrl: origin,
            homeServerIdentityId: 'srv_invoking_home', displayName: 'Invoking Home' }, source: 'manual' });
        await setActiveServerId(invoking.id, { scope: 'device' });
        const invokingScope = getActiveServerId();
        if (journey === 'welcome_home') {
            fixture.state.homes = [];
            fixture.state.preferredHomeServerIdentityId = null;
        }
        await TokenStorage.removeCredentialsForServerUrl(fixture.home.canonicalServerUrl, { serverId: fixture.home.homeServerIdentityId });
        expect(await TokenStorage.setPendingAccountDirectoryAuth({
            endpoint: endpointUrl, serverIdentityId, canonicalServerUrl,
            provider: 'github', mode, credentialTarget: 'account_directory',
            ...(directoryRecoverySecret ? { secret: encodeBase64(directoryRecoverySecret, 'base64url') } : { proof: 'test-proof' }),
            purpose: 'account_directory', entryIntent, returnTo: '/homes/sign-in', accountEntryReturnTo,
            createdAt: Date.now(), expiresAt: Date.now() + 60_000,
        })).toBe(true);
        const returnParams = {
            mode, purpose: 'account_directory', credentialTarget: 'account_directory',
            endpointUrl, endpointServerIdentityId: serverIdentityId, canonicalServerUrl,
        };
        Object.assign(boundary.params, returnParams);
        const enrollment = createDirectoryEnrollmentFixture(serverIdentityId, fixture.state.me.accountId, fixture.directoryToken);
        boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
            if (creatingAccount && path === '/v1/account/encryption' && init?.method === 'PATCH') return enrollment.request(init);
            if (creatingAccount && endpoint === endpointUrl && path === '/v1/auth/challenge') {
                return Response.json({
                    challengeId: 'account-service-oauth-proof', nonce: 'cHJvb2Y', issuedAt: new Date().toISOString(),
                    expiresAt: new Date(Date.now() + 60_000).toISOString(),
                    audience: { origin: canonicalServerUrl, serverIdentityId },
                });
            }
            if (creatingAccount && endpoint === endpointUrl && path === '/v1/auth/external/github/finalize') {
                const accepted = await fixture.request(endpoint, path, init);
                enrollment.created(JSON.parse(String(init?.body)).publicKey);
                return Response.json({ ...await accepted.json(), accountCreated: true });
            }
            if (path === '/v1/account/encryption/currentness' && journey === 'encryption_setup') {
                return Response.json({ error: 'migration-required',
                    recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' } }, { status: 400 });
            }
            if (path === '/v1/auth/ping') return Response.json({});
            if (path.startsWith('/v1/features') && endpoint === origin) {
                return Response.json(createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: 'srv_invoking_home' } } }));
            }
            if (path === '/v1/kv/bulk') return Response.json({ values: [] });
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            return fixture.request(endpoint, path, init);
        });
        const shownKeys = saveShownRecoveryKeys();
        screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
        await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith(
            expect.objectContaining({ pathname: '/homes/sign-in', params: expect.objectContaining({ accountServiceReturn: '1' }) })));
        expect(shownKeys).toEqual(directoryRecoverySecret ? [directoryRecoverySecret] : []);
        const destination = vi.mocked(router.replace).mock.calls.at(-1)?.[0];
        if (!destination || typeof destination === 'string' || !destination.params) throw new Error('Expected the provider return destination');
        await screen.unmount();
        // Expo Router supplies the params of the route selected by the real callback.
        boundary.entryParams = destination.params as Record<string, string>;
        vi.mocked(router.replace).mockClear();
        function EntryRoute() {
            const focus = React.useSyncExternalStore(subscribeActiveServer, getActiveServerId, getActiveServerId);
            if (journey === 'enrolled_home' && focus !== invokingScope) {
                // A new route snapshot can spell the same typed intent differently.
                boundary.entryParams = { ...boundary.entryParams, accountIntent: JSON.stringify(entryIntent, null, 2) };
            }
            return <AuthProvider initialCredentials={null}><HomesSignInRoute /></AuthProvider>;
        }
        screen = await renderScreen(<EntryRoute />);
        if (journey === 'encryption_setup') {
            await vi.waitFor(() => expect(screen?.findAllByType(AccountServiceContinuation)[0]?.props.result,
                screen?.getTextContent()).toMatchObject({
                    kind: 'failure', stage: 'material', targetHomeServerIdentityId: fixture.home.homeServerIdentityId,
                    code: { source: 'home_auth', code: 'encryption_setup_required' },
                    homeCredentialCommitted: true,
                }), { timeout: 2_000 });
        } else if (journey === 'welcome_home') {
            await vi.waitFor(() => expect(screen?.findByTestId('account-service-continuation-explicit_target_not_linked-action'), screen?.getTextContent()).toBeTruthy(),
                { timeout: 2_000 });
            expect(getActiveServerId()).toBe(invokingScope);
        } else {
            await vi.waitFor(() => expect(screen?.findByTestId('account-service-continuation-home_enrolled-action'),
                screen?.getTextContent()).toBeTruthy());
            const entry = screen.findByType(AuthenticatedAccountEntryRouteSurface).props;
            await act(async () => screen!.pressByTestId('account-service-continuation-home_enrolled-action'));
            await vi.waitFor(() => expect(getServerProfileById(getActiveServerId())?.serverIdentityId).toBe(fixture.home.homeServerIdentityId),
                { timeout: 2_000 });
            expect(boundary.entryParams?.accountIntent).toBe(JSON.stringify(entryIntent, null, 2));
            const afterFocus = screen.findByType(AuthenticatedAccountEntryRouteSurface).props;
            expect(afterFocus.request).toEqual(entry.request);
            expect(afterFocus.request).not.toBe(entry.request);
            expect(afterFocus.transport).toBe(entry.transport);
            await vi.waitFor(() => expect(router.replace, screen?.getTextContent()).toHaveBeenCalledWith(accountEntryReturnTo),
                { timeout: 2_000 });
        }
        expect(fixture.state.calls.filter(({ path }) => path === '/v1/account-directory/homes')).toHaveLength(1);
    },
);

it.each([
    { mode: 'plain', allowedModes: 'plain,e2ee', storagePolicy: 'optional', attemptMode: 'keyless' },
    { mode: 'e2ee', allowedModes: 'plain,e2ee', storagePolicy: 'optional', attemptMode: 'keyless' },
    { mode: 'cancel', allowedModes: 'plain,e2ee', storagePolicy: 'optional', attemptMode: 'keyless' },
    { mode: 'e2ee', allowedModes: 'e2ee', storagePolicy: 'required_e2ee', attemptMode: 'keyed' },
] as const)('handles same-service signup as $mode from $attemptMode with $storagePolicy', async ({ mode, allowedModes, storagePolicy, attemptMode }) => {
    restoreBrowser = (await installBrowserRuntimeForTests({ url: 'https://app.happier.dev/' })).restore;
    let fixture = createDirectoryHttpFixture({ sameServiceHome: true });
    const { endpointUrl, serverIdentityId, canonicalServerUrl } = fixture.service;
    const target = { endpoint: endpointUrl, serverIdentityId };
    const intent = { kind: 'enroll', homeServerIdentityId: serverIdentityId } as const;
    const returnTo = '/homes/sign-in';
    const accountEntryReturnTo = '/setup/wizard';
    expect(await TokenStorage.setPendingAccountDirectoryAuth({
        ...target, canonicalServerUrl, provider: 'github', mode: attemptMode,
        ...(attemptMode === 'keyless' ? { proof: 'test-proof' } : { secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') }),
        purpose: 'account_directory', credentialTarget: 'account_directory',
        entryIntent: intent, returnTo, accountEntryReturnTo,
        createdAt: Date.now(), expiresAt: Date.now() + 60_000,
    })).toBe(true);
    boundary.entryParams = {
        provider: 'github', flow: 'auth', mode: attemptMode, pending: 'provider-handle',
        purpose: 'account_directory', credentialTarget: 'account_directory', endpointUrl,
        endpointServerIdentityId: serverIdentityId, canonicalServerUrl,
        storagePolicy, provisioning: 'required', provisioningModes: allowedModes,
    };
    const finalized = vi.fn();
    let contentPublicKey: string | undefined;
    let signingPublicKey: string | undefined;
    const enrollment = createDirectoryEnrollmentFixture(serverIdentityId, fixture.state.me.accountId, fixture.directoryToken);
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (path === '/v1/account/encryption' && init?.method === 'PATCH') return enrollment.request(init);
        if (path === '/v1/auth/challenge') {
            return Response.json({
                challengeId: 'oauth-proof', nonce: 'cHJvb2Y', issuedAt: new Date().toISOString(),
                expiresAt: new Date(Date.now() + 60_000).toISOString(),
                audience: { origin: canonicalServerUrl, serverIdentityId },
            });
        }
        if (path === '/v1/auth') {
            const body = JSON.parse(String(init?.body));
            if (body.proofSuite === 'ml-dsa-65') return Response.json({ error: 'Invalid signature' }, { status: 401 });
            expect(body).toMatchObject({ publicKey: signingPublicKey, contentPublicKey, expectedAccountId: fixture.state.me.accountId });
            return Response.json({ success: true, token: fixture.token });
        }
        if (path.startsWith('/v1/auth/external/github/finalize')) {
            const body = JSON.parse(String(init?.body));
            finalized(path, body);
            expect(body.pending).toBe('provider-handle');
            if (attemptMode === 'keyless') expect(body.proof).toBe('test-proof');
            if (path.endsWith('/finalize-keyless') && body.provisionPlain !== true) {
                return Response.json({ error: 'keyed-authentication-required' }, { status: 403 });
            }
            if (!body.termsAcceptance) {
                return Response.json({ error: 'terms_acceptance_required' }, { status: 403 });
            }
            expect(body.termsAcceptance).toEqual({ version: HAPPIER_CLOUD_TERMS_VERSION });
            expect(path).toBe(mode === 'plain' ? '/v1/auth/external/github/finalize-keyless' : '/v1/auth/external/github/finalize');
            if (mode === 'e2ee') {
                expect(body).toMatchObject({ contentPublicKey: expect.any(String), contentPublicKeySig: expect.any(String) });
                signingPublicKey = body.publicKey;
                contentPublicKey = body.contentPublicKey;
                enrollment.created(body.publicKey);
                fixture = createDirectoryHttpFixture({
                    sameServiceHome: true, freshDirectoryBinding: {
                        signingPublicKey: decodeBase64(body.publicKey), contentPublicKey: decodeBase64(body.contentPublicKey),
                    },
                });
                fixture.state.mode = 'e2ee';
            }
            fixture.state.approval = 'approved';
            return Response.json({ success: true, token: fixture.directoryToken, ...(mode === 'e2ee' ? { accountCreated: true } : {}) });
        }
        if (path === '/v1/auth/ping') return Response.json({});
        if (path === '/v1/kv/bulk') return Response.json({ values: [] });
        if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
        return fixture.request(endpoint, path, init);
    });

    const shownKeys = saveShownRecoveryKeys();
    screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
    if (storagePolicy === 'optional') {
        await vi.waitFor(() => {
            expect(screen?.findByTestId('oauth-provisioning-choice-plain')).toBeTruthy();
            expect(screen?.findByTestId('oauth-provisioning-choice-e2ee')).toBeTruthy();
        });
        expect(finalized).not.toHaveBeenCalled();
    }
    if (mode === 'cancel') {
        await screen.pressByTestIdAsync(UNAUTH_BACK_TEST_ID);
        await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith(accountEntryReturnTo));
        expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toBeNull();
        expect(finalized).not.toHaveBeenCalled();
        return;
    }
    if (storagePolicy === 'optional') await screen.pressByTestIdAsync(`oauth-provisioning-choice-${mode}`);
    await vi.waitFor(() => expect(screen?.findByTestId('oauth-account-directory-terms')).toBeTruthy());
    if (storagePolicy === 'required_e2ee') expect(screen.findByTestId('oauth-provisioning-choice-e2ee')).toBeFalsy();
    await screen.pressByTestIdAsync('oauth-account-directory-terms-accept');
    await screen.pressByTestIdAsync('oauth-account-directory-terms-continue');
    await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith(expect.objectContaining({
        pathname: returnTo, params: expect.objectContaining({ accountServiceReturn: '1' }),
    })));
    expect(shownKeys.map(key => encodeBase64(deriveAccountSigningPublicKey(key)))).toEqual(mode === 'e2ee' ? [signingPublicKey] : []);
    const destination = vi.mocked(router.replace).mock.calls.at(-1)?.[0];
    if (!destination || typeof destination === 'string' || !destination.params) throw new Error('Expected the provider return destination');
    await screen.unmount();
    boundary.entryParams = destination.params as Record<string, string>;
    expect(JSON.parse(boundary.entryParams.accountIntent)).toEqual(intent);
    vi.mocked(router.replace).mockClear();
    screen = await renderScreen(<AuthProvider initialCredentials={null}><HomesSignInRoute /></AuthProvider>);
    await vi.waitFor(() => expect(screen?.findByTestId('account-service-continuation-home_enrolled-action'),
        screen?.getTextContent()).toBeTruthy());
    await screen.pressByTestIdAsync('account-service-continuation-home_enrolled-action');
    await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith(accountEntryReturnTo));
    expect(getServerProfileById(getActiveServerId())?.serverIdentityId).toBe(serverIdentityId);
});

async function mountTeamEntry() {
    const fixture = createDirectoryHttpFixture();
    const home = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor,
        source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    await setActiveServerId(home.id, { scope: 'device' });
    const credentials = { token: fixture.token };
    await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, credentials);
    createdCredentialTarget = { serverUrl: home.serverUrl, serverId: home.id };
    boundary.params.teamId = 'team-1';
    boundary.params.target = fixture.home.homeServerIdentityId;
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (path === '/v1/auth/ping') return new Response(JSON.stringify({ ok: true }));
        if (path === '/v1/auth/entry' && JSON.parse(String(init?.body)).scope.kind === 'team') {
            return new Response(JSON.stringify({
                v: 1, state: 'admission_required', scope: { kind: 'team' },
                home: { serverId: fixture.home.homeServerIdentityId, displayName: 'Home B', storageMode: 'plain', hosting: null },
                team: { teamId: 'team-1', name: 'Team One', logo: null },
                signInService: { v: 1, mode: 'external', endpoint: fixture.service.endpointUrl,
                    expectedServerIdentityId: fixture.service.serverIdentityId },
                actions: [{ kind: 'authenticate', methodId: 'oidc-team', action: 'connect', mode: 'keyless',
                    origin: 'team', presentation: { displayName: 'Team SSO', providerKind: 'oidc' } },
                    { kind: 'switch_account' }], autoRedirect: null,
            } satisfies AuthEntryProjectionV1));
        }
        if (path.startsWith('/v1/auth/external/oidc-team/params?')
            || path.startsWith('/v1/connect/external/oidc-team/params?')) {
            return new Response(JSON.stringify({ url: 'https://idp.example/authorize',
                purpose: 'team_admission', teamId: 'team-1', admissionReference: 'team-attempt' }));
        }
        return fixture.request(endpoint, path, init);
    });
    screen = await renderScreen(<AuthProvider initialCredentials={credentials}><TeamSignInRoute /></AuthProvider>);
    return { fixture, home, credentials };
}

async function pressEntryCard(testID: string) {
    await vi.waitFor(() => expect(screen?.findByTestId(testID), JSON.stringify({
        wanted: testID, rendered: screen?.getTextContent(), requests: boundary.request.mock.calls.map(([endpoint, path]) => [endpoint, path]),
    })).toBeTruthy());
    await screen!.pressByTestIdAsync(testID);
}

it.each(['current', 'another'] as const)('starts the selected %s Account Team flow without replacing the saved credential', async (accountSelection) => {
    const { home, credentials } = await mountTeamEntry();
    if (accountSelection === 'another') await pressEntryCard('team-auth-entry-use-another-account');
    const assign = vi.fn();
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', { value: { location: { assign } }, configurable: true, writable: true });
    try {
        // Selecting the Team method is the decision. HomeAuthenticationFlow's
        // openChosenAction runs this one-tap method on arrival; its remaining
        // card is a retry, not a second required confirmation.
        await pressEntryCard('team-auth-entry-action:oidc-team');
        await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('https://idp.example/authorize'));
        const starts = boundary.request.mock.calls.filter(([, path]) => String(path).includes('/external/oidc-team/params?'));
        expect(starts.map(([, path]) => String(path).split('?')[0])).toEqual([
            accountSelection === 'another' ? '/v1/auth/external/oidc-team/params' : '/v1/connect/external/oidc-team/params',
        ]);
        if (accountSelection === 'another') {
            expect(await TokenStorage.getPendingExternalAuth()).toMatchObject({ provider: 'oidc-team',
                teamContinuation: { teamId: 'team-1', admissionReference: 'team-attempt' } });
            expect(await TokenStorage.getPendingExternalConnect()).toBeNull();
        } else {
            expect(await TokenStorage.getPendingExternalAuth()).toBeNull();
            expect(await TokenStorage.getPendingExternalConnect()).toMatchObject({ provider: 'oidc-team',
                returnTo: '/teams/team-1/sign-in?target=srv_home_b', serverUrl: home.serverUrl, serverId: home.id });
        }
        expect(await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: home.id })).toEqual(credentials);
    } finally {
        if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
        else delete (globalThis as { window?: unknown }).window;
    }
});

it.each([
    { platform: 'web', selected: 'signed out' },
    { platform: 'web', selected: 'signed in' },
    { platform: 'ios', selected: 'signed out' },
    { platform: 'android', selected: 'signed out' },
] as const)('lets a member into the Team on $platform while the selected Home is $selected', async ({ platform, selected }) => {
    const { Platform } = await import('react-native');
    const previousPlatform = Platform.OS;
    Platform.OS = platform;
    onTestFinished(() => { Platform.OS = previousPlatform; });
    if (platform === 'web') {
        restoreBrowser = (await installBrowserRuntimeForTests({ url: 'https://app.happier.dev/' })).restore;
    }
    const fixture = createDirectoryHttpFixture();
    const home = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor,
        source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    const presetUrl = 'https://preset-home.example.test';
    const preset = await adoptHomeProfile({
        descriptor: { serverUrl: presetUrl, canonicalServerUrl: presetUrl, displayName: 'Preset', homeServerIdentityId: 'srv_preset_home' },
        source: 'manual', preserveUserLabel: true,
    });
    await setActiveServerId(preset.id, { scope: 'device' });
    const credentials = { token: fixture.token };
    await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, credentials);
    createdCredentialTarget = { serverUrl: home.serverUrl, serverId: home.id };
    boundary.params.teamId = 'team-1';
    boundary.params.target = fixture.home.homeServerIdentityId;
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (endpoint === presetUrl) return Response.json({ error: 'not_found' }, { status: 404 });
        if (path === '/v1/auth/ping') return Response.json({ ok: true });
        if (path === '/v1/auth/entry') return Response.json({
            v: 1, state: 'already_member', scope: { kind: 'team' }, autoRedirect: null,
            home: { serverId: fixture.home.homeServerIdentityId, displayName: 'Home B', storageMode: 'plain', hosting: null },
            account: { name: null, firstName: 'Ada', lastName: null, username: null, avatarUrl: null },
            team: { teamId: 'team-1', name: 'Team One', logo: null }, actions: [{ kind: 'continue' }],
        } satisfies AuthEntryProjectionV1);
        return fixture.request(endpoint, path, init);
    });
    const homeWhenOpened: string[] = [];
    vi.mocked(router.replace).mockImplementation(() => { homeWhenOpened.push(getActiveServerId()); });
    onTestFinished(() => { vi.mocked(router.replace).mockReset(); });

    screen = await renderScreen(<AuthProvider initialCredentials={selected === 'signed in'
        ? { token: createAccountTokenForTests('preset-account') } : null}><TeamSignInRoute /></AuthProvider>);

    await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/teams/team-1/sessions?serverId=${fixture.home.homeServerIdentityId}`));
    // A person signed in elsewhere keeps the Home they selected.
    expect(homeWhenOpened).toEqual([selected === 'signed out' ? fixture.home.homeServerIdentityId : 'srv_preset_home']);
    if (platform === 'web') {
        expect(getDeviceDefaultServerId()).toBe(preset.id);
        clearTabActiveServerId();
        expect(getActiveServerId()).toBe(preset.serverIdentityId);
    } else {
        expect(getDeviceDefaultServerId()).toBe(home.id);
    }
});

it('keeps the exact Team return when handing authentication to the Home-selected Account Service', async () => {
    const { fixture } = await mountTeamEntry();
    await pressEntryCard('team-auth-entry-account-service');
    expect(router.push).toHaveBeenCalledWith({ pathname: '/homes/sign-in',
        params: {
            accountEntryReturnTo: `/teams/team-1/sign-in?target=${encodeURIComponent(fixture.home.homeServerIdentityId)}`,
            accountServiceEndpoint: fixture.service.endpointUrl,
            accountServiceIdentity: fixture.service.serverIdentityId,
            accountIntent: JSON.stringify({ kind: 'enter', target: { kind: 'explicit', homeServerIdentityId: fixture.home.homeServerIdentityId } }),
        } });
});

it.each(['access_denied', 'oauth_not_configured'])('returns a failed Team connect to its bound Team after %s', async (error) => {
    const fixture = createDirectoryHttpFixture();
    const home = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor,
        source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    const returnTo = `/teams/team-1/sign-in?target=${encodeURIComponent(fixture.home.homeServerIdentityId)}`;
    await TokenStorage.setPendingExternalConnect({ provider: 'github', returnTo,
        serverId: home.id, serverUrl: home.serverUrl });
    boundary.params.flow = 'connect';
    boundary.params.error = error;
    boundary.params.error_description = 'provider details must stay out of the page';
    boundary.request.mockRejectedValue(new Error('A canceled connect must not finalize'));
    screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
    await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith(returnTo));
    if (error === 'access_denied') expect(Modal.alert).not.toHaveBeenCalled();
    else expect(Modal.alert).toHaveBeenCalledWith(t('common.error'), expect.not.stringContaining(boundary.params.error_description));
    expect(await TokenStorage.getPendingExternalConnect()).toBeNull();
    expect(boundary.request).not.toHaveBeenCalled();
});

it('returns a connected Account to the Team link it opened, with the address the link carries', async () => {
    const fixture = createDirectoryHttpFixture();
    const home = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor,
        source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    // A Team link carries the Home's whole connection descriptor, addresses included.
    const returnTo = `/teams/team-1/sign-in?target=${encodeURIComponent(JSON.stringify(fixture.home.connectionDescriptor))}`;
    expect(decodeURIComponent(returnTo)).toContain('://');
    await TokenStorage.setPendingExternalConnect({ provider: 'github', returnTo,
        serverId: home.id, serverUrl: home.serverUrl });
    Object.assign(boundary.params, { flow: 'connect', error: 'access_denied' });
    screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
    await vi.waitFor(() => expect(router.replace).toHaveBeenCalled());
    expect(router.replace).toHaveBeenCalledWith(returnTo);
});

it.each(['github', 'mtls'] as const)('returns a Team draft and its one-use selection after %s', async provider => {
    const fixture = createDirectoryHttpFixture();
    const home = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor,
        source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    await setActiveServerId(home.id, { scope: 'device' });
    const target = { serverUrl: home.serverUrl, serverId: fixture.home.homeServerIdentityId };
    Object.assign(boundary.params, { provider, purpose: 'team_admission', admissionReference: 'team-attempt', accountMode: 'plain' });

    const scope = { serverId: home.id, accountId: 'account-home' };
    const draftIntent = { kind: 'newSessionTeamSignIn' as const, draftId: 'pending-draft', draftScope: scope, scope, teamId: 'team-1' };
    const draft = buildNewSessionDraftContinueRoute(draftIntent.draftId, draftIntent.draftScope);
    const originalIntentId = storeTempData(draftIntent);
    const returnTo = draft.pathname + '?' + new URLSearchParams({ ...draft.params, spawnServerId: scope.serverId, teamSignInIntentId: originalIntentId });
    expect(await TokenStorage.setPendingExternalAuth({ provider, proof: 'team-proof', ...target,
        teamContinuation: { v: 1, purpose: 'team_admission', admissionReference: 'team-attempt',
            teamId: draftIntent.teamId, homeServerIdentityId: target.serverId,
            destination: { kind: 'team_sign_in', teamId: draftIntent.teamId }, returnTo, draftIntent },
    }, target)).toBe(true);
    // OAuth comes back in a fresh runtime. Certificate sign-in can finish in the same one.
    if (provider === 'github') expect(getTempData(originalIntentId)).toEqual(draftIntent);

    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (path === '/v1/auth/external/github/finalize-keyless' || path === '/v1/auth/mtls/claim') {
            expect(JSON.parse(String(init?.body))).toMatchObject(provider === 'mtls'
                ? { admissionReference: 'team-attempt', proof: 'team-proof' }
                : { pending: 'provider-handle', proof: 'team-proof' });
            return Response.json({ success: true, token: fixture.token, teamId: draftIntent.teamId });
        }
        return fixture.request(endpoint, path, init);
    });

    screen = await renderScreen(<AuthProvider initialCredentials={null}>{provider === 'mtls' ? <MtlsCallbackScreen /> : <OAuthProviderReturn />}</AuthProvider>);
    const teamPath = () => vi.mocked(router.replace).mock.calls.map(([path]) => String(path))
        .find(path => path.startsWith('/teams/team-1/sign-in?'));
    await vi.waitFor(() => expect(teamPath(), screen?.getTextContent()).toBeDefined());
    const teamReturn = new URL(teamPath()!, 'https://app.invalid');
    expect(teamReturn.searchParams.get('target')).toBe(target.serverId);
    const draftReturn = new URL(teamReturn.searchParams.get('returnTo')!, 'https://app.invalid');
    expect(draftReturn.pathname).toBe(draft.pathname);
    expect(Object.fromEntries(draftReturn.searchParams)).toMatchObject({ ...draft.params, spawnServerId: scope.serverId });
    const returnedIntentId = draftReturn.searchParams.get('teamSignInIntentId')!;
    expect(getTempData(originalIntentId)).toBeNull();
    expect(getTempData(returnedIntentId)).toEqual(draftIntent);
    expect(getTempData(returnedIntentId)).toBeNull();
    expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toBeNull();
});

it('returns canceled fresh Team authentication to its stored Team continuation', async () => {
    const fixture = createDirectoryHttpFixture();
    const home = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor,
        source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    await TokenStorage.setPendingExternalAuth({ provider: 'github', proof: 'team-proof',
        serverUrl: home.serverUrl, serverId: fixture.home.homeServerIdentityId,
        teamContinuation: {
            v: 1, purpose: 'team_admission', admissionReference: 'team-attempt',
            teamId: 'team-1', homeServerIdentityId: fixture.home.homeServerIdentityId,
            destination: { kind: 'team_sign_in', teamId: 'team-1' },
        },
    }, { serverUrl: home.serverUrl, serverId: fixture.home.homeServerIdentityId });
    boundary.params.flow = 'auth';
    boundary.params.error = 'access_denied';
    boundary.request.mockRejectedValue(new Error('Canceled authentication must not finalize'));
    screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
    await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith(
        `/teams/team-1/sign-in?target=${encodeURIComponent(fixture.home.homeServerIdentityId)}`,
    ));
    expect(await TokenStorage.getPendingExternalAuth()).toBeNull();
    expect(boundary.request).not.toHaveBeenCalled();
});

it('asks a person their company recognised for their key by the name of that sign-in, and keeps the way back to the Team', async () => {
    const fixture = createDirectoryHttpFixture();
    const home = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor,
        source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    boundary.params.provider = 'acme-oidc';
    await TokenStorage.setPendingExternalAuth({ provider: 'acme-oidc', presentation: { displayName: 'Acme SSO' }, proof: 'team-proof',
        serverUrl: home.serverUrl, serverId: fixture.home.homeServerIdentityId,
        teamContinuation: {
            v: 1, purpose: 'team_admission', admissionReference: 'team-attempt',
            teamId: 'team-1', homeServerIdentityId: fixture.home.homeServerIdentityId,
            destination: { kind: 'team_sign_in', teamId: 'team-1' },
        },
    }, { serverUrl: home.serverUrl, serverId: fixture.home.homeServerIdentityId });
    Object.assign(boundary.params, { flow: 'auth', accountMode: 'e2ee', purpose: 'team_admission', admissionReference: 'team-attempt', teamId: 'team-1' });
    const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: fixture.home.homeServerIdentityId } } });
    boundary.request.mockImplementation(async (_origin: string, path: string) => {
        if (path.startsWith('/v1/features')) return Response.json(features);
        return path === '/v1/auth/external/acme-oidc/finalize-keyless'
            ? Response.json({ error: 'restore-required' }, { status: 409 }) : Response.json({ error: 'not_found' }, { status: 404 });
    });
    screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
    await vi.waitFor(() => expect(router.replace).toHaveBeenCalled());
    const destination = new URL(String(vi.mocked(router.replace).mock.calls[0]?.[0]), 'https://app.invalid');
    expect(destination.pathname).toBe('/restore');
    expect(Object.fromEntries(destination.searchParams)).toEqual({
        provider: 'acme-oidc', providerName: 'Acme SSO', reason: 'provider_already_linked',
        returnTo: `/teams/team-1/sign-in?target=${encodeURIComponent(fixture.home.homeServerIdentityId)}`,
    });
});

it('says that the Team does not admit a person the company sign-in did recognise', async () => {
    const fixture = createDirectoryHttpFixture();
    const home = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor,
        source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    await TokenStorage.setPendingExternalAuth({ provider: 'github', proof: 'team-proof',
        serverUrl: home.serverUrl, serverId: fixture.home.homeServerIdentityId,
        teamContinuation: {
            v: 1, purpose: 'team_admission', admissionReference: 'team-attempt',
            teamId: 'team-1', homeServerIdentityId: fixture.home.homeServerIdentityId,
            destination: { kind: 'team_sign_in', teamId: 'team-1' },
        },
    }, { serverUrl: home.serverUrl, serverId: fixture.home.homeServerIdentityId });
    boundary.params.flow = 'auth';
    boundary.params.error = 'team_authentication_required';
    screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
    await vi.waitFor(() => expect(screen?.findByTestId('oauth-team-failure')).toBeTruthy());
    expect(screen.getTextContent()).toContain(t('teams.entry.notProvisionedTitle'));
    await screen.pressByTestIdAsync('oauth-team-failure-action');
    expect(router.replace).toHaveBeenCalledWith(
        `/teams/team-1/sign-in?target=${encodeURIComponent(fixture.home.homeServerIdentityId)}`,
    );
    expect(await TokenStorage.getPendingExternalAuth()).toBeNull();
});

it.each([
    ['a new person', undefined, '/'],
    ['a person who opened a link first', '/session/shared-1', expect.objectContaining({ pathname: '/server' })],
    ['a person who opened a link and signed in on Welcome', linkedWelcome, linkedWelcome],
])('returns %s to where sign-in started after a cancel', async (_label, returnTo, destination) => {
    const fixture = createDirectoryHttpFixture();
    const home = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor,
        source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    await setActiveServerId(home.id, { scope: 'device' });
    await TokenStorage.setPendingExternalAuth({ provider: 'github', proof: 'proof', ...(returnTo ? { returnTo } : {}),
        serverUrl: home.serverUrl, serverId: fixture.home.homeServerIdentityId,
    }, { serverUrl: home.serverUrl, serverId: fixture.home.homeServerIdentityId });
    boundary.params.flow = 'auth';
    boundary.params.error = 'access_denied';
    screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
    await vi.waitFor(() => expect(router.replace).toHaveBeenCalled());
    expect(router.replace).toHaveBeenCalledWith(destination);
});

it.each([
    ['an altered', 'returned-admission-reference'],
    ['a missing', undefined],
    ['an empty', ''],
])('rejects a Team callback with %s admission reference for its pending continuation', async (_label, returnedReference) => {
    const fixture = createDirectoryHttpFixture();
    const home = await adoptHomeProfile({
        descriptor: fixture.home.connectionDescriptor,
        source: 'account-directory',
        descriptorAuthority: 'current_connection_observation',
    });
    await setActiveServerId(home.id, { scope: 'device' });
    boundary.params.provider = 'github';
    boundary.params.flow = 'auth';
    boundary.params.pending = 'provider-handle';
    boundary.params.purpose = 'team_admission';
    if (returnedReference === undefined) Reflect.deleteProperty(boundary.params, 'admissionReference');
    else boundary.params.admissionReference = returnedReference;
    boundary.params.accountMode = 'plain';
    boundary.params.error = '';
    await expect(TokenStorage.setPendingExternalAuth({
        provider: 'github',
        proof: 'proof-b',
        serverUrl: home.serverUrl,
        serverId: fixture.home.connectionDescriptor.homeServerIdentityId,
        teamContinuation: {
            v: 1,
            purpose: 'team_admission',
            admissionReference: 'expected-admission-reference',
            teamId: 'team-1',
            homeServerIdentityId: fixture.home.connectionDescriptor.homeServerIdentityId,
            destination: { kind: 'team_sign_in', teamId: 'team-1' },
        },
    }, {
        serverUrl: home.serverUrl,
        serverId: fixture.home.connectionDescriptor.homeServerIdentityId,
    })).resolves.toBe(true);
    await expect(TokenStorage.readPendingExternalAuthContinuationState()).resolves.toMatchObject({
        serverMismatch: false,
        value: {
            provider: 'github',
            teamContinuation: {
                admissionReference: 'expected-admission-reference',
            },
        },
    });
    boundary.request.mockRejectedValue(new Error('A mismatched callback must not reach finalization'));

    screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);

    await vi.waitFor(() => expect(screen!.findByTestId('oauth-external-failure')).toBeTruthy());
    expect(Modal.alert).not.toHaveBeenCalled();
    expect(boundary.request).not.toHaveBeenCalled();
    expect(await TokenStorage.getPendingExternalAuth()).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync('oauth-external-start-again');
    expect(router.replace).toHaveBeenCalledWith(
        `/teams/team-1/sign-in?target=${encodeURIComponent(fixture.home.connectionDescriptor.homeServerIdentityId)}`,
    );
});

/** A Home whose own address the person declined: it is used at `keptAddress`. */
async function adoptHomeAtKeptAddress(answeringIdentity = 'srv_kept_home', savedDescriptor = false) {
    const declined = 'https://declined-home.example.test';
    const keptAddress = 'http://kept-home.localhost:3033';
    const home = await adoptHomeProfile({
        descriptor: savedDescriptor
            ? { v: 1, homeServerIdentityId: 'srv_kept_home', canonicalServerUrl: declined, revision: 1, endpoints: [{ kind: 'https', url: declined }] }
            : { serverUrl: declined, canonicalServerUrl: declined, displayName: 'Kept Home', homeServerIdentityId: 'srv_kept_home' },
        source: 'manual', preserveUserLabel: true,
        addressSelection: { serverIdentityId: 'srv_kept_home', enteredUrl: keptAddress, canonicalServerUrl: declined, useCanonical: false },
    });
    await setActiveServerId(home.id, { scope: 'device' });
    const features = createRootLayoutFeaturesResponse({ capabilities: { server: { canonicalServerUrl: declined },
        serverIdentity: { serverIdentityId: answeringIdentity } } });
    const asked: { origin: string; path: string }[] = [];
    boundary.request.mockImplementation(async (origin: string, path: string) => {
        asked.push({ origin, path: path.split('?')[0]! });
        if (path.startsWith('/v1/features')) return Response.json(features);
        if (path === '/health') return Response.json({});
        if (path.includes('/params?')) return Response.json({ url: 'https://github.com/login/oauth/authorize?state=kept' });
        return Response.json({ error: 'not_found' }, { status: 404 });
    });
    return { home, declined, keptAddress, asked };
}

it('cancels a returned Home sign-in while its browser result is being exchanged', async () => {
    const serverUrl = 'https://oauth-cancel-home.example.test';
    const home = await adoptHomeProfile({
        descriptor: { serverUrl, canonicalServerUrl: serverUrl, displayName: 'Cancel Home', homeServerIdentityId: 'srv_oauth_cancel_home' },
        source: 'manual', preserveUserLabel: true,
    });
    await setActiveServerId(home.id, { scope: 'device' });
    const target = { serverUrl, serverId: home.id };
    const returnTo = '/setup/wizard';
    expect(await TokenStorage.setPendingExternalAuth({
        provider: 'github', proof: 'one-time-proof', returnTo, ...target,
    }, target)).toBe(true);
    const exchange = createDeferred<Response>();
    boundary.request.mockImplementation(async (_origin: string, path: string) =>
        path === '/v1/auth/external/github/finalize-keyless' ? exchange.promise : Response.json({ error: 'not_found' }, { status: 404 }));
    createdCredentialTarget = target;

    screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
    await vi.waitFor(() => expect(boundary.request).toHaveBeenCalledWith(
        serverUrl, '/v1/auth/external/github/finalize-keyless', expect.anything(),
    ));
    const request = boundary.request.mock.calls.find(([, path]) => path === '/v1/auth/external/github/finalize-keyless');
    await screen.pressByTestIdAsync(UNAUTH_BACK_TEST_ID);
    try {
        await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith(returnTo));
        expect(request?.[2]?.signal?.aborted).toBe(true);
        expect(await TokenStorage.readPendingExternalAuthContinuationState()).toMatchObject({ value: null });
    } finally {
        await act(async () => exchange.resolve(Response.json({
            success: true, token: createAccountTokenForTests('late-oauth'),
        })));
    }
    expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId: home.id })).toBeNull();
    expect(router.replace).toHaveBeenCalledTimes(1);

    await screen.unmount();
    boundary.request.mockClear();
    screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
    await vi.waitFor(() => expect(screen?.findByTestId('oauth-external-failure')).toBeTruthy());
    expect(boundary.request.mock.calls.some(([, path]) => path === '/v1/auth/external/github/finalize-keyless')).toBe(false);
});

it.each([
    ['explicit signup', 'signup'],
    ['keyed signup without provisioning parameters', undefined],
    ['encrypted signup retry after Terms', undefined],
    ['confirmed provider reset', 'reset'],
] as const)(
    'keeps the new Account key if Back is pressed after issuing %s',
    async (attempt, intent) => {
        const retryAfterTerms = attempt === 'encrypted signup retry after Terms';
        const reset = intent === 'reset';
        const serverUrl = 'https://oauth-new-key.example.test';
        const serverIdentityId = 'srv_oauth_new_key';
        const home = await adoptHomeProfile({
            descriptor: { serverUrl, canonicalServerUrl: serverUrl, displayName: 'New Account Home', homeServerIdentityId: serverIdentityId },
            source: 'manual',
        });
        await setActiveServerId(home.id, { scope: 'device' });
        const target = { serverUrl, serverId: home.id };
        const initialSecret = Buffer.alloc(32, 7).toString('base64url');
        const returnTo = '/setup/wizard';
        const token = createAccountTokenForTests('keyed-signup');
        const createPath = '/v1/auth/external/github/finalize';
        const create = createDeferred<Response>();
        boundary.params.accountMode = '';
        if (retryAfterTerms) {
            boundary.entryParams = {
                ...boundary.params, mode: 'keyless', provisioning: 'required', provisioningModes: 'plain,e2ee', storagePolicy: 'optional',
            };
        }
        if (reset) vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
        createdCredentialTarget = target;
        expect(await TokenStorage.setPendingExternalAuth({
            provider: 'github', proof: 'one-time-proof', returnTo, ...target,
            ...(intent ? { intent } : {}),
            ...(retryAfterTerms ? {} : { secret: initialSecret }),
        }, target)).toBe(true);
        const finalizations = vi.fn();
        let firstPublicKey: string | undefined;
        boundary.request.mockImplementation(async (_origin: string, path: string, init?: RequestInit) => {
            if (path.startsWith('/v1/features')) return Response.json(createRootLayoutFeaturesResponse({
                capabilities: { server: { canonicalServerUrl: serverUrl }, serverIdentity: { serverIdentityId } },
            }));
            if (path === '/v1/auth/challenge') return Response.json({
                challengeId: 'signup-challenge', nonce: 'bm9uY2U',
                audience: { origin: serverUrl, serverIdentityId },
                issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
            });
            if (path === createPath) {
                const body = JSON.parse(String(init?.body));
                if (retryAfterTerms && firstPublicKey === undefined) {
                    expect(body).toMatchObject({ publicKey: expect.any(String) });
                    firstPublicKey = body.publicKey;
                    return Response.json({ error: 'terms_acceptance_required' }, { status: 403 });
                }
                if (reset && body.resetConfirmation === 'preview') {
                    return Response.json({ error: 'provider_reset_confirmation_required', teamArtifactCustodyLossCount: 0 }, { status: 409 });
                }
                finalizations(body);
                return create.promise;
            }
            return Response.json({ error: 'not_found' }, { status: 404 });
        });

        const view = () => <AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>;
        screen = await renderScreen(view());
        let secret = initialSecret;
        try {
            if (retryAfterTerms) {
                await vi.waitFor(() => expect(screen?.findByTestId('oauth-provisioning-choice-e2ee')).toBeTruthy());
                await screen.pressByTestIdAsync('oauth-provisioning-choice-e2ee');
                await vi.waitFor(() => expect(screen?.findByTestId('oauth-terms-accept')).toBeTruthy());
                const held = (await TokenStorage.readPendingExternalAuthContinuationState()).value;
                expect(held?.intent).toBeUndefined();
                if (!held?.secret) throw new Error('Terms refusal did not retain the generated key');
                secret = held.secret;
                await screen.pressByTestIdAsync('oauth-terms-accept');
                await screen.pressByTestIdAsync('oauth-terms-continue');
            }
            await vi.waitFor(() => expect(finalizations).toHaveBeenCalledTimes(1));
            if (retryAfterTerms) {
                expect(finalizations).toHaveBeenCalledWith(expect.objectContaining({
                    publicKey: firstPublicKey, termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION },
                }));
            }
            if (reset) {
                expect(Modal.confirm).toHaveBeenCalledTimes(1);
                expect(finalizations).toHaveBeenCalledWith(expect.objectContaining({ reset: true, resetConfirmation: 0 }));
            }
            await screen.update(view());
            if (screen.findByTestId(UNAUTH_BACK_TEST_ID)) await screen.pressByTestIdAsync(UNAUTH_BACK_TEST_ID);
            const pending = (await TokenStorage.readPendingExternalAuthContinuationState()).value;
            expect(pending?.secret === secret).toBe(true);
        } finally {
            await act(async () => create.resolve(Response.json({ success: true, accountCreated: true, token })));
        }
        await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith(returnTo));
        expect(getCurrentAuth()?.credentials).toMatchObject({ token, secret });
        expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId: home.id })).toMatchObject({ token, secret });
    },
);

it('lets the person go Back when first-key migration cannot save pending custody', async () => {
    onTestFinished(installWebLockManagerMock().restore);
    vi.stubGlobal('HTMLElement', class {});
    const save = SecureStore.setItemAsync;
    const setItem = vi.spyOn(SecureStore, 'setItemAsync');
    onTestFinished(() => { setItem.mockRestore(); });
    const serverUrl = 'https://oauth-first-key.example.test';
    const home = await adoptHomeProfile({
        descriptor: { serverUrl, canonicalServerUrl: serverUrl, displayName: 'First Key Home', homeServerIdentityId: 'srv_oauth_first_key' },
        source: 'manual',
    });
    await setActiveServerId(home.id, { scope: 'device' });
    const target = { serverUrl, serverId: home.id };
    boundary.request.mockImplementation(async () => Response.json({ error: 'not_found' }, { status: 404 }));
    const accountId = 'first-key-account';
    const credentials = { token: createAccountTokenForTests(accountId) };
    const seed = new Uint8Array(32).fill(7);
    const secret = encodeBase64(seed, 'base64url');
    const request = AccountEncryptionMigrateRequestSchema.parse({
        toMode: 'e2ee', expectedAccountVersion: 8, expectedSettingsVersion: 3,
        expectedSigningKeyFingerprint: null, expectedContentKeyFingerprint: null,
        settingsContent: { t: 'encrypted', c: 'ciphertext' },
        connectedServices: { action: 'assert_empty' }, automations: { action: 'assert_empty' },
        machines: { action: 'assert_empty' }, todos: { action: 'assert_empty' }, artifacts: { action: 'assert_empty' },
        sessions: { action: 'assert_empty' }, reviewComments: { action: 'assert_empty' },
        sessionOrganization: { action: 'assert_empty' }, pets: { action: 'assert_empty' },
        keyProof: { v: 1, publicKey: encodeBase64(deriveAccountSigningPublicKey(seed)),
            ...await buildContentKeyBinding(seed), signature: 'request-signature' },
    });
    const now = Date.now();
    expect(await TokenStorage.setCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId }, credentials)).toBe(true);
    createdCredentialTarget = target;
    boundary.params.purpose = 'account_encryption_first_key';
    expect(await TokenStorage.setPendingExternalAuth({
        provider: 'github', proof: 'one-time-proof', secret, returnTo: '/settings/account', ...target,
        accountEncryptionFirstKey: {
            accountId, requestDigest: createAccountEncryptionMigrateRequestBindingDigestV1({ accountId, request, sourceMode: 'plain' }),
            requestJson: JSON.stringify(request), createdAt: now, expiresAt: now + 60_000,
        },
    }, target)).toBe(true);
    const pendingKey = setItem.mock.calls.find(([key]) => key.startsWith('pending_external_auth__srv_'))?.[0];
    expect(pendingKey).toBeDefined();
    const rejectPendingWrite = vi.fn(() => { throw new Error('Pending storage unavailable'); });
    setItem.mockImplementation(async (key, value, options) => {
        if (key === pendingKey) rejectPendingWrite();
        await save(key, value, options);
    });
    screen = await renderScreen(<AuthProvider initialCredentials={credentials}><OAuthProviderReturn /></AuthProvider>);
    await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledWith(t('common.error'), t('errors.oauthStateMismatch')));
    expect(rejectPendingWrite).toHaveBeenCalledOnce();
    expect(router.replace).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync('oauth-return-wizard-back');
    expect(router.back).toHaveBeenCalledOnce();
    expect(await TokenStorage.readPendingExternalAuthContinuationState()).toMatchObject({ value: { secret } });
});

it('goes back to where the person started when they keep the key a provider sign-in would replace', async () => {
    const { home } = await adoptHomeAtKeptAddress();
    const answer = boundary.request.getMockImplementation()!;
    const account = (sub: string) => `e30.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.sig`;
    boundary.request.mockImplementation(async (origin: string, path: string, init?: RequestInit) => path === '/v1/auth/external/github/finalize-keyless'
        ? Response.json({ token: account('another-account') }) : await answer(origin, path, init));
    const target = { serverUrl: home.serverUrl, serverId: 'srv_kept_home' };
    const saved = { token: account('saved-account'), secret: Buffer.alloc(32, 7).toString('base64url') };
    expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, saved)).toBe(true);
    createdCredentialTarget = { serverUrl: home.serverUrl, serverId: home.id };
    expect(await TokenStorage.setPendingExternalAuth({ provider: 'github', proof: 'one-time-proof', returnTo: '/setup/wizard', ...target }, target)).toBe(true);
    const asked = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
    screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
    await vi.waitFor(() => expect(asked).toHaveBeenCalledWith(t('settingsAccount.accountKeyReplacement.title'), expect.anything(), expect.anything()));
    await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith('/setup/wizard'));
    expect(await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: home.id })).toEqual(saved);
    expect(await TokenStorage.getPendingExternalAuth()).toBeNull();
    asked.mockRestore();
});

it.each(['callback', 'hosted terms'] as const)('keeps the saved Home key before finalizing when %s identifies a new provider Account', async (step) => {
    const { home } = await adoptHomeAtKeptAddress();
    if (step === 'callback') {
        Object.assign(boundary.params, { accountMode: '', provisioning: 'required', provisioningModes: 'plain' });
    }
    const answer = boundary.request.getMockImplementation()!;
    const account = (sub: string) => `e30.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.sig`;
    const finalizePath = '/v1/auth/external/github/finalize-keyless';
    boundary.request.mockImplementation(async (origin: string, path: string, init?: RequestInit) => {
        if (path !== finalizePath) return await answer(origin, path, init);
        if (step === 'hosted terms' && !JSON.parse(String(init?.body)).termsAcceptance) {
            return Response.json({ error: 'terms_acceptance_required' }, { status: 403 });
        }
        return Response.json({ token: account('new-provider-account'), accountCreated: true });
    });
    const target = { serverUrl: home.serverUrl, serverId: home.id };
    const saved = { token: account('saved-provider-account'), secret: Buffer.alloc(32, 7).toString('base64url') };
    expect(await TokenStorage.setCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId }, saved)).toBe(true);
    createdCredentialTarget = target;
    expect(await TokenStorage.setPendingExternalAuth({ provider: 'github', proof: 'one-time-proof',
        returnTo: '/setup/wizard', intent: 'signup', ...target }, target)).toBe(true);
    const asked = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
    try {
        screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
        if (step === 'hosted terms') {
            await vi.waitFor(() => expect(screen?.findByTestId('oauth-terms-accept')).toBeTruthy());
            await screen.pressByTestIdAsync('oauth-terms-accept');
            await screen.pressByTestIdAsync('oauth-terms-continue');
        }
        await vi.waitFor(() => expect(asked).toHaveBeenCalledWith(t('settingsAccount.accountKeyReplacement.title'), expect.anything(), expect.anything()));
        await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith('/setup/wizard'));
        expect(boundary.request.mock.calls.filter(([, path]) => path === finalizePath)).toHaveLength(step === 'callback' ? 0 : 1);
        const stored = await TokenStorage.getCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId });
        expect(stored?.token === saved.token && 'secret' in stored && stored.secret === saved.secret).toBe(true);
    } finally {
        asked.mockRestore();
    }
});

it('asks once about the saved key when Terms follow the answer for a new provider Account', async () => {
    const { home } = await adoptHomeAtKeptAddress();
    Object.assign(boundary.params, { accountMode: '', provisioning: 'required', provisioningModes: 'plain' });
    const answer = boundary.request.getMockImplementation()!;
    const account = (sub: string) => `e30.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.sig`;
    boundary.request.mockImplementation(async (origin: string, path: string, init?: RequestInit) => {
        if (path !== '/v1/auth/external/github/finalize-keyless') return await answer(origin, path, init);
        return JSON.parse(String(init?.body)).termsAcceptance
            ? Response.json({ token: account('new-provider-account'), accountCreated: true })
            : Response.json({ error: 'terms_acceptance_required' }, { status: 403 });
    });
    const target = { serverUrl: home.serverUrl, serverId: home.id };
    expect(await TokenStorage.setCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId },
        { token: account('saved-provider-account'), secret: Buffer.alloc(32, 7).toString('base64url') })).toBe(true);
    createdCredentialTarget = target;
    expect(await TokenStorage.setPendingExternalAuth({ provider: 'github', proof: 'one-time-proof',
        returnTo: '/setup/wizard', intent: 'signup', ...target }, target)).toBe(true);
    const asked = vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
    asked.mockClear();
    try {
        screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
        await vi.waitFor(() => expect(screen?.findByTestId('oauth-terms-accept')).toBeTruthy());
        expect(asked).toHaveBeenCalledTimes(1);
        await screen.pressByTestIdAsync('oauth-terms-accept');
        await screen.pressByTestIdAsync('oauth-terms-continue');
        await vi.waitFor(async () => expect((await TokenStorage.getCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId }))?.token)
            .toBe(account('new-provider-account')));
        expect(asked).toHaveBeenCalledTimes(1);
    } finally {
        asked.mockRestore();
    }
});

it.each([
    'asks before creating an Account when a keyed provider return names a new one',
    'shows the recovery key of a new Account when the person keeps the saved key after a keyed provider return',
])('%s', async (title) => {
    const namesNewAccount = title.startsWith('asks');
    const serverUrl = 'https://oauth-kept-key.example.test';
    const serverIdentityId = 'srv_oauth_kept_key';
    const home = await adoptHomeProfile({
        descriptor: { serverUrl, canonicalServerUrl: serverUrl, displayName: 'Kept key Home', homeServerIdentityId: serverIdentityId },
        source: 'manual',
    });
    await setActiveServerId(home.id, { scope: 'device' });
    const target = { serverUrl, serverId: home.id };
    createdCredentialTarget = target;
    boundary.params.accountMode = '';
    if (namesNewAccount) Object.assign(boundary.params, { provisioning: 'required', provisioningModes: 'e2ee' });
    const newSecret = Buffer.alloc(32, 9);
    const saved = { token: createAccountTokenForTests('saved-keyed'), secret: Buffer.alloc(32, 7).toString('base64url') };
    expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: home.id }, saved)).toBe(true);
    expect(await TokenStorage.setPendingExternalAuth({ provider: 'github', proof: 'one-time-proof', returnTo: '/setup/wizard',
        secret: newSecret.toString('base64url'), ...target }, target)).toBe(true);
    boundary.request.mockImplementation(async (_origin: string, path: string) => {
        if (path.startsWith('/v1/features')) return Response.json(createRootLayoutFeaturesResponse({
            capabilities: { server: { canonicalServerUrl: serverUrl }, serverIdentity: { serverIdentityId } },
        }));
        if (path === '/v1/auth/challenge') return Response.json({
            challengeId: 'kept-challenge', nonce: 'bm9uY2U', audience: { origin: serverUrl, serverIdentityId },
            issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
        });
        if (path === '/v1/auth/external/github/finalize') {
            return Response.json({ success: true, accountCreated: true, token: createAccountTokenForTests('new-keyed') });
        }
        return Response.json({ error: 'not_found' }, { status: 404 });
    });
    const asked = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
    let shownKey: string | undefined;
    const shown = vi.spyOn(Modal, 'show').mockImplementation((config) => {
        const props = config.props as unknown as { secret?: Uint8Array; onSaved?: () => Promise<void> } | undefined;
        if (props?.secret) {
            shownKey = Buffer.from(props.secret).toString('base64url');
            void props.onSaved?.();
        }
        return 'recovery-key';
    });
    try {
        screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
        await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith('/setup/wizard'));
        expect(asked).toHaveBeenCalledWith(t('settingsAccount.accountKeyReplacement.title'), expect.anything(), expect.anything());
        expect(boundary.request.mock.calls.some(([, path]) => path === '/v1/auth/external/github/finalize')).toBe(!namesNewAccount);
        expect(shownKey === newSecret.toString('base64url')).toBe(!namesNewAccount);
        expect((await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId: home.id }))?.token).toBe(saved.token);
    } finally {
        shown.mockRestore();
        asked.mockRestore();
    }
});

it('offers exact Home recovery when the provider callback POST loses its connection', async () => {
    const serverUrl = 'https://oauth-offline-home.example.test';
    const home = await adoptHomeProfile({
        descriptor: { serverUrl, canonicalServerUrl: serverUrl, displayName: 'Offline Home', homeServerIdentityId: 'srv_oauth_offline_home' },
        source: 'manual', preserveUserLabel: true,
    });
    await setActiveServerId(home.id, { scope: 'device' });
    const target = { serverUrl, serverId: home.id };
    expect(await TokenStorage.setPendingExternalAuth({
        provider: 'github', proof: 'one-time-proof', returnTo: '/restore', ...target,
    }, target)).toBe(true);
    boundary.request.mockImplementation(async (_origin: string, path: string) => {
        if (path === '/v1/auth/external/github/finalize-keyless') throw new TypeError('Failed to fetch');
        return Response.json({ error: 'not_found' }, { status: 404 });
    });
    screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
    await vi.waitFor(() => expect(boundary.request).toHaveBeenCalledWith(
        serverUrl, '/v1/auth/external/github/finalize-keyless', expect.objectContaining({ method: 'POST' }),
    ));
    await vi.waitFor(() => expect(screen?.findByTestId('oauth-external-failure')).toBeTruthy());
    expect(screen.getTextContent()).toContain(t('welcome.serverUnavailableTitle'));
    await screen.pressByTestIdAsync('unauth-shell-back-chevron');
    expect(router.replace).toHaveBeenCalledWith({
        pathname: '/server', params: { recoveryProfile: home.id, recoveryReturnTo: '/restore' },
    });
});

it.each([
    { silentAt: 'the finishing request', reason: 'unreachable' },
    { silentAt: 'the question who answers', reason: 'unreachable' },
    { silentAt: 'the question who answers', reason: 'outage' },
] as const)('finishes with the same provider answer after Retry when the Home was silent at $silentAt ($reason)', async ({ silentAt, reason }) => {
    const { home, keptAddress } = await adoptHomeAtKeptAddress();
    const target = { serverUrl: home.serverUrl, serverId: 'srv_kept_home' };
    createdCredentialTarget = target;
    const pending = { provider: 'github', proof: 'one-time-proof', returnTo: '/setup/wizard', ...target };
    expect(await TokenStorage.setPendingExternalAuth(pending, target)).toBe(true);
    const answer = boundary.request.getMockImplementation()!;
    let silent = true;
    const finalized: unknown[] = [];
    boundary.request.mockImplementation(async (origin: string, path: string, init?: RequestInit) => {
        const finishing = path === '/v1/auth/external/github/finalize-keyless';
        if (silent && (finishing || silentAt === 'the question who answers')) {
            if (reason === 'outage') return new Response('', { status: 503 });
            throw new TypeError('Failed to fetch');
        }
        if (!finishing) return await answer(origin, path, init);
        finalized.push({ origin, body: JSON.parse(String(init?.body)) });
        return Response.json({ token: createAccountTokenForTests('silent-home-account') });
    });
    screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
    await vi.waitFor(() => expect(screen?.findByTestId('oauth-external-failure')).toBeTruthy());
    expect(screen.getTextContent()).toContain(t('welcome.serverUnavailableTitle'));
    expect(finalized).toEqual([]);

    silent = false;
    await screen.pressByTestIdAsync('oauth-external-start-again');
    await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith('/setup/wizard'));
    expect(finalized).toEqual([{ origin: keptAddress, body: expect.objectContaining({ pending: 'provider-handle', proof: 'one-time-proof' }) }]);
    expect((await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: 'srv_kept_home' }))?.token).toBeTruthy();
});

/** A Home reached only over the phone's private connection, which opens while `opens()` says so. */
async function adoptPrivateHome(target: Readonly<{ serverUrl: string; serverId: string }>, opens: () => boolean) {
    const { Platform } = await import('react-native');
    const previousPlatform = Platform.OS;
    Platform.OS = 'ios';
    onTestFinished(async () => {
        Platform.OS = previousPlatform;
        await disposeIrohHomeTunnelRuntime();
    });
    await disposeIrohHomeTunnelRuntime();
    createdCredentialTarget = target;
    const runtimeOrigin = 'http://127.0.0.1:43125';
    getIrohHomeTunnelRuntime({ native: {
        ensureHomeTunnel: async () => {
            if (!opens()) throw new IrohError('unavailable', 'The private connection does not open');
            return { homeServerIdentityId: target.serverId, homeEndpointId: 'a'.repeat(64), leaseId: 'private-home',
                runtimeOrigin, carrier: 'iroh', observedPath: 'relay', startedAtMs: 1 };
        },
        releaseHomeTunnel: async () => {},
    } });
    const home = await adoptHomeProfile({
        descriptor: { v: 1, homeServerIdentityId: target.serverId, canonicalServerUrl: target.serverUrl, revision: 1,
            endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64), relayUrls: ['https://relay.example.test/'] }] },
        source: 'manual',
    });
    const features = createRootLayoutFeaturesResponse({ capabilities: { server: { canonicalServerUrl: target.serverUrl },
        serverIdentity: { serverIdentityId: target.serverId } } });
    return { home, runtimeOrigin, features };
}

it.each(['address', 'private connection'] as const)('ends the sign-in when the person goes Back after no answer over the %s', async (connection) => {
    const finalizePath = '/v1/auth/external/github/finalize-keyless';
    const answerFinalize = vi.fn(() => Response.json({ token: createAccountTokenForTests('left-sign-in') }));
    let silent = true;
    let home: Awaited<ReturnType<typeof adoptHomeProfile>>;
    let target: Readonly<{ serverUrl: string; serverId: string }>;
    if (connection === 'address') {
        home = (await adoptHomeAtKeptAddress()).home;
        target = { serverUrl: home.serverUrl, serverId: 'srv_kept_home' };
        const answer = boundary.request.getMockImplementation()!;
        boundary.request.mockImplementation(async (origin: string, path: string, init?: RequestInit) => {
            if (path !== finalizePath) return await answer(origin, path, init);
            if (silent) throw new TypeError('Failed to fetch');
            return answerFinalize();
        });
    } else {
        target = { serverUrl: 'https://oauth-left-home.example.test', serverId: 'srv_oauth_left_home' };
        const privateHome = await adoptPrivateHome(target, () => !silent);
        home = privateHome.home;
        await setActiveServerId(home.id, { scope: 'device' });
        boundary.request.mockImplementation(async (_origin: string, path: string) => path === finalizePath ? answerFinalize()
            : Response.json(path.startsWith('/v1/features') ? privateHome.features : {}));
    }
    const pending = { provider: 'github', proof: 'one-time-proof', returnTo: '/setup/wizard', ...target };
    expect(await TokenStorage.setPendingExternalAuth(pending, target)).toBe(true);
    screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
    await vi.waitFor(() => expect(screen?.findByTestId('oauth-external-failure')).toBeTruthy());
    expect(screen.getTextContent()).toContain(t('common.retry'));
    expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toMatchObject(pending);

    await screen.pressByTestIdAsync(UNAUTH_BACK_TEST_ID);
    await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith(buildHomeRecoveryHref({ profileRef: home.id, returnTo: '/setup/wizard' })));
    expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toBeNull();

    // The Home answers again, and the same return address is opened once more.
    await screen.unmount();
    silent = false;
    screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
    await vi.waitFor(() => expect(screen?.findByTestId('oauth-external-failure')).toBeTruthy());
    expect(answerFinalize).not.toHaveBeenCalled();
    expect(await TokenStorage.getCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId })).toBeNull();
});

it('leads to the signed-in Home, not to another try, when only opening it fails after the sign-in is saved', async () => {
    const { home: focused } = await adoptHomeAtKeptAddress();
    const target = { serverUrl: 'https://oauth-opening-home.example.test', serverId: 'srv_oauth_opening_home' };
    let finalized = 0;
    const { home, runtimeOrigin, features } = await adoptPrivateHome(target, () => finalized === 0);
    await setActiveServerId(focused.id, { scope: 'device' });
    expect(await TokenStorage.setPendingExternalAuth({ provider: 'github', proof: 'one-time-proof', returnTo: '/setup/wizard', ...target }, target)).toBe(true);
    const answer = boundary.request.getMockImplementation()!;
    boundary.request.mockImplementation(async (origin: string, path: string, init?: RequestInit) => {
        if (origin !== runtimeOrigin) return await answer(origin, path, init);
        if (finalized > 0) throw new TypeError('Failed to fetch');
        if (path.startsWith('/v1/features')) return Response.json(features);
        if (path !== '/v1/auth/external/github/finalize-keyless') return Response.json({});
        finalized += 1;
        return Response.json({ token: createAccountTokenForTests('opening-account') });
    });
    screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
    await vi.waitFor(() => expect(screen?.findByTestId('oauth-external-failure')).toBeTruthy(), { timeout: 10_000 });
    expect((await TokenStorage.getCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId }))?.token).toBeTruthy();
    await screen.pressByTestIdAsync('oauth-external-start-again');
    expect(router.replace).toHaveBeenLastCalledWith(buildHomeRecoveryHref({ profileRef: home.id, returnTo: '/setup/wizard' }));
    expect(finalized).toBe(1);
}, 20_000);

it('shows the ordinary refusal when the Home had already used the provider answer before Retry', async () => {
    const { home } = await adoptHomeAtKeptAddress();
    const target = { serverUrl: home.serverUrl, serverId: 'srv_kept_home' };
    expect(await TokenStorage.setPendingExternalAuth({ provider: 'github', proof: 'one-time-proof', returnTo: '/restore', ...target }, target)).toBe(true);
    const answer = boundary.request.getMockImplementation()!;
    let finishing = 0;
    boundary.request.mockImplementation(async (origin: string, path: string, init?: RequestInit) => {
        if (path !== '/v1/auth/external/github/finalize-keyless') return await answer(origin, path, init);
        finishing += 1;
        if (finishing === 1) throw new TypeError('Failed to fetch');
        return Response.json({ error: 'invalid-pending' }, { status: 400 });
    });
    screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
    await vi.waitFor(() => expect(screen?.findByTestId('oauth-external-failure')).toBeTruthy());
    await screen.pressByTestIdAsync('oauth-external-start-again');
    await vi.waitFor(() => expect(finishing).toBe(2));
    await vi.waitFor(() => expect(screen?.findByTestId('oauth-external-failure')).toBeTruthy());
    expect(screen.getTextContent()).not.toContain(t('welcome.serverUnavailableTitle'));
    // The spent answer is not sent a third time.
    await screen.pressByTestIdAsync('oauth-external-start-again');
    expect(finishing).toBe(2);
    expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toBeNull();
});

it('finishes saved Iroh Home returns directly and after Retry', async () => {
    const serverUrl = 'https://oauth-iroh-home.example.test';
    const serverId = 'srv_oauth_iroh_home';
    const endpointId = 'a'.repeat(64);
    restoreBrowser = (await installBrowserRuntimeForTests({ url: 'https://client.example.test/' })).restore;
    resetPackagedBrowserIrohEndpointClientForTests();
    onTestFinished(resetPackagedBrowserIrohEndpointClientForTests);
    const home = await adoptHomeProfile({
        descriptor: { v: 1, homeServerIdentityId: serverId, canonicalServerUrl: serverUrl, revision: 1,
            endpoints: [{ kind: 'iroh', endpointId, relayUrls: ['https://relay.example.test/'] }] },
        source: 'manual',
    });
    await setActiveServerId(home.id, { scope: 'device' });
    const target = { serverUrl, serverId };
    createdCredentialTarget = target;
    const finalizePath = '/v1/auth/external/github/finalize-keyless';
    const answerFinalize = vi.fn((_request: string) => Response.json({
        token: createAccountTokenForTests('iroh-oauth-account'),
    }));
    boundary.request.mockImplementation(async () => Response.json({ error: 'not_found' }, { status: 404 }));
    const worker = installBrowserIrohSharedWorkerBoundary({
        acquireFailures: 1,
        respond: request => request.startsWith(`POST ${finalizePath} `)
            ? answerFinalize(request)
            : Response.json({ error: 'not_found' }, { status: 404 }),
    });

    for (const [index, availability] of (['unreachable until Retry', 'reachable'] as const).entries()) {
        boundary.params.pending = `provider-result-${index}`;
        const pending = { provider: 'github', proof: `return-proof-${index}`, returnTo: '/setup/wizard', ...target };
        expect(await TokenStorage.setPendingExternalAuth(pending, target)).toBe(true);
        screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);

        if (availability === 'unreachable until Retry') {
            await vi.waitFor(() => expect(screen?.findByTestId('oauth-external-failure')).toBeTruthy());
            expect(screen.getTextContent()).toContain(t('welcome.serverUnavailableTitle'));
            expect(screen.getTextContent()).toContain(t('common.retry'));
            expect(answerFinalize).not.toHaveBeenCalled();
            expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toMatchObject(pending);
            await screen.pressByTestIdAsync('oauth-external-start-again');
        }

        await vi.waitFor(() => expect(router.replace).toHaveBeenCalledTimes(index + 1));
        expect(router.replace).toHaveBeenLastCalledWith(pending.returnTo);
        expect((await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId }))?.token).toBeTruthy();
        expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toBeNull();
        expect(answerFinalize).toHaveBeenCalledTimes(index + 1);
        // Browser Iroh writes the JSON body in an HTTP chunk.
        expect(answerFinalize.mock.calls[index]?.[0]).toContain(JSON.stringify({ pending: boundary.params.pending, proof: pending.proof }));
        await screen.unmount();
        screen = undefined;
        await TokenStorage.removeCredentialsForServerUrl(serverUrl, { serverId });
    }

    expect(worker.commands).toContainEqual(expect.objectContaining({ kind: 'openStream', endpointId }));
    expect(boundary.request.mock.calls.some(([, path]) => path === finalizePath)).toBe(false);
});

it.each(['certificate', 'another machine'] as const)('names the cause when a provider return ends at %s', async cause => {
    const serverUrl = 'https://oauth-named-cause.example.test';
    const serverId = 'srv_oauth_named_cause';
    if (cause === 'another machine') {
        const { Platform } = await import('react-native');
        const previousPlatform = Platform.OS;
        Platform.OS = 'ios';
        onTestFinished(async () => {
            Platform.OS = previousPlatform;
            await disposeIrohHomeTunnelRuntime();
        });
        await disposeIrohHomeTunnelRuntime();
        getIrohHomeTunnelRuntime({ native: {
            ensureHomeTunnel: async () => { throw new IrohError('identity_mismatch', 'Another machine answered'); },
            releaseHomeTunnel: async () => {},
        } });
    }
    const home = await adoptHomeProfile({
        descriptor: { v: 1, homeServerIdentityId: serverId, canonicalServerUrl: serverUrl, revision: 1,
            endpoints: [cause === 'certificate' ? { kind: 'https', url: serverUrl }
                : { kind: 'iroh', endpointId: 'a'.repeat(64), relayUrls: ['https://relay.example.test/'] }] },
        source: 'manual',
    });
    await setActiveServerId(home.id, { scope: 'device' });
    const target = { serverUrl, serverId };
    createdCredentialTarget = target;
    expect(await TokenStorage.setPendingExternalAuth({
        provider: 'github', proof: 'one-time-proof', returnTo: '/setup/wizard', ...target,
    }, target)).toBe(true);
    let finalizeRequests = 0;
    const finalize = vi.fn(async () => {
        finalizeRequests += 1;
        if (finalizeRequests === 1) throw new HomeClientCertificateTransportError('client_certificate_expired');
        return Response.json({ token: createAccountTokenForTests('named-cause-account') });
    });
    boundary.request.mockImplementation(async (_origin: string, path: string) => path.endsWith('/finalize-keyless')
        ? await finalize() : Response.json({ error: 'not_found' }, { status: 404 }));

    screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
    await vi.waitFor(() => expect(screen?.findByTestId('oauth-external-failure')).toBeTruthy());
    expect(screen.getTextContent()).not.toContain(t('welcome.serverUnavailableTitle'));
    if (cause === 'certificate') {
        expect(screen.getTextContent()).toContain(t('homesJourneys.certificate.expiredTitle'));
        // With a good certificate the same provider answer still signs the person in.
        await screen.pressByTestIdAsync('oauth-external-start-again');
        await vi.waitFor(() => expect(router.replace).toHaveBeenLastCalledWith('/setup/wizard'));
        return;
    }
    expect(screen.getTextContent()).toContain(t('welcome.homeSignInRefusedTitle'));
    expect(screen.getTextContent()).not.toContain(t('common.retry'));
    expect(finalize).not.toHaveBeenCalled();
});

it('finishes a provider reset at the address the person kept for that Home', async () => {
    const { home, keptAddress, asked } = await adoptHomeAtKeptAddress();
    boundary.params.accountMode = '';
    expect(await TokenStorage.setPendingExternalAuth({ provider: 'github', secret: Buffer.alloc(32, 7).toString('base64url'), intent: 'reset',
        serverUrl: home.serverUrl, serverId: 'srv_kept_home', returnTo: '/restore' }, { serverUrl: home.serverUrl, serverId: 'srv_kept_home' })).toBe(true);
    screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
    // The reset proves its new key first, so the challenge is its first request beyond discovery.
    await vi.waitFor(() => expect(asked.map(({ path }) => path)).toContain('/v1/auth/challenge'));
    expect([...new Set(asked.map(({ origin }) => origin))]).toEqual([keptAddress]);
});

it.each([
    { kind: 'sign-in', answers: 'another Home' }, { kind: 'reset', answers: 'another Home' }, { kind: 'sign-in', answers: 'nobody' },
] as const)('sends a returning provider $kind to nobody but the saved Home ($answers answers)', async ({ kind, answers }) => {
    // The network can change while the person is at the provider, so the kept address may be someone else's by now.
    const { home, keptAddress, asked } = await adoptHomeAtKeptAddress('srv_another_machine');
    if (answers === 'nobody') boundary.request.mockImplementation(async (origin: string, path: string) => {
        asked.push({ origin, path: path.split('?')[0]! });
        throw new TypeError('Failed to fetch');
    });
    boundary.params.accountMode = kind === 'reset' ? '' : 'plain';
    expect(await TokenStorage.setPendingExternalAuth({ provider: 'github', serverUrl: home.serverUrl, serverId: 'srv_kept_home', returnTo: '/restore',
        ...(kind === 'reset' ? { secret: Buffer.alloc(32, 7).toString('base64url'), intent: 'reset' as const } : { proof: 'one-time-proof' }) },
    { serverUrl: home.serverUrl, serverId: 'srv_kept_home' })).toBe(true);
    screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
    await vi.waitFor(() => expect(screen?.findByTestId('oauth-external-failure')).toBeTruthy());
    const wrongHome = t('errors.homeIdentityMismatch', { home: 'kept-home.localhost:3033' });
    if (answers === 'nobody') {
        expect(screen.getTextContent()).toContain(t('welcome.serverUnavailableTitle'));
        expect(screen.getTextContent()).not.toContain(wrongHome);
    } else {
        expect(screen.getTextContent()).toContain(wrongHome);
        expect(screen.getTextContent()).not.toContain(t('common.retry'));
    }
    // Nothing but the public question left this device.
    expect([...new Set(asked.map(({ origin, path }) => `${origin}${path}`))]).toEqual([`${keptAddress}/v1/features`]);
});

it.each([
    { step: 'link', focused: true, savedDescriptor: false },
    { step: 'link', focused: false, savedDescriptor: false },
    { step: 'withdrawal', focused: false, savedDescriptor: false },
    { step: 'link', focused: false, savedDescriptor: true },
    { step: 'withdrawal', focused: false, savedDescriptor: true },
] as const)('reports another Home for a provider $step (focused: $focused, saved descriptor: $savedDescriptor)', async ({ step, focused, savedDescriptor }) => {
    const { home, keptAddress, asked } = await adoptHomeAtKeptAddress('srv_another_machine', savedDescriptor);
    if (!focused) {
        const other = createDirectoryHttpFixture();
        const elsewhere = await adoptHomeProfile({ descriptor: other.home.connectionDescriptor,
            source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
        await setActiveServerId(elsewhere.id, { scope: 'device' });
    }
    createdCredentialTarget = { serverUrl: home.serverUrl, serverId: 'srv_kept_home' };
    await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: 'srv_kept_home' }, { token: createAccountTokenForTests('kept-account') });
    await TokenStorage.setPendingExternalConnect({ provider: 'github', returnTo: '/settings/account', serverId: home.id, serverUrl: home.serverUrl });
    Object.assign(boundary.params, { flow: 'connect', username: 'octocat', status: step === 'link' ? 'connected' : 'username_required' });
    vi.mocked(Modal.prompt).mockResolvedValue(null);
    screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
    await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith('/settings/account'));
    // Nothing but the public question went there.
    const reached = asked.filter(({ origin }) => origin === keptAddress).map(({ path }) => path);
    expect([...new Set(reached)]).toEqual(['/v1/features']);
    expect(Modal.alert).toHaveBeenCalledWith(t('common.error'), t('errors.homeIdentityMismatch', { home: 'http://kept-home.localhost:3033' }));
});

it('starts a provider sign-in at the address the person kept and keeps its return', async () => {
    const { home, keptAddress, asked } = await adoptHomeAtKeptAddress();
    const assign = vi.fn();
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', { value: { localStorage: globalThis.localStorage, location: { assign } }, configurable: true, writable: true });
    try {
        const target = { kind: 'saved_profile', profileRef: home.id } as const;
        await executeHomeAuthentication({
            request: {
                method: { id: 'github', enabledActions: [{ id: 'login', mode: 'keyless' }], presentation: { displayName: 'GitHub' } },
                action: { id: 'login', mode: 'keyless' },
                execution: { kind: 'oauth', providerId: 'github', mode: 'keyless' },
                authority: { purpose: 'home', target }, intendedHome: target,
            },
            loginWithCredentials: async () => { throw new Error('An OAuth start commits no credential'); },
            returnTo: '/setup/wizard',
        });
        expect(Modal.alert).not.toHaveBeenCalled();
        expect(assign).toHaveBeenCalledWith('https://github.com/login/oauth/authorize?state=kept');
        expect([...new Set(asked.map(({ origin }) => origin))]).toEqual([keptAddress]);
        // The browser comes back to this Home and has to find what it left behind.
        expect(await TokenStorage.readPendingExternalAuthState()).toMatchObject({ serverMismatch: false, value: { provider: 'github' } });
    } finally {
        if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
        else delete (globalThis as { window?: unknown }).window;
    }
});

it('starts a fresh OAuth request on the same Home only after Start again', async () => {
    const fixture = createDirectoryHttpFixture();
    const home = await adoptHomeProfile({
        descriptor: fixture.home.connectionDescriptor,
        source: 'account-directory',
        descriptorAuthority: 'current_connection_observation',
    });
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (path.startsWith('/v1/auth/external/oidc-northwind/params?')) {
            return Response.json({ url: 'https://idp.northwind.example/authorize?state=northwind' });
        }
        if (path === '/v1/auth/entry') {
            return Response.json({
                v: 1, state: 'ready', scope: { kind: 'home' },
                autoRedirect: null,
                actions: [{ kind: 'authenticate', methodId: 'oidc-northwind', action: 'login', mode: 'keyless',
                    origin: 'home', presentation: { displayName: 'Northwind Workforce', providerKind: 'oidc' } }],
            } satisfies AuthEntryProjectionV1);
        }
        return fixture.request(endpoint, path, init);
    });
    // Give the focused descriptor-backed Home the normal runtime transport publication.
    await expect(setActiveServerAndSwitch({ serverId: home.id, scope: 'device' })).resolves.toBe('switched');
    // The browser is the one boundary the start hands off to.
    const assign = vi.fn();
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    Object.defineProperty(globalThis, 'window', { value: { location: { assign } }, configurable: true, writable: true });
    try {
        const target = { kind: 'descriptor', authority: 'current_connection', descriptor: fixture.home.connectionDescriptor } as const;
        await executeHomeAuthentication({
            request: {
                method: {
                    id: 'oidc-northwind',
                    enabledActions: [{ id: 'login', mode: 'keyless' }],
                    presentation: { displayName: 'Northwind Workforce', providerKind: 'oidc' },
                },
                action: { id: 'login', mode: 'keyless' },
                execution: { kind: 'oauth', providerId: 'oidc-northwind', mode: 'keyless' },
                authority: { purpose: 'home', target },
                intendedHome: target,
            },
            loginWithCredentials: async () => { throw new Error('An OAuth start commits no credential'); },
            returnTo: '/setup/wizard',
        });
        expect(assign).toHaveBeenCalledWith('https://idp.northwind.example/authorize?state=northwind');
        assign.mockClear();
        boundary.request.mockClear();
        boundary.params.provider = 'oidc-northwind';
        boundary.params.flow = 'auth';
        boundary.params.pending = '';
        boundary.params.error = 'oauth_not_configured';
        boundary.params.error_description = 'private provider diagnostics';
        screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
        await vi.waitFor(() => expect(screen?.findByTestId('oauth-external-failure')).toBeTruthy());
        expect(screen.getTextContent()).not.toContain(boundary.params.error_description);
        expect(assign).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('oauth-external-start-again');
        await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('https://idp.northwind.example/authorize?state=northwind'));
        expect(boundary.request.mock.calls.filter(([, path]) => String(path).startsWith('/v1/auth/external/oidc-northwind/params?'))
            .map(([endpoint]) => endpoint)).toEqual([home.serverUrl]);
    } finally {
        if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
        else delete (globalThis as { window?: unknown }).window;
    }
});

it.each([
    { invitation: true, accept: true },
    { invitation: true, accept: false },
    { invitation: false, accept: false },
])('requires informed consent on certificate return (invitation: $invitation, accept: $accept)', async ({ invitation, accept }) => {
    const fixture = createDirectoryHttpFixture();
    const home = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor,
        source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    await setActiveServerId(home.id, { scope: 'device' });
    const target = { serverUrl: home.serverUrl, serverId: fixture.home.homeServerIdentityId };
    createdCredentialTarget = target;
    const admissionReference = 'team-attempt';
    Object.assign(boundary.params, { provider: 'mtls', admissionReference });
    expect(await TokenStorage.setPendingExternalAuth({
        provider: 'mtls', proof: 'team-proof', ...target,
        teamContinuation: { v: 1, purpose: 'team_admission', admissionReference, teamId: 'team-1',
            homeServerIdentityId: target.serverId, destination: { kind: 'team_sign_in', teamId: 'team-1' } },
    }, target)).toBe(true);
    const confirm = vi.mocked(Modal.confirm).mockResolvedValueOnce(accept);
    const claims: unknown[] = [];
    const firstClaim = { code: 'mtls-code', proof: 'team-proof', admissionReference };
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (endpoint === target.serverUrl && path === '/v1/auth/mtls/claim') {
            const body = JSON.parse(String(init?.body));
            claims.push(body);
            if (body.provisionPlain === true) return Response.json({ success: true, token: fixture.token, teamId: 'team-1' });
            return Response.json({
                error: 'keyed-authentication-required', ...(invitation ? { teamInvitation: true } : {}),
            }, { status: 403 });
        }
        return fixture.request(endpoint, path, init);
    });

    screen = await renderScreen(<AuthProvider initialCredentials={null}><MtlsCallbackScreen /></AuthProvider>);
    await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith(expect.stringMatching(/^\/teams\/team-1\/sign-in/)));
    expect(claims).toEqual(accept ? [firstClaim, { ...firstClaim, provisionPlain: true }] : [firstClaim]);
    expect(await TokenStorage.getCredentialsForServerUrl(target.serverUrl, target)).toEqual(accept ? { token: fixture.token } : null);
    expect(confirm).toHaveBeenCalledExactlyOnceWith(
        t(invitation ? 'teams.join.joinThisTeamTitle' : 'welcome.createAccount'),
        expect.stringContaining(t('welcome.certificateCreatePlain')),
        expect.objectContaining({ confirmText: t(invitation ? 'teams.join.createAccountAndJoin' : 'welcome.createAccount') }),
    );
});

it('opens the proven Home after a Home-owned certificate return while another Home is focused', async () => {
    // The browser tab keeps its own Home selection.
    restoreBrowser = (await installBrowserRuntimeForTests({ url: 'https://app.happier.dev/' })).restore;
    const fixture = createDirectoryHttpFixture();
    const homeA = await adoptHomeProfile({ descriptor: { ...fixture.home.connectionDescriptor,
        homeServerIdentityId: 'srv_home_a', canonicalServerUrl: 'https://home-a.test',
        endpoints: [{ kind: 'https', url: 'https://home-a.test' }] }, source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    const homeB = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor,
        source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    await setActiveServerId(homeA.id, { scope: 'device' });
    expect(getActiveServerId()).toBe(homeA.serverIdentityId);
    const deviceDefault = getDeviceDefaultServerId();
    const target = { serverId: fixture.home.homeServerIdentityId, serverUrl: homeB.serverUrl };
    createdCredentialTarget = target;
    await TokenStorage.setPendingExternalAuth({ provider: 'mtls', proof: 'initiating-home-b-proof', ...target, returnTo: '/' }, target);
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (path === '/v1/auth/mtls/claim' && endpoint === homeB.serverUrl) {
            expect(JSON.parse(String(init?.body))).toEqual({ code: 'mtls-code', proof: 'initiating-home-b-proof' });
            return Response.json({ token: fixture.token });
        }
        return fixture.request(endpoint, path, init);
    });

    screen = await renderScreen(<AuthProvider initialCredentials={null}><MtlsCallbackScreen /></AuthProvider>);

    await vi.waitFor(async () => expect(await TokenStorage.getCredentialsForServerUrl(homeB.serverUrl, target))
        .toEqual({ token: fixture.token }));
    // A cold Home's real Sync bootstrap can spend 2.5 seconds waiting for its initial queues.
    await vi.waitFor(() => {
        expect(getActiveServerId()).toBe(target.serverId);
        expect(getCurrentAuth()?.credentials).toEqual({ token: fixture.token });
        expect(router.replace).toHaveBeenCalledWith('/');
    }, { timeout: 5_000 });
    expect(boundary.request.mock.calls.filter(([, path]) => path === '/v1/auth/mtls/claim')).toHaveLength(1);
    expect(router.replace).toHaveBeenCalledTimes(1);
    expect(getDeviceDefaultServerId()).toBe(deviceDefault);
    expect(Modal.alert).not.toHaveBeenCalled();
    expect(await TokenStorage.getCredentialsForServerUrl(homeA.serverUrl, { serverId: homeA.id })).toBeNull();
});

it.each(['oauth', 'mtls-claim', 'mtls-web'] as const)('presents a disabled Account on its captured Home after %s proof without committing credentials', async (flow) => {
    const fixture = createDirectoryHttpFixture();
    const homeA = await adoptHomeProfile({ descriptor: { ...fixture.home.connectionDescriptor,
        homeServerIdentityId: 'srv_home_a', canonicalServerUrl: 'https://home-a.test',
        endpoints: [{ kind: 'https', url: 'https://home-a.test' }] }, source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    const homeB = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor,
        source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    await setActiveServerId(homeA.id, { scope: 'device' });
    const activeHomeA = getActiveServerId();
    boundary.params.accountMode = 'plain';
    boundary.params.error = '';
    boundary.params.code = 'mtls-code';
    const provider = flow === 'oauth' ? 'github' : 'mtls';
    await TokenStorage.setPendingExternalAuth({ provider, proof: 'proof-b', serverUrl: homeB.serverUrl,
        serverId: 'srv_home_b', returnTo: '/setup/wizard' }, { serverUrl: homeB.serverUrl, serverId: 'srv_home_b' });
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (path === '/health' && endpoint === homeB.serverUrl && flow === 'mtls-web') return Response.json({});
        if (path === '/v1/features' && endpoint === homeB.serverUrl && flow === 'mtls-web') {
            return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_home_b' } } });
        }
        if (path === '/v1/auth/external/github/finalize-keyless' || path === '/v1/auth/mtls/claim' || path === '/v1/auth/mtls') {
            expect(endpoint).toBe(homeB.serverUrl);
            return new Response(JSON.stringify({ error: 'account-disabled', message: 'private diagnostics' }), { status: 403 });
        }
        return fixture.request(endpoint, path, init);
    });
    screen = await renderScreen(<AuthProvider initialCredentials={null}>{flow === 'mtls-web' ? <></>
        : provider === 'mtls' ? <MtlsCallbackScreen /> : <OAuthProviderReturn />}</AuthProvider>);
    if (flow === 'mtls-web') {
        const target = { kind: 'descriptor', authority: 'current_connection', descriptor: fixture.home.connectionDescriptor } as const;
        const location = Object.getOwnPropertyDescriptor(globalThis, 'location');
        Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL(homeB.serverUrl) });
        try {
            const outcome = await executeHomeAuthentication({
                request: {
                    method: { id: 'mtls', enabledActions: [{ id: 'login', mode: 'keyless' }] },
                    action: { id: 'login', mode: 'keyless' }, execution: { kind: 'mtls' },
                    authority: { purpose: 'home', target }, intendedHome: target,
                },
                loginWithCredentials: async () => { throw new Error('Failed proof cannot commit credentials'); },
                returnTo: '/setup/wizard',
            });
            expect(boundary.request.mock.calls.filter(([endpoint, path]) =>
                endpoint === homeB.serverUrl && path === '/v1/auth/mtls')).toHaveLength(1);
            expect(outcome).toEqual({
                kind: 'certificate_failed', reason: 'request_failed',
                message: t('errors.accountDisabled', { home: homeB.serverUrl }),
            });
        } finally {
            if (location) Object.defineProperty(globalThis, 'location', location);
            else delete (globalThis as { location?: Location }).location;
        }
    } else {
        const reason = t('errors.accountDisabled', { home: homeB.serverUrl });
        await vi.waitFor(() => expect(screen?.getTextContent()).toContain(reason));
    }
    if (provider === 'mtls') expect(Modal.alert).not.toHaveBeenCalled();
    expect(getActiveServerId()).toBe(activeHomeA);
    expect(await TokenStorage.getCredentialsForServerUrl(homeB.serverUrl, { serverId: 'srv_home_b' })).toBeNull();
    expect(getCurrentAuth()?.credentials).toBeNull();
});

it('asks for a deliberate Terms click after hosted OAuth identifies a new Account, then retries the same pending signup', async () => {
    const fixture = createDirectoryHttpFixture();
    const home = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor,
        source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    boundary.params.accountMode = 'plain';
    await TokenStorage.setPendingExternalAuth({ provider: 'github', proof: 'proof-b', serverUrl: home.serverUrl,
        serverId: home.id, returnTo: '/setup/wizard' }, { serverUrl: home.serverUrl, serverId: home.id });
    const requests: unknown[] = [];
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (path === '/v1/auth/external/github/finalize-keyless') {
            expect(endpoint).toBe(home.serverUrl);
            const body: unknown = JSON.parse(String(init?.body));
            requests.push(body);
            if (requests.length === 1) return Response.json({ error: 'terms_acceptance_required' }, { status: 403 });
            return Response.json({ success: true, token: fixture.token, accountCreated: true });
        }
        return fixture.request(endpoint, path, init);
    });
    screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
    await vi.waitFor(() => expect(screen?.findByTestId('oauth-terms-accept')).not.toBeNull());
    expect(requests).toHaveLength(1);
    await screen.pressByTestIdAsync('oauth-terms-continue');
    expect(requests).toHaveLength(1);
    await screen.pressByTestIdAsync('oauth-terms-accept');
    await screen.pressByTestIdAsync('oauth-terms-continue');
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1]).toMatchObject({ termsAcceptance: { version: '2026-12-06' } });
});

it.each([
    { provider: 'github', superseded: false, restoreRequired: false, accountCredentialReplaced: false },
    { provider: 'mtls', superseded: false, restoreRequired: false, accountCredentialReplaced: false },
    { provider: 'github', superseded: true, restoreRequired: false, accountCredentialReplaced: false },
    { provider: 'mtls', superseded: true, restoreRequired: false, accountCredentialReplaced: false },
    { provider: 'github', superseded: false, restoreRequired: true, accountCredentialReplaced: false },
    { provider: 'mtls', superseded: false, restoreRequired: true, accountCredentialReplaced: false },
    { provider: 'github', superseded: false, restoreRequired: false, accountCredentialReplaced: true },
    { provider: 'mtls', superseded: false, restoreRequired: false, accountCredentialReplaced: true },
    { provider: 'github', superseded: false, restoreRequired: true, accountCredentialReplaced: true },
    { provider: 'mtls', superseded: false, restoreRequired: true, accountCredentialReplaced: true },
])('preserves exact Home callback custody for $provider (superseded=$superseded, restoreRequired=$restoreRequired, accountCredentialReplaced=$accountCredentialReplaced)', async ({ provider, superseded, restoreRequired, accountCredentialReplaced }) => {
    boundary.params.code = 'mtls-code';
    boundary.params.accountMode = restoreRequired ? 'e2ee' : 'plain';
    boundary.params.error = '';
    const fixture = createDirectoryHttpFixture();
    fixture.state.homes = [];
    fixture.state.preferredHomeServerIdentityId = null;
    const homeA = await adoptHomeProfile({ descriptor: { ...fixture.home.connectionDescriptor,
        homeServerIdentityId: 'srv_home_a', canonicalServerUrl: 'https://home-a.test',
        endpoints: [{ kind: 'https', url: 'https://home-a.test' }] }, source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    const homeB = await adoptHomeProfile({ descriptor: { ...fixture.home.connectionDescriptor,
        endpoints: [{ kind: 'https', url: 'https://home-b-transport.test' }] }, source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    // These table rows intentionally reuse the same canonical Home identity.
    // Clear the exact scope before arranging this row so a successful earlier
    // row cannot masquerade as a credential committed by a superseded or
    // restore-required callback.
    await TokenStorage.removeCredentialsForServerUrl(homeB.serverUrl, { serverId: 'srv_home_b' });
    await setActiveServerId(homeA.id, { scope: 'device' });
    const activeHomeA = getActiveServerId();
    const focusChanges: string[] = [];
    const unsubscribeFocus = subscribeActiveServer((snapshot) => { if (snapshot.serverId !== activeHomeA) focusChanges.push(snapshot.serverId); });
    const credentialsA = { token: 'header.eyJzdWIiOiJhY2NvdW50LWEifQ.signature' };
    await TokenStorage.setCredentialsForServerUrl(homeA.serverUrl, { serverId: 'srv_home_a' }, credentialsA);
    const directoryTarget = { endpoint: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId };
    await TokenStorage.accountDirectoryAuthCredentials.set(directoryTarget, { token: 'directory-token' });
    const continuation = { endpoint: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId,
        canonicalServerUrl: fixture.service.canonicalServerUrl, entryIntent: { kind: 'enroll' as const, homeServerIdentityId: 'srv_home_b' },
        homeServerIdentityId: 'srv_home_b', returnTo: '/setup/wizard', accountEntryReturnTo: '/settings/account',
        credentialTokenDigest: 'C0jknAf55a-WIBFlxj8xId4cq00hoNQDzcbt4__9tlM' };
    await TokenStorage.setPendingExternalAuth({ provider, proof: 'proof-b', serverUrl: homeB.serverUrl,
        serverId: 'srv_home_b', returnTo: '/setup/wizard', accountContinuation: continuation },
    { serverUrl: homeB.serverUrl, serverId: 'srv_home_b' });
    if (accountCredentialReplaced && restoreRequired) {
        await TokenStorage.accountDirectoryAuthCredentials.set(directoryTarget, { token: 'replacement-directory-token' });
    }
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (path === '/v1/auth/external/github/finalize-keyless' || path === '/v1/auth/mtls/claim') {
            expect(endpoint).toBe('https://home-b-transport.test');
            if (superseded) {
                await TokenStorage.setPendingExternalAuth({ provider, proof: 'replacement-proof', serverUrl: homeB.serverUrl,
                    serverId: 'srv_home_b', returnTo: '/setup/wizard', accountContinuation: continuation },
                { serverUrl: homeB.serverUrl, serverId: 'srv_home_b' });
            }
            if (accountCredentialReplaced && !restoreRequired) {
                await TokenStorage.accountDirectoryAuthCredentials.set(directoryTarget, { token: 'replacement-directory-token' });
            }
            if (path === '/v1/auth/mtls/claim' && restoreRequired) {
                expect(JSON.parse(String(init?.body))).toEqual({ code: 'mtls-code', proof: 'proof-b' });
                return Response.json({ error: 'restore-required' }, { status: 409 });
            }
            return Response.json({ token: fixture.token });
        }
        // Home A stays selected and is asked who it is; it answers as itself, not as the fixture's Home B. A late
        // answer from one row could otherwise file Home B's identity under Home A's address in the next.
        if (path === '/v1/features/authenticated' && endpoint === homeA.serverUrl) {
            return Response.json(createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: 'srv_home_a' } } }));
        }
        return fixture.request(endpoint, path, init);
    });
    screen = await renderScreen(<AuthProvider initialCredentials={credentialsA}>{provider === 'mtls' ? <MtlsCallbackScreen /> : <OAuthProviderReturn />}</AuthProvider>);
    if (superseded) {
        try {
            await vi.waitFor(() => expect(boundary.request.mock.calls.some(([, path]) =>
                path === '/v1/auth/external/github/finalize-keyless' || path === '/v1/auth/mtls/claim')).toBe(true));
            await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
            expect(await TokenStorage.getCredentialsForServerUrl(homeB.serverUrl, { serverId: 'srv_home_b' })).toBeNull();
            expect((await TokenStorage.readPendingExternalAuthContinuationState()).value?.proof).toBe('replacement-proof');
            expect(router.replace).not.toHaveBeenCalled();
            expect(focusChanges).toEqual([]);
        } finally { unsubscribeFocus(); }
        return;
    }
    if (accountCredentialReplaced) {
        if (!restoreRequired) {
            await vi.waitFor(() => expect(boundary.request.mock.calls.some(([, path]) =>
                path === '/v1/auth/external/github/finalize-keyless' || path === '/v1/auth/mtls/claim')).toBe(true));
        }
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
        expect(await TokenStorage.accountDirectoryAuthCredentials.get(directoryTarget)).toEqual({ token: 'replacement-directory-token' });
        expect(TokenStorage.readAccountDirectoryOAuthReturn({
            ...directoryTarget,
            intent: continuation.entryIntent,
            invokingSurface: continuation.returnTo,
            accountEntryReturnTo: continuation.accountEntryReturnTo,
        })).toBeNull();
        expect(vi.mocked(router.replace).mock.calls.some(([destination]) =>
            typeof destination === 'object' && destination !== null && 'params' in destination
            && destination.params && typeof destination.params === 'object'
            && 'accountServiceReturn' in destination.params)).toBe(false);
        expect(fixture.state.calls.some(({ path }) => path.startsWith('/v1/account-directory/'))).toBe(false);
        unsubscribeFocus();
        return;
    }
    try {
        await vi.waitFor(() => {
            expect(focusChanges).toEqual([]);
            expect(router.replace).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/setup/wizard',
                params: expect.objectContaining({ accountServiceReturn: '1', accountEntryReturnTo: '/settings/account' }) }));
        });
    } finally { unsubscribeFocus(); }
    expect(getActiveServerId()).toBe(activeHomeA);
    expect(getCurrentAuth()?.credentials).toEqual(credentialsA);
    expect(await TokenStorage.getCredentialsForServerUrl(homeB.serverUrl, { serverId: 'srv_home_b' })).toEqual(restoreRequired ? null : { token: fixture.token });
    const destination = vi.mocked(router.replace).mock.calls.at(-1)?.[0];
    if (!destination || typeof destination !== 'object' || !('params' in destination) || !destination.params) throw new Error('Expected sanitized return');
    expect(JSON.stringify(destination)).not.toContain(fixture.token);
    const options = { invokingSurface: '/setup/wizard', signal: new AbortController().signal };
    const returned = await consumeAccountServiceOAuthReturn(destination.params, options);
    expect(returned).toMatchObject({ kind: 'consumed', result: restoreRequired
        ? { kind: 'failure', recovery: 'use_home_auth', targetHomeServerIdentityId: 'srv_home_b', homeCredentialCommitted: false }
        : { kind: 'home_enrolled', homeServerIdentityId: 'srv_home_b' } });
    expect(fixture.state.calls.some(({ path }) => path.startsWith('/v1/account-directory/') || path === '/v1/auth/home-login')).toBe(false);
    expect(await consumeAccountServiceOAuthReturn(destination.params, options)).toEqual({ kind: 'invalid' });
});


it.each([
    { name: 'late', readFailsFirst: false },
    { name: 'only after a lost answer and Retry', readFailsFirst: true },
])('finishes the Home sign-in return when an address-opened Home publishes its connection record $name', async ({ readFailsFirst }) => {
    let homeAnswers = !readFailsFirst;
    const fixture = createDirectoryHttpFixture();
    const serverUrl = 'https://address-opened-home.test';
    const serverId = 'srv_address_opened_home';
    const descriptor = { ...fixture.home.connectionDescriptor, homeServerIdentityId: serverId, canonicalServerUrl: serverUrl,
        endpoints: [{ kind: 'https' as const, url: serverUrl }] };
    await upsertServerProfile({ serverUrl, source: 'manual' });
    await setServerProfileIdentityForUrl(serverUrl, serverId);
    createdCredentialTarget = { serverUrl, serverId };
    const credentials = { token: createAccountTokenForTests('address-opened-account', { currentAccount: true }) };
    const directoryTarget = { endpoint: fixture.service.endpointUrl, serverIdentityId: fixture.service.serverIdentityId };
    await TokenStorage.accountDirectoryAuthCredentials.set(directoryTarget, { token: 'directory-token' });
    const continuation = { ...directoryTarget, canonicalServerUrl: fixture.service.canonicalServerUrl,
        entryIntent: { kind: 'enroll' as const, homeServerIdentityId: serverId }, homeServerIdentityId: serverId,
        returnTo: '/setup/wizard', credentialTokenDigest: 'C0jknAf55a-WIBFlxj8xId4cq00hoNQDzcbt4__9tlM' };
    await TokenStorage.setPendingExternalAuth({ provider: 'github', proof: 'home-proof', ...createdCredentialTarget,
        returnTo: '/setup/wizard', accountContinuation: continuation }, createdCredentialTarget);

    const descriptorRequested = createDeferred<void>();
    const publishDescriptor = createDeferred<void>();
    boundary.request.mockImplementation(async (endpoint: string, path: string, init?: RequestInit) => {
        if (endpoint === serverUrl) {
            if (path === '/v1/auth/external/github/finalize-keyless') return Response.json(credentials);
            if (path === '/v1/features' || path === '/v1/features/authenticated') {
                const signed = path === '/v1/features/authenticated';
                if (signed) {
                    if (!homeAnswers) throw new TypeError('Network request failed');
                    expect(new Headers(init?.headers).get('authorization') === `Bearer ${credentials.token}`).toBe(true);
                    descriptorRequested.resolve();
                    await publishDescriptor.promise;
                }
                return Response.json(createRootLayoutFeaturesResponse({
                    capabilities: { serverIdentity: { serverIdentityId: serverId } },
                    ...(signed ? { homeConnectionDescriptor: descriptor } : {}),
                }));
            }
        }
        return fixture.request(endpoint, path, init);
    });
    screen = await renderScreen(<AuthProvider initialCredentials={null}><OAuthProviderReturn /></AuthProvider>);
    await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/setup/wizard',
        params: expect.objectContaining({ accountServiceReturn: '1' }) })));
    const destination = vi.mocked(router.replace).mock.calls.at(-1)?.[0];
    if (!destination || typeof destination !== 'object' || !('params' in destination) || !destination.params) throw new Error('Expected sanitized return');
    expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId })).toEqual(credentials);
    const returned = consumeAccountServiceOAuthReturn(destination.params, { invokingSurface: '/setup/wizard', signal: new AbortController().signal });
    try {
        await Promise.race([descriptorRequested.promise, returned]);
    } finally {
        publishDescriptor.resolve();
    }
    let consumed = await returned;
    if (readFailsFirst) {
        expect(consumed).toMatchObject({ kind: 'consumed', result: { kind: 'failure', stage: 'material', recovery: 'retry_stage', homeCredentialCommitted: true } });
        if (consumed.kind !== 'consumed') return;
        homeAnswers = true;
        const { resumeAccountServicePostAuth } = await import('@/sync/ops/accountDirectory/completeAccountServicePostAuth');
        consumed = { ...consumed, result: await resumeAccountServicePostAuth(consumed.input, consumed.result) };
    }
    expect(consumed).toMatchObject({ kind: 'consumed', result: { kind: 'home_enrolled', homeServerIdentityId: serverId } });
});
