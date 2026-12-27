import { t } from '@/text';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { createTokenStorageModuleMock } from '@/dev/testkit';
import { installReactNativeWebMock } from '@/dev/testkit/mocks/reactNative';
import type { AuthCredentials } from '@/auth/storage/authCredentials';
import { IrohError } from '@happier-dev/iroh-native';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { encodeBase64 } from '@/encryption/base64';


const CANONICAL_URL = 'https://ingressless-home.example.test';
const HOME_ENDPOINT_ID = 'a'.repeat(64);
const RELAY_URLS = ['https://relay.happier.test/'];
const HOME_DESCRIPTOR = {
    v: 1, homeServerIdentityId: 'srv_home_a', canonicalServerUrl: CANONICAL_URL, revision: 1,
    endpoints: [{ kind: 'iroh', endpointId: HOME_ENDPOINT_ID, relayUrls: RELAY_URLS }],
} satisfies HomeConnectionDescriptorV1;

const nativeRuntimeMock = {
    ensureHomeTunnel: vi.fn(async () => {
        throw new Error('a browser must never acquire the native loopback lease');
    }),
    releaseHomeTunnel: vi.fn(async () => undefined),
    releaseActiveHomeTunnels: vi.fn(async () => undefined),
    releaseLeasesForStaleTargets: vi.fn(async () => undefined),
    markSuspended: vi.fn(),
    markForeground: vi.fn(async () => undefined),
    listTunnels: vi.fn(() => ({ leases: [], platformLimitations: [] })),
    subscribeRecoveryRequired: vi.fn(() => () => undefined),
};

type Published = Readonly<{
    target: Readonly<{ serverId: string; generation: number }>;
    leaseId: string;
    runtimeOrigin?: string;
    homeCarrier?: unknown;
    carrier: 'https' | 'iroh';
}>;

const publishSpy = vi.fn((_publication: Published) => true);
const releasePublicationSpy = vi.fn(
    (_release: Readonly<{ target: Readonly<{ serverId: string; generation: number }>; leaseId: string }>) => true,
);
const acquireBrowserCarrierSpy = vi.fn();

function createBrowserCarrier(leaseId: string, release: () => Promise<void> = async () => {}) {
    return {
        leaseId,
        homeServerIdentityId: 'srv_home_a',
        endpointId: HOME_ENDPOINT_ID,
        appliedRelayUrls: RELAY_URLS,
        readObservedPath: () => 'relay' as const,
        request: async () => new Response(null, { status: 200 }),
        createWebSocket: () => ({}),
        release: vi.fn(release),
    };
}

