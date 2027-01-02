import * as React from 'react';
import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi, type MockInstance, type Mock } from 'vitest';
import { act } from 'react-test-renderer';
import { Linking, Platform } from 'react-native';
import { AccountEncryptionMigrateRequestSchema, createAccountEncryptionMigrateRequestBindingDigestV1 } from '@happier-dev/protocol/account/encryptionMigrate';
import { createDeferred, renderScreen } from '@/dev/testkit';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createDirectoryEnrollmentFixture } from '@/dev/testkit/fixtures/directoryEnrollment';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createPlainAccountEncryptionCurrentnessHttpResponse } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installLocalStorageMock, installWebLockManagerMock, type LocalStorageMockHandle } from '@/auth/storage/tokenStorage.web.testHelpers';
import type { WelcomeAuthenticationMethod } from '@/components/onboarding/preAuth/composeWelcomeEntryModel';
import type { PendingExternalAuth } from '@/auth/storage/tokenStorage';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
installDisconnectedServerSocketBoundary();
const boundary = vi.hoisted<{
    replace: Mock;
    params: { code: string; admissionReference: string | undefined } & Record<string, string | undefined>;
}>(() => ({
    replace: vi.fn(),
    params: { code: 'mtls-code', admissionReference: undefined },
}));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    params: () => boundary.params, router: { replace: boundary.replace },
    pathname: '/mtls', segments: ['(app)', 'mtls'],
}).module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/sync/domains/state/browserRecordStorage', async () =>
    (await import('@/dev/testkit/mocks/browserRecordStorage')).createBrowserRecordStorageModuleMock());

const importBrowser = installLocalStorageMock();
const importLocks = installWebLockManagerMock();
const { setRuntimeFetch, resetRuntimeFetch } = await import('@/utils/system/runtimeFetch');
setRuntimeFetch(async () => { throw new Error('Unexpected mTLS HTTP request before fixture arrangement'); });
// The real app entry publishes the Sync producer before routes or connection cleanup run.
await loadSyncSingletonForTests();
const { RootLayoutRedirectGate } = await import('@/components/navigation/root/RootLayoutRedirectGate');
const [
    { AuthProvider, getCurrentAuth, setCurrentAuth }, { default: Route },
    { activateServerProfileIfSelectionImplicit, adoptHomeProfile, setActiveServerId, getActiveServerUrl,
        getDeviceDefaultServerId, removeServerProfile, resetServerProfilesRuntimeForTests },
    { TokenStorage }, { storage }, { createDirectoryHttpFixture },
    { disconnectActiveServerConnection }, { stopAllEndpointSupervisorsForTests },
    { apiSocket }, { clearPersistence }, { resetSessionDraftRepositoryForTests },
    { guardAccountEncryptionFirstKeyCredentialMutation, abandonAccountEncryptionFirstKeyExternalAuth,
        markAccountEncryptionFirstKeyRejectedCredential },
    { encodeBase64 }, { deriveAccountSigningPublicKey }, { buildContentKeyBinding }, { Modal },
] = [
    await import('@/auth/context/AuthContext'), await import('@/app/(app)/mtls'),
    await import('@/sync/domains/server/serverProfiles'), await import('@/auth/storage/tokenStorage'),
    await import('@/sync/domains/state/storage'), await import('@/sync/ops/accountDirectory/accountDirectoryTestFixtures'),
    await import('@/sync/runtime/orchestration/connectionManager'), await import('@/sync/runtime/connectivity/endpointSupervisorPool'),
    await import('@/sync/api/session/apiSocket'), await import('@/sync/domains/state/persistence'),
    await import('@/sync/ops/sessionDrafts/sessionDraftRepository'), await import('@/sync/ops/account/accountEncryptionFirstKeyExternalAuth'),
    await import('@/encryption/base64'), await import('@/auth/flows/challenge'), await import('@/auth/oauth/contentKeyBinding'), await import('@/modal'),
];
resetRuntimeFetch();
importLocks.restore();
importBrowser.restore();
const initialStorageState = storage.getState();
const homes: Array<Readonly<{ id: string; serverUrl: string; serverIdentityId?: string | null }>> = [];

const leaveFor = vi.fn<(url: string) => void>();
let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
let browser: LocalStorageMockHandle;
let browserRuntime: Awaited<ReturnType<typeof installBrowserRuntimeForTests>>;
let restoreLocks: (() => void) | undefined;
let home: Readonly<{ id: string; serverUrl: string }>;
let token: string;
let claimResponse: unknown;
let claimStatus: number;
let claimGate: Promise<void> | null;
let failRecovery = false;
let confirmsAccountIsPlain = false;
let request: ReturnType<typeof vi.fn<typeof import('@/utils/system/runtimeFetch')['runtimeFetch']>>;
let login: MockInstance<NonNullable<ReturnType<typeof import('@/auth/context/AuthContext')['getCurrentAuth']>>['loginWithCredentials']>;
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
    status, headers: { 'Content-Type': 'application/json' },
});
const teamReturn = () => '/teams/team-1/sign-in?target=' + home.id;

beforeEach(async () => {
    vi.clearAllMocks();
    browserRuntime = await installBrowserRuntimeForTests({ url: 'https://app.example.test/', onNavigate: url => leaveFor(url) });
    browser = installLocalStorageMock();
    restoreLocks = installWebLockManagerMock().restore;
    resetServerProfilesRuntimeForTests({ preserveGenerations: true });
    boundary.params = { code: 'mtls-code', admissionReference: undefined };
    failRecovery = false;
    confirmsAccountIsPlain = false;
    const fixture = createDirectoryHttpFixture();
    token = fixture.token;
    claimResponse = { token };
    claimStatus = 200;
    claimGate = null;
    request = vi.fn(async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === '/health' || url.pathname === '/v1/auth/ping') return json({});
        if (url.pathname === '/v1/auth/mtls/claim') {
            expect(url.origin).toBe(home.serverUrl);
            await claimGate;
            return json(claimResponse, claimStatus);
        }
        if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') {
            const requestedHome = homes.find((candidate) => candidate.serverUrl === url.origin);
            if (!requestedHome) throw new Error(`Unexpected mTLS Home request: ${url.origin}`);
            return json(createRootLayoutFeaturesResponse({
                capabilities: { auth: { keyChallenge: { v2: true } },
                    serverIdentity: { serverIdentityId: requestedHome.serverIdentityId ?? requestedHome.id }, server: { canonicalServerUrl: url.origin },
                },
            }));
        }
        if (url.pathname === '/v1/auth/challenge' && failRecovery) {
            expect(url.origin).toBe(home.serverUrl);
            expect(JSON.parse(String(init?.body))).toEqual({ expectedAccountId: 'account-home' });
            return json({ error: 'internal' }, 503);
        }
        const plainAccount = confirmsAccountIsPlain ? createPlainAccountEncryptionCurrentnessHttpResponse(url.pathname) : null;
        if (plainAccount) return plainAccount;
        // Unavailable neighbouring reads do not fabricate Account data or authority.
        return json({ error: 'not-found' }, 404);
    });
    setRuntimeFetch(request);
    home = await adoptHomeProfile({ descriptor: { ...fixture.home.connectionDescriptor,
        homeServerIdentityId: 'srv_home_a', canonicalServerUrl: 'https://api.example.test',
        endpoints: [{ kind: 'https', url: 'https://api.example.test' }],
    }, source: 'account-directory', descriptorAuthority: 'current_connection_observation', suggestedName: 'Fathom Studio' });
    homes.push(home);
    const other = await adoptHomeProfile({ descriptor: { ...fixture.home.connectionDescriptor,
        canonicalServerUrl: 'https://other.example.test', endpoints: [{ kind: 'https', url: 'https://other.example.test' }],
    }, source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
    homes.push(other);
    expect(await activateServerProfileIfSelectionImplicit(other.id)).toBe(true);
    await seedPending();
});

afterEach(async () => {
    try {
        await screen?.unmount();
        screen = undefined;
        await disconnectActiveServerConnection();
        apiSocket.disconnect();
        await stopAllEndpointSupervisorsForTests();
        setCurrentAuth(null);
        for (const home of homes) {
            const target = { serverId: home.id, serverUrl: home.serverUrl };
            const guarded = await guardAccountEncryptionFirstKeyCredentialMutation(target);
            if (guarded.kind === 'finish_encryption_setup') {
                confirmsAccountIsPlain = true;
                expect(await abandonAccountEncryptionFirstKeyExternalAuth(guarded.recovery)).toEqual({ kind: 'abandoned' });
            } else {
                expect(await TokenStorage.clearPendingExternalAuth(target)).toBe(true);
            }
            expect(await TokenStorage.removeCredentialsForServerUrl(home.serverUrl, { serverId: home.id })).toBe(true);
            await removeServerProfile(home.id);
        }
        homes.length = 0;
        await clearPersistence();
        resetSessionDraftRepositoryForTests();
        storage.setState(initialStorageState, true);
    } finally {
        resetRuntimeFetch();
        vi.restoreAllMocks();
        restoreLocks?.();
        browser.restore();
        browserRuntime.restore();
    }
});

async function seedPending(team = false) {
    const pending: PendingExternalAuth = { provider: 'mtls', serverId: home.id, serverUrl: home.serverUrl, proof: 'client-held-attempt-proof',
        ...(team ? { teamContinuation: { v: 1, purpose: 'team_admission', admissionReference: 'mtls-admission-1',
            teamId: 'team-1', homeServerIdentityId: home.id, destination: { kind: 'team_sign_in', teamId: 'team-1' },
        } } : { returnTo: '/setup/wizard' }),
    };
    expect(await TokenStorage.setPendingExternalAuth(pending,
        { serverId: home.id, serverUrl: home.serverUrl })).toBe(true);
    if (team) boundary.params.admissionReference = 'mtls-admission-1';
    return pending;
}
async function mountAuth() {
    screen = await renderScreen(<AuthProvider initialCredentials={null}><></></AuthProvider>);
    const auth = getCurrentAuth();
    if (!auth) throw new Error('Expected the real mounted AuthProvider');
    // Observation only: preserve the actual credential-adoption implementation.
    login = vi.spyOn(auth, 'loginWithCredentials');
    return auth;
}
async function mountRoute() {
    await mountAuth();
    await screen!.update(<AuthProvider initialCredentials={null}><RootLayoutRedirectGate><Route /></RootLayoutRedirectGate></AuthProvider>);
    await act(async () => {});
}
function claimCalls() {
    return request.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v1/auth/mtls/claim');
}
async function assertRefused(destination: string, retained?: PendingExternalAuth) {
    // A refused callback is the family's problem state, never an alert; Retry returns to the exact sign-in it came from.
    await vi.waitFor(() => expect(screen?.findByTestId('mtls-callback-problem') ?? null).not.toBeNull());
    expect(Modal.alert).not.toHaveBeenCalled();
    expect(boundary.replace).not.toHaveBeenCalled();
    await screen?.pressByTestIdAsync('mtls-callback-retry');
    expect(boundary.replace).toHaveBeenCalledWith(destination);
    expect(await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: home.id })).toBeNull();
    expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toEqual(retained ?? null);
    expect(login).not.toHaveBeenCalled();
}

