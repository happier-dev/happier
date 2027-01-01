import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { ACCOUNT_ENCRYPTION_FIRST_KEY_PENDING_TTL_MS, TokenStorage, type PendingExternalAuth } from '@/auth/storage/tokenStorage';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import * as cryptoRandom from '@/platform/cryptoRandom';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { Modal } from '@/modal';
import { installBrowserIrohSharedWorkerBoundary } from '@/dev/testkit/mocks/browserIrohSharedWorker';
import { resetPackagedBrowserIrohEndpointClientForTests } from '@/sync/runtime/browserIroh/endpointClient';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { adoptHomeProfile, setActiveServerId } from '@/sync/domains/server/serverProfiles';
import { initializeAuthRouteRuntimeForTests } from '@/dev/testkit/harness/authRouteRuntimeHarness';
import { getServerFeaturesSnapshot, primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { getActiveServerSnapshot, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { guardAccountEncryptionFirstKeyCredentialMutation } from '@/sync/ops/account/accountEncryptionFirstKeyExternalAuth';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { LostAccessView } from './LostAccessView';

installTokenStorageWebPlatformMocks();
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: key => key }));
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
    confirmResult: true,
    // The person closes the recovery prompt without abandoning custody.
    spies: { show: config => { config.onRequestClose?.(); return 'modal-id'; } },
}).module);

await initializeAuthRouteRuntimeForTests();
let localStorage: ReturnType<typeof installLocalStorageMock>;
let locks: ReturnType<typeof installWebLockManagerMock>;
beforeEach(() => {
    localStorage = installLocalStorageMock();
    locks = installWebLockManagerMock();
    resetServerFeaturesClientForTests();
});
afterEach(async () => {
    await standardCleanup();
    resetServerFeaturesClientForTests();
    locks.restore();
    localStorage.restore();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
});

