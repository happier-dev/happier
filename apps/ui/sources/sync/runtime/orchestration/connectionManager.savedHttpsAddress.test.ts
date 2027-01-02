import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createPlainAccountReadHttpResponse } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { createCompactSessionListRowFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { encodeBase64 } from '@/encryption/base64';
import { createPlainV2SessionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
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
    it.each([true, false])('keeps three Retry callers pending for the last Home answer (success: %s)', async (succeeds) => {
        const address = 'http://127.0.0.1:39837';
        const homeId = 'srv_retry_replaces_identity_read';
        const browser = await installBrowserRuntimeForTests({ url: address + '/' });
        const pendingReads = Array.from({ length: 3 }, () => ({
            started: createDeferred<AbortSignal | null>(), response: createDeferred<string>(),
        }));
        const retries: Promise<unknown>[] = [];
        const settled: unknown[] = [];
        let holding = false;
        let identityReads = 0;
        try {
            await seedPersistedHomeProfilesForTests({
                browserStorage: browser.storage, activeServerId: homeId,
                profiles: [{ id: homeId, name: 'Saved Home', serverIdentityId: homeId, source: 'url',
                    canonicalServerUrl: address, serverUrl: address, createdAt: 1, updatedAt: 1, lastUsedAt: 1 }],
            });
            resetServerProfilesRuntimeForTests({ preserveGenerations: true });
            await TokenStorage.setCredentialsForServerUrl(address, { serverId: homeId },
                { token: createAccountTokenForTests(homeId, { currentAccount: true }) });
            const credentials = await resolveBootCredentials('web');
            if (!credentials) throw new Error('expected the saved sign-in');
            setRuntimeFetch(async (input, init) => {
                const { pathname } = new URL(String(input));
                if (pathname.startsWith('/v1/features')) {
                    const pending = holding ? pendingReads[identityReads++] : undefined;
                    let serverIdentityId = homeId;
                    if (pending) {
                        pending.started.resolve(init?.signal ?? null);
                        serverIdentityId = await pending.response.promise;
                    }
                    return Response.json(createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId } } }));
                }
                return createPlainAccountReadHttpResponse(pathname, init) ?? new Response(null, { status: 404 });
            });
            await restoreConnectionToActiveServer(credentials);
            expect(isAppliedActiveServerRuntimeAvailable()).toBe(true);
            holding = true;
            const signals: Array<AbortSignal | null> = [];
            for (const [index, pending] of pendingReads.entries()) {
                const retry = retryActiveServerConnection();
                retries.push(retry.then(
                    () => { settled.push({ index, status: 'fulfilled' }); },
                    reason => { settled.push({ index, status: 'rejected', reason }); },
                ));
                signals.push(await pending.started.promise);
                if (index > 0) {
                    expect(signals[index - 1]?.aborted).toBe(true);
                    pendingReads[index - 1]!.response.resolve(homeId);
                }
            }
            // Let the two cancelled reads finish while the third Home answer is still held.
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(settled).toEqual([]);

            pendingReads[2]!.response.resolve(succeeds ? homeId : 'srv_different_home');
            await Promise.all(retries);
            expect(settled).toHaveLength(3);
            if (succeeds) {
                expect(settled.every(result => (result as { status: string }).status === 'fulfilled')).toBe(true);
                expect(isAppliedActiveServerRuntimeAvailable()).toBe(true);
            } else {
                expect(settled).toEqual(expect.arrayContaining(pendingReads.map((_, index) => ({
                    index, status: 'rejected', reason: expect.objectContaining({ message: expect.stringContaining('identity-mismatch') }),
                }))));
            }
        } finally {
            for (const pending of pendingReads) pending.response.resolve(homeId);
            await Promise.allSettled(retries);
            await disconnectActiveServerConnection();
            await resetServerReachabilitySupervisors();
            resetServerFeaturesClientForTests();
            resetRuntimeFetch();
            browser.restore();
        }
    });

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

    it.each(['before credential read', 'before first paint', 'after first paint'] as const)(
        'keeps the signed-in route and its Sessions when the first descriptor arrives %s',
        async timing => {
            const enteredUrl = 'https://entered-boot-home.test';
            const canonicalServerUrl = 'https://canonical-boot-home.test';
            const serverId = 'srv_boot_descriptor_timing';
            const descriptor = { v: 1 as const, homeServerIdentityId: serverId, canonicalServerUrl, revision: 1,
                endpoints: [{ kind: 'https' as const, url: canonicalServerUrl }] };
            const credentials = { token: createAccountTokenForTests('boot-account', { currentAccount: true }) };
            const browser = await installBrowserRuntimeForTests({ url: enteredUrl + '/sessions' });
            const session = createCompactSessionListRowFixture(createPlainV2SessionRecordFixture({ id: 'existing-session' }));
            const releaseDescriptor = createDeferred<void>();
            const signedOrigins = new Set<string>();
            let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
            try {
                await seedPersistedHomeProfilesForTests({
                    browserStorage: browser.storage, activeServerId: serverId,
                    profiles: [{ id: serverId, name: 'Saved Home', serverIdentityId: serverId, source: 'url',
                        serverUrl: enteredUrl, createdAt: 1, updatedAt: 1, lastUsedAt: 1 }],
                });
                expect(await TokenStorage.setCredentialsForServerUrl(enteredUrl, { serverId }, credentials)).toBe(true);
                setRuntimeFetch(async (input, init) => {
                    const { origin, pathname } = new URL(String(input));
                    const signed = new Headers(init?.headers).has('Authorization');
                    if (signed) signedOrigins.add(origin);
                    if (origin !== enteredUrl) return new Response(null, { status: 404 });
                    if (pathname.startsWith('/v1/features')) {
                        const features = createRootLayoutFeaturesResponse({
                            capabilities: { serverIdentity: { serverIdentityId: serverId } },
                        });
                        if (!signed) return Response.json(features);
                        await releaseDescriptor.promise;
                        return Response.json({ ...features, homeConnectionDescriptor: descriptor });
                    }
                    if (pathname === '/v2/sessions' || pathname === '/v2/sessions/active') {
                        return Response.json({ sessions: [session], nextCursor: null, hasNext: false });
                    }
                    return createPlainAccountReadHttpResponse(pathname, init) ?? new Response(null, { status: 404 });
                });

                const { AuthProvider, useAuth } = await import('@/auth/context/AuthContext');
                const { useSessionListRenderable } = await import('@/sync/store/hooks');
                const paints: Array<{ signedIn: boolean; sessionId?: string }> = [];
                function SessionsRoute() {
                    const { isAuthenticated } = useAuth();
                    const current = useSessionListRenderable(session.id);
                    paints.push({ signedIn: isAuthenticated, sessionId: current?.id });
                    return null;
                }
                async function start(first: boolean) {
                    let restore: Promise<void> | undefined;
                    const prepared = async () => {};
                    const boot: { credentials: Awaited<ReturnType<typeof resolveBootCredentials>> } = { credentials: null };
                    await runAppBootSequence({
                        loadFonts: prepared, sodiumReady: prepared(),
                        resolveCredentials: async receivePrepared => {
                            if (first && timing === 'before credential read') {
                                expect(await reconcileServerProfileHomeConnectionDescriptor({
                                    serverUrl: enteredUrl, observedServerIdentityId: serverId, descriptor,
                                })).toMatchObject({ kind: 'applied' });
                            }
                            return await resolveBootCredentials('web', undefined, receivePrepared);
                        },
                        prepareWarmCache: prepared, prepareSessionDrafts: prepared,
                        prepareTranslations: async () => {
                            if (!first || timing !== 'after first paint') {
                                releaseDescriptor.resolve();
                                await restore;
                            }
                        },
                        restoreSync: value => (restore = restoreConnectionToActiveServer(value)),
                        onReady: ({ credentials }) => { boot.credentials = credentials; },
                    });
                    const revisionAtFirstPaint = first && timing === 'after first paint' ? undefined : descriptor.revision;
                    expect(getActiveServerSnapshot().connectionDescriptorRevision).toBe(revisionAtFirstPaint);
                    expect(boot.credentials?.token === credentials.token).toBe(true);
                    screen = await renderScreen(React.createElement(AuthProvider, {
                        initialCredentials: boot.credentials, children: React.createElement(SessionsRoute),
                    }));
                    expect(paints[0]?.signedIn).toBe(true);
                    await act(async () => {
                        releaseDescriptor.resolve();
                        await restore;
                        await sync.refreshSessions({ awaitSessionListHydration: true });
                    });
                    await vi.waitFor(() => expect(paints.at(-1)).toEqual({ signedIn: true, sessionId: session.id }));
                    expect(paints.every(paint => paint.signedIn)).toBe(true);
                    expect(getActiveServerSnapshot()).toMatchObject({ serverId, serverUrl: canonicalServerUrl,
                        selectedConnectionAddress: enteredUrl, connectionDescriptorRevision: 1 });
                    await screen?.unmount();
                    screen = undefined;
                    await disconnectActiveServerConnection();
                }
                await start(true);
                resetServerFeaturesClientForTests();
                resetServerProfilesRuntimeForTests({ preserveGenerations: true });
                paints.length = 0;
                await start(false);
                expect([...signedOrigins]).toEqual([enteredUrl]);
            } finally {
                releaseDescriptor.resolve();
                await screen?.unmount();
                await disconnectActiveServerConnection();
                await resetServerReachabilitySupervisors();
                resetServerFeaturesClientForTests();
                resetRuntimeFetch();
                browser.restore();
            }
        },
    );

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