describe('MtlsCallbackScreen', () => {
    it('claims the mTLS token through runtimeFetch and focuses the authenticated Home before landing', async () => {
        const globalFetch = vi.spyOn(globalThis, 'fetch');
        expect(getActiveServerUrl()).toBe('https://other.example.test');
        await mountRoute();
        await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith('/setup/wizard'));
        expect(claimCalls()).toHaveLength(1);
        expect(JSON.parse(String(claimCalls()[0]?.[1]?.body))).toEqual({ code: 'mtls-code', proof: 'client-held-attempt-proof' });
        expect(globalFetch).not.toHaveBeenCalled();
        expect(login).toHaveBeenCalledWith({ token }, { signInMethodId: 'mtls', target: { serverId: home.id, serverUrl: home.serverUrl } });
        expect(await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: home.id })).toEqual({ token });
        expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toBeNull();
        expect(getActiveServerUrl()).toBe(home.serverUrl);
    });
    it.each([false, true])('uses browser tab scope for a certificate sign-in (preset already signed in: %s)', async (signedIn) => {
        const preset = homes[1]!;
        expect(getDeviceDefaultServerId()).toBe(preset.id);
        const presetCredentials = { token: createAccountTokenForTests('preset-account') };
        if (signedIn) {
            expect(await TokenStorage.setCredentialsForServerUrl(preset.serverUrl, { serverId: preset.id }, presetCredentials)).toBe(true);
        }
        await mountRoute();
        await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith('/setup/wizard'));
        expect(getActiveServerUrl()).toBe(home.serverUrl);
        expect(getDeviceDefaultServerId()).toBe(preset.id);

        await screen?.unmount();
        screen = undefined;
        browserRuntime.window.sessionStorage.clear();
        resetServerProfilesRuntimeForTests({ preserveGenerations: true });
        const { resolveBootCredentials } = await import('@/boot/resolveBootCredentials');
        expect(await resolveBootCredentials('web')).toEqual(signedIn ? presetCredentials : { token });
        expect(getActiveServerUrl()).toBe(signedIn ? preset.serverUrl : home.serverUrl);
    });

    it.each([true, false])('honors the plain Account choice on the browser return (%s)', async accepted => {
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValueOnce(accepted);
        const defaultRequest = request.getMockImplementation()!;
        request.mockImplementation(async (input, init) => {
            if (new URL(String(input)).pathname !== '/v1/auth/mtls/claim') return defaultRequest(input, init);
            return JSON.parse(String(init?.body)).provisionPlain === true
                ? json({ token }) : json({ error: 'keyed-authentication-required' }, 403);
        });

        await mountRoute();
        await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith('/setup/wizard'));
        expect(confirm).toHaveBeenCalledOnce();
        expect(claimCalls().map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
            { code: 'mtls-code', proof: 'client-held-attempt-proof' },
            ...(accepted ? [{ code: 'mtls-code', proof: 'client-held-attempt-proof', provisionPlain: true }] : []),
        ]);
        if (accepted) expect(login).toHaveBeenCalledOnce();
        else expect(login).not.toHaveBeenCalled();
    });

    it.each(['plain', 'e2ee', 'e2ee at a newer gateway', 'e2ee on a phone', 'cancel', 'unreadable', 'existing Account'] as const)('asks a new person which Account their Home should make on the browser return (%s)', async outcome => {
        const respond = request.getMockImplementation()!;
        // The saved description is revision 1 and names only the Home's own address.
        const newerGateway = outcome === 'e2ee at a newer gateway' ? 'https://certificates.example.test:9443' : null;
        request.mockImplementation(async (input, init) => {
            const url = new URL(String(input));
            if (newerGateway && url.pathname === '/v1/features' && [home.serverUrl, newerGateway].includes(url.origin)) return json({
                ...await (await respond(home.serverUrl + '/v1/features', init)).json(),
                homeConnectionDescriptor: { v: 1, revision: 2, homeServerIdentityId: 'srv_home_a',
                    canonicalServerUrl: home.serverUrl, endpoints: [{ kind: 'https', url: newerGateway }] },
            });
            if (url.origin !== home.serverUrl) return respond(input, init);
            if (url.pathname === '/v1/auth/entry') return outcome === 'unreadable' ? json({}, 503) : json({
                v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null,
                actions: [['login', 'keyless'], ['provision', 'keyed'], ['provision', 'keyless']].map(([action, mode]) => ({
                    kind: 'authenticate', methodId: 'mtls', action, mode, origin: 'home', presentation: { displayName: 'Certificate' },
                })),
            });
            if (url.pathname !== '/v1/auth/mtls/claim' || outcome === 'existing Account') return respond(input, init);
            return JSON.parse(String(init?.body)).provisionPlain === true
                ? json({ token }) : json({ error: 'keyed-authentication-required' }, 403);
        });
        const encrypted = outcome.startsWith('e2ee');
        const choose = vi.mocked(Modal.alertAsync).mockReset().mockImplementation(async (_title, _message, buttons) => {
            const chosen = encrypted ? 'welcome.chooseEncryptionEncrypted'
                : outcome === 'plain' ? 'welcome.chooseEncryptionPlain' : 'common.cancel';
            buttons?.find(({ text }) => text === chosen)?.onPress?.();
        });
        vi.mocked(Modal.confirm).mockClear();
        const openFromPhone = vi.spyOn(Linking, 'openURL').mockImplementation(async url => { leaveFor(url); });
        const previousPlatform = Platform.OS;
        if (outcome === 'e2ee on a phone') {
            Platform.OS = 'ios';
            await seedPending();
        }
        onTestFinished(() => {
            choose.mockReset();
            openFromPhone.mockRestore();
            Platform.OS = previousPlatform;
        });

        await mountRoute();
        if (encrypted) await vi.waitFor(() => expect(leaveFor).toHaveBeenCalledOnce());
        if (encrypted && outcome !== 'e2ee on a phone') expect(boundary.replace).not.toHaveBeenCalled();
        else if (outcome === 'unreadable') await vi.waitFor(() => expect(screen?.findByTestId('mtls-callback-problem') ?? null).not.toBeNull());
        else await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith('/setup/wizard'));

        const asks = outcome === 'plain' || encrypted || outcome === 'cancel';
        expect(choose).toHaveBeenCalledTimes(asks ? 1 : 0);
        if (asks) expect(choose).toHaveBeenCalledWith('welcome.certificateNoAccountTitle', 'welcome.chooseEncryptionBody', [
            expect.objectContaining({ text: 'welcome.chooseEncryptionEncrypted' }),
            expect.objectContaining({ text: 'welcome.chooseEncryptionPlain' }),
            expect.objectContaining({ text: 'common.cancel' }),
        ], expect.anything());
        expect(Modal.confirm).not.toHaveBeenCalled();
        expect(claimCalls().map(([, init]) => JSON.parse(String(init?.body)).provisionPlain === true))
            .toEqual(outcome === 'plain' ? [false, true] : [false]);
        expect(login).toHaveBeenCalledTimes(outcome === 'plain' || outcome === 'existing Account' ? 1 : 0);
        const pending = (await TokenStorage.readPendingExternalAuthContinuationState()).value;
        if (encrypted) {
            const start = new URL(leaveFor.mock.calls[0]![0]);
            expect(start.origin + start.pathname).toBe((newerGateway ?? home.serverUrl) + '/v1/auth/mtls/start');
            expect(start.searchParams.get('purpose')).toBe('mtls_account_enrollment');
            expect(pending).toMatchObject({ provider: 'mtls', intent: 'signup', returnTo: '/setup/wizard' });
            expect(pending?.proof).not.toBe('client-held-attempt-proof');
            expect(createHash('sha256').update(pending!.proof!).digest('hex')).toBe(start.searchParams.get('proofHash'));
        } else if (outcome !== 'unreadable') expect(pending).toBeNull();
    });

    it.each(['plain', 'e2ee'] as const)('keeps the saved key before finalizing new certificate enrollment (%s)', async (mode) => {
        const target = { serverId: home.id, serverUrl: home.serverUrl };
        const stored = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'earlier-account' })).toString('base64url')}.sig`,
            secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') };
        expect(await TokenStorage.setCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId }, stored)).toBe(true);
        const pending = await seedPending();
        if (mode === 'e2ee') {
            expect(await TokenStorage.setPendingExternalAuth({ ...pending, intent: 'signup' }, target)).toBe(true);
        }
        const respond = request.getMockImplementation()!;
        request.mockImplementation(async (input, init) => {
            const { pathname } = new URL(String(input));
            if (pathname === '/v1/auth/challenge') return json({
                challengeId: 'enrollment-challenge', nonce: 'nonce', audience: { origin: home.serverUrl, serverIdentityId: 'srv_home_a' },
                issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
            });
            if (pathname !== '/v1/auth/mtls/claim') return await respond(input, init);
            const body = JSON.parse(String(init?.body));
            if (body.challengeId || body.provisionPlain === true) return json({ token });
            return mode === 'e2ee'
                ? json({ success: true, pending: body.code })
                : json({ error: 'keyed-authentication-required' }, 403);
        });
        const confirm = vi.mocked(Modal.confirm);
        if (mode === 'plain') confirm.mockResolvedValueOnce(true);
        confirm.mockImplementation((title) => Promise.resolve(title !== 'settingsAccount.accountKeyReplacement.title'));
        try {
            await mountRoute();
            await vi.waitFor(() => expect(confirm).toHaveBeenCalledWith('settingsAccount.accountKeyReplacement.title', expect.anything(), expect.anything()));
            expect(claimCalls()).toHaveLength(1);
            await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith('/setup/wizard'));
            const current = await TokenStorage.getCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId });
            expect(current?.token === stored.token && 'secret' in current && current.secret === stored.secret).toBe(true);
        } finally {
            confirm.mockReset();
        }
    });

    it('goes back to where the person started when they keep the key this certificate sign-in would replace', async () => {
        const stored = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'earlier-account' })).toString('base64url')}.sig`,
            secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') };
        expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, stored)).toBe(true);
        vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
        await mountRoute();
        await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith('/setup/wizard'));
        await expect(login.mock.results[0]?.value).resolves.toEqual({ kind: 'kept' });
        expect(await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: home.id })).toEqual(stored);
        expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toBeNull();
        expect(getActiveServerUrl()).toBe('https://other.example.test');
    });
    it('claims at the address the person kept and signs in to the same Home', async () => {
        const kept = 'https://kept.example.test';
        await adoptHomeProfile({ descriptor: { serverUrl: home.serverUrl, canonicalServerUrl: home.serverUrl, homeServerIdentityId: 'srv_home_a' },
            source: 'manual', addressSelection: { serverIdentityId: 'srv_home_a', enteredUrl: kept, canonicalServerUrl: home.serverUrl, useCanonical: false } });
        const answer = request.getMockImplementation()!;
        const asked: string[] = [];
        request.mockImplementation(async (input, init) => {
            const url = new URL(String(input));
            asked.push(url.origin + url.pathname);
            return await answer(url.origin === kept ? home.serverUrl + url.pathname + url.search : input, init);
        });
        await mountRoute();
        await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith('/setup/wizard'));
        expect(asked.filter((url) => url.endsWith('/v1/auth/mtls/claim'))).toEqual([`${kept}/v1/auth/mtls/claim`]);
        expect(await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: home.id })).toEqual({ token });
        expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toBeNull();
    });
    it('reports an unconfirmed address when another Home answers for the saved certificate target', async () => {
        const kept = 'http://kept-home.localhost:3033';
        await adoptHomeProfile({
            descriptor: { serverUrl: home.serverUrl, canonicalServerUrl: home.serverUrl, homeServerIdentityId: 'srv_home_a' },
            source: 'manual',
            addressSelection: { serverIdentityId: 'srv_home_a', enteredUrl: kept, canonicalServerUrl: home.serverUrl, useCanonical: false },
        });
        const pending = await seedPending();
        const answer = request.getMockImplementation()!;
        const keptPaths: string[] = [];
        request.mockImplementation(async (input, init) => {
            const url = new URL(String(input));
            if (url.origin !== kept) return await answer(input, init);
            keptPaths.push(url.pathname);
            return json(createRootLayoutFeaturesResponse({
                capabilities: { serverIdentity: { serverIdentityId: 'srv_another_home' }, server: { canonicalServerUrl: home.serverUrl } },
            }));
        });

        await mountRoute();
        await assertRefused('/setup/wizard', pending);
        expect(claimCalls()).toHaveLength(0);
        expect([...new Set(keptPaths)]).toEqual(['/v1/features']);
        expect(screen?.getTextContent()).toContain('errors.homeAddressMismatchTitle');
        expect(screen?.getTextContent()).toContain('errors.homeIdentityMismatch(home=Fathom Studio)');
    });
    it.each([
        { scenario: 'keeps the approved gateway', changedAddress: null },
        { scenario: 'refuses a different path on the same gateway', changedAddress: 'https://127.0.0.1:8443/other' },
        { scenario: 'refuses a foreign Home address', changedAddress: 'https://foreign.example.test/a' },
        { scenario: 'refuses another name for the same computer', changedAddress: 'https://localhost:8443/a' },
    ])('$scenario after reloading the cross-origin enrollment callback', async ({ changedAddress }) => {
        await TokenStorage.clearPendingExternalAuth({ serverId: home.id, serverUrl: home.serverUrl });
        const own = 'https://127.0.0.1:8443';
        const entered = own + '/a';
        const identity = 'srv_gateway_enrollment';
        const saveHome = (reported: string, selected: string) => adoptHomeProfile({
            descriptor: { serverUrl: reported, canonicalServerUrl: reported, homeServerIdentityId: identity },
            source: 'manual',
            addressSelection: { serverIdentityId: identity, enteredUrl: selected, canonicalServerUrl: reported, useCanonical: false },
        });
        home = await saveHome(own, entered);
        const saved = { kind: 'saved_profile', profileRef: home.id } as const;
        const action = { id: 'provision', mode: 'keyed' } as const;
        const method = {
            method: { id: 'mtls', enabledActions: [action] }, action, execution: { kind: 'mtls' },
            authority: { purpose: 'home', target: saved }, intendedHome: saved,
        } satisfies WelcomeAuthenticationMethod;
        const app = 'https://app.example.test';
        const assign = vi.fn<(url: string) => void>();
        const location = { origin: app, pathname: '/', search: '?server=' + encodeURIComponent(entered), assign };
        const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
        const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
        Object.defineProperty(globalThis, 'location', { configurable: true, value: location });
        Object.defineProperty(globalThis, 'window', { configurable: true, value: { ...globalThis.window, location, localStorage: globalThis.localStorage } });
        try {
            const { executeHomeAuthentication } = await import('@/auth/flows/executeHomeAuthentication');
            await expect(executeHomeAuthentication({
                request: method, loginWithCredentials: vi.fn(), returnTo: '/setup/wizard',
            })).resolves.toEqual({ kind: 'handled' });
            expect(assign).toHaveBeenCalledOnce();
            const start = new URL(assign.mock.calls[0]![0]);
            expect(start.origin + start.pathname).toBe(entered + '/v1/auth/mtls/start');
            expect(start.searchParams.get('purpose')).toBe('mtls_account_enrollment');
            const returnTo = new URL(start.searchParams.get('returnTo')!);
            expect(returnTo.href).toBe(app + '/mtls');

            if (changedAddress) {
                const changed = await saveHome(changedAddress, changedAddress);
                expect(changed.id).toBe(home.id);
                expect(changed.serverUrl).toBe(changedAddress);
            }
            // The browser leaves the app and returns to a new page without the launch query.
            location.pathname = returnTo.pathname;
            location.search = '?code=' + boundary.params.code;
            resetServerProfilesRuntimeForTests({ preserveGenerations: true });

            const claimUrls: string[] = [];
            const respond = request.getMockImplementation()!;
            request.mockImplementation(async (input, init) => {
                const url = new URL(String(input));
                if (url.pathname.endsWith('/v1/auth/mtls/claim')) {
                    claimUrls.push(url.origin + url.pathname);
                    // The claim is the trust boundary. No recovery key can be issued for this account.
                    return json({ error: 'restore-required' }, 409);
                }
                if (url.pathname.endsWith('/v1/features')) {
                    return json(createRootLayoutFeaturesResponse({
                        capabilities: { serverIdentity: { serverIdentityId: identity }, server: { canonicalServerUrl: own } },
                    }));
                }
                return await respond(input, init);
            });
            await mountRoute();
            await vi.waitFor(() => expect(
                Boolean(screen?.findByTestId('mtls-callback-problem')) || boundary.replace.mock.calls.length > 0,
            ).toBe(true));
            if (changedAddress) {
                expect(claimUrls).toEqual([]);
                expect(screen?.getTextContent()).toContain('errors.homeAddressNotConfirmed');
                expect(boundary.replace).not.toHaveBeenCalled();
                expect(login).not.toHaveBeenCalled();
            } else {
                expect(claimUrls).toEqual([entered + '/v1/auth/mtls/claim']);
                expect(boundary.replace).toHaveBeenCalledWith('/restore?returnTo=%2Fsetup%2Fwizard&reason=certificate_verified');
                expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toBeNull();
            }
        } finally {
            if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation);
            else Reflect.deleteProperty(globalThis, 'location');
            if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
            else Reflect.deleteProperty(globalThis, 'window');
        }
    });
    it('finishes certificate sign-in when the Home takes longer than 15 seconds to answer', async () => {
        const release = createDeferred<void>();
        claimGate = release.promise;
        const mounting = mountRoute();
        try {
            await vi.waitFor(() => expect(claimCalls()).toHaveLength(1));
            await wait(16_000);
            expect(claimCalls()[0]?.[1]?.signal?.aborted).toBe(false);
            expect(boundary.replace).not.toHaveBeenCalled();
        } finally {
            release.resolve();
            await mounting;
        }
        await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith('/setup/wizard'));
        expect(await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: home.id })).toEqual({ token });
        expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toBeNull();
        expect(claimCalls()).toHaveLength(1);
    });
    it('carries the Home’s certificate refusal to the shared problem state', async () => {
        claimResponse = { error: 'account-disabled' };
        claimStatus = 403;
        await mountRoute();
        await vi.waitFor(() => expect(screen?.findByTestId('mtls-callback-problem') ?? null).not.toBeNull());
        expect(screen?.getTextContent()).toContain('welcome.homeSignInRefusedTitle');
        expect(screen?.getTextContent()).toContain('errors.accountDisabled');
        expect(login).not.toHaveBeenCalled();
        expect(boundary.replace).not.toHaveBeenCalled();
        expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toBeNull();
    });
    it.each(['request', 'response body'])('shows an unreachable Home after a network failure in the claim %s', async (step) => {
        const pending = (await TokenStorage.readPendingExternalAuthContinuationState()).value;
        expect(pending).not.toBeNull();
        const answer = request.getMockImplementation();
        request.mockImplementation(async (input, init) => {
            if (new URL(String(input)).pathname === '/v1/auth/mtls/claim') {
                const error = new TypeError('Failed to fetch');
                if (step === 'request') throw error;
                return new Response(new ReadableStream({ start: controller => controller.error(error) }));
            }
            if (!answer) throw new Error('Missing fixture Home');
            return answer(input, init);
        });
        await mountRoute();
        await vi.waitFor(() => expect(screen?.findByTestId('mtls-callback-problem') ?? null).not.toBeNull());
        expect(screen?.getTextContent()).toContain('welcome.homeUnreachableTitle(home=Fathom Studio)');
        expect(screen?.getTextContent()).toContain('connectedServices.errors.accountAuthenticationUnavailable');
        expect(claimCalls()).toHaveLength(1);
        expect(boundary.replace).not.toHaveBeenCalled();
        expect(login).not.toHaveBeenCalled();
        expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toEqual(pending);
    });

    it.each([
        [401, 'invalid-code', 'welcome.certificateLinkSpentTitle', 'connectedServices.errors.accountAuthenticationRestartRequired'],
        [404, 'Not found', 'welcome.certificateOffTitle', 'welcome.certificateOffBody'],
        [403, 'e2ee-required', 'settingsAccount.requireE2eeNeedsEncryptionTitle', 'settingsAccount.encryptionRequiredByHome'],
        [403, 'terms_acceptance_required', 'settings.termsOfService', 'settingsAccount.nativePassword.cloudTermsRequired'],
        [403, 'not-eligible', 'welcome.signInWithCertificate', 'welcome.certificateAccountNotEligibleBody'],
        [503, 'unavailable', 'welcome.homeUnreachableTitle(home=Fathom Studio)', 'connectedServices.errors.accountAuthenticationUnavailable'],
        [500, 'unexpected', 'settingsAccount.accountServiceOAuth.errors.notFinished.title', 'settingsAccount.accountServiceOAuth.errors.notFinished.body'],
    ])('presents the certificate claim outcome for HTTP %i %s', async (status, error, title, body) => {
        claimStatus = status;
        claimResponse = { error };
        const pending = status === 503 ? await seedPending() : undefined;
        await mountRoute();
        await assertRefused('/setup/wizard', pending);
        expect(screen?.getTextContent()).toContain(title);
        expect(screen?.getTextContent()).toContain(body);
        expect(claimCalls()).toHaveLength(1);
    });

    it.each([
        { returnTo: '/session/session-to-open?jumpTo=message%2B1#latest', keep: true },
        { returnTo: '/discussions/new?draftId=00000000-0000-4000-8000-000000000904&sourceSurface=discussions', keep: true },
        { returnTo: '/', keep: false },
    ])('restores on the original Home with initiating destination $returnTo', async ({ returnTo, keep }) => {
        expect(await TokenStorage.setPendingExternalAuth({ ...await seedPending(), returnTo },
            { serverId: home.id, serverUrl: home.serverUrl })).toBe(true);
        claimStatus = 409;
        claimResponse = { error: 'restore-required' };
        boundary.params.returnTo = 'https://elsewhere.example.test/';
        await mountRoute();
        const restoreHref = keep ? '/restore?returnTo=' + encodeURIComponent(returnTo) + '&reason=certificate_verified' : '/restore?reason=certificate_verified';
        await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith(restoreHref));
        expect(getActiveServerUrl()).toBe(home.serverUrl);
        expect(claimCalls()).toHaveLength(1);
        expect(login).not.toHaveBeenCalled();
        expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toBeNull();
    });

    it('checks the bound enrollment claim before attempting key setup and opens restore for an existing Account', async () => {
        const pending = { ...await seedPending(), intent: 'signup' as const, proof: 'initiating-app-enrollment-proof' };
        expect(await TokenStorage.setPendingExternalAuth(pending, { serverId: home.id, serverUrl: home.serverUrl })).toBe(true);
        claimStatus = 409;
        claimResponse = { error: 'restore-required' };

        await mountRoute();
        await vi.waitFor(() => expect(claimCalls()).toHaveLength(1));
        expect(JSON.parse(String(claimCalls()[0]?.[1]?.body))).toEqual({
            purpose: 'mtls_account_enrollment', code: 'mtls-code', proof: pending.proof,
        });
        await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith('/restore?returnTo=%2Fsetup%2Fwizard&reason=certificate_verified'));
        expect(request.mock.calls.some(([url]) => new URL(String(url)).pathname === '/v1/auth/challenge')).toBe(false);
        expect(login).not.toHaveBeenCalled();
        expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toBeNull();
    });

    it('asks before enrolling a first key that would also join a Team', async () => {
        const pending = await seedPending(true);
        expect(await TokenStorage.setPendingExternalAuth({
            ...pending, intent: 'signup', serverId: 'srv_home_a',
            teamContinuation: { ...pending.teamContinuation!, homeServerIdentityId: 'srv_home_a' },
        }, { serverId: 'srv_home_a', serverUrl: home.serverUrl })).toBe(true);
        claimResponse = { success: true, pending: boundary.params.code, teamInvitation: true };
        const confirm = vi.mocked(Modal.confirm);
        const defaultConfirm = confirm.getMockImplementation();
        confirm.mockResolvedValue(false);
        try {
            await mountRoute();

            await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
            expect(confirm.mock.calls[0]?.[2]).toMatchObject({ confirmText: 'teams.join.createAccountAndJoin', signal: expect.any(AbortSignal) });
            await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith('/teams/team-1/sign-in?target=srv_home_a'));
            expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toBeNull();
            expect(claimCalls()).toHaveLength(1);
            expect(request.mock.calls.some(([url]) => new URL(String(url)).pathname === '/v1/auth/challenge')).toBe(false);
            expect(login).not.toHaveBeenCalled();
        } finally {
            confirm.mockReset();
            if (defaultConfirm) confirm.mockImplementation(defaultConfirm);
        }
    });

    it.each(['direct sign-in', 'browser return'] as const)(
        'offers the key for an enrolled Account when credential storage fails (%s)',
        async (host) => {
            const direct = host !== 'browser return';
            const target = { serverId: home.id, serverUrl: home.serverUrl };
            expect(await TokenStorage.setPendingExternalAuth({ ...await seedPending(), intent: 'signup' }, target)).toBe(true);
            const respond = request.getMockImplementation()!;
            const registeredKeys: string[] = [];
            request.mockImplementation(async (input, init) => {
                const { pathname } = new URL(String(input));
                if (pathname === '/v1/auth/mtls') return json({ success: true, pending: boundary.params.code });
                if (pathname === '/v1/auth/challenge') return json({
                    challengeId: 'enrollment-challenge', nonce: 'nonce', audience: { origin: home.serverUrl, serverIdentityId: 'srv_home_a' },
                    issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                });
                if (pathname === '/v1/auth/mtls/claim') {
                    const body = JSON.parse(String(init?.body));
                    if (!direct && !body.challengeId) return json({ success: true, pending: body.code });
                    registeredKeys.push(body.publicKey);
                    return json({ success: true, token });
                }
                return await respond(input, init);
            });

            // Refuse the new Account's device-local credential write. Other browser storage remains available.
            const write = browser.setItemMock.getMockImplementation()!;
            browser.setItemMock.mockImplementation((key, raw) => {
                if (raw.includes(token)) throw new Error('Browser credential write failed');
                write(key, raw);
            });

            const { SecretKeyBackupModal } = await import('@/components/account/SecretKeyBackupModal');
            let keyMatchesAccount = false;
            let presentedSecret: Uint8Array | undefined;
            let defer: (() => unknown) | undefined;
            vi.mocked(Modal.show).mockImplementationOnce((modal) => {
                if (modal.component === SecretKeyBackupModal && modal.props?.secret instanceof Uint8Array) {
                    presentedSecret = modal.props.secret;
                    keyMatchesAccount = encodeBase64(deriveAccountSigningPublicKey(presentedSecret)) === registeredKeys[0];
                    defer = modal.props.onDefer;
                }
                return 'enrollment-recovery';
            });

            const onAuthenticated = vi.fn();
            const onProvisioned = vi.fn();
            const directFinished = vi.fn();
            let finishDirect: Promise<unknown> | undefined;
            const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
            if (direct) {
                Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: home.serverUrl } });
                const auth = await mountAuth();
                const { executeHomeAuthentication } = await import('@/auth/flows/executeHomeAuthentication');
                const saved = { kind: 'saved_profile', profileRef: home.id } as const;
                const action = { id: 'provision', mode: 'keyed' } as const;
                const method = {
                    method: { id: 'mtls', enabledActions: [action] }, action, execution: { kind: 'mtls' },
                    authority: { purpose: 'home', target: saved }, intendedHome: saved,
                } satisfies WelcomeAuthenticationMethod;
                finishDirect = executeHomeAuthentication({
                    request: method, loginWithCredentials: auth.loginWithCredentials, returnTo: '/setup/wizard',
                    onAuthenticated, onProvisioned,
                }).then(directFinished);
            } else {
                await mountRoute();
            }
            try {
                await vi.waitFor(() => expect(login).toHaveBeenCalledOnce());
                await expect(login.mock.results[0]?.value).rejects.toThrow('Failed to save credentials');
                await vi.waitFor(() => expect(
                    presentedSecret !== undefined || directFinished.mock.calls.length > 0
                    || screen?.findByTestId('mtls-callback-problem') != null,
                ).toBe(true));
                expect(presentedSecret !== undefined).toBe(true);
                expect(keyMatchesAccount).toBe(true);
                expect(directFinished).not.toHaveBeenCalled();
                expect(screen?.findByTestId('mtls-callback-problem') ?? null).toBeNull();
                // Nothing on this device could show the key later: only a confirmed discard closes it.
                vi.mocked(Modal.confirm).mockResolvedValueOnce(false);
                await act(async () => { expect(await defer?.()).toBe(false); });
                expect(keyMatchesAccount && presentedSecret?.some((byte) => byte !== 0)).toBe(true);
                expect(directFinished).not.toHaveBeenCalled();
            } finally {
                vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
                await act(async () => { await defer?.(); await finishDirect; });
                if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation);
                else Reflect.deleteProperty(globalThis, 'location');
            }

            if (direct) expect(directFinished).toHaveBeenCalledWith({ kind: 'certificate_failed', reason: 'request_failed' });
            else await vi.waitFor(() => expect(screen?.findByTestId('mtls-callback-problem') ?? null).not.toBeNull());
            expect(presentedSecret?.every((byte) => byte === 0)).toBe(true);
            expect(registeredKeys).toHaveLength(1);
            expect(claimCalls()).toHaveLength(direct ? 1 : 2);
            expect(onAuthenticated).not.toHaveBeenCalled();
            expect(onProvisioned).not.toHaveBeenCalled();
            expect(boundary.replace).not.toHaveBeenCalled();
            expect(getCurrentAuth()?.credentials).toBeNull();
            expect(await TokenStorage.getCredentialsForServerUrl(home.serverUrl, target)).toBeNull();
        },
    );

    it.each(['invitation write refused', 'attempt replaced', 'page left'] as const)(
        'offers the confirmed encrypted Account key while its paid seat waits (%s)',
        async (interruption) => {
            const target = { serverId: 'srv_home_a', serverUrl: home.serverUrl };
            const pending = await seedPending(true);
            const signup = { ...pending, ...target, intent: 'signup' as const,
                teamContinuation: { ...pending.teamContinuation!, homeServerIdentityId: target.serverId } };
            expect(await TokenStorage.setPendingExternalAuth(signup, target)).toBe(true);
            vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
            const committed = vi.fn();
            const releaseAnswer = createDeferred<void>();
            const invitation = { v: 1, kind: 'post_auth_invitation', reference: 'mtls_claim_mtls-admission-1', teamId: 'team-1' };
            const respond = request.getMockImplementation()!;
            const registered: Array<{ publicKey: string; contentPublicKey: string; contentPublicKeySig: string }> = [];
            request.mockImplementation(async (input, init) => {
                const { pathname } = new URL(String(input));
                if (pathname === '/v1/auth/challenge') return json({
                    challengeId: 'enrollment-challenge', nonce: 'nonce', audience: { origin: home.serverUrl, serverIdentityId: target.serverId },
                    issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                });
                if (pathname === '/v1/auth/mtls/claim') {
                    const body = JSON.parse(String(init?.body));
                    if (!body.challengeId) return json({ success: true, pending: body.code, teamInvitation: true });
                    registered.push(body);
                    committed();
                    await releaseAnswer.promise;
                    return json({ success: true, token, teamId: null, teamInvitationContinuation: invitation });
                }
                return await respond(input, init);
            });
            const write = browser.setItemMock.getMockImplementation()!;
            const refusedWrite = vi.fn();
            if (interruption === 'invitation write refused') {
                browser.setItemMock.mockImplementation((key, raw) => {
                    if (raw.includes('"postAuthInvitation"') && raw.includes(invitation.reference)) {
                        refusedWrite();
                        throw new Error('Browser invitation write failed');
                    }
                    write(key, raw);
                });
            }
            const { SecretKeyBackupModal } = await import('@/components/account/SecretKeyBackupModal');
            await mountRoute();
            const replacement = { ...signup, proof: 'replacement-attempt-proof' };
            try {
                await vi.waitFor(() => expect(committed).toHaveBeenCalledOnce());
                expect(Modal.show).not.toHaveBeenCalled();
                if (interruption === 'attempt replaced') {
                    expect(await TokenStorage.setPendingExternalAuth(replacement, target)).toBe(true);
                }
                if (interruption === 'page left') {
                    await screen!.unmount();
                    screen = undefined;
                }
            } finally {
                await act(async () => { releaseAnswer.resolve(); });
            }

            if (interruption === 'invitation write refused') await vi.waitFor(() => expect(refusedWrite).toHaveBeenCalled());
            await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledOnce());
            const modal = vi.mocked(Modal.show).mock.calls[0]![0];
            expect(modal.component).toBe(SecretKeyBackupModal);
            const backup = modal.props as React.ComponentProps<typeof SecretKeyBackupModal>;
            const secret = backup.secret as Uint8Array;
            expect(registered).toHaveLength(1);
            expect(registered[0]).toMatchObject({
                publicKey: encodeBase64(deriveAccountSigningPublicKey(secret)),
                ...await buildContentKeyBinding(secret),
            });
            await act(async () => { await backup.onSaved!(); });
            expect(Modal.show).toHaveBeenCalledOnce();
            expect(secret.every(byte => byte === 0)).toBe(true);
            expect(login).not.toHaveBeenCalled();
            expect(boundary.replace).not.toHaveBeenCalled();
            expect(await TokenStorage.getCredentialsForServerUrl(home.serverUrl, target)).toBeNull();
            if (interruption === 'attempt replaced') {
                expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toEqual(replacement);
            }
        },
    );

    it('returns to the known Team after recovering an Account with its new key', async () => {
        const target = { serverId: 'srv_home_a', serverUrl: home.serverUrl };
        const pending = await seedPending(true);
        expect(await TokenStorage.setPendingExternalAuth({
            ...pending, ...target, intent: 'signup',
            teamContinuation: { ...pending.teamContinuation!, homeServerIdentityId: target.serverId },
        }, target)).toBe(true);
        vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
        const respond = request.getMockImplementation()!;
        let enrolledPublicKey: string | undefined;
        request.mockImplementation(async (input, init) => {
            const { pathname } = new URL(String(input));
            if (pathname === '/v1/auth/challenge') return json({
                challengeId: 'enrollment-challenge', nonce: 'nonce', audience: { origin: home.serverUrl, serverIdentityId: target.serverId },
                issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
            });
            if (pathname === '/v1/auth/mtls/claim') {
                const body = JSON.parse(String(init?.body));
                if (!body.challengeId) return json({ success: true, pending: body.code, teamInvitation: true });
                enrolledPublicKey = body.publicKey;
                throw new TypeError('Network request failed');
            }
            if (pathname === '/v1/auth') {
                const { publicKey } = JSON.parse(String(init?.body));
                return enrolledPublicKey && publicKey === enrolledPublicKey
                    ? json({ success: true, token })
                    : json({ error: 'account-not-found' }, 401);
            }
            return await respond(input, init);
        });
        const { SecretKeyBackupModal } = await import('@/components/account/SecretKeyBackupModal');

        await mountRoute();
        await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledOnce());
        const modal = vi.mocked(Modal.show).mock.calls[0]![0];
        expect(modal.component).toBe(SecretKeyBackupModal);
        const backup = modal.props as React.ComponentProps<typeof SecretKeyBackupModal>;
        await act(async () => { await backup.onSaved!(); });
        await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith('/teams/team-1/sign-in?target=srv_home_a'));
        expect(await TokenStorage.getCredentialsForServerUrl(home.serverUrl, target)).toMatchObject({ token, secret: expect.any(String) });
        expect(claimCalls()).toHaveLength(2);
        expect(request.mock.calls.some(([url]) => new URL(String(url)).pathname.includes('/join'))).toBe(false);
        expect(Modal.alert).not.toHaveBeenCalled();
    });

    it('returns to its starting page after declining hosted terms during certificate signup', async () => {
        const { HAPPIER_CLOUD_ORIGIN } = await import('@happier-dev/cli-common/happierCloud');
        home = await adoptHomeProfile({ descriptor: { serverUrl: HAPPIER_CLOUD_ORIGIN, canonicalServerUrl: HAPPIER_CLOUD_ORIGIN,
            homeServerIdentityId: 'srv_cloud_terms' }, source: 'manual' });
        homes.push(home);
        const pending = await seedPending();
        expect(await TokenStorage.setPendingExternalAuth({ ...pending, intent: 'signup' },
            { serverId: home.id, serverUrl: home.serverUrl })).toBe(true);
        claimResponse = { success: true, pending: boundary.params.code };
        vi.mocked(Modal.show).mockImplementationOnce((modal) => {
            modal.onRequestClose?.();
            return 'hosted-terms-modal';
        });

        await mountRoute();
        await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledOnce());
        expect(claimCalls()).toHaveLength(1);
        expect(request.mock.calls.some(([url]) => new URL(String(url)).pathname === '/v1/auth/challenge')).toBe(false);
        expect(login).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith('/setup/wizard'));
        expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toBeNull();
    });

    it('checks a lost enrollment answer at the address the person kept without asking about the Home’s own address', async () => {
        const kept = 'https://kept.example.test';
        await adoptHomeProfile({ descriptor: { serverUrl: home.serverUrl, canonicalServerUrl: home.serverUrl, homeServerIdentityId: 'srv_home_a' },
            source: 'manual', addressSelection: { serverIdentityId: 'srv_home_a', enteredUrl: kept, canonicalServerUrl: home.serverUrl, useCanonical: false } });
        expect(await TokenStorage.setPendingExternalAuth({ ...await seedPending(), intent: 'signup' },
            { serverId: home.id, serverUrl: home.serverUrl })).toBe(true);
        const answer = request.getMockImplementation()!;
        const keySignIns: string[] = [];
        request.mockImplementation(async (input, init) => {
            const url = new URL(String(input));
            const body = init?.body ? JSON.parse(String(init.body)) : {};
            if (url.pathname === '/v1/auth/challenge') return json({
                challengeId: 'enrollment-challenge', nonce: 'nonce', audience: { origin: home.serverUrl, serverIdentityId: 'srv_home_a' },
                issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
            });
            if (url.pathname === '/v1/auth/mtls/claim') {
                if (!body.challengeId) return json({ success: true, pending: body.code });
                throw new TypeError('Network request failed');
            }
            if (url.pathname === '/v1/auth') {
                keySignIns.push(url.origin);
                return json({ error: 'account-not-found' }, 401);
            }
            return await answer(url.origin === kept ? home.serverUrl + url.pathname + url.search : input, init);
        });
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
        await mountRoute();
        await vi.waitFor(() => expect(confirm.mock.calls.length + keySignIns.length).toBeGreaterThan(0));
        expect(confirm).not.toHaveBeenCalled();
        expect(keySignIns).toEqual([kept]);
        await vi.waitFor(() => expect(screen?.findByTestId('mtls-callback-problem') ?? null).not.toBeNull());
    });

    it.each([
        ['this device turned private connections off', 'standard_only', 'connectedServices.errors.accountAuthenticationUnavailable'],
        ['a browser has no relay to it', 'automatic', 'connect.browserHomeUnreachable'],
    ] as const)('shows the named Home as unreachable when %s', async (_name, homeApplicationCarrierEligibility, body) => {
        // A browser carries private connections in a SharedWorker; the test runtime has none.
        if (homeApplicationCarrierEligibility === 'automatic') {
            Object.defineProperty(globalThis, 'SharedWorker', { configurable: true, value: function SharedWorkerStub() {} });
            onTestFinished(() => { Reflect.deleteProperty(globalThis, 'SharedWorker'); });
        }
        const fixture = createDirectoryHttpFixture();
        const homeIdentity = 'srv_home_a';
        await adoptHomeProfile({ descriptor: { ...fixture.home.connectionDescriptor,
            homeServerIdentityId: homeIdentity, canonicalServerUrl: home.serverUrl,
            revision: fixture.home.connectionDescriptor.revision + 1,
            endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }],
        }, source: 'account-directory', descriptorAuthority: 'current_connection_observation' });
        storage.setState(state => ({ localSettings: { ...state.localSettings, homeApplicationCarrierEligibility } }));
        const target = { serverId: homeIdentity, serverUrl: home.serverUrl };
        expect(await TokenStorage.setPendingExternalAuth({ provider: 'mtls', ...target, returnTo: '/setup/wizard', proof: 'client-held-attempt-proof', accountContinuation: {
            endpoint: fixture.service.endpointUrl, canonicalServerUrl: fixture.service.endpointUrl,
            serverIdentityId: fixture.service.serverIdentityId, homeServerIdentityId: homeIdentity,
            entryIntent: { kind: 'enter', target: { kind: 'explicit', homeServerIdentityId: homeIdentity } },
            returnTo: '/setup/wizard', credentialTokenDigest: 'A'.repeat(43),
        } }, target)).toBe(true);
        await mountRoute();
        await vi.waitFor(() => expect(screen?.findByTestId('mtls-callback-problem') ?? null).not.toBeNull());
        expect(screen?.getTextContent()).toContain('welcome.homeUnreachableTitle(home=Fathom Studio)');
        expect(screen?.getTextContent()).toContain(body);
        expect(claimCalls()).toHaveLength(0);
        expect(login).not.toHaveBeenCalled();
    });

    it('refuses a restore redirect and only offers Go to Home without a pending sign-in', async () => {
        expect(await TokenStorage.clearPendingExternalAuth({ serverId: home.id, serverUrl: home.serverUrl })).toBe(true);
        boundary.params.code = '';
        boundary.params.error = 'restore_required';
        await mountRoute();
        expect(boundary.replace).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(screen?.findByTestId('mtls-callback-problem') ?? null).not.toBeNull());
        expect(screen?.getTextContent()).toContain('terminal.invalidConnectionLink');
        expect(screen?.findByTestId('mtls-callback-retry')).toBeNull();
        await screen?.pressByTestIdAsync('mtls-callback-go-home');
        expect(boundary.replace).toHaveBeenCalledWith('/');
        expect(claimCalls()).toHaveLength(0);
    });

    it('keeps an unbound callback from issuing an Account claim', async () => {
        const { proof: _proof, ...pending } = await seedPending();
        expect(await TokenStorage.setPendingExternalAuth(pending, { serverId: home.id, serverUrl: home.serverUrl })).toBe(true);
        await mountRoute();
        await vi.waitFor(() => expect(screen?.findByTestId('mtls-callback-problem') ?? null).not.toBeNull());
        expect(claimCalls()).toHaveLength(0);
        expect(login).not.toHaveBeenCalled();
    });

    it('preserves the initiator’s bound attempt on an unsigned browser refusal', async () => {
        const pending = { ...await seedPending(), proof: 'client-held-attempt-proof' };
        expect(await TokenStorage.setPendingExternalAuth(pending, { serverId: home.id, serverUrl: home.serverUrl })).toBe(true);
        boundary.params.code = '';
        boundary.params.error = 'account-disabled';
        await mountRoute();
        await assertRefused('/setup/wizard', pending);
        expect(claimCalls()).toHaveLength(0);
    });

    it.each([
        ['mtls-required', 'homesJourneys.certificate.requiredTitle', false],
        ['not-eligible', 'homesJourneys.certificate.rejectedTitle', false],
        ['invalid-code', 'welcome.certificateLinkSpentTitle', false],
        ['method-off', 'welcome.certificateOffTitle', false],
        ['different-home', 'errors.homeIdentityMismatch(home=Fathom Studio)', false],
        // A refusal carries no admission reference, and a Team sign-in must still hear why.
        ['mtls-required', 'homesJourneys.certificate.requiredTitle', true],
    ])('says why the Home sent the browser back with %s', async (error, title, team) => {
        const pending = await seedPending(team);
        boundary.params = { code: '', admissionReference: undefined, error };
        await mountRoute();
        await vi.waitFor(() => expect(screen?.getTextContent()).toContain(title));
        await assertRefused(team ? teamReturn() : '/setup/wizard', pending);
        expect(claimCalls()).toHaveLength(0);
    });

    it('says that another Home answered when the saved Home has no name', async () => {
        await TokenStorage.clearPendingExternalAuth({ serverId: home.id, serverUrl: home.serverUrl });
        home = homes.find(({ serverUrl }) => serverUrl === 'https://other.example.test')!;
        const pending = await seedPending();
        boundary.params = { code: '', admissionReference: undefined, error: 'different-home' };
        await mountRoute();
        await vi.waitFor(() => expect(screen?.getTextContent()).toContain('errors.homeAddressMismatchTitle'));
        expect(screen?.getTextContent()).toContain('errors.homeIdentityMismatch(home=other.example.test)');
        await assertRefused('/setup/wizard', pending);
    });

    it('rejects an unexpected Team admission reference on an ordinary Home callback', async () => {
        const pending = await seedPending();
        boundary.params.admissionReference = 'mtls-admission-1';
        await mountRoute();
        await assertRefused('/setup/wizard', pending);
        expect(screen?.getTextContent()).toContain('terminal.invalidConnectionLink');
        expect(claimCalls()).toHaveLength(0);
    });
    it('claims and completes the exact Team mTLS continuation', async () => {
        await seedPending(true);
        claimResponse = { token, teamId: 'team-1' };
        await mountRoute();
        await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith(teamReturn()));
        expect(JSON.parse(String(claimCalls()[0]?.[1]?.body))).toEqual({ code: 'mtls-code', proof: 'client-held-attempt-proof', admissionReference: 'mtls-admission-1' });
        expect(login).toHaveBeenCalledWith({ token }, { signInMethodId: 'mtls', target: { serverId: home.id, serverUrl: home.serverUrl } });
        expect(await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: home.id })).toEqual({ token });
        expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toBeNull();
    });

    it.each(['a cancelled attempt', 'an Account changed before return', 'an Account changed during claim'] as const)(
        'keeps the pending certificate connection after %s',
        async scenario => {
            const target = { serverId: home.id, serverUrl: home.serverUrl };
            const original = { token };
            const other = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'other-account' })).toString('base64url')}.sig` };
            const replaceAccount = async () => {
                expect(await TokenStorage.removeCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId })).toBe(true);
                expect(await TokenStorage.setCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId }, other)).toBe(true);
            };
            expect(await TokenStorage.setCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId }, original)).toBe(true);
            const saved = { kind: 'saved_profile', profileRef: home.id } as const;
            const action = { id: 'connect', mode: 'keyed' } as const;
            const method = {
                method: { id: 'mtls', enabledActions: [action] }, action, execution: { kind: 'mtls' },
                authority: { purpose: 'home', target: saved }, intendedHome: saved,
            } satisfies WelcomeAuthenticationMethod;
            const location = { origin: 'https://app.example.test', pathname: '/', search: '', assign: vi.fn() };
            const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
            const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
            Object.defineProperty(globalThis, 'location', { configurable: true, value: location });
            Object.defineProperty(globalThis, 'window', { configurable: true, value: { ...globalThis.window, location, localStorage: globalThis.localStorage } });
            const respond = request.getMockImplementation()!;
            const started: { proofHash: string; authorization: string | null }[] = [];
            const releaseClaim = createDeferred<void>();
            const delayedClaim = scenario === 'an Account changed during claim';
            if (delayedClaim) {
                claimGate = releaseClaim.promise;
                claimStatus = 403;
                claimResponse = { error: 'identity-unavailable' };
                vi.mocked(Modal.show).mockReturnValueOnce('team-certificate-review');
            }
            request.mockImplementation(async (input, init) => {
                const url = new URL(String(input));
                const authorization = new Headers(init?.headers).get('authorization');
                if (url.pathname === '/v1/auth/mtls/start') {
                    const { proofHash } = JSON.parse(String(init?.body)) as { proofHash: string };
                    started.push({ proofHash, authorization });
                    return json({ startUrl: '/v1/auth/mtls/start?purpose=account_identity_connect&handoffReference=mtls-handoff' });
                }
                if (url.pathname === '/v1/auth/mtls') {
                    const { code, proof } = JSON.parse(String(init?.body)) as { code: string; proof: string };
                    const attempt = started[0];
                    // The returned code belongs to the first browser attempt and to the Account that started it.
                    if (code !== boundary.params.code || !attempt || attempt.authorization !== authorization
                        || createHash('sha256').update(proof).digest('hex') !== attempt.proofHash) {
                        return json({ error: 'invalid-code' }, 403);
                    }
                    return json({ success: true, pending: 'reviewed-code', intent: 'connect', identity: { displayName: 'Maya' } });
                }
                return await respond(input, init);
            });
            try {
                const { executeHomeAuthentication } = await import('@/auth/flows/executeHomeAuthentication');
                const start = () => executeHomeAuthentication({
                    request: method, loginWithCredentials: vi.fn(), returnTo: teamReturn(),
                    teamAdmission: { teamId: 'team-1', accountSelection: 'current' },
                });
                await expect(start()).resolves.toEqual({ kind: 'handled' });
                const first = (await TokenStorage.readPendingExternalAuthContinuationState()).value;
                if (!first) throw new Error('Expected the browser start to keep its pending certificate connection');
                if (scenario === 'a cancelled attempt') {
                    expect(await TokenStorage.clearPendingExternalAuth({ ...target, removeExact: first })).toBe(true);
                    await expect(start()).resolves.toEqual({ kind: 'handled' });
                    expect(started).toHaveLength(2);
                    expect(started[0]!.proofHash === started[1]!.proofHash).toBe(false);
                }
                const kept = (await TokenStorage.readPendingExternalAuthContinuationState()).value;
                expect(kept?.teamContinuation?.purpose).toBe('account_identity_connect');
                if (scenario === 'an Account changed before return') await replaceAccount();

                location.pathname = '/mtls';
                location.search = '?code=' + boundary.params.code;
                resetServerProfilesRuntimeForTests({ preserveGenerations: true });
                await mountRoute();
                if (delayedClaim) {
                    await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledOnce());
                    await act(async () => {
                        const onAnswer = vi.mocked(Modal.show).mock.calls[0]?.[0].props?.onAnswer;
                        if (typeof onAnswer !== 'function') throw new Error('Expected certificate connection review');
                        onAnswer(true);
                    });
                    await vi.waitFor(() => expect(claimCalls()).toHaveLength(1));
                    await replaceAccount();
                    releaseClaim.resolve();
                }
                await vi.waitFor(() => expect(screen?.findByTestId('mtls-callback-problem') ?? null).not.toBeNull());
                const remaining = (await TokenStorage.readPendingExternalAuthContinuationState()).value;
                expect(remaining !== null && remaining.proof === kept?.proof).toBe(true);
                expect(claimCalls()).toHaveLength(delayedClaim ? 1 : 0);
                expect(login).not.toHaveBeenCalled();
                const current = await TokenStorage.getCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId });
                expect(current?.token === (scenario === 'a cancelled attempt' ? original : other).token).toBe(true);
            } finally {
                releaseClaim.resolve();
                if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation);
                else Reflect.deleteProperty(globalThis, 'location');
                if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
                else Reflect.deleteProperty(globalThis, 'window');
            }
        },
    );

    it.each(['accepted', 'declined', 'refused', 'wrong-account', 'wrong-team'] as const)('returns to the selected Team after recovered certificate review is %s', async decision => {
        const target = { serverId: home.id, serverUrl: home.serverUrl };
        const teamDestination = '/teams/team-1/sign-in?target=srv_home_a';
        const credentials = { token, secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') };
        expect(await TokenStorage.setCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId }, credentials)).toBe(true);
        const saved = { kind: 'saved_profile', profileRef: home.id } as const;
        const action = { id: 'connect', mode: 'keyed' } as const;
        const method = {
            method: { id: 'mtls', enabledActions: [action] }, action, execution: { kind: 'mtls' },
            authority: { purpose: 'home', target: saved }, intendedHome: saved,
        } satisfies WelcomeAuthenticationMethod;
        const app = 'https://app.example.test';
        const assign = vi.fn<(url: string) => void>();
        const location = { origin: app, pathname: '/', search: '', assign };
        const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
        const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
        Object.defineProperty(globalThis, 'location', { configurable: true, value: location });
        Object.defineProperty(globalThis, 'window', { configurable: true, value: { ...globalThis.window, location, localStorage: globalThis.localStorage } });
        const respond = request.getMockImplementation()!;
        const replacement = token.replace(/[^.]*$/, 'replacement-signature');
        const wrongAccountToken = `e30.${Buffer.from(JSON.stringify({ sub: 'other-account' })).toString('base64url')}.sig`;
        const fails = decision === 'refused' || decision === 'wrong-account' || decision === 'wrong-team';
        claimResponse = decision === 'refused' ? { error: 'identity-unavailable' } : {
            success: true,
            token: decision === 'wrong-account' ? wrongAccountToken : replacement,
            teamId: decision === 'wrong-team' ? 'team-other' : 'team-1',
        };
        claimStatus = decision === 'refused' ? 403 : 200;
        let previewProof: string | undefined;
        // Hold the real review open until this person answers at the modal host.
        vi.mocked(Modal.show).mockReturnValueOnce('team-certificate-review');
        request.mockImplementation(async (input, init) => {
            const url = new URL(String(input));
            const readPost = () => {
                expect(url.origin).toBe(home.serverUrl);
                expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${credentials.token}`);
                return JSON.parse(String(init?.body));
            };
            if (url.pathname === '/v1/auth/mtls/start') {
                const body = readPost();
                expect(body).toEqual({
                    purpose: 'account_identity_connect', teamId: 'team-1', returnTo: app + '/mtls', proofHash: expect.stringMatching(/^[0-9a-f]{64}$/),
                });
                return json({ startUrl: '/v1/auth/mtls/start?purpose=account_identity_connect&handoffReference=mtls-handoff' });
            }
            if (url.pathname === '/v1/auth/mtls') {
                const body = readPost();
                expect(body).toEqual({ purpose: 'account_identity_connect', code: 'mtls-code', proof: expect.any(String) });
                previewProof = body.proof;
                return json({ success: true, pending: 'reviewed-code', intent: 'connect', identity: { displayName: 'Maya' } });
            }
            return await respond(input, init);
        });
        try {
            const { executeHomeAuthentication } = await import('@/auth/flows/executeHomeAuthentication');
            await expect(executeHomeAuthentication({
                request: method, loginWithCredentials: vi.fn(), returnTo: teamDestination,
                teamAdmission: { teamId: 'team-1', accountSelection: 'current' },
            })).resolves.toEqual({ kind: 'handled' });
            expect(assign).toHaveBeenCalledOnce();
            expect(new URL(assign.mock.calls[0]![0]).origin).toBe(home.serverUrl);
            location.pathname = '/mtls';
            location.search = '?code=' + boundary.params.code;
            resetServerProfilesRuntimeForTests({ preserveGenerations: true });

            await mountRoute();
            await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledOnce());
            const review = vi.mocked(Modal.show).mock.calls[0]?.[0];
            expect(review?.props?.review).toEqual({ kind: 'account_certificate_identity', intent: 'connect', displayName: 'Maya' });
            expect(claimCalls()).toHaveLength(0);
            await act(async () => {
                if (decision === 'declined') review?.onRequestClose?.();
                else {
                    const onAnswer = review?.props?.onAnswer;
                    if (typeof onAnswer !== 'function') throw new Error('Expected certificate connection review');
                    onAnswer(true);
                }
            });
            if (fails) {
                await vi.waitFor(() => expect(screen?.findByTestId('mtls-callback-problem')).toBeTruthy());
                expect(login).not.toHaveBeenCalled();
                await screen?.pressByTestIdAsync('mtls-callback-retry');
            }
            await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith(teamDestination));
            if (decision === 'declined') expect(claimCalls()).toHaveLength(0);
            else {
                const [, claim] = claimCalls()[0]!;
                expect(new Headers(claim?.headers).get('authorization')).toBe(`Bearer ${credentials.token}`);
                expect(JSON.parse(String(claim?.body))).toEqual({
                    code: 'reviewed-code', proof: previewProof, purpose: 'account_identity_connect',
                });
            }
            expect(await TokenStorage.getCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId }))
                .toEqual(decision === 'accepted' ? { ...credentials, token: replacement } : credentials);
            expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toBeNull();
            expect(getActiveServerUrl()).toBe('https://other.example.test');
        } finally {
            if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation);
            else Reflect.deleteProperty(globalThis, 'location');
            if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
            else Reflect.deleteProperty(globalThis, 'window');
        }
    });
    it.each(['accepted', 'declined', 'wrong-home'] as const)('recovers a native Team certificate return when %s', async decision => {
        const { executeHomeAuthentication } = await import('@/auth/flows/executeHomeAuthentication');
        const { fetchAuthEntry } = await import('@/auth/entry/authEntryClient');
        const { disposeIrohHomeTunnelRuntime, getIrohHomeTunnelRuntime } = await import('@/sync/runtime/nativeIrohTunnels/runtime');
        const previousPlatform = Platform.OS;
        const gateway = 'https://team-return-gateway.example.test:8443/happier';
        const serverId = 'srv_native_team_return';
        const endpointId = 'b'.repeat(64);
        const teamDestination = '/teams/team-1/sign-in?target=' + serverId;
        const replacement = token.replace(/[^.]*$/, 'replacement-signature');
        const credentials = { token, secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') };
        const action = { id: 'connect', mode: 'keyed' } as const;
        let profileId: string | undefined;
        const open = vi.spyOn(Linking, 'openURL').mockImplementation(async () => {});
        const respond = request.getMockImplementation()!;
        let ordinary = 'http://127.0.0.1:49162';
        let listenerIdentity = serverId;
        let preparedProofHash: string | undefined;
        const posts: Array<{ url: string; memberBearer: boolean; replacementBearer: boolean }> = [];
        const installTunnel = () => getIrohHomeTunnelRuntime({ native: {
            ensureHomeTunnel: async () => ({
                leaseId: ordinary, homeServerIdentityId: serverId, homeEndpointId: endpointId,
                runtimeOrigin: ordinary, carrier: 'iroh', observedPath: 'direct', startedAtMs: 1,
            }),
            releaseHomeTunnel: async () => {},
        } });
        request.mockImplementation(async (input, init) => {
            const url = new URL(String(input));
            const authorization = new Headers(init?.headers).get('authorization');
            const recordPost = () => {
                posts.push({ url: url.href, memberBearer: authorization === 'Bearer ' + token,
                    replacementBearer: authorization === 'Bearer ' + replacement });
                return url.origin === ordinary;
            };
            if (url.origin === ordinary && (url.pathname === '/health' || url.pathname === '/v1/auth/ping')) return json({});
            if (url.pathname === '/happier/v1/features') throw new TypeError('Network request failed');
            if (url.origin === ordinary && url.pathname === '/v1/features') {
                return json(createRootLayoutFeaturesResponse({ capabilities: {
                    serverIdentity: { serverIdentityId: listenerIdentity }, server: { canonicalServerUrl: gateway },
                } }));
            }
            if (url.pathname.endsWith('/v1/auth/mtls/start')) {
                if (!recordPost()) return json({ error: 'certificate-required' }, 400);
                preparedProofHash = JSON.parse(String(init?.body)).proofHash;
                return json({ startUrl: '/v1/auth/mtls/start?purpose=account_identity_connect&handoffReference=mtls-handoff' });
            }
            if (url.pathname.endsWith('/v1/auth/mtls')) {
                if (!recordPost()) return json({ error: 'certificate-required' }, 400);
                const body = JSON.parse(String(init?.body));
                if (body.code !== boundary.params.code || createHash('sha256').update(body.proof).digest('hex') !== preparedProofHash) {
                    return json({ error: 'invalid-proof' }, 403);
                }
                return json({ success: true, pending: 'reviewed-code', intent: 'connect', identity: { displayName: 'Maya' } });
            }
            if (url.pathname.endsWith('/v1/auth/mtls/claim')) {
                if (!recordPost()) return json({ error: 'certificate-required' }, 400);
                expect(JSON.parse(String(init?.body)).code).toBe('reviewed-code');
                return json({ success: true, token: replacement, teamId: 'team-1' });
            }
            if (url.origin === ordinary && url.pathname === '/v1/account/encryption/currentness') {
                return json(createAccountEncryptionCurrentnessFixtureForCredentials(credentials));
            }
            if (url.pathname.endsWith('/v1/auth/entry')) {
                if (!recordPost() || authorization !== 'Bearer ' + replacement) return json({ error: 'denied' }, 403);
                return json({
                    v: 1, state: 'already_member', scope: { kind: 'team' }, autoRedirect: null,
                    home: { serverId, displayName: 'Home', storageMode: 'encrypted' },
                    account: { firstName: 'Ada', lastName: null, username: null, avatarUrl: null },
                    team: { teamId: 'team-1', name: 'Team', logo: null },
                    actions: [{ kind: 'continue' }],
                });
            }
            return await respond(input, init);
        });
        vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
        Platform.OS = 'ios';
        try {
            resetServerProfilesRuntimeForTests({ preserveGenerations: true });
            await disposeIrohHomeTunnelRuntime();
            installTunnel();
            profileId = (await adoptHomeProfile({
                descriptor: { v: 1, homeServerIdentityId: serverId, canonicalServerUrl: gateway, revision: 1,
                    endpoints: [{ kind: 'https', url: gateway }, { kind: 'iroh', endpointId }] },
                source: 'url', descriptorAuthority: 'current_connection_observation',
            })).id;
            const target = { serverId: profileId, serverUrl: gateway };
            const saved = { kind: 'saved_profile', profileRef: profileId } as const;
            const method = {
                method: { id: 'mtls', enabledActions: [action] }, action, execution: { kind: 'mtls' },
                authority: { purpose: 'home', target: saved }, intendedHome: saved,
            } satisfies WelcomeAuthenticationMethod;
            expect(await TokenStorage.setCredentialsForServerUrl(gateway, target, credentials)).toBe(true);
            await expect(executeHomeAuthentication({
                request: method, loginWithCredentials: vi.fn(), returnTo: teamDestination,
                teamAdmission: { teamId: 'team-1', accountSelection: 'current' }, confirmCertificateGateway: true,
            })).resolves.toEqual({ kind: 'handled' });
            expect(posts).toEqual([{ url: ordinary + '/v1/auth/mtls/start', memberBearer: true, replacementBearer: false }]);
            expect(open).toHaveBeenCalledOnce();
            const start = new URL(open.mock.calls[0]![0]);
            expect(start.origin + start.pathname).toBe(gateway + '/v1/auth/mtls/start');
            expect(preparedProofHash).toMatch(/^[a-f0-9]{64}$/);

            // The new process keeps the Home and browser continuation, and obtains a fresh native listener.
            await disposeIrohHomeTunnelRuntime();
            resetServerProfilesRuntimeForTests({ preserveGenerations: true });
            ordinary = 'http://127.0.0.1:49163';
            if (decision === 'wrong-home') listenerIdentity = 'srv_wrong_team_home';
            installTunnel();
            posts.length = 0;
            vi.mocked(Modal.show).mockReturnValueOnce('team-certificate-review');
            await mountRoute();
            if (decision === 'wrong-home') {
                await vi.waitFor(() => expect(screen?.findByTestId('mtls-callback-problem')).toBeTruthy());
                expect(posts).toEqual([]);
                expect(Modal.show).not.toHaveBeenCalled();
                return;
            }
            await vi.waitFor(() => expect(posts).not.toHaveLength(0));
            expect(posts).toEqual([{ url: ordinary + '/v1/auth/mtls', memberBearer: true, replacementBearer: false }]);
            await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledOnce());
            const review = vi.mocked(Modal.show).mock.calls[0]?.[0];
            await act(async () => {
                if (decision === 'declined') review?.onRequestClose?.();
                else {
                    const onAnswer = review?.props?.onAnswer;
                    if (typeof onAnswer !== 'function') throw new Error('Expected certificate connection review');
                    onAnswer(true);
                }
            });
            await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith(teamDestination));
            expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toBeNull();
            const stored = await TokenStorage.getCredentialsForServerUrl(gateway, target);
            expect(stored?.token === (decision === 'accepted' ? replacement : token)).toBe(true);
            if (decision === 'declined') {
                expect(posts.map(post => post.url)).toEqual([ordinary + '/v1/auth/mtls']);
                return;
            }
            await expect(fetchAuthEntry({ endpointUrl: gateway, scope: { kind: 'team', teamId: 'team-1' },
                accountScope: { serverId, accountId: 'account-home' },
            })).resolves.toMatchObject({ kind: 'ready', projection: { state: 'already_member' } });
            expect(posts.slice(1)).toEqual([
                { url: ordinary + '/v1/auth/mtls/claim', memberBearer: true, replacementBearer: false },
                { url: ordinary + '/v1/auth/entry', memberBearer: false, replacementBearer: true },
            ]);
        } finally {
            try {
                await screen?.unmount();
                screen = undefined;
                if (profileId) {
                    await TokenStorage.clearPendingExternalAuth({ serverId: profileId, serverUrl: gateway });
                    await TokenStorage.removeCredentialsForServerUrl(gateway, { serverId: profileId });
                    await removeServerProfile(profileId);
                }
            } finally {
                try {
                    await disposeIrohHomeTunnelRuntime();
                } finally {
                    Platform.OS = previousPlatform;
                }
                resetServerProfilesRuntimeForTests({ preserveGenerations: true });
            }
        }
    });


    it.each(['the Home', 'another Home'] as const)('sends the saved sign-in to the kept address only while %s answers there', async answering => {
        browserRuntime.reconfigureUrl('http://app.example.test/');
        const kept = 'http://192.168.40.23:9443';
        const target = { serverId: 'srv_home_a', serverUrl: home.serverUrl };
        await adoptHomeProfile({
            descriptor: { v: 1, homeServerIdentityId: 'srv_home_a', revision: 2, canonicalServerUrl: home.serverUrl,
                endpoints: [{ kind: 'https', url: home.serverUrl }] },
            source: 'url', descriptorAuthority: 'current_connection_observation',
            addressSelection: { serverIdentityId: 'srv_home_a', enteredUrl: kept, canonicalServerUrl: home.serverUrl, useCanonical: false },
        });
        expect(await TokenStorage.setCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId }, { token })).toBe(true);
        expect(await TokenStorage.setPendingExternalAuth({ provider: 'mtls', ...target, proof: 'client-held-attempt-proof',
            teamContinuation: { v: 1, purpose: 'account_identity_connect', teamId: 'team-1', homeServerIdentityId: 'srv_home_a',
                destination: { kind: 'team_sign_in', teamId: 'team-1' } },
        }, target)).toBe(true);
        vi.mocked(Modal.show).mockReturnValueOnce('team-certificate-review');
        const respond = request.getMockImplementation()!;
        request.mockImplementation(async (input, init) => {
            const url = new URL(String(input));
            if (url.origin !== kept) return await respond(input, init);
            if (url.pathname === '/health') return json({});
            if (url.pathname === '/v1/features') return json(createRootLayoutFeaturesResponse({ capabilities: {
                serverIdentity: { serverIdentityId: answering === 'the Home' ? 'srv_home_a' : 'srv_other_home' },
                server: { canonicalServerUrl: home.serverUrl },
            } }));
            if (url.pathname === '/v1/auth/mtls') {
                return json({ success: true, pending: 'reviewed-code', intent: 'connect', identity: { displayName: 'Maya' } });
            }
            return json({ error: 'not-found' }, 404);
        });
        await mountRoute();
        await vi.waitFor(() => expect(answering === 'the Home' ? vi.mocked(Modal.show).mock.calls.length
            : screen?.findByTestId('mtls-callback-problem') ? 1 : 0).toBe(1));
        const signedAtKept = request.mock.calls.filter(([input, init]) => new URL(String(input)).origin === kept
            && new Headers(init?.headers).has('authorization')).map(([input]) => new URL(String(input)).pathname);
        expect(signedAtKept).toEqual(answering === 'the Home' ? ['/v1/auth/mtls'] : []);
    });

    it('keeps the protected invitation when the matched Account is waiting for a seat', async () => {
        const pending = await seedPending(true);
        const invitation = { v: 1, kind: 'post_auth_invitation', reference: 'mtls_claim_mtls-admission-1', teamId: 'team-1' };
        claimResponse = { token, teamId: null, teamInvitationContinuation: invitation };

        await mountRoute();

        await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith(teamReturn() + '&postAuthInvitation=1'));
        expect(await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: home.id })).toEqual({ token });
        expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toEqual({ ...pending, postAuthInvitation: invitation });
    });

    it('offers restore on the exact Home while keeping the returning encrypted Account’s protected invitation', async () => {
        const pending = await seedPending(true);
        const invitation = { v: 1, kind: 'post_auth_invitation', reference: 'mtls_claim_mtls-admission-1', teamId: 'team-1' };
        claimStatus = 409;
        claimResponse = { error: 'restore-required', teamInvitationContinuation: invitation };

        await mountRoute();

        await vi.waitFor(() => expect(screen?.findByTestId('mtls-callback-restore')).not.toBeNull());
        expect(login).not.toHaveBeenCalled();
        expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toEqual({ ...pending, postAuthInvitation: invitation });
        await screen?.pressByTestIdAsync('mtls-callback-restore');
        await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith('/restore?returnTo='
            + encodeURIComponent(teamReturn() + '&postAuthInvitation=1')));
        expect(getActiveServerUrl()).toBe(home.serverUrl);
    });

    it('retains an existing-Account invitation continuation for the canonical explicit Join', async () => {
        const pending = await seedPending(true);
        const invitation = { v: 1, kind: 'post_auth_invitation', reference: 'mtls_claim_mtls-admission-1', teamId: 'team-1' };
        claimResponse = { token, teamId: 'team-1', teamInvitationContinuation: invitation };
        const clear = vi.spyOn(TokenStorage, 'clearPendingExternalAuth');
        await mountRoute();
        await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith(teamReturn() + '&postAuthInvitation=1'));
        expect(clear).not.toHaveBeenCalled();
        expect(login).toHaveBeenCalledWith({ token }, { signInMethodId: 'mtls', target: { serverId: home.id, serverUrl: home.serverUrl } });
        expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toEqual({ ...pending, postAuthInvitation: invitation });
        expect(await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: home.id })).toEqual({ token });
    });
    it('rejects a callback whose Team admission reference does not match pending custody', async () => {
        const pending = await seedPending(true);
        boundary.params.admissionReference = 'mtls-admission-other';
        await mountRoute();
        await assertRefused(teamReturn(), pending);
        expect(claimCalls()).toHaveLength(0);
    });
    it.each(['wrong Team', 'missing token', 'mismatched invitation continuation'])('fails %s through the exact Team recovery path', async (failure) => {
        await seedPending(true);
        claimResponse = failure === 'missing token' ? { teamId: 'team-1' }
            : failure === 'wrong Team' ? { token, teamId: 'team-other' }
                : { token, teamId: 'team-1', teamInvitationContinuation: {
                    v: 1, kind: 'post_auth_invitation', reference: 'mtls_claim_mtls-admission-1', teamId: 'team-other',
                } };
        await mountRoute();
        await assertRefused(teamReturn());
        expect(claimCalls()).toHaveLength(1);
    });
    it('fails a replayed continuation before claim and returns to the exact Team', async () => {
        await seedPending(true);
        // Another browser actor removes custody after capture. Real currentness remains live.
        let retired = false;
        browser.getItemMock.mockImplementation((key) => {
            const raw = browser.store.get(key) ?? null;
            if (!retired && raw?.includes('"admissionReference":"mtls-admission-1"')) {
                retired = true;
                for (const [storedKey, value] of browser.store) if (value === raw) browser.store.delete(storedKey);
            }
            return raw;
        });
        await mountRoute();
        await assertRefused(teamReturn());
        expect(retired).toBe(true);
        expect(claimCalls()).toHaveLength(0);
    });
    it('does not navigate as a successful mTLS replacement when credential recovery fails', async () => {
        const stored = { token };
        expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, stored)).toBe(true);
        const seed = new Uint8Array(32).fill(7);
        const secret = encodeBase64(seed, 'base64url');
        const binding = await buildContentKeyBinding(seed);
        // Retained request is schema/binding-valid. Failure occurs at the HTTP challenge,
        // before its migration payload or signature can be submitted.
        const migration = AccountEncryptionMigrateRequestSchema.parse({ toMode: 'e2ee', expectedAccountVersion: 8,
            expectedSigningKeyFingerprint: null, expectedContentKeyFingerprint: null, expectedSettingsVersion: 3,
            settingsContent: { t: 'encrypted', c: 'ciphertext' }, connectedServices: { action: 'assert_empty' },
            automations: { action: 'assert_empty' }, machines: { action: 'assert_empty' }, todos: { action: 'assert_empty' },
            artifacts: { action: 'assert_empty' }, sessions: { action: 'assert_empty' }, reviewComments: { action: 'assert_empty' },
            sessionOrganization: { action: 'assert_empty' }, pets: { action: 'assert_empty' },
            keyProof: { v: 1, publicKey: encodeBase64(deriveAccountSigningPublicKey(seed)), ...binding, signature: 'request-signature' },
        });
        const target = { serverId: home.id, serverUrl: home.serverUrl };
        const pending: PendingExternalAuth = { ...await seedPending(), secret, accountEncryptionFirstKey: {
            accountId: 'account-home', requestDigest: createAccountEncryptionMigrateRequestBindingDigestV1({ request: migration,
                accountId: 'account-home', sourceMode: 'plain' }), requestJson: JSON.stringify(migration),
            createdAt: Date.now(), expiresAt: Date.now() + 60_000, pending: 'pending-first-key', migrationSubmissionAttempted: true,
        } };
        expect(await TokenStorage.setPendingExternalAuth(pending, target)).toBe(true);
        const guarded = await guardAccountEncryptionFirstKeyCredentialMutation(target);
        if (guarded.kind !== 'finish_encryption_setup') throw new Error('Expected real marked first-key custody');
        const marked = await markAccountEncryptionFirstKeyRejectedCredential({ recovery: guarded.recovery, token: stored.token });
        if (marked.kind !== 'recorded') throw new Error('Expected durable rejected-credential mark');
        expect(await TokenStorage.isPendingExternalAuthContinuationCurrent(marked.recovery.pending)).toBe(true);
        const clear = vi.spyOn(TokenStorage, 'clearPendingExternalAuth');
        failRecovery = true;
        claimResponse = { token: 'replacement-token' };
        await mountRoute();
        await vi.waitFor(() => expect(login).toHaveBeenCalled());
        await expect(login.mock.results[0]?.value).resolves.toMatchObject({ kind: 'finish_encryption_setup' });
        expect(Modal.alert).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(Modal.show).toHaveBeenCalled());
        const modal = vi.mocked(Modal.show).mock.calls.at(-1)?.[0];
        const finish = modal?.props?.finish;
        if (typeof finish !== 'function' || !modal?.onRequestClose) throw new Error('Expected real recovery presentation');
        expect(await finish()).toEqual({ kind: 'recovery_failed' });
        expect(request.mock.calls.some(([url]) => new URL(String(url)).pathname === '/v1/auth/challenge')).toBe(true);
        modal.onRequestClose();
        await act(async () => {});
        expect(clear).not.toHaveBeenCalled();
        expect(login).toHaveBeenCalledWith({ token: 'replacement-token' }, { signInMethodId: 'mtls', target });
        expect(boundary.replace).not.toHaveBeenCalled();
        expect(Modal.alert).not.toHaveBeenCalled();
        expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toEqual(marked.recovery.pending);
        expect(await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: home.id })).toEqual(stored);
    });
});

