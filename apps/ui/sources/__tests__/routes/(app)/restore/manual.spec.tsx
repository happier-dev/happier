import React from 'react';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createKeyChallengeIssueFixture } from '@/dev/testkit/fixtures/keyChallengeFixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
// Register platform boundaries before the testkit/runtime import graph can load auth storage.
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installRestoreRouteCommonModuleMocks } from './restoreRouteTestHelpers';
import { isServerFetchConnectivityProbeRequest } from '@/dev/testkit/mocks/serverFetch';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDirectoryHttpFixture } from '@/sync/ops/accountDirectory/accountDirectoryTestFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { encodeBase64 } from '@/encryption/base64';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';

const navigation = vi.hoisted(() => ({
    back: vi.fn(), replace: vi.fn(), dismissTo: vi.fn(),
    params: {} as Record<string, string | undefined>,
}));
installTokenStorageWebPlatformMocks();
installRestoreRouteCommonModuleMocks({
    router: async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
        params: () => navigation.params,
        router: { back: navigation.back, replace: navigation.replace, dismissTo: navigation.dismissTo },
    }).module,
});
const { renderScreen, standardCleanup } = await import('@/dev/testkit');
const { initializeAuthRouteRuntimeForTests } = await import('@/dev/testkit/harness/authRouteRuntimeHarness');
await initializeAuthRouteRuntimeForTests();
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { isHomeArrivalMotionPending } = await import('@/components/hub/homeArrival');
const { adoptHomeProfile, getDeviceDefaultServerId, getTabActiveServerId, resetServerProfilesRuntimeForTests } = await import('@/sync/domains/server/serverProfiles');
const { getActiveServerSnapshot, upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
const { getServerFeaturesSnapshot, resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
const Screen = (await import('@/app/(app)/restore/manual')).default;

let localStorage: ReturnType<typeof installLocalStorageMock>;
beforeEach(() => {
    localStorage = installLocalStorageMock();
    resetServerProfilesRuntimeForTests();
    resetServerFeaturesClientForTests();
    navigation.params = {};
    navigation.back.mockClear();
    navigation.replace.mockClear();
    navigation.dismissTo.mockClear();
    setRuntimeFetch(async () => new Response('{}', { status: 404 }));
});
afterEach(async () => {
    await standardCleanup();
    await disconnectActiveServerConnection();
    resetServerFeaturesClientForTests();
    resetServerProfilesRuntimeForTests();
    localStorage.restore();
});

async function renderManualRestoreScreen() {
    return renderScreen(<AuthProvider initialCredentials={null}><Screen /></AuthProvider>);
}

describe('/restore/manual', () => {
    it('focuses the restored Home only in its full secondary window', async () => {
        const browser = await installBrowserRuntimeForTests({ url: 'https://app.happier.dev/desktop/app-window' });
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: createDesktopSecureStorageBoundary().invoke });
        try {
            const origin = await upsertAndActivateServer({ serverUrl: 'https://main-restore.example.test', scope: 'device' });
            const fixture = createDirectoryHttpFixture();
            const home = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor,
                source: 'qr', descriptorAuthority: 'current_connection_observation' });
            navigation.params = { targetServerId: home.id, targetServerUrl: home.serverUrl };
            let pendingAtDismissal = false;
            navigation.dismissTo.mockImplementationOnce(() => { pendingAtDismissal = isHomeArrivalMotionPending(); });
            const screen = await renderManualRestoreScreen();
            // Authentication itself is covered below; exercise the real post-auth focus handoff.
            await act(async () => { await screen.find(candidate => candidate.props.target?.serverId === home.id)!.props.onAuthenticated(); });
            expect(getActiveServerSnapshot().serverUrl).toBe(home.serverUrl);
            expect(getTabActiveServerId()).toBe(home.id);
            expect(getDeviceDefaultServerId()).toBe(origin.id);
            expect(navigation.dismissTo).toHaveBeenCalledWith('/');
            expect(pendingAtDismissal).toBe(true);
            await screen.unmount();
        } finally {
            vi.unstubAllGlobals();
            browser.restore();
        }
    });

    it('fails closed instead of falling back to the active Home when an exact repair target is incomplete', async () => {
        navigation.params = { returnTo: '/settings/account/api-tokens', resumeCreate: '1', targetServerId: 'home-a' };
        const screen = await renderManualRestoreScreen();
        expect(screen.findByTestId('restore-manual-target-unavailable')).toBeTruthy();
        expect(screen.findByTestId('restore-manual-secret-input')).toBeNull();
    });

    it('binds token-encryption repair to the captured Home address and Account', async () => {
        const fixture = createDirectoryHttpFixture();
        const home = await adoptHomeProfile({
            descriptor: fixture.home.connectionDescriptor,
            source: 'account-directory', descriptorAuthority: 'current_connection_observation',
        });
        navigation.params = {
            returnTo: '/settings/account/api-tokens', resumeCreate: '1',
            targetServerId: home.id, targetServerUrl: home.canonicalServerUrl ?? home.serverUrl,
            expectedAccountId: 'account-a',
        };
        const screen = await renderManualRestoreScreen();
        const exactLogin = screen.find((candidate) => (
            candidate.props.target?.expectedAccountId === 'account-a'
            && candidate.props.target?.serverId === home.id
        ));
        expect(exactLogin?.props.target).toMatchObject({
            endpointUrl: home.serverUrl, canonicalServerUrl: home.canonicalServerUrl ?? home.serverUrl,
            serverId: home.id, serverIdentityId: fixture.home.homeServerIdentityId,
            expectedAccountId: 'account-a',
        });
    });

    it('keeps a QR-selected Home target when no Account is known yet', async () => {
        const fixture = createDirectoryHttpFixture();
        const home = await adoptHomeProfile({ descriptor: fixture.home.connectionDescriptor,
            source: 'qr', descriptorAuthority: 'current_connection_observation' });
        navigation.params = { targetServerId: home.id, targetServerUrl: home.serverUrl };
        const screen = await renderManualRestoreScreen();
        expect(screen.findByTestId('restore-manual-secret-input')).not.toBeNull();
        expect(screen.find(candidate => candidate.props.target?.serverId === home.id)?.props.target)
            .toMatchObject({ canonicalServerUrl: home.serverUrl });
        navigation.params = { ...navigation.params, returnTo: '/settings/account/api-tokens', resumeCreate: '1' };
        await screen.update(<AuthProvider initialCredentials={null}><Screen /></AuthProvider>);
        expect(screen.findByTestId('restore-manual-target-unavailable')).not.toBeNull();
        expect(screen.findByTestId('restore-manual-secret-input')).toBeNull();
    });

    it.each([{ focused: true }, { focused: false }])('offers the way on without a key only for the Home it leads to (focused $focused)', async ({ focused }) => {
        const home = await adoptHomeProfile({ descriptor: createDirectoryHttpFixture().home.connectionDescriptor,
            source: 'qr', descriptorAuthority: 'current_connection_observation' });
        await upsertAndActivateServer({ serverUrl: focused ? home.serverUrl : 'https://other-home.example.test', scope: 'device' });
        expect(getActiveServerSnapshot().serverUrl === home.serverUrl).toBe(focused);
        navigation.params = { targetServerId: home.id, targetServerUrl: home.serverUrl };
        const screen = await renderManualRestoreScreen();
        expect(screen.findByTestId('restore-manual-secret-input')).not.toBeNull();
        expect(screen.findByTestId('restore-open-lost-access') !== null).toBe(focused);
    });

    it('uses character capitalization for the printed recovery-key cells', async () => {
        const screen = await renderManualRestoreScreen();
        expect(screen.findByTestId('restore-manual-wizard')).toBeTruthy();
        expect(screen.findByTestId('restore-manual-secret-input')?.props.autoCapitalize).toBe('characters');
        expect(screen.findByTestId('restore-manual-secret-input')?.props.accessibilityLabel).toBe('connect.secretKeyInputLabel');
    });

    it('is a one-step page: it shows no wizard step counter', async () => {
        // Reached from Settings, token repair and the session view as well as the restore flow, so it
        // has no "Step n of m" of its own to claim.
        const screen = await renderManualRestoreScreen();
        expect(screen.findByTestId('restore-manual-wizard')).toBeTruthy();
        expect(screen.findByTestId('restore-manual-wizard-progress')).toBeNull();
    });

    it('preserves the case of a pasted legacy Base64 key in storage and dismisses to Home without a nested replace', async () => {
        let pendingAtDismissal = false;
        navigation.dismissTo.mockImplementationOnce(() => { pendingAtDismissal = isHomeArrivalMotionPending(); });
        const token = createAccountTokenForTests('account-a', { currentAccount: true });
        const secret = encodeBase64(new Uint8Array(32).fill(7), 'base64url');
        const authRequests: RequestInit[] = [];
        const { createSealingLegacyAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
        const currentness = await createSealingLegacyAccountEncryptionCurrentnessFixture({
            secret: new Uint8Array(32).fill(7), homeId: 'srv_manual_restore', accountId: 'account-a',
        });
        const features = createRootLayoutFeaturesResponse({ capabilities: {
            serverIdentity: { serverIdentityId: 'srv_manual_restore' }, auth: { keyChallenge: { v2: true } },
        } });
        setRuntimeFetch(async (input, init) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/features') return Response.json(features);
            if (isServerFetchConnectivityProbeRequest(input)) return Response.json({});
            if (path === '/v1/auth/challenge') return Response.json(createKeyChallengeIssueFixture('https://manual-restore.example.test', 'srv_manual_restore'));
            if (path === '/v1/auth') {
                if (JSON.parse(String(init?.body)).proofSuite === 'ml-dsa-65') return Response.json({ error: 'Invalid signature' }, { status: 401 });
                authRequests.push(init ?? {});
                return Response.json({ token });
            }
            if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
            if (path === '/v1/account/encryption/currentness') return Response.json(currentness);
            return new Response('{}', { status: 404 });
        });
        const home = await upsertAndActivateServer({ serverUrl: 'https://manual-restore.example.test', scope: 'device' });
        expect((await getServerFeaturesSnapshot({ serverId: home.id, force: true })).status).toBe('ready');
        const screen = await renderManualRestoreScreen();
        await act(async () => { screen.changeTextByTestId('restore-manual-secret-input', '  ' + secret + '  '); });
        expect(screen.findByTestId('restore-manual-secret-input')?.props.value?.trim()).toBe(secret);
        const startedAt = Date.now();
        await screen.pressByTestIdAsync('restore-manual-submit');
        // The host press starts an async action without returning its promise. Wait for
        // durable browser custody and completion, rather than treating the press as login.
        await act(async () => {
            await vi.waitFor(() => expect(navigation.dismissTo).toHaveBeenCalledWith('/'));
        });
        const credentials = await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: home.id });
        const encryptionOffAtMs = credentials && 'encryptionOffAtMs' in credentials
            ? credentials.encryptionOffAtMs
            : undefined;
        expect(encryptionOffAtMs).toBeGreaterThanOrEqual(startedAt);
        expect(encryptionOffAtMs).toBeLessThanOrEqual(Date.now());
        const expectedCredentials = { token, secret, encryptionOffAtMs };
        expect([...localStorage.store.values()]).toContain(JSON.stringify(expectedCredentials));
        expect(authRequests).toHaveLength(1);
        expect(JSON.parse(String(authRequests[0].body))).toMatchObject({
            publicKey: expect.any(String), challengeId: 'challenge-srv_manual_restore', signature: expect.any(String),
        });
        expect(credentials).toEqual(expectedCredentials);
        expect(getActiveServerSnapshot().serverId).toBe('srv_manual_restore');
        expect(navigation.back).not.toHaveBeenCalled();
        expect(navigation.replace).not.toHaveBeenCalled();
        expect(navigation.dismissTo).toHaveBeenCalledWith('/');
        expect(pendingAtDismissal).toBe(true);
        expect(screen.findByTestId('restore-manual-secret-input')?.props.value).toBe('');
    });
});