describe('LostAccessView custody', () => {
    it('starts provider recovery through the saved Iroh Home', async () => {
        const serverUrl = 'https://recovery-iroh-home.example.test';
        const serverId = 'srv_recovery_iroh_home';
        const endpointId = 'a'.repeat(64);
        const destination = 'https://provider.example.test/recovery';
        const navigate = vi.fn();
        const browser = await installBrowserRuntimeForTests({ url: 'https://client.example.test/', onNavigate: navigate });
        onTestFinished(browser.restore);
        resetPackagedBrowserIrohEndpointClientForTests();
        onTestFinished(resetPackagedBrowserIrohEndpointClientForTests);
        const features = createRootLayoutFeaturesResponse({
            features: { auth: { recovery: { providerReset: { enabled: true } } } },
            capabilities: { serverIdentity: { serverIdentityId: serverId }, auth: { recovery: { providerReset: { providers: ['github'] } } } },
        });
        const paramsPath = '/v1/auth/external/github/params';
        const worker = installBrowserIrohSharedWorkerBoundary({
            respond: request => request.startsWith(`GET ${paramsPath}?`)
                ? Response.json({ url: destination })
                : Response.json(features),
        });
        const fetchAtOrigin = vi.fn(async (input: RequestInfo | URL) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/features') return Response.json(features);
            if (path === paramsPath) return Response.json({ url: destination });
            return new Response(null, { status: 404 });
        });
        setRuntimeFetch(fetchAtOrigin);
        const home = await adoptHomeProfile({
            descriptor: { v: 1, homeServerIdentityId: serverId, canonicalServerUrl: serverUrl, revision: 1,
                endpoints: [{ kind: 'iroh', endpointId, relayUrls: ['https://relay.example.test/'] }] },
            source: 'manual',
        });
        await setActiveServerId(home.id, { scope: 'device' });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features, serverIdentityId: serverId } });

        const screen = await renderScreen(<LostAccessView returnTo="/restore" onStartNew={() => {}} />);
        await vi.waitFor(() => expect(screen.findByTestId('lost-access-provider-github')).not.toBeNull());
        await screen.pressByTestIdAsync('lost-access-provider-github');

        await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith(destination));
        expect(fetchAtOrigin.mock.calls.some(([input]) => new URL(String(input)).pathname === paramsPath)).toBe(false);
        expect(worker.writtenRequests().filter(request => request.startsWith(`GET ${paramsPath}?`))).toHaveLength(1);
        expect((await TokenStorage.readPendingExternalAuthState()).value).toMatchObject({ provider: 'github', intent: 'reset', serverId });
    });

    it('does not treat the generic lost-access warning as authority to replace marked custody', async () => {
        const features = createRootLayoutFeaturesResponse({
            features: { auth: { recovery: { providerReset: { enabled: true } } } },
            capabilities: { auth: { recovery: { providerReset: { providers: ['github'] } } } },
        });
        const authRequests: string[] = [];
        setRuntimeFetch(async (input) => {
            const url = new URL(String(input));
            if (url.pathname === '/v1/features') return Response.json(features);
            if (url.pathname.includes('/auth/')) authRequests.push(url.href);
            return new Response('{}', { status: 404 });
        });
        const home = await upsertAndActivateServer({ serverUrl: 'https://relay.example.test', source: 'manual', scope: 'device' });
        expect((await getServerFeaturesSnapshot({ serverId: home.id, force: true })).status).toBe('ready');
        const capturedHome = getActiveServerSnapshot();
        const createdAt = Date.now();
        const pending = {
            provider: 'github', proof: 'retained-proof', secret: 'retained-secret',
            serverId: capturedHome.serverId, serverUrl: capturedHome.serverUrl,
            returnTo: '/settings/account',
            accountEncryptionFirstKey: {
                accountId: 'account-1', requestDigest: `aemrb1_${'A'.repeat(43)}`,
                requestJson: '{"toMode":"e2ee"}', createdAt,
                expiresAt: createdAt + ACCOUNT_ENCRYPTION_FIRST_KEY_PENDING_TTL_MS,
                pending: 'retained-first-key', migrationSubmissionAttempted: true,
            },
        } satisfies PendingExternalAuth;
        expect(await TokenStorage.setPendingExternalAuth(pending)).toBe(true);
        expect((await guardAccountEncryptionFirstKeyCredentialMutation()).kind).toBe('finish_encryption_setup');

        const screen = await renderScreen(<LostAccessView returnTo="/restore" onStartNew={() => {}} />);
        await vi.waitFor(() => expect(screen.findByTestId('lost-access-provider-github')).not.toBeNull());
        await screen.pressByTestIdAsync('lost-access-provider-github');

        expect(Modal.confirm).not.toHaveBeenCalled();
        expect(Modal.show).toHaveBeenCalledOnce();
        expect(await TokenStorage.readPendingExternalAuthState()).toEqual({ value: pending, serverMismatch: false });
        expect((await guardAccountEncryptionFirstKeyCredentialMutation()).kind).toBe('finish_encryption_setup');
        expect(getActiveServerSnapshot()).toEqual(capturedHome);
        expect(authRequests).toEqual([]);
    });

    it.each(['before saving', 'after another provider starts'] as const)('keeps the other provider return when reset fails %s', async (failure) => {
        const features = createRootLayoutFeaturesResponse({
            features: { auth: { recovery: { providerReset: { enabled: true } } } },
            capabilities: { auth: { recovery: { providerReset: { providers: ['github', 'google'] } } } },
        });
        const firstRequest = createDeferred<void>();
        const firstResponse = createDeferred<Response>();
        const destination = 'https://provider.example.test/return';
        const assign = vi.fn();
        vi.stubGlobal('window', { ...globalThis.window, localStorage: globalThis.localStorage,
            location: { ...globalThis.window?.location, assign } });
        setRuntimeFetch(async (input) => {
            const url = new URL(String(input));
            if (url.pathname === '/v1/features') return Response.json(features);
            if (url.pathname === '/v1/auth/external/github/params') {
                firstRequest.resolve();
                return firstResponse.promise;
            }
            if (url.pathname === '/v1/auth/external/google/params') return Response.json({ url: destination });
            return new Response('{}', { status: 404 });
        });
        const home = await upsertAndActivateServer({ serverUrl: 'https://relay.example.test', source: 'manual', scope: 'device' });
        expect((await getServerFeaturesSnapshot({ serverId: home.id, force: true })).status).toBe('ready');
        const screen = await renderScreen(<LostAccessView returnTo="/restore" onStartNew={() => {}} />);
        await vi.waitFor(() => expect(screen.findByTestId('lost-access-provider-google')).not.toBeNull());

        const firstButton = 'lost-access-provider-github';
        const concurrent = failure === 'after another provider starts';
        const firstReset = concurrent ? screen.pressByTestIdAsync(firstButton) : undefined;
        try {
            if (concurrent) await firstRequest.promise;
            await screen.pressByTestIdAsync('lost-access-provider-google');
            expect(assign).toHaveBeenCalledWith(destination);
            const waiting = (await TokenStorage.readPendingExternalAuthState()).value;
            expect(waiting).toMatchObject({ provider: 'google', intent: 'reset' });

            if (firstReset) {
                firstResponse.resolve(new Response('{}', { status: 503 }));
                await firstReset;
            } else {
                vi.spyOn(cryptoRandom, 'getRandomBytesAsync').mockRejectedValueOnce(new Error('Random source unavailable'));
                await screen.pressByTestIdAsync(firstButton);
            }
            await vi.waitFor(() => expect(screen.findByTestId('lost-access-start-failed')).not.toBeNull());
            const retained = (await TokenStorage.readPendingExternalAuthState()).value;
            expect(retained?.provider).toBe('google');
            expect(retained?.secret === waiting?.secret).toBe(true);
        } finally {
            firstResponse.resolve(new Response('{}', { status: 503 }));
            await firstReset;
        }
    });

    it.each(['https://relay.example.test', 'http://127.0.0.1:3005/'])('says in place why a reset could not start and starts again on the next press (%s)', async (serverUrl) => {
        const features = createRootLayoutFeaturesResponse({
            features: { auth: { recovery: { providerReset: { enabled: true } } } },
            capabilities: { auth: { recovery: { providerReset: { providers: ['github'] } } } },
        });
        let starts = 0;
        setRuntimeFetch(async (input) => {
            const url = new URL(String(input));
            if (url.pathname === '/v1/features') return Response.json(features);
            if (!url.pathname.startsWith('/v1/auth/external/github/')) return new Response('{}', { status: 404 });
            starts += 1;
            return new Response('{}', { status: starts === 1 ? 503 : 422 });
        });
        const home = await upsertAndActivateServer({ serverUrl, source: 'manual', scope: 'device' });
        expect((await getServerFeaturesSnapshot({ serverId: home.id, force: true })).status).toBe('ready');
        const screen = await renderScreen(<LostAccessView returnTo="/restore" onStartNew={() => {}} />);
        await vi.waitFor(() => expect(screen.findByTestId('lost-access-provider-github')).not.toBeNull());

        await screen.pressByTestIdAsync('lost-access-provider-github');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('settingsAccount.accountServiceOAuth.errors.unavailable.title'));
        await screen.pressByTestIdAsync('lost-access-provider-github');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('settingsAccount.accountServiceOAuth.errors.notFinished.title'));

        expect(starts).toBe(2);
        expect(Modal.alert).not.toHaveBeenCalled();
        expect((await TokenStorage.readPendingExternalAuthState()).value).toBeNull();
    });
});
