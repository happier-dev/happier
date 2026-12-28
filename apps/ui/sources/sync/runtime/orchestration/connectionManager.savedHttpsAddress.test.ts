import { describe, expect, it, vi } from 'vitest';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createPlainAccountReadHttpResponse } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { encodeBase64 } from '@/encryption/base64';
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
const { disconnectActiveServerConnection, restoreConnectionToActiveServer, retryActiveServerConnection, switchConnectionToActiveServer } = await import('./connectionManager');
const { publishHomeAdmission, readHomeAdmission } = await import('@/sync/runtime/connectivity/homeAdmissionReadiness');
const { SERVER_PEER_LIVENESS_WINDOW_MS } = await import('@/sync/runtime/connectivity/serverReachabilityTuning');
const { setActiveServerAndSwitch } = await import('@/sync/domains/server/activeServerSwitch');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { isAppliedActiveServerRuntimeAvailable } = await import('./appliedActiveServerRuntime');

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

    // The first request differs per saved Home: its public identity, its descriptor or its Account.
    it.each([
        { home: 'over HTTP', address: 'http://192.168.10.10:3005', identity: true },
        { home: 'over HTTPS', address: 'https://127.0.0.1:39832', identity: true },
        { home: 'over HTTPS, saved without an identity, with an encrypted Account', address: 'https://127.0.0.1:39833', identity: false },
    ])('says that a saved Home $home gives no answer within the connection liveness window, and opens it on Retry', async ({ address, identity }) => {
        const homeId = 'srv_silent_home';
        const profileId = identity ? homeId : 'silent-home';
        const browser = await installBrowserRuntimeForTests({ url: address + '/' });
        Object.assign(browser.window, { __HAPPIER_WEB_RUNTIME_CONFIG__: { serverUrl: address } });
        let silent = true;
        const held = new Set<() => void>();
        try {
            await seedPersistedHomeProfilesForTests({
                browserStorage: browser.storage,
                activeServerId: profileId,
                profiles: [{
                    id: profileId, name: 'Saved Home', ...(identity ? { serverIdentityId: homeId } : {}), source: 'url',
                    canonicalServerUrl: address, serverUrl: address, createdAt: 1, updatedAt: 1, lastUsedAt: 1,
                }],
            });
            const signIn = {
                token: createAccountTokenForTests(homeId, { currentAccount: true }),
                // An encrypted Account reads its key binding before it opens; without an identity that is the first question.
                ...(identity ? {} : { secret: encodeBase64(new Uint8Array(32).fill(47), 'base64url') }),
            };
            await TokenStorage.setCredentialsForServerUrl(address, { serverId: profileId }, signIn);
            // Browser network boundary: dropped packets end only when the App gives up.
            setRuntimeFetch(async (input, init) => {
                if (silent) {
                    return await new Promise<Response>((_, reject) => {
                        const stop = () => reject(new DOMException('Aborted', 'AbortError'));
                        held.add(stop);
                        if (init?.signal?.aborted) stop();
                        else init?.signal?.addEventListener('abort', stop, { once: true });
                    });
                }
                const { pathname } = new URL(String(input));
                if (pathname.startsWith('/v1/features')) return Response.json(createRootLayoutFeaturesResponse({
                    capabilities: { serverIdentity: { serverIdentityId: homeId } },
                }));
                if (!identity && pathname === '/v1/account/encryption/currentness') {
                    return Response.json(createAccountEncryptionCurrentnessFixtureForCredentials(signIn));
                }
                if (!identity && pathname === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
                if (pathname === '/health' || pathname === '/v1/auth/ping') return Response.json({ ok: true });
                return createPlainAccountReadHttpResponse(pathname, init) ?? new Response(null, { status: 404 });
            });
            const credentials = await resolveBootCredentials('web');
            if (!credentials) throw new Error('expected the saved sign-in');
            vi.useFakeTimers({ shouldAdvanceTime: true });
            const restore = restoreConnectionToActiveServer(credentials).then(() => 'opened', () => 'not opened');
            const verdict = () => readHomeAdmission(getActiveServerSnapshot())?.verdict;
            await vi.waitFor(() => expect(held.size).toBeGreaterThan(0));
            await vi.advanceTimersByTimeAsync(SERVER_PEER_LIVENESS_WINDOW_MS / 2);
            // A Home that is only slow keeps its time.
            expect(verdict()).not.toHaveProperty('retryable');
            await vi.advanceTimersByTimeAsync(SERVER_PEER_LIVENESS_WINDOW_MS / 2 + 1_000);
            // Both verdicts are the page that names the Home, with Retry and a way to another one.
            expect(verdict()).toMatchObject({ kind: expect.stringMatching(/^(offline|unavailable)$/), retryable: true });
            expect(await restore).toBe('not opened');
            vi.useRealTimers();

            silent = false;
            await retryActiveServerConnection();
            expect(isAppliedActiveServerRuntimeAvailable()).toBe(true);
            expect(verdict()).toBeUndefined();
        } finally {
            vi.useRealTimers();
            silent = false;
            held.forEach(stop => stop());
            await disconnectActiveServerConnection();
            await resetServerReachabilitySupervisors();
            resetServerFeaturesClientForTests();
            resetRuntimeFetch();
            browser.restore();
        }
    });

    it('opens another Home at once while the App still asks one that gives no answer', async () => {
        const silent = { id: 'srv_silent_encrypted_home', url: 'https://127.0.0.1:39834' };
        const other = { id: 'srv_answering_home', url: 'https://127.0.0.1:39835' };
        const browser = await installBrowserRuntimeForTests({ url: silent.url + '/' });
        Object.assign(browser.window, { __HAPPIER_WEB_RUNTIME_CONFIG__: { serverUrl: silent.url } });
        const held = new Map<() => void, string>();
        try {
            await seedPersistedHomeProfilesForTests({
                browserStorage: browser.storage,
                activeServerId: silent.id,
                profiles: [silent, other].map(({ id, url }) => ({
                    id, name: id, serverIdentityId: id, source: 'url' as const,
                    canonicalServerUrl: url, serverUrl: url, createdAt: 1, updatedAt: 1, lastUsedAt: 1,
                })),
            });
            await TokenStorage.setCredentialsForServerUrl(silent.url, { serverId: silent.id }, {
                token: createAccountTokenForTests(silent.id, { currentAccount: true }),
                secret: encodeBase64(new Uint8Array(32).fill(47), 'base64url'),
            });
            await TokenStorage.setCredentialsForServerUrl(other.url, { serverId: other.id }, {
                token: createAccountTokenForTests(other.id, { currentAccount: true }),
            });
            // Browser network boundary: the first Home still answered its public check, then drops every signed question.
            setRuntimeFetch(async (input, init) => {
                const { origin, pathname } = new URL(String(input));
                const home = origin === other.url ? other : silent;
                if (home === silent && pathname !== '/v1/features') {
                    return await new Promise<Response>((_, reject) => {
                        const stop = () => reject(new DOMException('Aborted', 'AbortError'));
                        held.set(stop, pathname);
                        if (init?.signal?.aborted) stop();
                        else init?.signal?.addEventListener('abort', stop, { once: true });
                    });
                }
                if (pathname.startsWith('/v1/features')) return Response.json(createRootLayoutFeaturesResponse({
                    capabilities: { serverIdentity: { serverIdentityId: home.id } },
                }));
                if (pathname === '/health' || pathname === '/v1/auth/ping') return Response.json({ ok: true });
                return createPlainAccountReadHttpResponse(pathname, init) ?? new Response(null, { status: 404 });
            });
            publishHomeAdmission(getActiveServerSnapshot(), { kind: 'offline', code: 'server_unreachable', retryable: true });
            const asking = switchConnectionToActiveServer().catch(() => null);
            await vi.waitFor(() => expect([...held.values()]).toContain('/v1/account/encryption/currentness'), { timeout: 10_000 });

            const switched = setActiveServerAndSwitch({ serverId: other.id, scope: 'device' });
            await vi.waitFor(() => {
                expect(isAppliedActiveServerRuntimeAvailable()).toBe(true);
                expect(getActiveServerSnapshot().serverId).toBe(other.id);
            }, { timeout: 10_000 });
            await Promise.all([asking, switched]);
        } finally {
            [...held.keys()].forEach(stop => stop());
            await disconnectActiveServerConnection();
            await resetServerReachabilitySupervisors();
            resetServerFeaturesClientForTests();
            resetRuntimeFetch();
            browser.restore();
        }
    });
});