function mockEnvironment(options: Readonly<{
    profile?: Record<string, unknown> | null;
    browserHost?: boolean;
    snapshot?: Record<string, unknown>;
    credentials?: AuthCredentials;
    publishedHomeCarrier?: ReturnType<typeof createBrowserCarrier>;
}> = {}): Readonly<{
    syncSwitchServer: ReturnType<typeof vi.fn>;
    retryNow: ReturnType<typeof vi.fn>;
    readCredentials: () => AuthCredentials;
}> {
    let storedCredentials: AuthCredentials = options.credentials ?? { token: 'home-token', secret: 'home-secret' };
    const snapshot = options.snapshot ?? {
        serverId: 'srv_home_a',
        serverUrl: CANONICAL_URL,
        generation: 42,
    };
    vi.doMock('@/sync/domains/server/serverRuntime', async (importOriginal) => ({
        ...(await importOriginal<typeof import('@/sync/domains/server/serverRuntime')>()),
        getActiveServerSnapshot: () => snapshot,
        getActiveServerHomeCarrier: () => options.publishedHomeCarrier ?? null,
        captureActiveServerRuntimeTarget: () => ({
            serverId: String(snapshot.serverId ?? ''),
            generation: Number(snapshot.generation ?? 0),
        }),
        publishActiveServerRuntimeOrigin: publishSpy,
        releaseActiveServerRuntimeOrigin: releasePublicationSpy,
    }));
    vi.doMock('@/sync/domains/server/serverProfiles', async (importOriginal) => ({
        ...(await importOriginal<typeof import('@/sync/domains/server/serverProfiles')>()),
        getServerProfileById: () => (options.profile === undefined
            ? {
                id: 'profile-a',
                serverIdentityId: 'srv_home_a',
                serverUrl: CANONICAL_URL,
                homeConnectionDescriptor: HOME_DESCRIPTOR,
            }
            : options.profile),
        getSavedHomeConnectionAddress: (input: Readonly<{ canonicalServerUrl: string }>) => input.canonicalServerUrl,
        // No saved runtime origin: carrier policy selects from the descriptor.
        getSavedHomeConnectionSnapshot: () => null,
    }));
    vi.doMock('@/auth/storage/tokenStorage', async (importOriginal) => await createTokenStorageModuleMock({
        importOriginal,
        tokenStorage: {
            getCredentials: vi.fn(async () => storedCredentials),
            getCredentialsForServerUrl: vi.fn(async () => storedCredentials),
            setCredentialsForServerUrl: vi.fn(async (_url: string, _options: unknown, credentials: AuthCredentials) => {
                storedCredentials = credentials;
                return true;
            }),
        },
    }));
    const syncSwitchServer = vi.fn(async () => {});
    const retryNow = vi.fn();
    vi.doMock('@/sync/sync', () => ({ subscribeFocusedConnection: () => () => {}, syncSwitchServer, retireRefusedHomeRequests: () => {}, sync: { retryNow, getAccountEncryptionObservationBinding: () => null }, syncRestore: vi.fn() }));
    vi.doMock('@/sync/http/client', async (importOriginal) => ({
        ...(await importOriginal<typeof import('@/sync/http/client')>()),
        abortServerFetches: vi.fn(),
    }));
    vi.doMock('@/sync/runtime/nativeIrohTunnels/runtime', () => ({
        getIrohHomeTunnelRuntime: () => nativeRuntimeMock,
    }));
    vi.doMock('@/sync/runtime/nativeLoopbackTunnels/runtime', () => ({
        startNativeLoopbackTunnelRuntimeAppStateLifecycle: vi.fn(),
    }));
    vi.doMock('@/sync/runtime/browserIroh/hostEligibility', () => ({
        resolveBrowserIrohHostDecision: () => (
            options.browserHost === false ? { eligible: false, reason: 'not_web' } : { eligible: true }
        ),
    }));
    vi.doMock('@/sync/runtime/browserIroh/homeCarrier/browserHomeCarrier', async (importOriginal) => {
        const actual = await importOriginal<
            typeof import('@/sync/runtime/browserIroh/homeCarrier/browserHomeCarrier')
        >();
        return { ...actual, acquireBrowserIrohHomeCarrier: acquireBrowserCarrierSpy };
    });
    return { syncSwitchServer, retryNow, readCredentials: () => storedCredentials };
}

afterEach(async () => {
    // A renewal started by the last case may still be loading its modules.
    await vi.dynamicImportSettled();
    vi.resetModules();
    vi.clearAllMocks();
    // `mockClear` keeps queued one-shot values, so an assertion failure could
    // otherwise leak an unconsumed carrier into the next test.
    acquireBrowserCarrierSpy.mockReset();
    nativeRuntimeMock.ensureHomeTunnel.mockReset();
});

