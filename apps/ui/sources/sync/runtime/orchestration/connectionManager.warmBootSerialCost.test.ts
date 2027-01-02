import { afterEach, describe, expect, it, vi } from 'vitest';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createAccountTokenForTests, createRenewableSignIn } from '@/dev/testkit/fixtures/accountToken';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createPlainAccountReadHttpResponse } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { encodeBase64 } from '@/encryption/base64';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture, createSessionOwnerViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';

installTokenStorageWebPlatformMocks();
const { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } =
    await import('@/dev/testkit/harness/serverAccountConnectionHarness');
installDisconnectedServerSocketBoundary((socket) => {
    configureConnectedServerSocketBoundary(socket);
});
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();

const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { resolveBootCredentials } = await import('@/boot/resolveBootCredentials');
const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { getServerProfileById, reconcileServerProfileHomeConnectionDescriptor, resetServerProfilesRuntimeForTests } =
    await import('@/sync/domains/server/serverProfiles');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { clearRouteAnchorSessionId, setRouteAnchorSessionId } = await import('@/sync/domains/session/sessionSurfaceVisibility');
const { storage } = await import('@/sync/domains/state/storage');
const {
    acquireServerReachabilitySupervisor,
    invalidateServerReachabilitySupervisor,
    peekServerReachabilityState,
    reportServerRestarting,
    resetServerReachabilitySupervisors,
} = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
const { probeIrohHomeTunnelOrigin } = await import('@/sync/runtime/nativeIrohTunnels/probe');
const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
const { readHomeAdmission } = await import('@/sync/runtime/connectivity/homeAdmissionReadiness');
const { resetRuntimeFetch, setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { disconnectActiveServerConnection, restoreConnectionToActiveServer } = await import('./connectionManager');

describe('Piece 1 boot serial cost & encryption contracts', () => {
    afterEach(async () => {
        await disconnectActiveServerConnection();
        await resetServerReachabilitySupervisors();
        resetServerFeaturesClientForTests();
        resetRuntimeFetch();
    });

    it('starts encryption currentness without waiting on authenticated features when the saved descriptor matches, avoids duplicate features/pings, and keeps features on bearer renewal', async () => {
        const canonicalUrl = 'https://warm-boot-canonical.example.test';
        const reachedUrl = 'https://warm-boot-reached.example.test';
        const homeId = 'srv_warm_boot_serial_cost';
        const accountId = 'warm-boot-account';
        const signInId = 'warm-boot-sid';
        const secret = encodeBase64(new Uint8Array(32).fill(49), 'base64url');
        const stored = {
            token: createAccountTokenForTests(accountId, { currentAccount: true, signInId, expiresAtSeconds: 4_102_444_000 }),
            secret,
        };
        const renewed = { ...createRenewableSignIn(accountId, signInId), secret };
        const descriptor = {
            v: 1 as const,
            homeServerIdentityId: homeId,
            canonicalServerUrl: canonicalUrl,
            revision: 3,
            endpoints: [
                { kind: 'iroh' as const, endpointId: 'b'.repeat(64), relayUrls: ['https://relay.example.test/'] },
                { kind: 'https' as const, url: reachedUrl },
            ],
        };
        const browser = await installBrowserRuntimeForTests({ url: reachedUrl + '/session/s1' });
        Object.assign(browser.window, { __HAPPIER_WEB_RUNTIME_CONFIG__: { serverUrl: reachedUrl } });
        const releaseFeatures = createDeferred<void>();
        const currentnessStarted = createDeferred<void>();
        const paths: string[] = [];
        try {
            await seedPersistedHomeProfilesForTests({
                browserStorage: browser.storage,
                activeServerId: homeId,
                profiles: [{
                    id: homeId,
                    name: 'Saved Warm Home',
                    serverIdentityId: homeId,
                    source: 'url',
                    canonicalServerUrl: reachedUrl,
                    serverUrl: reachedUrl,
                    createdAt: 1,
                    updatedAt: 1,
                    lastUsedAt: 1,
                }],
            });
            await TokenStorage.setCredentialsForServerUrl(reachedUrl, { serverId: homeId }, stored);
            const applied = await reconcileServerProfileHomeConnectionDescriptor({
                serverUrl: reachedUrl,
                descriptor,
                observedServerIdentityId: homeId,
                reachedDirectly: true,
            });
            expect(applied.kind).toBe('applied');
            resetServerProfilesRuntimeForTests({ preserveGenerations: true });

            setRuntimeFetch(async (input, init) => {
                const { pathname } = new URL(String(input));
                paths.push(pathname);
                if (pathname === '/v1/features/authenticated') {
                    await releaseFeatures.promise;
                    return Response.json({
                        ...createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: homeId } } }),
                        homeConnectionDescriptor: descriptor,
                    });
                }
                if (pathname === '/v1/features') {
                    return Response.json(createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: homeId } } }));
                }
                if (pathname === '/v1/account/encryption/currentness') {
                    currentnessStarted.resolve();
                    return Response.json(createAccountEncryptionCurrentnessFixtureForCredentials(stored));
                }
                if (pathname === '/v1/account/encryption') {
                    return Response.json({ mode: 'e2ee', updatedAt: 1 });
                }
                if (pathname === ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1) {
                    return Response.json(renewed);
                }
                if (pathname === '/v2/sessions' || pathname === '/v2/sessions/active') {
                    return Response.json({ sessions: [], nextCursor: null, hasNext: false });
                }
                return createPlainAccountReadHttpResponse(pathname, init) ?? new Response(null, { status: 404 });
            });

            const credentials = await resolveBootCredentials('web');
            expect(credentials).not.toBeNull();
            const restore = restoreConnectionToActiveServer(credentials!);

            // 1D: encryption/currentness MUST start while /v1/features/authenticated is still pending!
            await vi.waitFor(() => expect(paths).toContain('/v1/account/encryption/currentness'), { timeout: 3_000 });
            await currentnessStarted.promise;
            releaseFeatures.resolve();
            await restore;

            // Let features refresh settle, then renew the same Account's bearer in storage.
            await vi.waitFor(() => expect(paths.filter(p => p === '/v1/features/authenticated')).toHaveLength(1), { timeout: 3_000 });
            expect(await TokenStorage.setCredentialsForServerUrl(canonicalUrl, { serverId: homeId }, renewed)).toBe(true);
            await new Promise((r) => setTimeout(r, 80));

            // 1A: ensureHomeTransportForActiveSwitch probes the Iroh->HTTPS fallback ONCE;
            // syncInit & apiSocket hand on that verified transport/lease with 0 duplicate /v1/features and <= 1 /v1/auth/ping.
            expect(paths.filter(p => p === '/v1/features')).toHaveLength(1);
            expect(paths.filter(p => p === '/v1/auth/ping').length).toBeLessThanOrEqual(1);
            // 1B: same-Account bearer renewal keeps the ready authenticated features snapshot (1 read, not 2-3!).
            expect(paths.filter(p => p === '/v1/features/authenticated')).toHaveLength(1);
        } finally {
            releaseFeatures.resolve();
            await disconnectActiveServerConnection();
            browser.restore();
        }
    });

    it('requests the routed Session beside Settings and still enforces synced clientEncryptionRequirementV1=require_e2ee before applying', async () => {
        const address = 'https://warm-boot-route-settings.example.test';
        const homeId = 'srv_warm_boot_route_settings';
        const accountId = 'route-settings-account';
        const secretBytes = new Uint8Array(32).fill(53);
        const stored = {
            token: createAccountTokenForTests(accountId, { currentAccount: true }),
            secret: encodeBase64(secretBytes, 'base64url'),
        };
        const encryptedSettingsBlob = sealAccountScopedBlobCiphertext({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            kind: 'account_settings',
            material: { type: 'legacy', secret: secretBytes },
            payload: { clientEncryptionRequirementV1: 'require_e2ee' },
            randomBytes: (size: number) => new Uint8Array(size).fill(7),
        });
        const descriptor = {
            v: 1 as const,
            homeServerIdentityId: homeId,
            canonicalServerUrl: address,
            revision: 1,
            endpoints: [{ kind: 'https' as const, url: address }],
        };
        const browser = await installBrowserRuntimeForTests({ url: `${address}/session/opened-plain?serverId=${homeId}` });
        Object.assign(browser.window, { __HAPPIER_WEB_RUNTIME_CONFIG__: { serverUrl: address } });
        const releaseSettings = createDeferred<void>();
        const paths: string[] = [];
        const sessionRow = createPlainSessionCurrentProjectionRecordFixture({ id: 'opened-plain' });
        try {
            await seedPersistedHomeProfilesForTests({
                browserStorage: browser.storage,
                activeServerId: homeId,
                profiles: [{
                    id: homeId,
                    name: 'Route Settings Home',
                    serverIdentityId: homeId,
                    source: 'url',
                    canonicalServerUrl: address,
                    serverUrl: address,
                    createdAt: 1,
                    updatedAt: 1,
                    lastUsedAt: 1,
                }],
            });
            await TokenStorage.setCredentialsForServerUrl(address, { serverId: homeId }, stored);
            await reconcileServerProfileHomeConnectionDescriptor({
                serverUrl: address,
                descriptor,
                observedServerIdentityId: homeId,
                reachedDirectly: true,
            });
            resetServerProfilesRuntimeForTests({ preserveGenerations: true });

            setRuntimeFetch(async (input, init) => {
                const { pathname } = new URL(String(input));
                paths.push(pathname);
                if (pathname.startsWith('/v1/features')) {
                    return Response.json({
                        ...createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: homeId } } }),
                        homeConnectionDescriptor: descriptor,
                    });
                }
                if (pathname === '/v1/account/encryption/currentness') {
                    return Response.json(createAccountEncryptionCurrentnessFixtureForCredentials(stored));
                }
                if (pathname === '/v1/account/encryption') {
                    return Response.json({ mode: 'e2ee', updatedAt: 1 });
                }
                if (pathname === '/v2/account/settings') {
                    await releaseSettings.promise;
                    return Response.json({
                        content: { t: 'encrypted', c: encryptedSettingsBlob },
                        version: 2,
                    });
                }
                if (pathname === '/v2/sessions/opened-plain') {
                    return Response.json({
                        session: {
                            ...sessionRow,
                            viewer: createSessionOwnerViewerFixture(createSessionFixture({ id: 'opened-plain' })),
                        },
                    });
                }
                if (pathname === '/v2/sessions/read-batch') {
                    return Response.json({
                        sessions: [{
                            id: 'opened-plain',
                            status: 200,
                            body: {
                                session: {
                                    ...sessionRow,
                                    viewer: createSessionOwnerViewerFixture(createSessionFixture({ id: 'opened-plain' })),
                                },
                            },
                        }],
                    });
                }
                if (pathname === '/v2/sessions' || pathname === '/v2/sessions/active') {
                    return Response.json({ sessions: [], nextCursor: null, hasNext: false });
                }
                return createPlainAccountReadHttpResponse(pathname, init) ?? new Response(null, { status: 404 });
            });

            const credentials = await resolveBootCredentials('web');
            expect(credentials).not.toBeNull();
            setRouteAnchorSessionId('opened-plain', homeId);
            await restoreConnectionToActiveServer(credentials!);

            // 1C speed contract: routed Session HTTP read starts WHILE /v2/account/settings is still pending!
            await vi.waitFor(() => {
                expect(paths).toContain('/v2/account/settings');
                expect(paths.some(p => p === '/v2/sessions/opened-plain' || p === '/v2/sessions/read-batch')).toBe(true);
            }, { timeout: 3_000 });

            // 1C security contract: before Settings settles, the plain Session is NOT applied to the store.
            expect(storage.getState().sessions['opened-plain']).toBeUndefined();

            // Release Settings with clientEncryptionRequirementV1 = 'require_e2ee'.
            releaseSettings.resolve();
            await vi.waitFor(() => expect(storage.getState().settings.clientEncryptionRequirementV1).toBe('require_e2ee'), { timeout: 3_000 });
            await new Promise((r) => setTimeout(r, 80));

            // Plain Session MUST remain refused (never applied under require_e2ee).
            expect(storage.getState().sessions['opened-plain']).toBeUndefined();
        } finally {
            clearRouteAnchorSessionId('opened-plain');
            releaseSettings.resolve();
            await disconnectActiveServerConnection();
            browser.restore();
        }
    });

    it('still refuses a taken-back sign-in (401) for an encrypted Account when saved descriptor matches', async () => {
        const address = 'https://warm-boot-revoked.example.test';
        const homeId = 'srv_warm_boot_revoked';
        const stored = {
            token: createAccountTokenForTests('revoked-account', { currentAccount: true }),
            secret: encodeBase64(new Uint8Array(32).fill(51), 'base64url'),
        };
        const descriptor = {
            v: 1 as const,
            homeServerIdentityId: homeId,
            canonicalServerUrl: address,
            revision: 1,
            endpoints: [{ kind: 'https' as const, url: address }],
        };
        const browser = await installBrowserRuntimeForTests({ url: address + '/' });
        Object.assign(browser.window, { __HAPPIER_WEB_RUNTIME_CONFIG__: { serverUrl: address } });
        try {
            await seedPersistedHomeProfilesForTests({
                browserStorage: browser.storage,
                activeServerId: homeId,
                profiles: [{
                    id: homeId,
                    name: 'Revoked Home',
                    serverIdentityId: homeId,
                    source: 'url',
                    canonicalServerUrl: address,
                    serverUrl: address,
                    createdAt: 1,
                    updatedAt: 1,
                    lastUsedAt: 1,
                }],
            });
            await TokenStorage.setCredentialsForServerUrl(address, { serverId: homeId }, stored);
            await reconcileServerProfileHomeConnectionDescriptor({
                serverUrl: address,
                descriptor,
                observedServerIdentityId: homeId,
                reachedDirectly: true,
            });
            resetServerProfilesRuntimeForTests({ preserveGenerations: true });

            setRuntimeFetch(async (input) => {
                const { pathname } = new URL(String(input));
                if (pathname === '/v1/account/encryption/currentness') {
                    return Response.json({ error: 'Invalid token' }, { status: 401 });
                }
                if (pathname === '/v1/features') {
                    return Response.json(createRootLayoutFeaturesResponse({
                        capabilities: { serverIdentity: { serverIdentityId: homeId }, auth: { keyChallenge: { v2: true } } },
                    }));
                }
                if (pathname === '/v1/auth/challenge') {
                    return Response.json({
                        challengeId: 'cmwarmbootrevoked00000000001',
                        nonce: encodeBase64(new Uint8Array(32).fill(1), 'base64'),
                        issuedAt: new Date().toISOString(),
                        expiresAt: new Date(Date.now() + 60_000).toISOString(),
                        audience: { origin: address, serverIdentityId: homeId },
                    });
                }
                if (pathname === '/v1/auth') {
                    return Response.json({ error: 'account-not-found' }, { status: 401 });
                }
                return Response.json({ error: 'Invalid token' }, { status: 401 });
            });

            const credentials = await resolveBootCredentials('web');
            expect(credentials).not.toBeNull();
            await expect(restoreConnectionToActiveServer(credentials!)).rejects.toBeDefined();
            expect(readHomeAdmission(getActiveServerSnapshot())?.verdict).toMatchObject({ kind: 'auth_failed' });
            expect(getServerProfileById(homeId)?.homeConnectionDescriptor?.revision).toBe(1);
        } finally {
            await disconnectActiveServerConnection();
            browser.restore();
        }
    });

    it('still transitions to a newer Home descriptor revision returned by the parallel features read', async () => {
        const address = 'https://warm-boot-descriptor-bump.example.test';
        const homeId = 'srv_warm_boot_descriptor_bump';
        const stored = { token: createAccountTokenForTests('bump-account', { currentAccount: true }) };
        const descriptorV1 = {
            v: 1 as const,
            homeServerIdentityId: homeId,
            canonicalServerUrl: address,
            revision: 1,
            endpoints: [{ kind: 'https' as const, url: address }],
        };
        const descriptorV2 = {
            v: 1 as const,
            homeServerIdentityId: homeId,
            canonicalServerUrl: address,
            revision: 2,
            endpoints: [{ kind: 'https' as const, url: address }],
        };
        const browser = await installBrowserRuntimeForTests({ url: address + '/' });
        Object.assign(browser.window, { __HAPPIER_WEB_RUNTIME_CONFIG__: { serverUrl: address } });
        try {
            await seedPersistedHomeProfilesForTests({
                browserStorage: browser.storage,
                activeServerId: homeId,
                profiles: [{
                    id: homeId,
                    name: 'Bump Home',
                    serverIdentityId: homeId,
                    source: 'url',
                    canonicalServerUrl: address,
                    serverUrl: address,
                    createdAt: 1,
                    updatedAt: 1,
                    lastUsedAt: 1,
                }],
            });
            await TokenStorage.setCredentialsForServerUrl(address, { serverId: homeId }, stored);
            await reconcileServerProfileHomeConnectionDescriptor({
                serverUrl: address,
                descriptor: descriptorV1,
                observedServerIdentityId: homeId,
                reachedDirectly: true,
            });
            resetServerProfilesRuntimeForTests({ preserveGenerations: true });

            setRuntimeFetch(async (input, init) => {
                const { pathname } = new URL(String(input));
                if (pathname.startsWith('/v1/features')) {
                    return Response.json({
                        ...createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: homeId } } }),
                        homeConnectionDescriptor: descriptorV2,
                    });
                }
                if (pathname === '/v2/sessions' || pathname === '/v2/sessions/active') {
                    return Response.json({ sessions: [], nextCursor: null, hasNext: false });
                }
                return createPlainAccountReadHttpResponse(pathname, init) ?? new Response(null, { status: 404 });
            });

            const credentials = await resolveBootCredentials('web');
            expect(credentials).not.toBeNull();
            setRouteAnchorSessionId('opened-plain', homeId);
            await restoreConnectionToActiveServer(credentials!);

            await vi.waitFor(() => {
                expect(getServerProfileById(homeId)?.homeConnectionDescriptor?.revision).toBe(2);
                expect(getActiveServerSnapshot().connectionDescriptorRevision).toBe(2);
            }, { timeout: 3_000 });
        } finally {
            await disconnectActiveServerConnection();
            browser.restore();
        }
    });

    it.each(['online', 'offline'] as const)(
        'never leaves skipInitialPlainHttpIdentityCheck armed when acquiring while %s, so a takeover sends 0 signed requests on the next probe',
        async (initialPhase) => {
            const plainUrl = `http://192.0.2.44:${initialPhase === 'online' ? 3051 : 3052}`;
            const homeId = `srv_skip_not_armed_${initialPhase}`;
            const token = createAccountTokenForTests(`skip-account-${initialPhase}`, { currentAccount: true });
            const browser = await installBrowserRuntimeForTests({ url: plainUrl + '/' });
            let answeringIdentity = homeId;
            let pingStatus = initialPhase === 'online' ? 200 : 503;
            const signedAfterTakeover: string[] = [];
            let publicProbesAfterTakeover = 0;
            let trackingTakeover = false;
            let lease1: { release: () => Promise<void> } | null = null;
            let lease2: { release: () => Promise<void> } | null = null;
            try {
                await adoptHomeProfile({
                    source: 'url',
                    descriptor: {
                        serverUrl: plainUrl,
                        canonicalServerUrl: plainUrl,
                        homeServerIdentityId: homeId,
                    },
                });
                setRuntimeFetch(async (input, init) => {
                    const { pathname } = new URL(String(input));
                    const signed = new Headers(init?.headers).has('Authorization');
                    if (trackingTakeover && signed) signedAfterTakeover.push(pathname);
                    if (pathname === '/v1/features') {
                        if (trackingTakeover) publicProbesAfterTakeover += 1;
                        return Response.json(createRootLayoutFeaturesResponse({
                            capabilities: { serverIdentity: { serverIdentityId: answeringIdentity } },
                        }));
                    }
                    if (pathname === '/v1/auth/ping') {
                        return pingStatus === 200
                            ? Response.json({ ok: true })
                            : new Response('unavailable', { status: pingStatus });
                    }
                    return new Response(null, { status: 404 });
                });

                lease1 = await acquireServerReachabilitySupervisor({
                    serverUrl: plainUrl,
                    runtimeOrigin: plainUrl,
                    token,
                });
                await vi.waitFor(() => {
                    expect(peekServerReachabilityState(plainUrl, token)?.phase).toBe(initialPhase);
                }, { timeout: 3_000 });

                // Second acquire with skipInitialPlainHttpIdentityCheck while already online or offline:
                // must NOT arm skipNextPlainHttpIdentityCheckOrigin for any later probe or supervisor retry.
                lease2 = await acquireServerReachabilitySupervisor({
                    serverUrl: plainUrl,
                    runtimeOrigin: plainUrl,
                    token,
                    skipInitialPlainHttpIdentityCheck: true,
                });

                // Another machine now answers at the plain-HTTP address.
                answeringIdentity = 'srv_impostor_machine';
                pingStatus = 200;
                trackingTakeover = true;

                // Trigger the supervisor's own retry path directly (without invalidateEntrySupervisor clearing state).
                if (initialPhase === 'online') {
                    reportServerRestarting(plainUrl, 10, token);
                }

                await vi.waitFor(() => {
                    expect(publicProbesAfterTakeover).toBeGreaterThanOrEqual(1);
                    expect(peekServerReachabilityState(plainUrl, token)?.phase).toBe('offline');
                }, { timeout: 5_000 });
                expect(signedAfterTakeover).toEqual([]);
            } finally {
                await lease2?.release();
                await lease1?.release();
                await resetServerReachabilitySupervisors();
                browser.restore();
            }
        },
    );

    it('keeps a live canonical Home entry selected and online at A when a handoff probe for candidate B refuses its ping', async () => {
        const canonicalUrl = 'https://canonical-ab-home.example.test';
        const originA = 'https://origin-a.example.test';
        const originB = 'https://origin-b.example.test';
        const homeId = 'srv_canonical_ab_home';
        const token = createAccountTokenForTests('ab-account', { currentAccount: true });
        const browser = await installBrowserRuntimeForTests({ url: originA + '/' });
        let handedOffLease: { release: () => Promise<void> } | null = null;
        let liveLeaseA: { release: () => Promise<void> } | null = null;
        const captureHandedOffLease = (lease: { release: () => Promise<void> }) => {
            handedOffLease = lease;
        };
        const pingOrigins: string[] = [];
        try {
            setRuntimeFetch(async (input) => {
                const { origin, pathname } = new URL(String(input));
                if (pathname === '/v1/features') {
                    return Response.json(createRootLayoutFeaturesResponse({
                        capabilities: { serverIdentity: { serverIdentityId: homeId } },
                    }));
                }
                if (pathname === '/v1/auth/ping') {
                    pingOrigins.push(origin);
                    if (origin === originA) return Response.json({ ok: true });
                    return new Response('candidate unavailable', { status: 503 });
                }
                return new Response(null, { status: 404 });
            });

            // Establish live Home online at origin A under canonicalUrl.
            liveLeaseA = await acquireServerReachabilitySupervisor({
                serverUrl: canonicalUrl,
                runtimeOrigin: originA,
                token,
            });
            await vi.waitFor(() => {
                expect(peekServerReachabilityState(canonicalUrl, token)?.phase).toBe('online');
            }, { timeout: 3_000 });
            expect(pingOrigins).toEqual([originA]);

            // Probe candidate B with onReadyLease: B refuses its ping (503).
            const probeResult = await probeIrohHomeTunnelOrigin(
                originB,
                {
                    remoteHostId: homeId,
                    homeServerIdentityId: homeId,
                    canonicalServerUrl: canonicalUrl,
                    verification: { kind: 'authenticated', token },
                },
                {
                    onReadyLease: captureHandedOffLease,
                },
            );

            // Candidate B must NOT be admitted, must have actually probed B, and live entry at A must stay online.
            expect(probeResult.ok).toBe(false);
            expect(handedOffLease).toBeNull();
            expect(pingOrigins).toContain(originB);
            expect(peekServerReachabilityState(canonicalUrl, token)?.phase).toBe('online');

            // Confirm live canonical entry still probes A (not B) on recheck.
            pingOrigins.length = 0;
            await invalidateServerReachabilitySupervisor({ serverUrl: canonicalUrl, token, supersede: true });
            await vi.waitFor(() => expect(pingOrigins).toEqual([originA]), { timeout: 3_000 });
            expect(peekServerReachabilityState(canonicalUrl, token)?.phase).toBe('online');
        } finally {
            const releaseHandedOff = handedOffLease as { release: () => Promise<void> } | null;
            await releaseHandedOff?.release();
            await liveLeaseA?.release();
            await resetServerReachabilitySupervisors();
            browser.restore();
        }
    });
});