describe('Account Service certificate browser return', () => {
    const { service } = createDirectoryHttpFixture();
    const target = { endpoint: service.endpointUrl, serverIdentityId: service.serverIdentityId };
    const unavailableTitle = 'settingsAccount.accountServiceOAuth.errors.unavailable.title';
    const retry = 'mtls-account-service-retry';

    async function beginReturn({
        answer = () => 'verified',
        refusal,
        refusalEndsWithPlain = false,
        enrollment,
        entry,
    }: {
        answer?: () => 'verified' | 'offline' | 'another_service';
        refusal?: { status: number; error: string };
        refusalEndsWithPlain?: boolean;
        enrollment?: ReturnType<typeof createDirectoryEnrollmentFixture>;
        entry?: object;
    } = {}) {
        const previousRequest = request.getMockImplementation()!;
        request.mockImplementation(async (input, init) => {
            const url = new URL(String(input));
            if (url.origin !== target.endpoint) return previousRequest(input, init);
            if (url.pathname === '/v1/features') {
                const result = answer();
                if (result === 'offline') return json({}, 503);
                return json(createRootLayoutFeaturesResponse({ capabilities: {
                    serverIdentity: { serverIdentityId: result === 'verified' ? target.serverIdentityId : 'srv_other_accounts' },
                    server: { canonicalServerUrl: target.endpoint },
                    ...(entry ? { accountDirectory: service.capability } : {}),
                } }));
            }
            if (url.pathname === '/v1/auth/entry' && entry) return json(entry);
            if (enrollment && url.pathname === '/v1/account/encryption') return enrollment.request(init);
            if (enrollment && url.pathname === '/v1/auth/challenge') return json({
                challengeId: 'account-service-challenge', nonce: 'account-service-nonce',
                issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                audience: { origin: target.endpoint, serverIdentityId: target.serverIdentityId },
            });
            if (url.pathname === '/v1/auth/mtls/claim') {
                const body = JSON.parse(String(init?.body));
                if (enrollment && body.provisionE2ee === true) {
                    if (!body.challengeId) return json({ success: true, pending: body.code });
                    enrollment.created(body.publicKey);
                    return json({ success: true, token });
                }
                const created = refusalEndsWithPlain && body.provisionPlain === true;
                return refusal && !created ? json({ error: refusal.error }, refusal.status) : json({ success: true, token });
            }
            return json({}, 404);
        });

        const start = await startBrowserSignIn();
        const callback = new URL(new URL(start.url).searchParams.get('returnTo')!);
        const code = 'account-service-return-code';
        boundary.params = { ...Object.fromEntries(callback.searchParams), code, admissionReference: undefined };
        await mountRoute();
        return start.pending;
    }

    async function startBrowserSignIn() {
        const { beginAccountDirectoryCertificateSignIn } = await import('@/auth/accountDirectory/accountDirectoryCertificateSignIn');
        const location = Object.getOwnPropertyDescriptor(globalThis, 'location');
        Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('https://app.example.test') });
        try {
            const start = await beginAccountDirectoryCertificateSignIn({
                service, intent: { kind: 'enter', target: { kind: 'automatic' } }, returnTo: '/setup/wizard',
            });
            if (start.kind !== 'browser') throw new Error('Expected certificate browser sign-in');
            return start;
        } finally {
            if (location) Object.defineProperty(globalThis, 'location', location);
            else Reflect.deleteProperty(globalThis, 'location');
        }
    }

    async function expectOutage() {
        await vi.waitFor(() => {
            expect(screen!.getTextContent()).toContain(unavailableTitle);
            expect(screen!.findHostByTestId(retry)?.props.accessibilityState?.busy).toBe(false);
        });
        expect(claimCalls()).toHaveLength(0);
        expect(boundary.replace).not.toHaveBeenCalled();
    }

    it.each([0, 1, 2])('finishes the same browser sign-in after %s unavailable answers', async (outages) => {
        let offline = outages > 0;
        let probes = 0;
        const pending = await beginReturn({
            answer: () => {
                probes++;
                return offline ? 'offline' : 'verified';
            },
        });
        for (let remaining = outages; remaining > 0; remaining--) {
            await expectOutage();
            expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toEqual(pending);
            const previousProbes = probes;
            offline = remaining > 1;
            await screen!.pressByTestIdAsync(retry);
            await vi.waitFor(() => expect(probes).toBeGreaterThan(previousProbes));
        }
        await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/setup/wizard' })));
        expect(claimCalls()).toHaveLength(1);
        expect(JSON.parse(String(claimCalls()[0]?.[1]?.body))).toEqual({
            purpose: 'account_directory', proof: pending.proof, code: boundary.params.code,
        });
        expect(await TokenStorage.accountDirectoryAuthCredentials.get(target)).not.toBeNull();
        expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toBeNull();
    });

    it.each<{
        reason: string; title: string; claims: number; body?: string;
        answer?: 'another_service'; refusal?: { status: number; error: string };
    }>([
        { reason: 'another service identity', answer: 'another_service', title: 'settingsAccount.accountServiceOAuth.errors.identityChanged.title', claims: 0 },
        { reason: 'a certificate belonging to another Account', refusal: { status: 409, error: 'identity-unavailable' }, title: 'errors.permissionDenied', body: 'settingsAccount.certificateElsewhereSummary', claims: 1 },
        { reason: 'a used or expired code', refusal: { status: 401, error: 'invalid-code' }, title: 'welcome.certificateLinkSpentTitle', claims: 1 },
        { reason: 'an unavailable answer after sending the code', refusal: { status: 503, error: 'unavailable' }, title: unavailableTitle, claims: 1 },
    ])('ends the return for $reason', async ({ title, body, claims, answer, refusal }) => {
        await beginReturn({ ...(answer && { answer: () => answer }), ...(refusal && { refusal }) });
        await vi.waitFor(() => expect(screen!.getTextContent()).toContain(title));
        if (body) expect(screen!.getTextContent()).toContain(body);
        expect(screen!.findByTestId(retry)).toBeNull();
        expect(screen!.findByTestId('mtls-account-service-back')).not.toBeNull();
        expect(claimCalls()).toHaveLength(claims);
        expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toBeNull();
        expect(await TokenStorage.accountDirectoryAuthCredentials.get(target)).toBeNull();
    });

    const certificate = (action: string, mode: string) => ({
        kind: 'authenticate', methodId: 'mtls', action, mode, origin: 'home', presentation: { displayName: 'Certificate' },
    });

    it.each(['offers', 'refuses'] as const)('answers a certificate without an Account when the service %s creating one', async (creation) => {
        const choose = vi.mocked(Modal.alertAsync).mockImplementation(async (_title, _message, buttons) => {
            buttons?.find(({ text }) => text === 'welcome.chooseEncryptionPlain')?.onPress?.();
        });
        onTestFinished(() => { choose.mockReset(); });
        await beginReturn({
            refusal: { status: 403, error: 'keyed-authentication-required' }, refusalEndsWithPlain: true,
            entry: { v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null, actions: [
                certificate('login', 'keyless'),
                ...(creation === 'offers' ? [certificate('provision', 'keyed'), certificate('provision', 'keyless')] : []),
            ] },
        });
        if (creation === 'offers') {
            await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/setup/wizard' })));
            expect(choose).toHaveBeenCalledOnce();
            const bodies = claimCalls().map(([, init]) => JSON.parse(String(init?.body)));
            expect(bodies.map(({ code, provisionPlain }) => ({ code, provisionPlain }))).toEqual([
                { code: boundary.params.code, provisionPlain: undefined }, { code: boundary.params.code, provisionPlain: true },
            ]);
        } else {
            await vi.waitFor(() => expect(screen!.getTextContent()).toContain('welcome.certificateNoAccountTitle'));
            expect(screen!.getTextContent()).toContain('welcome.certificateNoAccountBody');
            expect(screen!.findByTestId('mtls-account-service-back')).not.toBeNull();
            expect(choose).not.toHaveBeenCalled();
            expect(claimCalls()).toHaveLength(1);
        }
        expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toBeNull();
    });

    it('creates an encrypted Account from the same browser sign-in and hands its recovery key to the next step', async () => {
        const choose = vi.mocked(Modal.alertAsync).mockImplementation(async (_title, _message, buttons) => {
            buttons?.find(({ text }) => text === 'welcome.chooseEncryptionEncrypted')?.onPress?.();
        });
        onTestFinished(() => { choose.mockReset(); });
        const { SecretKeyBackupModal } = await import('@/components/account/SecretKeyBackupModal');
        vi.mocked(Modal.show).mockReset().mockImplementation(({ component, props }) => {
            if (component === SecretKeyBackupModal) {
                const { onSaved } = props as React.ComponentProps<typeof SecretKeyBackupModal>;
                queueMicrotask(() => { void onSaved?.(); });
            }
            return 'recovery-key';
        });
        onTestFinished(() => { vi.mocked(Modal.show).mockReset(); });
        token = createAccountTokenForTests('new-certificate-account');
        const enrollment = createDirectoryEnrollmentFixture(target.serverIdentityId, 'new-certificate-account', token);
        const pending = await beginReturn({
            refusal: { status: 403, error: 'keyed-authentication-required' }, enrollment,
            entry: { v: 1, state: 'ready', scope: { kind: 'home' }, autoRedirect: null, actions: [
                certificate('login', 'keyless'), certificate('provision', 'keyed'), certificate('provision', 'keyless'),
            ] },
        });
        await vi.waitFor(() => expect(boundary.replace).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/setup/wizard' })), { timeout: 5_000 });
        expect(choose).toHaveBeenCalledOnce();

        const claim = { purpose: 'account_directory', code: boundary.params.code, proof: pending.proof };
        const bodies = claimCalls().map(([, init]) => JSON.parse(String(init?.body)));
        expect(bodies).toEqual([
            claim,
            { ...claim, provisionE2ee: true },
            expect.objectContaining({ ...claim, provisionE2ee: true, challengeId: 'account-service-challenge' }),
        ]);
        expect(bodies[2]).not.toHaveProperty('provisionPlain');
        expect(enrollment.read()).not.toBeNull();

        // The next page receives the key of exactly the Account that was created.
        const recoveryKey = TokenStorage.readAccountDirectoryOAuthReturn({
            ...target, intent: { kind: 'enter', target: { kind: 'automatic' } }, invokingSurface: '/setup/wizard',
        })?.keyAuthSecret;
        expect(recoveryKey && encodeBase64(deriveAccountSigningPublicKey(recoveryKey))).toBe(bodies[2].publicKey);
        expect(await TokenStorage.accountDirectoryAuthCredentials.get(target)).toMatchObject({ token });
        expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toBeNull();
    });

    it('refuses to retry a browser sign-in that has been replaced', async () => {
        let offline = true;
        await beginReturn({ answer: () => offline ? 'offline' : 'verified' });
        await expectOutage();
        const replacement = await startBrowserSignIn();
        offline = false;
        await screen!.pressByTestIdAsync(retry);
        await vi.waitFor(() => expect(screen!.getTextContent()).toContain('welcome.certificateLinkSpentTitle'));
        expect(claimCalls()).toHaveLength(0);
        expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toEqual(replacement.pending);
    });

    it.each(['Back', 'unmount'] as const)('clears only that browser sign-in on %s after an outage', async (exit) => {
        const pending = await beginReturn({ answer: () => 'offline' });
        await expectOutage();
        expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toEqual(pending);
        if (exit === 'Back') {
            await screen!.pressByTestIdAsync('mtls-account-service-back');
            expect(boundary.replace).toHaveBeenCalledWith('/');
        } else {
            await screen!.unmount();
            screen = undefined;
        }
        await vi.waitFor(async () => expect(await TokenStorage.getPendingAccountDirectoryAuth(target)).toBeNull());
        expect(claimCalls()).toHaveLength(0);
    });
});