/** A declared origin at the fetch boundary, recording every credential it receives; null proves no Home. */
async function serveDeclaredHome(serverIdentityId: string | null): Promise<Array<string | null>> {
    const authorizations: Array<string | null> = [];
    const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    setRuntimeFetch(async (input, init) => {
        authorizations.push(new Headers(init?.headers).get('Authorization'));
        if (serverIdentityId === null) return new Response('{}', { status: 503 });
        return new Response(JSON.stringify(String(input).endsWith('/v1/features')
            ? { features: {}, capabilities: { serverIdentity: { serverIdentityId } } }
            : { ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    return authorizations;
}

describe('focused-Home browser Iroh carrier selection', () => {
    it('renews a 45-day dormant recovery-key app over its sole Iroh carrier', async ({ onTestFinished }) => {
        const secret = new Uint8Array(32).fill(17);
        const token = (expiresAtSeconds: number) => createAccountTokenForTests('account-a', {
            currentAccount: true, signInId: 'sign-in-a', expiresAtSeconds,
        });
        const expired = token(Math.floor(Date.now() / 1000) - 45 * 86_400);
        const renewed = token(Math.floor(Date.now() / 1000) + 30 * 86_400);
        const enrollment = { ...createBrowserCarrier('keyed-enrollment-lease'),
            request: vi.fn(async (input: string) => {
                const path = new URL(input).pathname;
                if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({
                    capabilities: { auth: { methods: [], keyChallenge: { v2: true }, signup: { methods: [] },
                        login: { methods: [], requiredProviders: [] }, recovery: { providerReset: { providers: [] } },
                        ui: { autoRedirect: { enabled: false, providerId: null } }, providers: {}, misconfig: [] },
                        serverIdentity: { serverIdentityId: 'srv_home_a' } },
                }));
                if (path === '/v1/auth/challenge') return Response.json({ challengeId: 'keyed-challenge', nonce: 'nonce',
                    issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                    audience: { origin: CANONICAL_URL, serverIdentityId: 'srv_home_a' } });
                if (path === '/v1/auth') return Response.json({ token: renewed });
                throw new Error(`Unexpected authentication path ${path}`);
            }) };
        const authenticated = createBrowserCarrier('keyed-authenticated-lease');
        acquireBrowserCarrierSpy.mockImplementation(async request => request.purpose === 'enrollment' ? enrollment : authenticated);
        mockEnvironment();
        // The carrier lookup and credential vault must resolve the same persisted Home.
        vi.doUnmock('@/sync/domains/server/serverProfiles');
        vi.doUnmock('@/auth/storage/tokenStorage');
        // The DOM provides the browser storage port; the platform selects it.
        vi.doMock('react-native', installReactNativeWebMock());
        onTestFinished(() => { vi.doUnmock('react-native'); });
        const browser = await installBrowserRuntimeForTests({ url: CANONICAL_URL });
        onTestFinished(() => browser.restore());
        const { adoptHomeProfile, getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
        const home = { serverId: HOME_DESCRIPTOR.homeServerIdentityId };
        await adoptHomeProfile({ descriptor: HOME_DESCRIPTOR, source: 'manual' });
        expect(getServerProfileById(home.serverId)?.serverUrl).toBe(CANONICAL_URL);
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = { token: expired, secret: encodeBase64(secret) };
        expect(await TokenStorage.setCredentialsForServerUrl(CANONICAL_URL, home, credentials)).toBe(true);
        const { switchConnectionToActiveServer } = await import('./connectionManager');
        await switchConnectionToActiveServer();
        expect(enrollment.request.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
            '/v1/features', '/v1/auth/challenge', '/v1/auth',
        ]);
        expect(enrollment.release).toHaveBeenCalled();
        expect(await TokenStorage.getCredentialsForServerUrl(CANONICAL_URL, home)).toEqual({ ...credentials, token: renewed });
        expect(acquireBrowserCarrierSpy).toHaveBeenCalledWith(expect.objectContaining({
            purpose: 'authenticated_home', credentials: expect.objectContaining({ token: renewed }),
        }));
    }, 180_000);
    it('claims a refresh credential for a paired app over the applied Iroh carrier', async () => {
        const issue = (jti: string) => `e30.${Buffer.from(JSON.stringify({
            sub: 'account-a', sid: 'sign-in-a', jti, tokenEpoch: 0,
            provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
        })).toString('base64url')}.signature`;
        const old = issue('before-bootstrap');
        const renewed = issue('after-bootstrap');
        const authenticated = { ...createBrowserCarrier('authenticated-lease'),
            request: vi.fn(async () => Response.json({ token: renewed, refreshCredential: 'hpr1.signin.first' })) };
        acquireBrowserCarrierSpy.mockResolvedValue(authenticated);
        const { readCredentials } = mockEnvironment({ credentials: { token: old }, publishedHomeCarrier: authenticated });
        const { switchConnectionToActiveServer } = await import('./connectionManager');
        await expect(switchConnectionToActiveServer()).resolves.toMatchObject({ token: old });
        await vi.waitFor(() => {
            expect(readCredentials()).toMatchObject({ token: renewed, refreshCredential: 'hpr1.signin.first' });
        });
        expect(authenticated.request).toHaveBeenCalledWith(
            `${CANONICAL_URL}/v1/auth/refresh/bootstrap`, expect.objectContaining({ method: 'POST' }), expect.any(Function),
        );
    });
    it('renews a 45-day dormant paired app through the sole Iroh carrier before authenticated publication', async () => {
        const token = (exp: number) => `e30.${Buffer.from(JSON.stringify({ sub: 'account-a', exp })).toString('base64url')}.signature`;
        const expired = token(Math.floor(Date.now() / 1000) - 45 * 86_400);
        const renewed = token(Math.floor(Date.now() / 1000) + 86_400);
        const enrollment = { ...createBrowserCarrier('enrollment-lease'),
            request: vi.fn(async () => Response.json({ token: renewed, refreshCredential: 'hpr1.signin.rotated' })) };
        const authenticated = createBrowserCarrier('authenticated-lease');
        acquireBrowserCarrierSpy.mockImplementation(async request => request.purpose === 'enrollment' ? enrollment : authenticated);
        const { readCredentials, syncSwitchServer } = mockEnvironment({
            credentials: { token: expired, refreshCredential: 'hpr1.signin.original' },
        });
        const { switchConnectionToActiveServer } = await import('./connectionManager');
        await switchConnectionToActiveServer();
        expect(enrollment.request).toHaveBeenCalledWith(
            `${CANONICAL_URL}/v1/auth/refresh-credential`, expect.objectContaining({ method: 'POST' }), expect.any(Function),
        );
        expect(enrollment.release).toHaveBeenCalled();
        expect(acquireBrowserCarrierSpy).toHaveBeenCalledWith(expect.objectContaining({
            purpose: 'authenticated_home', credentials: expect.objectContaining({ token: renewed }),
        }));
        expect(readCredentials().token).toBe(renewed);
        expect(syncSwitchServer).toHaveBeenCalled();
    });
    it('releases the focused Iroh carrier and reselects HTTPS when this device switches to Standard only', async () => {
        const carrier = createBrowserCarrier('browser-lease-before-policy-change');
        acquireBrowserCarrierSpy.mockResolvedValue(carrier);
        mockEnvironment({
            profile: {
                id: 'profile-a',
                serverIdentityId: 'srv_home_a',
                serverUrl: CANONICAL_URL,
                publicServerUrl: 'https://public.example.test',
                homeConnectionDescriptor: {
                    ...HOME_DESCRIPTOR,
                    endpoints: [...HOME_DESCRIPTOR.endpoints, { kind: 'https', url: 'https://public.example.test' }],
                },
            },
        });

        await serveDeclaredHome(null);
        const { switchConnectionToActiveServer, retryActiveServerConnection } = await import('./connectionManager');
        await switchConnectionToActiveServer();
        expect(publishSpy.mock.calls[0]?.[0].carrier).toBe('iroh');

        const { registerStorageStateReader } = await import('@/sync/domains/state/storageStateReaderBridge');
        registerStorageStateReader(() => ({
            localSettings: { homeApplicationCarrierEligibility: 'standard_only' },
        } as never)); // This test supplies only the policy projection read by the carrier owner.
        await serveDeclaredHome('srv_home_a');
        await retryActiveServerConnection();

        expect(carrier.release).toHaveBeenCalledTimes(1);
        expect(acquireBrowserCarrierSpy).toHaveBeenCalledTimes(1);
        expect(publishSpy.mock.calls.at(-1)?.[0]).toMatchObject({
            carrier: 'https',
            runtimeOrigin: 'https://public.example.test',
        });
    });

    it('publishes the semantic carrier with no runtime origin and never acquires a native lease', async () => {
        const carrier = createBrowserCarrier('browser-lease-1');
        acquireBrowserCarrierSpy.mockResolvedValue(carrier);
        const { syncSwitchServer } = mockEnvironment();

        const { switchConnectionToActiveServer } = await import('./connectionManager');
        await switchConnectionToActiveServer();

        expect(nativeRuntimeMock.ensureHomeTunnel).not.toHaveBeenCalled();
        expect(acquireBrowserCarrierSpy).toHaveBeenCalledWith({
            purpose: 'authenticated_home',
            homeServerIdentityId: 'srv_home_a',
            endpoint: expect.objectContaining({ endpointId: HOME_ENDPOINT_ID, relayUrls: RELAY_URLS }),
            canonicalServerUrl: CANONICAL_URL,
            credentials: { token: 'home-token', secret: 'home-secret' },
        });
        const published = publishSpy.mock.calls[0]?.[0] as Published;
        expect(published.carrier).toBe('iroh');
        expect(published.homeCarrier).toMatchObject({
            leaseId: carrier.leaseId,
            endpointId: carrier.endpointId,
            request: carrier.request,
            createWebSocket: carrier.createWebSocket,
        });
        // No loopback listener exists in a browser, so no origin is invented.
        expect(published.runtimeOrigin).toBeUndefined();
        expect(publishSpy.mock.invocationCallOrder[0])
            .toBeLessThan(syncSwitchServer.mock.invocationCallOrder[0]);
    });

    it('keeps a native host on the native lease', async () => {
        nativeRuntimeMock.ensureHomeTunnel.mockResolvedValue({
            leaseId: 'native-lease',
            homeServerIdentityId: 'srv_home_a',
            endpointId: HOME_ENDPOINT_ID,
            status: 'ready',
            runtimeOrigin: 'http://127.0.0.1:43123',
            release: vi.fn(async () => undefined),
        } as never);
        mockEnvironment({ browserHost: false });

        const { switchConnectionToActiveServer } = await import('./connectionManager');
        await switchConnectionToActiveServer();

        expect(nativeRuntimeMock.ensureHomeTunnel).toHaveBeenCalledTimes(1);
        expect(acquireBrowserCarrierSpy).not.toHaveBeenCalled();
    });

    it('falls back to independent HTTPS ingress when the browser carrier is unavailable', async () => {
        acquireBrowserCarrierSpy.mockRejectedValue(new IrohError('unavailable', 'worker script missing'));
        mockEnvironment({
            profile: {
                id: 'profile-a',
                serverIdentityId: 'srv_home_a',
                serverUrl: CANONICAL_URL,
                publicServerUrl: 'https://public.example.test',
                homeConnectionDescriptor: {
                    ...HOME_DESCRIPTOR, endpoints: [...HOME_DESCRIPTOR.endpoints, { kind: 'https', url: 'https://public.example.test' }],
                },
            },
        });

        await serveDeclaredHome('srv_home_a');
        const { switchConnectionToActiveServer } = await import('./connectionManager');
        await switchConnectionToActiveServer();

        const published = publishSpy.mock.calls[0]?.[0] as Published;
        expect(published.carrier).toBe('https');
        expect(published.runtimeOrigin).toBe('https://public.example.test');
        expect(published.homeCarrier).toBeUndefined();
    });

    it('returns the typed unavailable result for an ingress-less Home with no usable carrier', async () => {
        acquireBrowserCarrierSpy.mockRejectedValue(new IrohError('unavailable', 'worker script missing'));
        mockEnvironment();

        const { switchConnectionToActiveServer } = await import('./connectionManager');
        await expect(switchConnectionToActiveServer())
            .rejects.toThrow(t('pluginRuntime.homeUnreachableReason'));
        expect(publishSpy).not.toHaveBeenCalled();
    });

    it('keeps focused recovery pinned to Iroh when the selected carrier becomes unavailable', async () => {
        const carrier = createBrowserCarrier('browser-lease-before-suspend');
        acquireBrowserCarrierSpy
            .mockResolvedValueOnce(carrier)
            .mockRejectedValueOnce(new IrohError('unavailable', 'browser Iroh suspended'));
        mockEnvironment({
            snapshot: {
                serverId: 'srv_home_a',
                serverUrl: CANONICAL_URL,
                carrier: 'iroh',
                generation: 42,
            },
            profile: {
                id: 'profile-a',
                serverIdentityId: 'srv_home_a',
                serverUrl: CANONICAL_URL,
                publicServerUrl: 'https://public.example.test',
                homeConnectionDescriptor: {
                    ...HOME_DESCRIPTOR,
                    endpoints: [...HOME_DESCRIPTOR.endpoints, { kind: 'https', url: 'https://public.example.test' }],
                },
            },
        });

        await serveDeclaredHome(null);
        const { switchConnectionToActiveServer, retryActiveServerConnection } = await import('./connectionManager');
        await switchConnectionToActiveServer();
        await expect(retryActiveServerConnection())
            .rejects.toThrow(t('pluginRuntime.homeUnreachableReason'));

        expect(carrier.release).toHaveBeenCalledTimes(1);
        expect(publishSpy.mock.calls.map(([publication]) => publication.carrier)).toEqual(['iroh']);
    });

    it('reselects HTTPS when retrying a Home whose initial Iroh selection safely fell back', async () => {
        acquireBrowserCarrierSpy.mockRejectedValue(new IrohError('unavailable', 'worker script missing'));
        const { retryNow } = mockEnvironment({
            snapshot: {
                serverId: 'srv_home_a',
                serverUrl: CANONICAL_URL,
                carrier: 'https',
                generation: 42,
            },
            profile: {
                id: 'profile-a',
                serverIdentityId: 'srv_home_a',
                serverUrl: CANONICAL_URL,
                publicServerUrl: 'https://public.example.test',
                homeConnectionDescriptor: {
                    ...HOME_DESCRIPTOR,
                    endpoints: [...HOME_DESCRIPTOR.endpoints, { kind: 'https', url: 'https://public.example.test' }],
                },
            },
        });

        await serveDeclaredHome('srv_home_a');
        const { switchConnectionToActiveServer, retryActiveServerConnection } = await import('./connectionManager');
        await switchConnectionToActiveServer();
        await expect(retryActiveServerConnection()).resolves.toBeUndefined();

        expect(publishSpy.mock.calls.map(([publication]) => publication.carrier)).toEqual(['https', 'https']);
        expect(retryNow).toHaveBeenCalledTimes(1);
    });

    it('lets a visible Retry recover a Home whose last readiness probe was never answered', async () => {
        acquireBrowserCarrierSpy.mockRejectedValue(new IrohError('unavailable', 'worker script missing'));
        const publicUrl = 'https://public.example.test';
        const { retryNow } = mockEnvironment({
            snapshot: { serverId: 'srv_home_a', serverUrl: CANONICAL_URL, carrier: 'https', generation: 42 },
            profile: {
                id: 'profile-a', serverIdentityId: 'srv_home_a', serverUrl: CANONICAL_URL, publicServerUrl: publicUrl,
                homeConnectionDescriptor: { ...HOME_DESCRIPTOR, endpoints: [...HOME_DESCRIPTOR.endpoints, { kind: 'https', url: publicUrl }] },
            },
        });
        // The fetch adapter is the network boundary: the Home answers, refuses, or leaves a request unanswered.
        let home: 'answering' | 'refusing' | 'silent' = 'answering';
        const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        setRuntimeFetch(async (input, init) => {
            if (home === 'refusing') throw new TypeError('Failed to fetch');
            if (home === 'silent') return await new Promise<Response>((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
            });
            return new Response(JSON.stringify(String(input).endsWith('/v1/features')
                ? { features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_home_a' } } }
                : { ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
        });
        const reachability = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        // The Account socket keeps observing the Home through the outage.
        const unsubscribe = reachability.subscribeServerReachabilityState(publicUrl, () => {}, 'home-token');
        const { switchConnectionToActiveServer, retryActiveServerConnection } = await import('./connectionManager');
        try {
            await switchConnectionToActiveServer();
            expect(retryNow).not.toHaveBeenCalled();
            home = 'refusing';
            reachability.reportServerUnreachable(publicUrl, new Error('transport close'), 'home-token');
            await vi.waitFor(() => expect(reachability.peekServerReachabilityState(publicUrl, 'home-token')?.phase).toBe('offline'));
            home = 'silent';
            await vi.waitFor(() => expect(reachability.peekServerReachabilityState(publicUrl, 'home-token')?.phase).toBe('connecting'), { timeout: 3_000 });

            home = 'answering';
            void retryActiveServerConnection();
            await vi.waitFor(() => expect(retryNow).toHaveBeenCalledTimes(1), { timeout: 3_000 });
        } finally {
            unsubscribe();
            await reachability.resetServerReachabilitySupervisors();
        }
    });

    it('reselects the sole HTTPS carrier on focused retry', async () => {
        const httpsDescriptor = {
            ...HOME_DESCRIPTOR,
            endpoints: [{ kind: 'https', url: 'https://public.example.test' }],
        } satisfies HomeConnectionDescriptorV1;
        const { retryNow } = mockEnvironment({
            snapshot: {
                serverId: 'srv_home_a',
                serverUrl: CANONICAL_URL,
                carrier: 'https',
                generation: 42,
            },
            profile: {
                id: 'profile-a',
                serverIdentityId: 'srv_home_a',
                serverUrl: CANONICAL_URL,
                publicServerUrl: 'https://public.example.test',
                homeConnectionDescriptor: httpsDescriptor,
            },
        });

        const { switchConnectionToActiveServer, retryActiveServerConnection } = await import('./connectionManager');
        await switchConnectionToActiveServer();
        await expect(retryActiveServerConnection()).resolves.toBeUndefined();

        expect(acquireBrowserCarrierSpy).not.toHaveBeenCalled();
        expect(publishSpy.mock.calls.map(([publication]) => publication.carrier)).toEqual(['https', 'https']);
        expect(retryNow).toHaveBeenCalledTimes(1);
    });

    it('says what a Retry of the open Home was refused for', async () => {
        mockEnvironment({
            snapshot: { serverId: 'srv_home_a', serverUrl: CANONICAL_URL, carrier: 'https', generation: 42 },
            profile: {
                id: 'profile-a',
                serverIdentityId: 'srv_home_a',
                serverUrl: CANONICAL_URL,
                homeConnectionDescriptor: { ...HOME_DESCRIPTOR, endpoints: [{ kind: 'https', url: CANONICAL_URL }, ...HOME_DESCRIPTOR.endpoints] },
            },
        });
        const { storage } = await import('@/sync/domains/state/storageStore');
        await serveDeclaredHome('srv_home_a');
        const { switchConnectionToActiveServer, retryActiveServerConnection } = await import('./connectionManager');
        await switchConnectionToActiveServer();
        expect(storage.getState().homeAdmission).toBeNull();

        const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        setRuntimeFetch(async () => new Response('<html><body><h1>400 Bad Request</h1>The SSL certificate error</body></html>',
            { status: 400, headers: { 'Content-Type': 'text/html' } }));
        await expect(retryActiveServerConnection()).rejects.toMatchObject({ code: 'client_certificate_rejected' });
        expect(storage.getState().homeAdmission?.verdict).toEqual({ kind: 'refused', code: 'client_certificate_rejected', retryable: false });

        // The same Retry opens the Home again once its gateway accepts this device, and the refusal is gone.
        await serveDeclaredHome('srv_home_a');
        await retryActiveServerConnection();
        expect(storage.getState().homeAdmission).toBeNull();
    });

    it('never falls back after an identity or authorization failure', async () => {
        acquireBrowserCarrierSpy.mockRejectedValue(new IrohError('identity_mismatch', 'proved another endpoint'));
        mockEnvironment({
            profile: {
                id: 'profile-a',
                serverIdentityId: 'srv_home_a',
                serverUrl: CANONICAL_URL,
                publicServerUrl: 'https://public.example.test',
                homeConnectionDescriptor: {
                    ...HOME_DESCRIPTOR, endpoints: [...HOME_DESCRIPTOR.endpoints, { kind: 'https', url: 'https://public.example.test' }],
                },
            },
        });

        await serveDeclaredHome(null);
        const { switchConnectionToActiveServer } = await import('./connectionManager');
        await expect(switchConnectionToActiveServer()).rejects.toThrow('proved another endpoint');
        expect(publishSpy).not.toHaveBeenCalled();
    });
});

describe('focused-Home browser carrier release custody', () => {
    it('releases only the previous focused-Home lease across a reconnect', async () => {
        const first = createBrowserCarrier('browser-lease-1');
        const second = createBrowserCarrier('browser-lease-2');
        acquireBrowserCarrierSpy.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
        mockEnvironment();

        const { switchConnectionToActiveServer, retryActiveServerConnection } = await import('./connectionManager');
        await switchConnectionToActiveServer();
        await retryActiveServerConnection();

        expect(first.release).toHaveBeenCalledTimes(1);
        expect(second.release).not.toHaveBeenCalled();
        expect(releasePublicationSpy).toHaveBeenCalledWith({
            target: { serverId: 'srv_home_a', generation: 42 },
            leaseId: 'browser-lease-1',
        });
    });

    it('retains a lease whose release failed, and acquiring the next carrier does not drop that custody', async () => {
        // The failure mode this guards: holding the focused carrier in a single
        // slot lets the next acquisition overwrite a lease whose release failed,
        // so nothing ever retries it and the worker keeps the lease forever.
        let failNext = true;
        const stubborn = createBrowserCarrier('browser-lease-1', async () => {
            if (failNext) {
                failNext = false;
                throw new Error('worker release failed');
            }
        });
        const replacement = createBrowserCarrier('browser-lease-2');
        const third = createBrowserCarrier('browser-lease-3');
        acquireBrowserCarrierSpy
            .mockResolvedValueOnce(stubborn)
            .mockResolvedValueOnce(replacement)
            .mockResolvedValueOnce(third);
        mockEnvironment();

        const { switchConnectionToActiveServer, retryActiveServerConnection } = await import('./connectionManager');
        await switchConnectionToActiveServer();
        await retryActiveServerConnection();

        expect(stubborn.release).toHaveBeenCalledTimes(1);
        expect(replacement.release).not.toHaveBeenCalled();

        await retryActiveServerConnection();

        // The retained lease is retried, and the replacement is released as the
        // ordinary superseded carrier — neither is lost.
        expect(stubborn.release).toHaveBeenCalledTimes(2);
        expect(replacement.release).toHaveBeenCalledTimes(1);
        expect(third.release).not.toHaveBeenCalled();
    });

    it('releases the focused-Home carrier when the credential is gone', async () => {
        const carrier = createBrowserCarrier('browser-lease-1');
        acquireBrowserCarrierSpy.mockResolvedValue(carrier);
        mockEnvironment();

        const { switchConnectionToActiveServer, disconnectActiveServerConnection } = await import('./connectionManager');
        await switchConnectionToActiveServer();
        await disconnectActiveServerConnection();

        expect(carrier.release).toHaveBeenCalledTimes(1);
        expect(nativeRuntimeMock.releaseActiveHomeTunnels).toHaveBeenCalled();
    });
});
