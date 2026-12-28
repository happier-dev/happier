import { describe, expect, it, vi } from 'vitest';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createPlainAccountReadHttpResponse } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';

installTokenStorageWebPlatformMocks();
const { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } =
    await import('@/dev/testkit/harness/serverAccountConnectionHarness');
const openedSockets: string[] = [];
installDisconnectedServerSocketBoundary((socket, serverUrl) => {
    if (!serverUrl) return;
    openedSockets.push(new URL(serverUrl).origin);
    configureConnectedServerSocketBoundary(socket);
});
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();
const { sync } = await import('@/sync/sync');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { resolveBootCredentials } = await import('@/boot/resolveBootCredentials');
const { runAppBootSequence } = await import('@/boot/runAppBootSequence');
const { getServerProfileById, reconcileServerProfileHomeConnectionDescriptor, resetServerProfilesRuntimeForTests } =
    await import('@/sync/domains/server/serverProfiles');
const { resetRuntimeFetch, setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { resetServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
const { disconnectActiveServerConnection, restoreConnectionToActiveServer } = await import('./connectionManager');

describe('browser reload at a saved HTTPS address', () => {
    it.each([
        { certificate: false, saved: 'previously signed in' },
        { certificate: true, saved: 'previously signed in' },
        { certificate: false, saved: 'before first descriptor discovery' },
        { certificate: true, saved: 'before first descriptor discovery' },
        { certificate: false, saved: 'before a conflicting record arrives', conflicts: true },
    ])('keeps the reached address ($saved, client certificate $certificate)', async ({ certificate, saved, conflicts }) => {
        const first = 'https://127.0.0.1:39830';
        const second = 'https://127.0.0.1:39831';
        const homeId = 'srv_saved_https_address';
        const descriptor = { v: 1 as const, homeServerIdentityId: homeId, canonicalServerUrl: first, revision: 1,
            endpoints: [{ kind: 'https' as const, url: first }] };
        const browser = await installBrowserRuntimeForTests({ url: second + '/sessions' });
        Object.assign(browser.window, { __HAPPIER_WEB_RUNTIME_CONFIG__: { serverUrl: second } });
        const requests: Array<{ origin: string; path: string; signed: boolean }> = [];
        openedSockets.length = 0;
        try {
            await seedPersistedHomeProfilesForTests({
                browserStorage: browser.storage,
                activeServerId: homeId,
                profiles: [{
                    id: homeId, name: 'Saved Home', serverIdentityId: homeId, source: 'url',
                    canonicalServerUrl: second, serverUrl: second, createdAt: 1, updatedAt: 1, lastUsedAt: 1,
                }],
            });
            await TokenStorage.setCredentialsForServerUrl(second, { serverId: homeId }, {
                token: createAccountTokenForTests(homeId, { currentAccount: true }),
            });
            if (saved === 'previously signed in') {
                const accepted = await reconcileServerProfileHomeConnectionDescriptor({
                    serverUrl: second, descriptor, observedServerIdentityId: homeId, reachedDirectly: true,
                });
                expect(accepted.kind).toBe('applied');
                resetServerProfilesRuntimeForTests({ preserveGenerations: true });
            }
            const advertised = conflicts ? { ...descriptor, homeServerIdentityId: 'srv_other_home' } : descriptor;
            // Browser network boundary. In certificate mode the browser presents
            // the accepted client identity only when it dials SECOND.
            setRuntimeFetch(async (input, init) => {
                const { origin, pathname } = new URL(String(input));
                const signed = new Headers(init?.headers).has('Authorization');
                requests.push({ origin, path: pathname, signed });
                if (certificate && origin === first) return new Response('No required SSL certificate was sent', { status: 400 });
                if (pathname.startsWith('/v1/features')) return Response.json({
                    ...createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: homeId } },
                        features: { auth: { mtls: { enabled: certificate } } } }),
                    homeConnectionDescriptor: advertised,
                });
                if (pathname === '/v2/sessions' || pathname === '/v2/sessions/active') return Response.json({ sessions: [], nextCursor: null, hasNext: false });
                return createPlainAccountReadHttpResponse(pathname, init) ?? new Response(null, { status: 404 });
            });

            let restore: Promise<void> | undefined;
            const prepared = async () => {};
            await runAppBootSequence({
                loadFonts: prepared, sodiumReady: prepared(),
                resolveCredentials: receivePrepared => resolveBootCredentials('web', undefined, receivePrepared),
                prepareWarmCache: prepared, prepareSessionDrafts: prepared, prepareTranslations: prepared,
                restoreSync: credentials => (restore = restoreConnectionToActiveServer(credentials)),
                onReady: ({ credentials }) => expect(credentials).not.toBeNull(),
            });
            expect(restore).toBeDefined();
            await restore;
            await sync.refreshSessions({ awaitSessionListHydration: true });
            await vi.waitFor(() => {
                expect(openedSockets).toContain(second);
                expect(requests.filter(request => request.signed).map(({ origin, path }) => origin + path)).toContain(second + '/v2/sessions');
            });
            expect(requests).toContainEqual({ origin: second, path: '/v1/features/authenticated', signed: true });
            expect(requests.some(request => request.origin === first)).toBe(false);
            expect(openedSockets).not.toContain(first);
            if (conflicts) {
                const profile = getServerProfileById(homeId);
                expect(profile).toMatchObject({ serverUrl: second, serverIdentityId: homeId });
                expect(profile?.homeConnectionDescriptor).toBeUndefined();
            }
        } finally {
            await disconnectActiveServerConnection();
            await resetServerReachabilitySupervisors();
            resetServerFeaturesClientForTests();
            resetRuntimeFetch();
            browser.restore();
        }
    });
});
