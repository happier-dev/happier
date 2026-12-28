import React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';

import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import type { WelcomeAuthenticationMethod } from '@/components/onboarding/preAuth/composeWelcomeEntryModel';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createPlainAccountReadHttpResponse } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { decodeBase64 } from '@/encryption/base64';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

installTokenStorageWebPlatformMocks();
const { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } =
    await import('@/dev/testkit/harness/serverAccountConnectionHarness');
const opened: string[] = [];
installDisconnectedServerSocketBoundary((socket, serverUrl) => {
    if (!serverUrl) return;
    opened.push(new URL(serverUrl).origin);
    configureConnectedServerSocketBoundary(socket);
});
await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();

const first = 'https://127.0.0.1:39840';
const second = 'https://127.0.0.1:39841';
const homeId = 'srv_two_web_addresses';
const accountId = 'two-web-addresses-account';
const descriptor = { v: 1 as const, homeServerIdentityId: homeId, canonicalServerUrl: first, revision: 2,
    endpoints: [{ kind: 'https' as const, url: first }] };
const provision = { id: 'provision', mode: 'keyed' } as const;

it.each([
    { name: 'release with own origin', configureUrl: false, context: '' },
    { name: 'release with injected URL', configureUrl: true, context: '' },
    { name: 'stack build with injected URL', configureUrl: true, context: 'stack' },
])('restores a newly created encrypted Account at SECOND across reloads ($name)', async ({ configureUrl, context }) => {
    vi.stubEnv('EXPO_PUBLIC_HAPPY_SERVER_CONTEXT', context);
    const browser = await installBrowserRuntimeForTests({ url: second });
    if (configureUrl) Object.assign(browser.window, { __HAPPIER_WEB_RUNTIME_CONFIG__: { serverUrl: second } });
    const requested: Array<{ origin: string; path: string; signed: boolean }> = [];
    let registered: { signingKeyFingerprint: string; contentKeyFingerprint: string } | undefined;
    opened.length = 0;
    async function readPage() {
        vi.resetModules();
        await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();
        const profiles = await import('@/sync/domains/server/serverProfiles');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { resolveBootCredentials } = await import('@/boot/resolveBootCredentials');
        const { runAppBootSequence } = await import('@/boot/runAppBootSequence');
        const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('./connectionManager');
        const { sync } = await import('@/sync/sync');
        setRuntimeFetch(async (input, init) => {
            const { origin, pathname } = new URL(String(input));
            const signed = new Headers(init?.headers).has('Authorization');
            requested.push({ origin, path: pathname, signed });
            if (origin !== second) return new Response(null, { status: 404 });
            if (pathname.startsWith('/v1/features')) {
                const features = createRootLayoutFeaturesResponse({ capabilities: {
                    auth: { keyChallenge: { v2: true } }, serverIdentity: { serverIdentityId: homeId },
                } });
                return Response.json(signed ? { ...features, homeConnectionDescriptor: descriptor } : features);
            }
            if (pathname === '/v1/auth/challenge') return Response.json({
                challengeId: 'new-account-challenge', nonce: 'new-account-nonce',
                issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                audience: { origin: second, serverIdentityId: homeId },
            });
            if (pathname === '/v1/auth') {
                const { publicKey, contentPublicKey } = JSON.parse(String(init?.body)) as {
                    publicKey: string; contentPublicKey: string;
                };
                registered = {
                    signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(decodeBase64(publicKey)),
                    contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(decodeBase64(contentPublicKey)),
                };
                return Response.json({ token: createAccountTokenForTests(accountId, { currentAccount: true }) });
            }
            if (pathname === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
            if (pathname === '/v1/account/encryption/currentness' && registered) return Response.json({
                mode: 'e2ee', version: 1, ...registered, updatedAt: 1, recipientEnvelopeReadiness: { status: 'available' },
            });
            if (pathname === '/v2/sessions' || pathname === '/v2/sessions/active') return Response.json({
                sessions: [], nextCursor: null, hasNext: false,
            });
            return createPlainAccountReadHttpResponse(pathname, init) ?? new Response(null, { status: 404 });
        });
        return { profiles, TokenStorage, disconnectActiveServerConnection, sync, async load() {
            let restore: Promise<void> | undefined;
            let signedIn = false;
            const prepared = async () => {};
            await runAppBootSequence({
                loadFonts: prepared, sodiumReady: prepared(),
                resolveCredentials: receivePrepared => resolveBootCredentials('web', undefined, receivePrepared),
                prepareWarmCache: prepared, prepareSessionDrafts: prepared, prepareTranslations: prepared,
                restoreSync: credentials => (restore = restoreConnectionToActiveServer(credentials)),
                onReady: ({ credentials }) => { signedIn = credentials !== null; },
            });
            const outcome = await restore?.then(() => 'connected', error => error.name as string);
            const active = profiles.getActiveServerSnapshot();
            if (outcome === 'connected') await sync.refreshSessions({ awaitSessionListHydration: true });
            return { signedIn, outcome, activeHome: profiles.getServerProfileById(active.serverId)?.serverIdentityId,
                connectedAtSecond: opened.includes(second),
                sessionsAtSecond: requested.some(({ origin, path, signed }) => origin === second && path === '/v2/sessions' && signed),
                sentCredentialsElsewhere: requested.some(({ origin, signed }) => origin !== second && signed),
            };
        }};
    }
    let page: Awaited<ReturnType<typeof readPage>> | undefined;
    try {
        expect(browser.storage.length).toBe(0);
        page = await readPage();
        expect((await page.load()).signedIn).toBe(false);
        const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        expect(await getServerFeaturesSnapshot()).toMatchObject({ status: 'ready', serverIdentityId: homeId });
        const beforeSignIn = page.profiles.getActiveServerSnapshot();
        expect(beforeSignIn.serverUrl).toBe(second);
        const savedAtSecond = page.profiles.getServerProfileById(beforeSignIn.serverId);
        expect(savedAtSecond?.serverIdentityId).toBe(homeId);
        const target = { kind: 'saved_profile', profileRef: beforeSignIn.serverId } as const;
        const request = {
            method: { id: 'key_challenge', enabledActions: [provision] }, action: provision,
            execution: { kind: 'generated_key' }, authority: { purpose: 'home', target }, intendedHome: target,
        } satisfies WelcomeAuthenticationMethod;
        const { executeHomeAuthentication } = await import('@/auth/flows/executeHomeAuthentication');
        const { AuthProvider, getCurrentAuth } = await import('@/auth/context/AuthContext');
        const screen = await renderScreen(React.createElement(AuthProvider, {
            initialCredentials: null, children: React.createElement(React.Fragment),
        }));
        let persistenceTarget: { serverId?: string; serverUrl: string } | undefined;
        try {
            await act(async () => {
                await executeHomeAuthentication({
                    request,
                    returnTo: '/',
                    loginWithCredentials(credentials, options) {
                        persistenceTarget = options?.target;
                        return getCurrentAuth()!.loginWithCredentials(credentials, options);
                    },
                    progress: { started() {}, failed: async message => { throw new Error(JSON.stringify(message)); } },
                });
            });
            expect(persistenceTarget).toEqual({ serverId: savedAtSecond?.id, serverUrl: second });
            expect(registered).toBeDefined();
            await vi.waitFor(() => {
                const saved = page?.profiles.getServerProfileById(beforeSignIn.serverId);
                expect(saved).toMatchObject({ serverUrl: first, canonicalServerUrl: first,
                    homeConnectionDescriptor: { revision: 2 } });
                expect(saved?.descriptorProvenance).toBeUndefined();
                expect(saved?.addressSelection).toMatchObject({ enteredUrl: second, useCanonical: false });
                expect(opened).toContain(second);
            });
        } finally {
            await screen.unmount();
        }
        expect(Boolean(await page.TokenStorage.getCredentialsForServerUrl(first, { serverId: beforeSignIn.serverId }))).toBe(true);
        const reloaded = [];
        for (const pathname of ['/sessions', '/', '/sessions']) {
            await page.disconnectActiveServerConnection();
            browser.reconfigureUrl(second + pathname);
            opened.length = 0;
            requested.length = 0;
            page = await readPage();
            const boot = await page.load();
            const saved = page.profiles.getServerProfileById(beforeSignIn.serverId);
            reloaded.push({ ...boot, storedUrl: saved?.serverUrl, revision: saved?.homeConnectionDescriptor?.revision });
        }
        const connected = { signedIn: true, outcome: 'connected', activeHome: homeId, connectedAtSecond: true,
            sessionsAtSecond: true, sentCredentialsElsewhere: false, storedUrl: first, revision: 2 };
        expect(reloaded).toEqual([connected, connected, connected]);
    } finally {
        await page?.disconnectActiveServerConnection();
        browser.restore();
        vi.unstubAllEnvs();
    }
}, 45000);
