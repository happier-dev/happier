import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { RELEASED_SERVER_V0_2_1_FEATURES_JSON } from '@/dev/testkit/fixtures/releasedServerV021Compatibility';
import type { ConnectHomeAtAddressInput } from './connectHomeAtAddress';

const boundary = vi.hoisted(() => ({ fetch: vi.fn() }));

installTokenStorageWebPlatformMocks();
vi.mock('@/utils/system/runtimeFetch', () => {
    // Named first so the getter's `this` is this object, not vi.mock's Partial<unknown> factory type.
    const mocked = { runtimeFetch: boundary.fetch, resetRuntimeFetch: () => boundary.fetch.mockReset(),
    get runtimeFetchManualResponse() { return this.runtimeFetch; },
};
    return mocked;
});

// Compile the real Action entry graph before per-test deadlines. Its first
// dynamic import must not consume the behavior budget under shared-host load.
await import('@/sync/ops/actions/machineConnectionActionDeps');

// The credential owner listens for other tabs' storage changes on the real window.
const windowEvents = { addEventListener: () => {}, removeEventListener: () => {} };
const enteredUrl = 'https://home.example.test';
const canonicalUrl = 'https://canonical.example.test';
const homeIdentity = 'srv_home_connect_1';

function featurePayload(input?: { serviceMode?: 'self' | 'disabled' | 'external' }) {
    const base = createRootLayoutFeaturesResponse({
        capabilities: {
            server: { canonicalServerUrl: canonicalUrl },
            serverIdentity: { serverIdentityId: homeIdentity },
        },
    });
    if (!input?.serviceMode) return base;
    return {
        ...createRootLayoutFeaturesResponse({
            capabilities: {
                server: { canonicalServerUrl: canonicalUrl },
                serverIdentity: { serverIdentityId: homeIdentity },
                accountDirectory: {
                    version: 1,
                    homeDirectory: true,
                    homeEnrollment: true,
                    homeLoginAssertion: {
                        keyId: 'a'.repeat(64),
                        publicKeyBase64Url: 'A'.repeat(2603),
                    },
                },
                auth: {
                    ...base.capabilities.auth,
                    methods: [{ id: 'key_challenge', actions: [{ id: 'login', enabled: true, mode: 'keyed' }] }],
                    keyChallenge: { v2: true },
                },
            },
        }),
        signInService: input.serviceMode === 'external'
            ? { v: 1, mode: 'external', endpoint: 'https://selected-service.example.test' }
            : { v: 1, mode: input.serviceMode },
        accountServicePresentation: { v: 1, displayName: 'Example Accounts' },
    };
}

function response(status: number, payload: unknown = {}): Response {
    return new Response(JSON.stringify(payload), {
        status,
        headers: { 'content-type': 'application/json' },
    });
}

describe('connectHomeAtAddress', () => {
    const previousScope = process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
    let storage: ReturnType<typeof installLocalStorageMock>;
    let locks: ReturnType<typeof installWebLockManagerMock>;
    let browser: Awaited<ReturnType<typeof installBrowserRuntimeForTests>> | undefined;
    let advertisedFeatures: unknown = featurePayload();
    let healthStatus = 200;
    let featuresStatus = 200;
    let onFeaturesRequest: (() => void) | null = null;

    beforeEach(() => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = `connect_home_${Date.now()}_${Math.random()}`;
        storage = installLocalStorageMock();
        locks = installWebLockManagerMock();
        vi.stubGlobal('window', { ...windowEvents, location: { origin: 'https://client.example.test' } });
        vi.stubGlobal('location', { protocol: 'https:' });
        advertisedFeatures = featurePayload();
        healthStatus = 200;
        featuresStatus = 200;
        onFeaturesRequest = null;
        boundary.fetch.mockReset().mockImplementation(async (url: RequestInfo | URL) => {
            const path = String(url);
            if (path.endsWith('/health')) return response(healthStatus, { status: 'ok' });
            if (path.endsWith('/v1/features') || path.endsWith('/v1/features/authenticated')) {
                onFeaturesRequest?.();
                return response(featuresStatus, advertisedFeatures);
            }
            if (path.endsWith('/v1/auth/entry')) return response(404);
            throw new Error(`Unexpected request: ${path}`);
        });
    });

    afterEach(() => {
        browser?.restore();
        browser = undefined;
        vi.useRealTimers();
        locks.restore();
        storage.restore();
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        if (previousScope === undefined) delete process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
        else process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = previousScope;
        vi.resetModules();
    });

    async function owner() {
        const [operation, profiles] = await Promise.all([
            import('./connectHomeAtAddress'),
            import('@/sync/domains/server/serverProfiles'),
        ]);
        const profileFacts = () => profiles.listServerProfiles().map((profile) => ({
            id: profile.id,
            serverUrl: profile.serverUrl,
            canonicalServerUrl: profile.canonicalServerUrl,
            serverIdentityId: profile.serverIdentityId,
            source: profile.source,
            addressSelection: profile.addressSelection,
        }));
        return { operation, profiles, before: profileFacts(), profileFacts };
    }

    function input(overrides: Partial<{
        serverUrl: string;
        source: 'manual' | 'url' | 'notification';
        signal: AbortSignal;
        confirmCanonicalUrl: ConnectHomeAtAddressInput['confirmCanonicalUrl'];
    }> = {}) {
        return {
            serverUrl: enteredUrl,
            confirmCanonicalUrl: vi.fn(async () => true),
            ...overrides,
        };
    }

    it.each([
        { main: 'answers as this Home', useCanonical: true },
        { main: 'answers as another Home', useCanonical: false },
        { main: 'wants a certificate of its own', useCanonical: false },
    ] as const)('sends no certificate of the entered address to the main one an Action asks for ($main)', async ({ main, useCanonical }) => {
        vi.resetModules();
        vi.doMock('@/sync/runtime/homeClientCertificates/native', () => ({
            homeClientCertificateNative: {
                async prepareBinding(origin: string) {
                    return origin === enteredUrl ? { status: 'ready', bindingId: 'original' } : { status: 'unbound' };
                },
                async startEndpoint() { return { handle: 'entered', port: 49151, capability: 'local-only' }; },
                async stopEndpoint() {},
                async isEndpointListening() { return true; },
            },
        }));
        const mainRequests: Headers[] = [];
        boundary.fetch.mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
            const target = new URL(String(url));
            if (target.origin === canonicalUrl) mainRequests.push(new Headers(init?.headers));
            if (target.pathname === '/health') return response(200, { status: 'ok' });
            if (target.pathname === '/v1/features' && target.origin === canonicalUrl) {
                if (main === 'wants a certificate of its own') return response(400);
                return response(200, main === 'answers as this Home' ? featurePayload() : createRootLayoutFeaturesResponse({ capabilities: {
                    server: { canonicalServerUrl: canonicalUrl },
                    serverIdentity: { serverIdentityId: 'srv_unrelated_home' },
                } }));
            }
            if (target.pathname === '/v1/features' && target.hostname === '127.0.0.1') return response(200, featurePayload());
            throw new Error(`Unexpected request: ${target}`);
        });
        try {
            const { operation } = await owner();
            expect(await operation.connectHomeAtAddress({ ...input(), useMainAddress: true })).toMatchObject({
                kind: 'connected',
                profile: { addressSelection: { enteredUrl, canonicalServerUrl: canonicalUrl, useCanonical } },
            });
            expect(mainRequests.length).toBeGreaterThan(0);
            expect(mainRequests.every(headers => !headers.has('x-happier-home-client-certificate-admission'))).toBe(true);
        } finally {
            vi.doUnmock('@/sync/runtime/homeClientCertificates/native');
        }
    });

    it.each([
        'before write', 'after write', 'listener stop failure',
    ] as const)('settles the exact Home when cancellation or cleanup overlaps the native certificate write (%s)', async (scenario) => {
        vi.resetModules();
        const controller = new AbortController();
        const bindingWritten = createDeferred<void>();
        const finishCommit = createDeferred<void>();
        const previous = {
            label: 'Original certificate', issuer: 'Fixture CA', expiresAt: null,
            status: 'available', managed: false, locked: false,
        } as const;
        const candidate = { ...previous, label: 'Selected certificate' } as const;
        const bindings = new Map<string, { id: string; display: typeof previous | typeof candidate }>([
            [enteredUrl, { id: 'original-binding', display: previous }],
        ]);
        const trials = new Map<string, string>();
        vi.doMock('@/sync/runtime/homeClientCertificates/native', () => ({
            homeClientCertificateNative: {
                async choose(origin: string, attempt: string) {
                    trials.set(attempt, origin);
                    return { status: 'selected', binding: candidate };
                },
                async cancel(origin: string, attempt: string) {
                    if (trials.get(attempt) === origin) trials.delete(attempt);
                },
                async readBinding(origin: string) { return bindings.get(origin)?.display ?? null; },
                async prepareBinding(origin: string, attempt: string | null) {
                    if (!attempt) {
                        const binding = bindings.get(origin);
                        return binding ? { status: 'ready', bindingId: binding.id } : { status: 'unbound' };
                    }
                    return trials.get(attempt) === origin
                        ? { status: 'ready', bindingId: 'trial-binding' }
                        : { status: 'failed', code: 'client_certificate_unavailable' };
                },
                async startEndpoint(origin: string) {
                    return { handle: origin, port: 49151, capability: 'local-only' };
                },
                async isEndpointListening() { return true; },
                async stopEndpoint() {
                    if (scenario === 'listener stop failure') throw new Error('device stop failed');
                },
                async commitTrial(origin: string, attempt: string) {
                    if (trials.get(attempt) !== origin) return { status: 'failed', code: 'client_certificate_unavailable' };
                    const previousBindingId = bindings.get(origin)?.id ?? null;
                    bindings.set(origin, { id: 'trial-binding', display: candidate });
                    trials.delete(attempt);
                    bindingWritten.resolve();
                    await finishCommit.promise;
                    return { status: 'committed', binding: candidate, previousBindingId };
                },
            },
        }));
        try {
            const { operation, before, profileFacts } = await owner();
            const { createHomeClientCertificateSelection } = await import('@/sync/runtime/homeClientCertificates/selection');
            const { readHomeClientCertificateBinding } = await import('@/sync/runtime/homeClientCertificates/runtime');
            const { homeClientCertificateNative } = await import('@/sync/runtime/homeClientCertificates/native');
            const selection = createHomeClientCertificateSelection({
                origin: enteredUrl, mode: 'connect', nextAttemptId: () => enteredUrl, native: homeClientCertificateNative!,
            });
            await expect(selection.choose()).resolves.toBe('selected');
            if (scenario === 'before write') {
                onFeaturesRequest = () => {
                    controller.abort();
                    selection.discard();
                };
            }
            const pending = operation.connectHomeAtAddress({
                ...input({ signal: controller.signal }),
                certificateAttempt: selection.getSnapshot().certificateAttempt,
            });
            const settlement = pending.then(
                result => ({ kind: 'settled', result } as const),
                error => ({ kind: 'rejected', error } as const),
            );
            const observed = await Promise.race([bindingWritten.promise.then(() => ({ kind: 'binding-written' })), settlement]);
            if (scenario === 'before write') {
                expect(observed).toMatchObject({ kind: 'rejected', error: { name: 'AbortError' } });
                await expect(readHomeClientCertificateBinding(enteredUrl)).resolves.toEqual(previous);
                expect(profileFacts()).toEqual(before);
                return;
            }
            expect(observed).toEqual({ kind: 'binding-written' });
            if (scenario !== 'listener stop failure') {
                controller.abort();
                selection.discard();
            }
            finishCommit.resolve();
            await expect(readHomeClientCertificateBinding(enteredUrl)).resolves.toEqual(candidate);
            await expect(settlement).resolves.toMatchObject({
                kind: 'settled', result: { kind: 'connected', profile: { serverIdentityId: homeIdentity } },
            });
            expect(profileFacts()).toContainEqual(expect.objectContaining({
                serverIdentityId: homeIdentity, addressSelection: expect.objectContaining({ enteredUrl, useCanonical: false }),
            }));
            await expect(readHomeClientCertificateBinding(canonicalUrl)).resolves.toBeNull();
            expect(trials.size).toBe(0);
        } finally {
            finishCommit.resolve();
            vi.doUnmock('@/sync/runtime/homeClientCertificates/native');
        }
    });

    it.each([
        ['same gateway', 'https://gateway.example.test/b'],
        ['different origins', 'https://other.example.test/b'],
    ])('adds an independent Home on %s and keeps Home A signed in after reload', async (_placement, addressB) => {
        vi.resetModules();
        browser = await installBrowserRuntimeForTests({ url: 'https://client.example.test/' });
        const { operation, profiles } = await owner();
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const addressA = 'https://gateway.example.test/a';
        const identityA = 'srv_gateway_a';
        const identityB = 'srv_gateway_b';
        const homeA = await profiles.adoptHomeProfile({ descriptor: {
            serverUrl: addressA, canonicalServerUrl: addressA, homeServerIdentityId: identityA,
        }, source: 'manual' });
        await profiles.setActiveServerId(homeA.id, { scope: 'device' });
        const credentials = { token: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJhY2NvdW50X2EifQ.sig' };
        expect(await TokenStorage.setCredentialsForServerUrl(addressA, { serverId: homeA.id }, credentials)).toBe(true);
        advertisedFeatures = createRootLayoutFeaturesResponse({ capabilities: {
            server: { canonicalServerUrl: addressB },
            serverIdentity: { serverIdentityId: identityB },
        } });

        await expect(TokenStorage.getCredentials()).resolves.toEqual(credentials);
        const outcome = await operation.connectHomeAtAddress(input({ serverUrl: addressB })).catch((error: unknown) => error);
        expect.soft(outcome).toMatchObject({
            kind: 'connected', profile: { canonicalServerUrl: addressB, serverIdentityId: identityB },
        });
        expect.soft(profiles.getActiveServerSnapshot().serverUrl).toBe(addressA);
        await expect.soft(TokenStorage.getCredentialsForServerUrl(addressB, { serverId: identityB })).resolves.toBeNull();

        vi.resetModules();
        const { resolveBootCredentials } = await import('@/boot/resolveBootCredentials');
        const reloaded = await owner();
        const { TokenStorage: reloadedStorage } = await import('@/auth/storage/tokenStorage');
        expect.soft(reloaded.profiles.getActiveServerSnapshot().serverUrl).toBe(addressA);
        await expect.soft(reloadedStorage.getCredentialsForServerUrl(addressA, { serverId: homeA.id })).resolves.toEqual(credentials);
        await expect(resolveBootCredentials('web')).resolves.toEqual(credentials);
    });

    it('rejects an invalid address without probing or saving', async () => {
        const { operation, before, profileFacts } = await owner();
        expect(await operation.connectHomeAtAddress(input({ serverUrl: 'ftp://home.example.test' })))
            .toEqual({ kind: 'invalid_address' });
        expect(boundary.fetch).not.toHaveBeenCalled();
        expect(profileFacts()).toEqual(before);
    });

    it('keeps a supplied Home resolving in a hidden tab and connects it when the tab becomes visible', async () => {
        const tab = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
        vi.stubGlobal('document', tab);
        const { operation, before, profileFacts } = await owner();
        const onSettled = vi.fn();
        const attempt = operation.connectHomeAtAddress(input({ source: 'url' })).then((result) => {
            onSettled();
            return result;
        });

        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(onSettled).not.toHaveBeenCalled();
        expect(boundary.fetch).not.toHaveBeenCalled();
        expect(profileFacts()).toEqual(before);

        tab.visibilityState = 'visible';
        tab.dispatchEvent(new Event('visibilitychange'));
        await expect(attempt).resolves.toMatchObject({ kind: 'connected' });
        expect(profileFacts()).toHaveLength(before.length + 1);
    });

    it('cancels a supplied Home connection while waiting for the tab to become visible', async () => {
        const tab = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
        vi.stubGlobal('document', tab);
        const { operation, before, profileFacts } = await owner();
        const controller = new AbortController();
        const attempt = operation.connectHomeAtAddress(input({ source: 'url', signal: controller.signal }));
        const cancellation = expect(attempt).rejects.toMatchObject({ name: 'AbortError' });

        controller.abort();
        await cancellation;
        tab.visibilityState = 'visible';
        tab.dispatchEvent(new Event('visibilitychange'));
        expect(boundary.fetch).not.toHaveBeenCalled();
        expect(profileFacts()).toEqual(before);
    });

    it('keeps a private address entered during first setup after its HTTPS endpoint is learned', async () => {
        vi.stubGlobal('location', { protocol: 'http:' });
        const { operation, profiles } = await owner();
        const address = 'http://192.168.10.11:3005';
        const descriptor = { v: 1 as const, homeServerIdentityId: homeIdentity, canonicalServerUrl: address,
            revision: 1, endpoints: [{ kind: 'https' as const, url: 'https://edge.example.test' }] };
        advertisedFeatures = createRootLayoutFeaturesResponse({
            capabilities: { server: { canonicalServerUrl: address }, serverIdentity: { serverIdentityId: homeIdentity } },
        });
        expect(await operation.connectHomeAtAddress(input({ serverUrl: address, source: 'url' })))
            .toMatchObject({ kind: 'connected' });
        await profiles.reconcileServerProfileHomeConnectionDescriptor({
            descriptor, serverUrl: address, observedServerIdentityId: homeIdentity,
        });
        profiles.resetServerProfilesRuntimeForTests();
        expect(profiles.getSavedHomeConnectionAddress({ canonicalServerUrl: address, serverIdentityId: homeIdentity })).toBe(address);
    });

    it.each(['url', 'manual'] as const)('moves a Home with a known HTTPS address to private HTTP only when it is typed (%s)', async (source) => {
        vi.stubGlobal('location', { protocol: 'http:' });
        const address = 'http://192.168.10.11:3005';
        const secureAddress = 'https://edge.example.test';
        const [{ MMKV }, { scopedStorageId }] = await Promise.all([import('react-native-mmkv'), import('@/utils/system/storageScope')]);
        const savedProfiles = new MMKV({ id: scopedStorageId('server-profiles', process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE!) });
        savedProfiles.set('server-state-v1', JSON.stringify({ activeServerId: 'saved', servers: { saved: {
            id: 'saved', name: 'Saved Home', serverUrl: address, source: 'qr', serverIdentityId: homeIdentity,
            homeConnectionDescriptor: { v: 1, homeServerIdentityId: homeIdentity, canonicalServerUrl: address,
                revision: 1, endpoints: [{ kind: 'https', url: secureAddress }] },
        } } }));
        advertisedFeatures = createRootLayoutFeaturesResponse({
            capabilities: { server: { canonicalServerUrl: address }, serverIdentity: { serverIdentityId: homeIdentity } },
        });
        const { operation, profiles } = await owner();
        const target = { canonicalServerUrl: address, serverIdentityId: homeIdentity };
        expect(profiles.getSavedHomeConnectionAddress(target)).toBe(secureAddress);
        expect(await operation.connectHomeAtAddress(input({ serverUrl: address, source }))).toMatchObject({ kind: 'connected' });
        expect(profiles.getSavedHomeConnectionAddress(target)).toBe(source === 'url' ? secureAddress : address);
    });

    it.each((['manual', 'url', 'notification'] as const).flatMap(source => [
        'http://home.tailnet.ts.net:3005', 'http://192.168.10.11:3005', 'http://127.0.0.1:3005', 'http://localhost:3005', 'http://[::1]:3005',
    ].map(address => ({ source, address }))))('connects a new Home at $address without a question ($source)', async ({ source, address }) => {
        vi.stubGlobal('location', { protocol: 'http:' });
        const { operation } = await owner();
        const attempt = input({ serverUrl: address, source });
        expect(await operation.connectHomeAtAddress(attempt))
            .toMatchObject({ kind: 'connected', profile: { addressSelection: { enteredUrl: address } } });
        expect(attempt.confirmCanonicalUrl).not.toHaveBeenCalled();
    });

    it.each(['url', 'notification'] as const)('asks before a %s moves a saved Home to another private HTTP address', async source => {
        vi.stubGlobal('location', { protocol: 'http:' });
        const address = 'http://192.168.10.11:3005';
        const offered = 'http://192.168.10.12:3005';
        advertisedFeatures = createRootLayoutFeaturesResponse({
            capabilities: { server: { canonicalServerUrl: address }, serverIdentity: { serverIdentityId: homeIdentity } },
        });
        const { operation, profileFacts } = await owner();
        expect(await operation.connectHomeAtAddress(input({ serverUrl: address }))).toMatchObject({ kind: 'connected' });
        const saved = profileFacts();
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        await TokenStorage.setCredentialsForServerUrl(address, { serverId: homeIdentity }, { token: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJhY2NvdW50X2EifQ.sig' });
        boundary.fetch.mockClear();
        const attempt = input({ serverUrl: offered, source, confirmCanonicalUrl: vi.fn(async () => false) });
        expect(await operation.connectHomeAtAddress(attempt)).toEqual({ kind: 'declined' });
        expect(attempt.confirmCanonicalUrl).toHaveBeenCalledWith(expect.objectContaining({ previousUrl: address, nextUrl: offered }));
        expect(JSON.stringify(boundary.fetch.mock.calls)).not.toContain('eyJzdWIiOiJhY2NvdW50X2EifQ');
        expect(profileFacts()).toEqual(saved);
    });

    it.each(['http://localhost:3005', 'http://192.168.10.11:3005'])(
        'reconnects at the address already in use %s with an HTTPS main address', async address => {
            vi.stubGlobal('location', { protocol: 'http:' });
            const { operation, profiles } = await owner();
            expect(await operation.connectHomeAtAddress(input({ serverUrl: address }))).toMatchObject({ kind: 'connected' });
            const reconnect = input({ serverUrl: address, source: 'url' });
            expect(await operation.connectHomeAtAddress(reconnect)).toMatchObject({ kind: 'connected' });
            const { resolveHomeConnectionAddress } = await import('@/sync/domains/server/homeAddressSelection');
            const saved = profiles.getServerProfileById(homeIdentity)!;
            expect(resolveHomeConnectionAddress(saved)).toBe(address);
            expect(saved.canonicalServerUrl).toBe(canonicalUrl);
            expect(reconnect.confirmCanonicalUrl).not.toHaveBeenCalled();
        },
    );

    it.each(['http://localhost:3005', 'http://192.168.10.11:3005'])(
        'keeps the typed address %s without replacing the saved HTTPS main address', async address => {
            vi.stubGlobal('location', { protocol: 'http:' });
            const { operation, profiles } = await owner();
            expect(await operation.connectHomeAtAddress(input({ serverUrl: canonicalUrl }))).toMatchObject({ kind: 'connected' });
            const typed = input({ serverUrl: address, source: 'manual' });
            expect(await operation.connectHomeAtAddress(typed)).toMatchObject({ kind: 'connected' });
            const { resolveHomeConnectionAddress } = await import('@/sync/domains/server/homeAddressSelection');
            const saved = profiles.getServerProfileById(homeIdentity)!;
            expect(resolveHomeConnectionAddress(saved)).toBe(address);
            expect(saved.canonicalServerUrl).toBe(canonicalUrl);
            expect(typed.confirmCanonicalUrl).toHaveBeenCalledTimes(1);
        },
    );

    it('uses the typed HTTP address of a signed-in Home without accepting its HTTP descriptor', async () => {
        vi.stubGlobal('location', { protocol: 'http:' });
        const { operation, profiles } = await owner();
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { resolveHomeConnectionAddress } = await import('@/sync/domains/server/homeAddressSelection');
        const descriptor = { v: 1 as const, homeServerIdentityId: homeIdentity, canonicalServerUrl: canonicalUrl,
            revision: 7, endpoints: [{ kind: 'https' as const, url: canonicalUrl }] };
        await profiles.adoptHomeProfile({ descriptor, source: 'manual' });
        const credentials = { token: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJhY2NvdW50X2EifQ.sig' };
        await TokenStorage.setCredentialsForServerUrl(canonicalUrl, { serverId: homeIdentity }, credentials);
        const address = 'http://192.168.10.11:3005';
        advertisedFeatures = {
            ...createRootLayoutFeaturesResponse({ capabilities: {
                server: { canonicalServerUrl: address }, serverIdentity: { serverIdentityId: homeIdentity },
            } }),
            homeConnectionDescriptor: { ...descriptor, revision: 8, canonicalServerUrl: address, endpoints: [{ kind: 'https', url: address }] },
        };
        const attempt = input({ serverUrl: address, source: 'manual' });
        const result = await operation.connectHomeAtAddress(attempt);
        expect(result).toMatchObject({ kind: 'connected', profile: {
            canonicalServerUrl: canonicalUrl, homeConnectionDescriptor: descriptor,
        } });
        expect(resolveHomeConnectionAddress(profiles.getServerProfileById(homeIdentity)!)).toBe(address);
        expect(await TokenStorage.getCredentialsForServerUrl(canonicalUrl, { serverId: homeIdentity })).toEqual(credentials);
    });

    it.each(['url', 'notification'] as const)('reports an HTTPS downgrade from a %s and keeps the selected address', async source => {
        vi.stubGlobal('location', { protocol: 'http:' });
        const { operation, before, profileFacts } = await owner();
        expect(await operation.connectHomeAtAddress(input({ serverUrl: canonicalUrl }))).toMatchObject({ kind: 'connected' });
        const saved = profileFacts();
        expect(saved).not.toEqual(before);
        expect(await operation.connectHomeAtAddress(input({ serverUrl: 'http://localhost:3005', source })))
            .toMatchObject({ kind: 'invalid_address', secureAddress: canonicalUrl });
        expect(profileFacts()).toEqual(saved);
    });

    it.each([
        ['http://home.example.test', { kind: 'invalid_address', needsHttps: true }],
        ['http://203.0.113.7:3005', { kind: 'invalid_address', needsHttps: true }],
        ['not an address', { kind: 'invalid_address' }],
        ['http://user:password@home.example.test', { kind: 'invalid_address' }],
    ])('tells an address that only lacks HTTPS from one that is wrong (%s)', async (serverUrl, expected) => {
        const { operation, before, profileFacts } = await owner();
        expect(await operation.connectHomeAtAddress(input({ serverUrl }))).toEqual(expected);
        // Signed in, the same connection runs as an Action, whose published answer holds only the kind.
        const { createMachineConnectionActionDeps } = await import('@/sync/ops/actions/machineConnectionActionDeps');
        const delivered = vi.fn();
        const answer = await createMachineConnectionActionDeps({ homeAddressDelivery: {
            onResult: delivered, confirmCanonicalUrl: async () => false,
        } }).homeConnect?.({ address: serverUrl, acceptCanonicalUrl: false }, { surface: 'ui' });
        const { HomeConnectOutputSchema } = await import('@happier-dev/protocol');
        expect(HomeConnectOutputSchema.safeParse(answer).success).toBe(true);
        expect(delivered).toHaveBeenCalledWith(expected);
        expect(boundary.fetch).not.toHaveBeenCalled();
        expect(profileFacts()).toEqual(before);
    });

    it('retains the Home readiness cause without saving an unreachable address', async () => {
        const { operation, before, profileFacts } = await owner();
        boundary.fetch.mockImplementation(async () => response(404));
        expect(await operation.connectHomeAtAddress(input({ serverUrl: 'https://home.tailnet.ts.net' })))
            .toMatchObject({
                kind: 'unreachable',
                remediation: null,
                cause: { status: 'server_unreachable', errorMessage: 'Health check returned 404' },
            });
        expect(profileFacts()).toEqual(before);
    });

    it('does not save browser-blocked mixed content', async () => {
        const { operation, before, profileFacts } = await owner();
        expect(await operation.connectHomeAtAddress(input({ serverUrl: 'http://192.168.10.11' })))
            .toEqual({ kind: 'mixed_content' });
        expect(boundary.fetch).not.toHaveBeenCalled();
        expect(profileFacts()).toEqual(before);
    });

    it('keeps the known HTTPS Home and its signing anchor when the Home announces HTTP', async () => {
        const httpAudience = 'http://happier-home.localhost:3033';
        const location = new URL('/restore/manual', enteredUrl);
        location.searchParams.set('server', enteredUrl);
        vi.stubGlobal('window', { ...windowEvents, location });
        vi.stubGlobal('document', {});
        vi.stubGlobal('location', location);
        advertisedFeatures = {
            ...createRootLayoutFeaturesResponse({
                capabilities: {
                    server: { canonicalServerUrl: httpAudience },
                    serverIdentity: { serverIdentityId: homeIdentity },
                },
            }),
            homeConnectionDescriptor: {
                v: 1,
                revision: 10,
                homeServerIdentityId: homeIdentity,
                canonicalServerUrl: httpAudience,
                endpoints: [{ kind: 'https', url: enteredUrl }],
            },
        };
        const { operation, profiles } = await owner();
        const attempt = input({ source: 'url', serverUrl: enteredUrl });
        const result = await operation.connectHomeAtAddress(attempt);
        expect(result).toMatchObject({ kind: 'connected', profile: { serverIdentityId: homeIdentity } });
        if (result.kind !== 'connected') throw new Error('Expected Home connection');
        await profiles.setActiveServerId(result.profile.id);

        const { resolveHomeKeyChallengeExpectedAudience } = await import('@/auth/flows/resolveHomeAuthenticationTarget');
        expect(resolveHomeKeyChallengeExpectedAudience({ kind: 'saved_profile', profileRef: result.profile.id }))
            .toEqual({ origin: enteredUrl, serverIdentityId: homeIdentity });
        const { createEndpointReadinessProbe } = await import('@/sync/runtime/connectivity/createEndpointReadinessProbe');
        const active = profiles.getActiveServerSnapshot();
        await expect(createEndpointReadinessProbe({ endpoint: active.runtimeOrigin ?? active.serverUrl, token: null })())
            .resolves.toMatchObject({ status: 'ready' });
        expect(active.runtimeOrigin).toBe(enteredUrl);
        expect(attempt.confirmCanonicalUrl).not.toHaveBeenCalled();
    });

    it.each(['disabled', 'external'] as const)('adopts a Directory-capable Home with %s sign-in delegation without changing the selected service', async (serviceMode) => {
        advertisedFeatures = featurePayload({ serviceMode });
        const { operation, profiles, before, profileFacts } = await owner();
        await profiles.setAccountServiceEndpoint({
            url: 'https://selected-service.example.test', displayName: 'Selected service', source: 'user',
        });
        const selectedService = profiles.resolveSelectedAccountServiceEndpoint();
        expect((await operation.connectHomeAtAddress(input())).kind).toBe('connected');
        expect(profileFacts().length).toBe(before.length + 1);
        expect(profiles.resolveSelectedAccountServiceEndpoint()).toEqual(selectedService);
    });

    it('connects a sign-in service that hosts its own Home', async () => {
        advertisedFeatures = featurePayload({ serviceMode: 'self' });
        const { operation, profiles, before } = await owner();
        expect((await operation.connectHomeAtAddress(input())).kind).toBe('connected');
        expect(profiles.listServerProfiles().length).toBe(before.length + 1);
    });

    it.each([401, 403])('connects when /health requires authentication (%i) but public features are readable', async (status) => {
        healthStatus = status;
        const { operation, before, profileFacts } = await owner();
        expect((await operation.connectHomeAtAddress(input())).kind).toBe('connected');
        expect(profileFacts().length).toBe(before.length + 1);
    });

    it('learns identity and canonical address before one save without switching focus', async () => {
        const { operation, profiles, before } = await owner();
        const activeBefore = profiles.getActiveServerSnapshot();
        const result = await operation.connectHomeAtAddress(input({ source: 'notification' }));
        expect(result.kind).toBe('connected');
        const added = profiles.listServerProfiles().filter((profile) => !before.some((saved) => saved.id === profile.id));
        expect(added).toHaveLength(1);
        expect(added[0]).toMatchObject({
            serverIdentityId: homeIdentity,
            canonicalServerUrl: canonicalUrl,
            source: 'notification',
        });
        expect(profiles.getActiveServerSnapshot().serverId).toBe(activeBefore.serverId);
        expect(boundary.fetch.mock.calls.filter(([url]) => String(url).endsWith('/health'))).toHaveLength(1);
    });

    it.each([false, true])('uses the query Home descriptor on a borrowed origin with saved Home=%s', async (saved) => {
        const origin = 'https://borrowed.example.test';
        vi.stubGlobal('window', { ...windowEvents, location: { origin, href: `${origin}/?server=${encodeURIComponent(enteredUrl)}` } });
        vi.stubGlobal('document', {});
        const descriptor = { v: 1 as const, homeServerIdentityId: homeIdentity, canonicalServerUrl: enteredUrl,
            revision: 10, endpoints: [{ kind: 'https' as const, url: enteredUrl }] };
        advertisedFeatures = { ...createRootLayoutFeaturesResponse({ capabilities: {
            server: { canonicalServerUrl: enteredUrl }, serverIdentity: { serverIdentityId: homeIdentity },
        } }), homeConnectionDescriptor: descriptor };
        const fetch = boundary.fetch.getMockImplementation()!;
        boundary.fetch.mockImplementation(async (url: RequestInfo | URL) => String(url).startsWith(`${origin}/v1/features`)
            ? response(200, createRootLayoutFeaturesResponse({ capabilities: {
                server: { canonicalServerUrl: origin }, serverIdentity: { serverIdentityId: 'srv_borrowed_origin' },
            } }))
            : fetch(url));
        const { operation, profiles } = await owner();
        const servingHome = await profiles.adoptHomeProfile({ descriptor: {
            v: 1, homeServerIdentityId: 'srv_borrowed_origin', canonicalServerUrl: origin,
            revision: 1, endpoints: [{ kind: 'https', url: origin }],
        }, source: 'manual' });
        if (saved) await profiles.adoptHomeProfile({ descriptor, source: 'manual' });
        await profiles.setActiveServerId(servingHome.id);
        const servingHomeBefore = profiles.getServerProfileById(servingHome.id);
        const { readWebServerUrlOverrideFromLocation } = await import('@/sync/domains/server/url/bootstrapActiveServerFromWebLocation');
        const override = readWebServerUrlOverrideFromLocation();
        expect(override?.serverUrl).toBe(enteredUrl);
        const attempt = input({ serverUrl: override!.serverUrl, confirmCanonicalUrl: vi.fn(async () => false) });
        expect(await operation.connectHomeAtAddress(attempt)).toMatchObject({ kind: 'connected', profile: {
            serverUrl: enteredUrl, canonicalServerUrl: enteredUrl, serverIdentityId: homeIdentity,
        } });
        expect(attempt.confirmCanonicalUrl).not.toHaveBeenCalled();
        expect(profiles.getServerProfileById(servingHome.id)).toEqual(servingHomeBefore);
    });

    it.each(['manual', 'url'] as const)('keeps the explicit %s address ahead of an unbound configured Home', async (source) => {
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_SERVER_URL', canonicalUrl);
        vi.stubEnv('EXPO_PUBLIC_HAPPY_SERVER_CONTEXT', 'stack');
        const location = new URL('http://happier-repo-dev.localhost:19364/');
        if (source === 'url') location.searchParams.set('server', enteredUrl);
        vi.stubGlobal('window', { ...windowEvents, location });
        vi.stubGlobal('document', {});
        const { operation, profiles } = await owner();
        const configured = profiles.resolveUniqueServerProfileByUrl(canonicalUrl);
        expect(configured?.serverIdentityId).toBeUndefined();
        const { readWebServerUrlOverrideFromLocation } = await import('@/sync/domains/server/url/bootstrapActiveServerFromWebLocation');
        const serverUrl = source === 'url' ? readWebServerUrlOverrideFromLocation()!.serverUrl : enteredUrl;
        const result = await operation.connectHomeAtAddress(input({ serverUrl, source, confirmCanonicalUrl: async () => false }));
        const requests = boundary.fetch.mock.calls.map(([url]) => new URL(String(url)));
        expect(requests.some((url) => url.origin === enteredUrl && url.pathname === '/health')).toBe(true);
        expect(requests.some((url) => url.origin === enteredUrl && url.pathname === '/v1/features')).toBe(true);
        expect(requests.every((url) => url.origin === enteredUrl)).toBe(true);
        expect(result).toMatchObject({ kind: 'connected', profile: { serverIdentityId: homeIdentity } });
        if (result.kind !== 'connected') throw new Error('Expected Home connection');
        await profiles.setActiveServerId(result.profile.id);
        const { resolveActiveServerRuntimeOrigin } = await import('@/sync/runtime/nativeLoopbackTunnels/runtimeOrigin');
        expect(resolveActiveServerRuntimeOrigin(profiles.getActiveServerSnapshot())).toBe(enteredUrl);
        vi.resetModules();
        const reloaded = await owner();
        const { resolveActiveServerRuntimeOrigin: resolveReloadedOrigin } = await import('@/sync/runtime/nativeLoopbackTunnels/runtimeOrigin');
        expect(resolveReloadedOrigin(reloaded.profiles.getActiveServerSnapshot())).toBe(enteredUrl);
    });

    it.each(['stack-env', 'url', 'preconfigured'] as const)(
        'admits an explicit Home after public discovery persisted an unused %s startup hint', async (source) => {
            if (source === 'preconfigured') {
                vi.stubEnv('EXPO_PUBLIC_HAPPY_PRECONFIGURED_SERVERS', JSON.stringify([canonicalUrl]));
            } else {
                vi.stubEnv('EXPO_PUBLIC_HAPPIER_SERVER_URL', canonicalUrl);
                vi.stubEnv('EXPO_PUBLIC_HAPPY_SERVER_CONTEXT', source === 'stack-env' ? 'stack' : '');
            }
            const location = new URL('https://borrowed.example.test/');
            vi.stubGlobal('window', { ...windowEvents, location });
            vi.stubGlobal('document', {});
            const { operation, profiles } = await owner();
            await profiles.setServerProfileIdentityForUrl(canonicalUrl, homeIdentity);
            expect(profiles.resolveUniqueServerProfileByUrl(canonicalUrl)).toMatchObject({ source, lastUsedAt: 0 });
            location.searchParams.set('server', enteredUrl);
            advertisedFeatures = createRootLayoutFeaturesResponse({ capabilities: {
                server: { canonicalServerUrl: enteredUrl }, serverIdentity: { serverIdentityId: homeIdentity },
            } });
            const attempt = input({ source: 'url', confirmCanonicalUrl: vi.fn(async () => false) });
            expect(await operation.connectHomeAtAddress(attempt)).toMatchObject({ kind: 'connected', profile: {
                serverUrl: enteredUrl, canonicalServerUrl: enteredUrl, serverIdentityId: homeIdentity,
            } });
            expect(attempt.confirmCanonicalUrl).not.toHaveBeenCalled();
            expect(boundary.fetch.mock.calls.every(([url]) => new URL(String(url)).origin === enteredUrl)).toBe(true);
        },
    );

    it.each(['selected', 'credentialed', 'descriptor', 'unreadable-credentials'] as const)(
        'preserves address-change authority for a %s configured Home', async (retainedAuthority) => {
            vi.stubEnv('EXPO_PUBLIC_HAPPIER_SERVER_URL', canonicalUrl);
            vi.stubEnv('EXPO_PUBLIC_HAPPY_SERVER_CONTEXT', 'stack');
            const location = new URL('https://borrowed.example.test/');
            vi.stubGlobal('window', { ...windowEvents, location });
            vi.stubGlobal('document', {});
            const { operation, profiles, profileFacts } = await owner();
            const configured = await profiles.setServerProfileIdentityForUrl(canonicalUrl, homeIdentity);
            if (!configured) throw new Error('Expected configured Home');
            if (retainedAuthority === 'selected') await profiles.setActiveServerId(configured.id);
            const credentialKeys = new Set<string>();
            if (retainedAuthority === 'credentialed' || retainedAuthority === 'unreadable-credentials') {
                const { TokenStorage } = await import('@/auth/storage/tokenStorage');
                const previousKeys = new Set(storage.store.keys());
                await TokenStorage.setCredentialsForServerUrl(canonicalUrl, { serverId: homeIdentity }, { token: crypto.randomUUID() });
                for (const key of storage.store.keys()) if (!previousKeys.has(key)) credentialKeys.add(key);
                expect(credentialKeys.size).toBeGreaterThan(0);
            }
            if (retainedAuthority === 'descriptor') await profiles.adoptHomeProfile({ descriptor: {
                v: 1, homeServerIdentityId: homeIdentity, canonicalServerUrl: canonicalUrl,
                revision: 1, endpoints: [{ kind: 'https', url: canonicalUrl }],
            }, source: 'stack-env' });
            const before = profileFacts();
            location.searchParams.set('server', enteredUrl);
            advertisedFeatures = createRootLayoutFeaturesResponse({ capabilities: {
                server: { canonicalServerUrl: enteredUrl }, serverIdentity: { serverIdentityId: homeIdentity },
            } });
            const attempt = input({ source: 'url', confirmCanonicalUrl: vi.fn(async () => false) });
            if (retainedAuthority === 'unreadable-credentials') {
                storage.getItemMock.mockImplementation((key) => {
                    if (credentialKeys.has(key)) throw new Error('Credential storage unavailable');
                    return storage.store.get(key) ?? null;
                });
                await expect(operation.connectHomeAtAddress(attempt)).rejects.toThrow();
                expect(attempt.confirmCanonicalUrl).not.toHaveBeenCalled();
                storage.getItemMock.mockImplementation((key) => storage.store.get(key) ?? null);
                const { TokenStorage } = await import('@/auth/storage/tokenStorage');
                expect(await TokenStorage.getCredentialsForServerUrl(canonicalUrl, { serverId: homeIdentity })).not.toBeNull();
            } else {
                expect(await operation.connectHomeAtAddress(attempt)).toMatchObject({ kind: 'declined' });
                expect(attempt.confirmCanonicalUrl).toHaveBeenCalledWith({ previousUrl: canonicalUrl, nextUrl: enteredUrl, advertisedUrl: enteredUrl });
            }
            expect(profileFacts()).toEqual(before);
            expect(boundary.fetch.mock.calls.every(([url]) => new URL(String(url)).origin === enteredUrl)).toBe(true);
        },
    );

    it.each([false, true])('recognises an entry without an identity at the address that answers (using the main address: %s)', async (useMainAddress) => {
        const { operation, profiles } = await owner();
        const saved = await profiles.upsertServerProfile({ serverUrl: enteredUrl, source: 'stack-env' });
        await profiles.setActiveServerId(saved.id, { scope: 'device' });
        const count = profiles.listServerProfiles().length;
        const request = { ...input(), useMainAddress };
        await expect(operation.connectHomeAtAddress(request)).resolves.toMatchObject({ kind: 'connected' });
        expect(profiles.listServerProfiles()).toHaveLength(count);
        expect(profiles.resolveServerProfileForPortableIdentity(homeIdentity)).toMatchObject({ kind: 'resolved', profile: { id: saved.id } });
        const { resolveHomeConnectionAddress } = await import('@/sync/domains/server/homeAddressSelection');
        expect(resolveHomeConnectionAddress(profiles.getServerProfileById(saved.id)!)).toBe(useMainAddress ? canonicalUrl : enteredUrl);
        // Only a move away from the address in use needs the person's consent.
        expect(request.confirmCanonicalUrl).toHaveBeenCalledTimes(useMainAddress ? 1 : 0);
    });

    it('keeps the entered URL when canonical adoption is declined', async () => {
        const { operation, profiles, before } = await owner();
        const attempt = input({ confirmCanonicalUrl: async () => false });
        expect((await operation.connectHomeAtAddress(attempt)).kind).toBe('connected');
        const added = profiles.listServerProfiles().filter((profile) => !before.some((saved) => saved.id === profile.id));
        expect(added).toHaveLength(1);
        const { resolveHomeConnectionAddress } = await import('@/sync/domains/server/homeAddressSelection');
        expect(resolveHomeConnectionAddress(added[0]!)).toBe(enteredUrl);
        expect(added[0]?.serverIdentityId).toBe(homeIdentity);

        const { acquireAccountServiceAuthTransport } = await import('@/auth/accountDirectory/accountDirectoryAuthClient');
        const { fetchHomeAuthEntry } = await import('@/auth/entry/authEntryClient');
        const acquired = await acquireAccountServiceAuthTransport({
            serverIdentityId: homeIdentity,
            canonicalServerUrl: canonicalUrl,
        });
        try {
            boundary.fetch.mockClear();
            await fetchHomeAuthEntry({ endpointUrl: canonicalUrl, serverId: homeIdentity, ...acquired.transport });
            expect(boundary.fetch.mock.calls.map(([url]) => new URL(String(url)).origin)).toEqual([enteredUrl]);
        } finally {
            await acquired.close();
        }

        // The direct Home sign-in catalog reads this saved Home before focusing it.
        // Its feature read must honor the same Keep answer as auth entry.
        const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        boundary.fetch.mockClear();
        expect(await getServerFeaturesSnapshot({ serverId: added[0]!.id, force: true })).toMatchObject({ status: 'ready' });
        const featureRequests = boundary.fetch.mock.calls.map(([url]) => new URL(String(url)))
            .filter((url) => url.pathname === '/v1/features');
        expect(featureRequests.map((url) => url.origin)).toEqual([enteredUrl]);
    });

    it.each([false, true])('keeps a signed-in Home credential and the chosen alias with descriptor=%s', async (hasDescriptor) => {
        const { operation, profiles } = await owner();
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const descriptor = { v: 1 as const, homeServerIdentityId: homeIdentity, canonicalServerUrl: canonicalUrl,
            revision: 7, endpoints: [{ kind: 'https' as const, url: canonicalUrl }] };
        if (hasDescriptor) advertisedFeatures = { ...featurePayload(), homeConnectionDescriptor: descriptor };
        const existing = await profiles.adoptHomeProfile({
            descriptor: hasDescriptor ? descriptor : { serverUrl: canonicalUrl, canonicalServerUrl: canonicalUrl, homeServerIdentityId: homeIdentity },
            source: 'manual',
        });
        await profiles.setActiveServerId(existing.id);
        const credentials = { token: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJhY2NvdW50X2EifQ.sig' };
        await TokenStorage.setCredentialsForServerUrl(canonicalUrl, { serverId: homeIdentity }, credentials);
        const confirmCanonicalUrl = vi.fn(async (addressChange?: { previousUrl: string; nextUrl: string }) => Boolean(addressChange));
        const attempt = input({ confirmCanonicalUrl });
        expect((await operation.connectHomeAtAddress(attempt)).kind).toBe('connected');
        expect(confirmCanonicalUrl).toHaveBeenCalledWith({ previousUrl: canonicalUrl, nextUrl: enteredUrl });
        expect(await TokenStorage.getCredentials()).toEqual(credentials);
        if (hasDescriptor) {
            const { acquireEligibleHomeCarrier } = await import('@/sync/runtime/homeCarrierPolicy');
            const acquired = await acquireEligibleHomeCarrier({ descriptor,
                verification: { kind: 'authenticated', token: credentials.token }, credentials });
            expect(acquired).toEqual({ kind: 'https', runtimeOrigin: enteredUrl });
            profiles.publishActiveServerRuntimeOrigin({ target: profiles.captureActiveServerRuntimeTarget(),
                leaseId: 'test-alias-selection', carrier: 'https', runtimeOrigin: enteredUrl });
        }
        const { resolveActiveServerRuntimeOrigin } = await import('@/sync/runtime/nativeLoopbackTunnels/runtimeOrigin');
        expect(resolveActiveServerRuntimeOrigin(profiles.getActiveServerSnapshot())).toBe(enteredUrl);
        const { resolveHomeAuthenticationTarget } = await import('@/auth/flows/resolveHomeAuthenticationTarget');
        expect(resolveHomeAuthenticationTarget({ kind: 'saved_profile', profileRef: existing.id })).toMatchObject({
            endpointUrl: enteredUrl, canonicalServerUrl: canonicalUrl, serverIdentityId: homeIdentity,
        });
        const { resolveServerScopedTransport } = await import('@/sync/runtime/orchestration/serverScopedRpc/resolveServerScopedTransport');
        const transport = await resolveServerScopedTransport({ profile: profiles.getServerProfileById(existing.id)!, credentials });
        expect(transport).toMatchObject({ runtimeOrigin: enteredUrl, canonicalServerUrl: canonicalUrl });
        await transport.release();
        const minimalTransport = await resolveServerScopedTransport({ profile: { serverUrl: canonicalUrl }, credentials });
        expect(minimalTransport).toMatchObject({ runtimeOrigin: enteredUrl, canonicalServerUrl: canonicalUrl });
        await minimalTransport.release();
        const unrelatedTransport = await resolveServerScopedTransport({ profile: {
            serverUrl: canonicalUrl, serverIdentityId: 'srv_unrelated_home',
        }, credentials: { token: 'unrelated-account-token' } });
        expect(unrelatedTransport.runtimeOrigin).toBe(canonicalUrl);
        await unrelatedTransport.release();
        const { resolveHomeEnrollmentTransport, buildEstablishedHomeTransportDescriptor } = await import('@/auth/enrollment/homeEnrollmentTransport');
        const enrollment = await resolveHomeEnrollmentTransport(hasDescriptor ? descriptor : buildEstablishedHomeTransportDescriptor({
            canonicalServerUrl: canonicalUrl, homeServerIdentityId: homeIdentity,
        })!);
        expect(enrollment).toMatchObject({ ok: true, transport: { runtimeOrigin: enteredUrl, canonicalServerUrl: canonicalUrl } });
        if (enrollment.ok) await enrollment.transport.close();
        vi.resetModules();
        const reloaded = await owner();
        const tokenStorage = await import('@/auth/storage/tokenStorage');
        expect(await tokenStorage.TokenStorage.getCredentials()).toEqual(credentials);
        expect(reloaded.profiles.resolveSavedServerProfileByUrl(enteredUrl)).toMatchObject({ kind: 'resolved', profile: { id: existing.id } });
    });

    it('uses the main address of a Home that publishes no portable identity, because another one could not be saved', async () => {
        advertisedFeatures = createRootLayoutFeaturesResponse({ capabilities: { server: { canonicalServerUrl: canonicalUrl } } });
        const { operation } = await owner();
        const confirmCanonicalUrl = vi.fn(async () => false);
        const result = await operation.connectHomeAtAddress(input({ confirmCanonicalUrl }));
        expect(confirmCanonicalUrl).not.toHaveBeenCalled();
        if (result.kind !== 'connected') throw new Error('expected a connected Home');
        expect(result.profile.serverIdentityId).toBeFalsy();
        expect(result.profile.addressSelection).toBeUndefined();
        expect(result.profile.canonicalServerUrl).toBe(canonicalUrl);
    });

    it('keeps the entered address through add, reload, identity observation, re-add and the names a person reads', async () => {
        const { operation } = await owner();
        const confirmCanonicalUrl = vi.fn(async () => true);
        const added = await operation.connectHomeAtAddress(input({ confirmCanonicalUrl }));
        if (added.kind !== 'connected') throw new Error('expected a connected Home');
        expect(added.profile.canonicalServerUrl).toBe(canonicalUrl);

        vi.resetModules();
        const reloaded = await owner();
        const descriptor = {
            v: 1 as const, homeServerIdentityId: homeIdentity, canonicalServerUrl: canonicalUrl, revision: 1,
            endpoints: [{ kind: 'https' as const, url: canonicalUrl }],
        };
        expect((await reloaded.profiles.reconcileServerProfileHomeConnectionDescriptor({
            serverUrl: canonicalUrl, observedServerIdentityId: homeIdentity, descriptor, observation: 'exact',
        })).kind).not.toBe('conflict');

        const again = await reloaded.operation.connectHomeAtAddress(input({ confirmCanonicalUrl }));
        if (again.kind !== 'connected') throw new Error('expected a connected Home');
        expect(confirmCanonicalUrl).not.toHaveBeenCalled();
        expect(again.profile.id).toBe(added.profile.id);
        expect(again.profile.canonicalServerUrl).toBe(canonicalUrl);

        const { resolveHomeDisplayAddress } = await import('@/components/settings/server/homeDisplayName');
        const { authenticationErrorMessage } = await import('@/auth/flows/authenticationErrorMessage');
        const { HappyError } = await import('@/utils/errors/errors');
        const { t } = await import('@/text');
        expect(reloaded.profiles.getSavedHomeConnectionAddress({ serverIdentityId: homeIdentity, canonicalServerUrl: canonicalUrl })).toBe(enteredUrl);
        expect(resolveHomeDisplayAddress(again.profile)).toContain('home.example.test');
        expect(resolveHomeDisplayAddress(again.profile)).not.toContain('canonical.example.test');
        const notice = authenticationErrorMessage(new HappyError('no account', false, { kind: 'auth', code: 'account-not-found', status: 401 }), canonicalUrl);
        expect(notice).toBe(t('errors.recoveryKeyAccountNotFound', { home: resolveHomeDisplayAddress(again.profile) }));
        expect(notice).not.toContain('canonical.example.test');
    });

    it('restores a manually connected URL-only HTTPS Home on cold start', async () => {
        vi.resetModules();
        browser = await installBrowserRuntimeForTests({ url: 'https://client.example.test/' });
        const main = 'http://127.0.0.1:3005';
        advertisedFeatures = createRootLayoutFeaturesResponse({ capabilities: {
            server: { canonicalServerUrl: main }, serverIdentity: { serverIdentityId: homeIdentity },
        } });
        const { operation, profiles } = await owner();
        const connected = await operation.connectHomeAtAddress(input({ source: 'manual' }));
        if (connected.kind !== 'connected') throw new Error('Expected the HTTPS address to connect');
        expect(connected.profile.homeConnectionDescriptor).toBeUndefined();
        await profiles.setActiveServerId(connected.profile.id);
        expect(profiles.getActiveServerSnapshot().selectedConnectionAddress).toBe(enteredUrl);

        vi.resetModules();
        const reloaded = await owner();
        expect(reloaded.profiles.getActiveServerSnapshot()).toMatchObject({
            serverId: homeIdentity, serverUrl: main, selectedConnectionAddress: enteredUrl, runtimeOrigin: enteredUrl,
        });
        expect(reloaded.profiles.getSavedHomeConnectionAddress({ serverIdentityId: homeIdentity, canonicalServerUrl: main })).toBe(enteredUrl);

        boundary.fetch.mockClear();
        const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        expect(await getServerFeaturesSnapshot({ force: true })).toMatchObject({ status: 'ready', serverIdentityId: homeIdentity });
        const origins = new Set(boundary.fetch.mock.calls.map(([url]) => new URL(String(url)).origin));
        expect(origins).toEqual(new Set([enteredUrl]));
    });

    it.each(['signed out', 'signed in'] as const)('switches typed HTTPS addresses with an HTTP main address (%s)', async (account) => {
        vi.resetModules();
        browser = await installBrowserRuntimeForTests({ url: 'https://client.example.test/' });
        const main = 'http://127.0.0.1:3005';
        const second = 'https://other-address.example.test';
        advertisedFeatures = createRootLayoutFeaturesResponse({ capabilities: {
            server: { canonicalServerUrl: main }, serverIdentity: { serverIdentityId: homeIdentity },
        } });
        const { operation, profiles } = await owner();
        const initial = await operation.connectHomeAtAddress(input({ source: 'manual' }));
        if (initial.kind !== 'connected') throw new Error('Expected the first address to connect');
        if (account === 'signed in') {
            const descriptor = { v: 1 as const, revision: 1, canonicalServerUrl: main, homeServerIdentityId: homeIdentity,
                endpoints: [{ kind: 'https' as const, url: enteredUrl }] };
            await profiles.adoptHomeProfile({ descriptor, source: 'manual' });
            advertisedFeatures = { ...featurePayload(), capabilities: {
                ...featurePayload().capabilities, server: { canonicalServerUrl: main },
            }, homeConnectionDescriptor: descriptor };
            const { TokenStorage } = await import('@/auth/storage/tokenStorage');
            expect(await TokenStorage.setCredentialsForServerUrl(main, { serverId: homeIdentity }, {
                token: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJhY2NvdW50X2EifQ.sig',
            })).toBe(true);
        }
        await profiles.setActiveServerId(initial.profile.id);
        const target = { serverIdentityId: homeIdentity, canonicalServerUrl: main };
        expect(profiles.getSavedHomeConnectionAddress(target)).toBe(enteredUrl);
        const confirmCanonicalUrl = vi.fn(async () => false);
        const toSecond = input({ serverUrl: second, source: 'manual', confirmCanonicalUrl });
        boundary.fetch.mockClear();
        expect.soft(await operation.connectHomeAtAddress(toSecond)).toEqual({ kind: 'declined' });
        expect(profiles.getSavedHomeConnectionAddress(target)).toBe(enteredUrl);
        expect(boundary.fetch.mock.calls.some(([url]) => String(url).endsWith('/v1/features/authenticated'))).toBe(false);
        confirmCanonicalUrl.mockResolvedValue(true);
        expect(await operation.connectHomeAtAddress(toSecond)).toMatchObject({ kind: 'connected' });
        expect.soft(profiles.getSavedHomeConnectionAddress(target)).toBe(second);

        vi.resetModules();
        const reloaded = await owner();
        expect.soft(reloaded.profiles.getActiveServerSnapshot().runtimeOrigin).toBe(second);
        expect.soft(reloaded.profiles.getSavedHomeConnectionAddress(target)).toBe(second);
        expect(await reloaded.operation.connectHomeAtAddress(input({ source: 'manual' }))).toMatchObject({ kind: 'connected' });
        expect(reloaded.profiles.getSavedHomeConnectionAddress(target)).toBe(enteredUrl);
        const { removeServerProfileUiAction } = await import('@/components/serverProfiles/removeServerProfileUiAction');
        await removeServerProfileUiAction({ profileId: initial.profile.id, serverUrl: main });
        expect(reloaded.profiles.getServerProfileById(initial.profile.id)).toBeNull();
    });

    it('remembers the entered address across a cold reload and asks when the Home names another main address', async () => {
        const { operation, profiles } = await owner();
        const confirmCanonicalUrl = vi.fn(async () => true);
        expect((await operation.connectHomeAtAddress(input({ confirmCanonicalUrl }))).kind).toBe('connected');
        const changed = vi.fn();
        const unsubscribe = profiles.subscribeServerProfiles(changed);
        expect((await operation.connectHomeAtAddress(input({ confirmCanonicalUrl }))).kind).toBe('connected');
        expect(changed).not.toHaveBeenCalled();
        unsubscribe();
        vi.resetModules();
        const reloaded = await owner();
        expect((await reloaded.operation.connectHomeAtAddress(input({ confirmCanonicalUrl }))).kind).toBe('connected');
        expect(confirmCanonicalUrl).not.toHaveBeenCalled();
        advertisedFeatures = createRootLayoutFeaturesResponse({ capabilities: {
            server: { canonicalServerUrl: 'https://moved.example.test' }, serverIdentity: { serverIdentityId: homeIdentity },
        } });
        vi.resetModules();
        const moved = await owner();
        const { confirmCanonicalHomeUrl } = await import('@/components/homes/add/homeConnectPresentation');
        const { Modal } = await import('@/modal');
        const confirmation = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
        const before = moved.profileFacts();
        try {
            expect(await moved.operation.connectHomeAtAddress(input({ confirmCanonicalUrl: confirmCanonicalHomeUrl })))
                .toEqual({ kind: 'declined' });
            expect(confirmation).toHaveBeenCalledOnce();
            const body = confirmation.mock.calls[0]?.[1];
            expect(body).toContain(enteredUrl);
            expect(body).toContain(canonicalUrl);
            expect(body).toContain('https://moved.example.test');
            expect(moved.profileFacts()).toEqual(before);
        } finally {
            confirmation.mockRestore();
        }
    });

    it.each(['manual', 'url', 'notification'] as const)('uses the %s address that just answered, without asking about the main one', async (source) => {
        const { operation } = await owner();
        const attempt = input({ source, confirmCanonicalUrl: vi.fn(async () => true) });
        const result = await operation.connectHomeAtAddress(attempt);
        if (result.kind !== 'connected') throw new Error('expected a connected Home');
        expect(attempt.confirmCanonicalUrl).not.toHaveBeenCalled();
        const { resolveHomeConnectionAddress } = await import('@/sync/domains/server/homeAddressSelection');
        expect(resolveHomeConnectionAddress(result.profile)).toBe(enteredUrl);
    });

    it('goes back to the main address when the person types it for a Home kept at another one', async () => {
        const { operation } = await owner();
        const { resolveHomeConnectionAddress } = await import('@/sync/domains/server/homeAddressSelection');
        const kept = await operation.connectHomeAtAddress(input({ confirmCanonicalUrl: async () => false }));
        if (kept.kind !== 'connected') throw new Error('expected a connected Home');
        expect(resolveHomeConnectionAddress(kept.profile)).toBe(enteredUrl);

        const back = await operation.connectHomeAtAddress(input({ serverUrl: canonicalUrl }));
        if (back.kind !== 'connected') throw new Error('expected a connected Home');
        expect(back.profile.id).toBe(kept.profile.id);
        expect(resolveHomeConnectionAddress(back.profile)).toBe(canonicalUrl);
        vi.resetModules();
        const reloaded = await owner();
        expect(reloaded.profiles.getSavedHomeConnectionAddress({ serverIdentityId: homeIdentity, canonicalServerUrl: canonicalUrl }))
            .toBe(canonicalUrl);
    });

    it.each([
        { address: 'an HTTPS address', main: canonicalUrl, typed: enteredUrl },
        { address: 'an address on the same network', main: 'http://192.168.10.10:3005', typed: 'http://192.168.10.11:3005' },
    ])('asks, then reaches a saved Home that names no address of its own at $address the person typed', async ({ main, typed }) => {
        // An address on the network is only reachable from a page that is itself served over HTTP.
        vi.stubGlobal('location', { protocol: new URL(main).protocol });
        const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: homeIdentity } } });
        advertisedFeatures = features;
        const { operation, profiles } = await owner();
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { resolveHomeConnectionAddress } = await import('@/sync/domains/server/homeAddressSelection');
        const existing = await profiles.adoptHomeProfile({
            descriptor: { serverUrl: main, canonicalServerUrl: main, displayName: 'Attic', homeServerIdentityId: homeIdentity },
            source: 'manual',
        });
        const credentials = { token: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJhY2NvdW50X2EifQ.sig' };
        await TokenStorage.setCredentialsForServerUrl(main, { serverId: homeIdentity }, credentials);
        const signedRequests = () => boundary.fetch.mock.calls.filter(([, init]) => new Headers(init?.headers).has('Authorization'));

        const no = vi.fn(async () => false);
        expect(await operation.connectHomeAtAddress(input({ serverUrl: typed, source: 'manual', confirmCanonicalUrl: no }))).toEqual({ kind: 'declined' });
        expect(no.mock.calls).toEqual([[{ previousUrl: main, nextUrl: typed }]]);
        expect(signedRequests()).toEqual([]);
        expect(profiles.getServerProfileById(existing.id)).toEqual(existing);

        // Another Home that repeats the public identity but not the signed-in one gets neither the address nor the sign-in.
        const answer = boundary.fetch.getMockImplementation()!;
        boundary.fetch.mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => String(url).endsWith('/v1/features/authenticated')
            ? response(200, createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: 'srv_other_home' } } }))
            : answer(url, init));
        expect(await operation.connectHomeAtAddress(input({ serverUrl: typed, source: 'manual' }))).toMatchObject({ kind: 'identity_mismatch' });
        expect(profiles.getServerProfileById(existing.id)).toEqual(existing);
        boundary.fetch.mockImplementation(answer);

        const moved = await operation.connectHomeAtAddress(input({ serverUrl: typed, source: 'manual' }));
        if (moved.kind !== 'connected') throw new Error('expected a connected Home');
        expect(moved.profile).toMatchObject({ id: existing.id, name: existing.name, serverIdentityId: homeIdentity });
        expect(resolveHomeConnectionAddress(moved.profile)).toBe(typed);

        vi.resetModules();
        const reloaded = await owner();
        const tokens = await import('@/auth/storage/tokenStorage');
        expect(reloaded.profiles.listServerProfiles().filter(profile => profile.serverIdentityId === homeIdentity)).toHaveLength(1);
        expect(reloaded.profiles.getSavedHomeConnectionAddress({ serverIdentityId: homeIdentity, canonicalServerUrl: main })).toBe(typed);
        expect(await tokens.TokenStorage.getCredentialsForServerUrl(main, { serverId: homeIdentity })).toEqual(credentials);
        // The address in use is known now; the first one can be typed again.
        const again = input({ serverUrl: typed, source: 'manual' });
        expect((await reloaded.operation.connectHomeAtAddress(again)).kind).toBe('connected');
        expect(again.confirmCanonicalUrl).not.toHaveBeenCalled();
        const back = await reloaded.operation.connectHomeAtAddress(input({ serverUrl: main, source: 'manual' }));
        if (back.kind !== 'connected') throw new Error('expected a connected Home');
        expect(reloaded.profiles.getSavedHomeConnectionAddress({ serverIdentityId: homeIdentity, canonicalServerUrl: main })).toBe(main);
    });

    it.each(['url', 'notification'] as const)('keeps the saved address when a %s names another one for a Home without an address of its own', async (source) => {
        advertisedFeatures = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: homeIdentity } } });
        const { operation, profiles } = await owner();
        const existing = await profiles.adoptHomeProfile({
            descriptor: { serverUrl: canonicalUrl, canonicalServerUrl: canonicalUrl, homeServerIdentityId: homeIdentity }, source: 'manual',
        });
        const attempt = input({ source });
        expect(await operation.connectHomeAtAddress(attempt)).toMatchObject({ kind: 'connected', profile: { id: existing.id } });
        expect(attempt.confirmCanonicalUrl).not.toHaveBeenCalled();
        expect(profiles.getSavedHomeConnectionAddress({ serverIdentityId: homeIdentity, canonicalServerUrl: canonicalUrl })).toBe(canonicalUrl);
    });

    it('asks before a saved sign-in goes to an address the person had declined for the main one', async () => {
        const { operation, profiles } = await owner();
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const existing = await profiles.adoptHomeProfile({
            descriptor: { serverUrl: canonicalUrl, canonicalServerUrl: canonicalUrl, homeServerIdentityId: homeIdentity },
            source: 'manual',
            addressSelection: { serverIdentityId: homeIdentity, enteredUrl, canonicalServerUrl: canonicalUrl, useCanonical: true },
        });
        await TokenStorage.setCredentialsForServerUrl(canonicalUrl, { serverId: homeIdentity }, { token: 'saved-account-token' });
        const confirmCanonicalUrl = vi.fn(async () => false);
        expect(await operation.connectHomeAtAddress(input({ confirmCanonicalUrl }))).toEqual({ kind: 'declined' });
        expect(confirmCanonicalUrl).toHaveBeenCalledWith({ previousUrl: canonicalUrl, nextUrl: enteredUrl });
        expect(boundary.fetch.mock.calls.some(([, init]) => new Headers(init?.headers).has('Authorization'))).toBe(false);
        expect(profiles.getServerProfileById(existing.id)).toEqual(existing);
    });

    it.each([
        { answer: false, useMainAddress: false }, { answer: false, useMainAddress: true }, { answer: true, useMainAddress: false },
    ])('asks before another address speaks for a saved Home whose identity is not known yet (%j)', async ({ answer, useMainAddress }) => {
        const { operation, profiles } = await owner();
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const saved = await profiles.upsertServerProfile({ serverUrl: canonicalUrl, source: 'manual' });
        expect(saved.serverIdentityId).toBeUndefined();
        const credentials = { token: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJhY2NvdW50X2EifQ.sig' };
        await TokenStorage.setCredentialsForServerUrl(canonicalUrl, { serverId: saved.id }, credentials);
        const confirmCanonicalUrl = vi.fn(async () => answer);
        const result = await operation.connectHomeAtAddress({ ...input({ source: 'url', confirmCanonicalUrl }), useMainAddress });
        expect(confirmCanonicalUrl.mock.calls).toEqual([[{ previousUrl: canonicalUrl, nextUrl: enteredUrl }]]);
        if (answer) {
            expect(result).toMatchObject({ kind: 'connected', profile: { id: saved.id, serverIdentityId: homeIdentity } });
            expect(await TokenStorage.getCredentialsForServerUrl(canonicalUrl, { serverId: homeIdentity })).toEqual(credentials);
            return;
        }
        expect(result).toEqual({ kind: 'declined' });
        expect(boundary.fetch.mock.calls.some(([, init]) => new Headers(init?.headers).has('Authorization'))).toBe(false);
        expect(profiles.getServerProfileById(saved.id)).toEqual(saved);
        expect(await TokenStorage.getCredentialsForServerUrl(canonicalUrl, { serverId: saved.id })).toEqual(credentials);
    });

    it('does not save a reachable address whose public features cannot be read', async () => {
        featuresStatus = 503;
        const { operation, before, profileFacts } = await owner();
        expect(await operation.connectHomeAtAddress(input())).toEqual({ kind: 'unreachable', remediation: null });
        expect(profileFacts()).toEqual(before);
    });

    it('refuses an address reporting another Home than the one a link claims, before asking or saving anything', async () => {
        const { operation, before, profileFacts } = await owner();
        const confirmCanonicalUrl = vi.fn(async () => true);
        expect(await operation.connectHomeAtAddress({ ...input({ confirmCanonicalUrl }), expectedServerIdentityId: 'srv_claimed_by_link' }))
            .toEqual({ kind: 'identity_mismatch', home: expect.any(String) });
        expect(confirmCanonicalUrl).not.toHaveBeenCalled();
        expect(profileFacts()).toEqual(before);
    });

    it('connects an address reporting the Home a link claims', async () => {
        const { operation } = await owner();
        expect(await operation.connectHomeAtAddress({ ...input(), expectedServerIdentityId: homeIdentity }))
            .toMatchObject({ kind: 'connected', profile: { serverIdentityId: homeIdentity } });
    });

    it('starts both public probes before health completes and waits for both before saving', async () => {
        const { operation, before, profileFacts } = await owner();
        const immediateFetch = boundary.fetch.getMockImplementation()!;
        let finishHealth!: () => void;
        const healthPending = new Promise<void>((resolve) => { finishHealth = resolve; });
        boundary.fetch.mockImplementation(async (url: RequestInfo | URL) => {
            if (String(url).endsWith('/health')) await healthPending;
            return immediateFetch(url);
        });
        const connection = operation.connectHomeAtAddress(input());
        try {
            await vi.waitFor(() => {
                const paths = boundary.fetch.mock.calls.map(([url]) => new URL(String(url)).pathname);
                expect(paths.filter((path) => path === '/health')).toHaveLength(1);
                expect(paths.filter((path) => path === '/v1/features')).toHaveLength(1);
            });
            expect(profileFacts()).toEqual(before);
        } finally {
            finishHealth();
            await connection;
        }
        await expect(connection).resolves.toMatchObject({ kind: 'connected' });
    });

    it('waits for valid slow public features before adopting the Home', async () => {
        const { operation, before, profileFacts } = await owner();
        const immediateFetch = boundary.fetch.getMockImplementation()!;
        vi.useFakeTimers();
        boundary.fetch.mockImplementation(async (url: RequestInfo | URL) => {
            if (String(url).endsWith('/v1/features')) {
                await new Promise<void>((resolve) => setTimeout(resolve, 1_600));
            }
            return immediateFetch(url);
        });

        const connection = operation.connectHomeAtAddress(input());
        await vi.advanceTimersByTimeAsync(800);
        expect(profileFacts()).toEqual(before);
        await vi.advanceTimersByTimeAsync(800);
        expect((await connection).kind).toBe('connected');
        expect(profileFacts().length).toBe(before.length + 1);
    });

    it('settles an unanswered features probe within the existing peer liveness window', async () => {
        const { operation, before, profileFacts } = await owner();
        const { SERVER_PEER_LIVENESS_WINDOW_MS } = await import('@/sync/runtime/connectivity/serverReachabilityTuning');
        const immediateFetch = boundary.fetch.getMockImplementation()!;
        vi.useFakeTimers();
        let requestSignal: AbortSignal | undefined;
        boundary.fetch.mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
            if (String(url).endsWith('/v1/features')) {
                requestSignal = init?.signal ?? undefined;
                return await new Promise<Response>(() => {});
            }
            return immediateFetch(url);
        });

        const connection = operation.connectHomeAtAddress(input());
        await vi.advanceTimersByTimeAsync(SERVER_PEER_LIVENESS_WINDOW_MS);
        expect(requestSignal?.aborted).toBe(true);
        await expect(connection).resolves.toMatchObject({ kind: 'unreachable' });
        expect(profileFacts()).toEqual(before);
    });

    it('does not redirect a signed-out saved Home without explicit address-change consent', async () => {
        const { operation, profiles, profileFacts } = await owner();
        const existing = await profiles.adoptHomeProfile({
            descriptor: {
                v: 1,
                homeServerIdentityId: homeIdentity,
                canonicalServerUrl: canonicalUrl,
                revision: 7,
                endpoints: [{ kind: 'https', url: canonicalUrl }],
            },
            source: 'qr',
            suggestedName: 'My saved Home',
        });
        const before = profileFacts();
        const confirmCanonicalUrl = vi.fn(async () => false);
        expect(await operation.connectHomeAtAddress(input({ confirmCanonicalUrl }))).toEqual({ kind: 'declined' });
        expect(confirmCanonicalUrl).toHaveBeenCalledWith({ previousUrl: canonicalUrl, nextUrl: enteredUrl });
        expect(profileFacts()).toEqual(before);
        expect(profiles.getServerProfileById(existing.id)).toEqual(existing);
    });

    it('changes only the local selection after a signed-out saved Home explicitly approves Keep', async () => {
        const { operation, profiles } = await owner();
        const existing = await profiles.adoptHomeProfile({ descriptor: {
            v: 1, homeServerIdentityId: homeIdentity, canonicalServerUrl: canonicalUrl,
            revision: 7, endpoints: [{ kind: 'https', url: canonicalUrl }],
        }, source: 'qr', descriptorAuthority: 'advisory' });
        const confirmCanonicalUrl = vi.fn(async (change?: { previousUrl: string; nextUrl: string }) => Boolean(change));
        const result = await operation.connectHomeAtAddress(input({ confirmCanonicalUrl }));
        expect(result).toEqual({ kind: 'connected', profile: { ...existing, addressSelection: {
            serverIdentityId: homeIdentity, enteredUrl, canonicalServerUrl: canonicalUrl, useCanonical: false, selectedBy: 'person',
        } } });
        expect(confirmCanonicalUrl).toHaveBeenCalledWith({ previousUrl: canonicalUrl, nextUrl: enteredUrl });
    });

    it("keeps a link's description unconfirmed when its Home is connected by typing its main address", async () => {
        const { operation, profiles } = await owner();
        const linked = await profiles.adoptHomeProfile({ descriptor: {
            v: 1, homeServerIdentityId: homeIdentity, canonicalServerUrl: canonicalUrl,
            revision: 7, endpoints: [{ kind: 'https', url: 'https://named-by-the-link.example.test' }],
        }, source: 'qr', descriptorAuthority: 'advisory' });
        expect(await operation.connectHomeAtAddress(input({ serverUrl: canonicalUrl }))).toMatchObject({ kind: 'connected' });
        expect(profiles.getServerProfileById(linked.id)?.descriptorProvenance).toBe('advisory-only');
        // The address the person typed is the one a certificate may be used at, not the one the link named.
        const { resolveHomeAuthenticationTarget } = await import('@/auth/flows/resolveHomeAuthenticationTarget');
        expect(resolveHomeAuthenticationTarget({ kind: 'saved_profile', profileRef: linked.id })?.certificateTarget)
            .toMatchObject({ status: 'ready', applicationUrl: canonicalUrl });
        // Switching to the typed address names no description either.
        await profiles.adoptHomeProfile({ descriptor: { serverUrl: canonicalUrl }, source: 'manual', preserveUserLabel: true });
        expect(profiles.getServerProfileById(linked.id)?.descriptorProvenance).toBe('advisory-only');
    });

    it('does not let an Action canonical-address boolean approve forwarding a saved credential', async () => {
        const { profiles } = await owner();
        const oldUrl = 'https://old-home.example.test';
        const existing = await profiles.adoptHomeProfile({ descriptor: {
            serverUrl: oldUrl, canonicalServerUrl: oldUrl, homeServerIdentityId: homeIdentity,
        }, source: 'manual' });
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        await TokenStorage.setCredentialsForServerUrl(oldUrl, { serverId: homeIdentity }, { token: 'saved-action-token' });
        const { createMachineConnectionActionDeps } = await import('@/sync/ops/actions/machineConnectionActionDeps');
        expect(await createMachineConnectionActionDeps().homeConnect?.({
            address: enteredUrl, acceptCanonicalUrl: true,
        }, { surface: 'ui' })).toEqual({ kind: 'declined' });
        expect(boundary.fetch.mock.calls.some(([, init]) => new Headers(init?.headers).has('Authorization'))).toBe(false);
        expect(profiles.getServerProfileById(existing.id)).toEqual(existing);
    });

    it.each([
        { oldUrl: 'https://old-home.example.test', newUrl: canonicalUrl, desktop: false },
        { oldUrl: 'http://qa-home.localhost:3010', newUrl: 'http://qa-home.localhost:3012', desktop: false },
        { oldUrl: 'https://old-home.example.test', newUrl: canonicalUrl, desktop: true },
    ])('reconnects the signed-in Home after its address changes from $oldUrl (desktop: $desktop)', async ({ oldUrl, newUrl, desktop }) => {
        const vault = createDesktopSecureStorageBoundary();
        const nativeInvoke = vi.fn(async (command: string, args?: Readonly<Record<string, unknown>>) => {
            if (command === 'desktop_app_windows_teardown') throw new Error('unexpected Account replacement');
            return await vault.invoke(command, args);
        });
        if (desktop) {
            vi.stubGlobal('__TAURI_INTERNALS__', { invoke: nativeInvoke, metadata: { currentWindow: { label: 'main' } } });
        }
        if (newUrl.startsWith('http:')) vi.stubGlobal('location', { protocol: 'http:' });
        const features = createRootLayoutFeaturesResponse({ capabilities: {
            server: { canonicalServerUrl: newUrl }, serverIdentity: { serverIdentityId: homeIdentity },
        } });
        advertisedFeatures = features;
        const { operation, profiles } = await owner();
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const existing = await profiles.adoptHomeProfile({
            descriptor: { v: 1, homeServerIdentityId: homeIdentity, canonicalServerUrl: oldUrl,
                revision: 7, endpoints: [{ kind: 'https', url: oldUrl }] },
            source: 'qr', suggestedName: 'My saved Home',
        });
        await profiles.setActiveServerId(existing.id);
        const activeBefore = profiles.getActiveServerId();
        const credentials = { token: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJhY2NvdW50X2EifQ.sig' };
        await TokenStorage.setCredentialsForServerUrl(oldUrl, { serverId: homeIdentity }, credentials);

        const descriptor = { v: 1 as const, homeServerIdentityId: homeIdentity, canonicalServerUrl: newUrl,
            revision: 8, endpoints: [{ kind: 'https' as const, url: newUrl }] };
        const immediateFetch = boundary.fetch.getMockImplementation()!;
        boundary.fetch.mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
            if (String(url).endsWith('/v1/features/authenticated')) {
                expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${credentials.token}`);
                return response(200, { ...features, homeConnectionDescriptor: descriptor });
            }
            return immediateFetch(url, init);
        });
        const countBefore = profiles.listServerProfiles().length;
        const result = await operation.connectHomeAtAddress(input({ serverUrl: newUrl }));
        expect(result).toMatchObject({ kind: 'connected', profile: {
            id: existing.id, name: 'My saved Home', serverIdentityId: homeIdentity,
            canonicalServerUrl: newUrl, homeConnectionDescriptor: descriptor,
        } });
        expect(profiles.listServerProfiles()).toHaveLength(countBefore);
        expect(profiles.getActiveServerId()).toBe(activeBefore);
        expect(await TokenStorage.getCredentialsForServerUrl(newUrl, { serverId: homeIdentity })).toEqual(credentials);
        if (desktop) {
            expect(nativeInvoke.mock.calls.filter(([command]) => command === 'desktop_app_windows_teardown')).toEqual([]);
            expect(await TokenStorage.getCredentialsForServerUrl(oldUrl, {})).toBeNull();
        }
    });

    it('leaves a saved Home intact after Keep and Continue when the reached Home publishes a stale canonical move', async () => {
        const { operation, profiles } = await owner();
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const oldUrl = 'https://old-home.example.test';
        const existing = await profiles.adoptHomeProfile({ descriptor: {
            v: 1, homeServerIdentityId: homeIdentity, canonicalServerUrl: oldUrl,
            revision: 7, endpoints: [{ kind: 'https', url: oldUrl }],
        }, source: 'qr' });
        await TokenStorage.setCredentialsForServerUrl(oldUrl, { serverId: homeIdentity }, { token: 'saved-home-credential' });
        const immediateFetch = boundary.fetch.getMockImplementation()!;
        boundary.fetch.mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
            if (String(url).endsWith('/v1/features/authenticated')) return response(200, {
                ...featurePayload(), homeConnectionDescriptor: {
                    v: 1, homeServerIdentityId: homeIdentity, canonicalServerUrl: canonicalUrl,
                    revision: 6, endpoints: [{ kind: 'https', url: canonicalUrl }],
                },
            });
            return immediateFetch(url, init);
        });
        const confirmCanonicalUrl = vi.fn(async (change?: { previousUrl: string; nextUrl: string }) => Boolean(change));
        await expect(operation.connectHomeAtAddress(input({ confirmCanonicalUrl }))).rejects.toThrow();
        expect(profiles.getServerProfileById(existing.id)).toEqual(existing);
        expect(await TokenStorage.getCredentialsForServerUrl(oldUrl, { serverId: homeIdentity }))
            .toEqual({ token: 'saved-home-credential' });
    });

    it('retains URL-only predecessor Home admission without requiring an exact-descriptor endpoint', async () => {
        const { operation, profiles } = await owner();
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const oldUrl = 'https://legacy-home.example.test';
        const existing = await profiles.upsertServerProfile({ serverUrl: oldUrl, name: 'Legacy Home', source: 'manual' });
        await profiles.setServerProfileIdentityForUrl(oldUrl, homeIdentity);
        const credentials = { token: 'legacy-account-token' };
        await TokenStorage.setCredentialsForServerUrl(oldUrl, { serverId: homeIdentity }, credentials);
        expect(await operation.connectHomeAtAddress(input({ serverUrl: canonicalUrl })))
            .toMatchObject({ kind: 'connected', profile: {
                id: existing.id, name: 'Legacy Home', serverIdentityId: homeIdentity, canonicalServerUrl: canonicalUrl,
            } });
        expect(await TokenStorage.getCredentialsForServerUrl(canonicalUrl, { serverId: homeIdentity })).toEqual(credentials);
    });

    it.each(['https://old-home.example.test', canonicalUrl])('does not forward a saved credential from %s until the new address is confirmed', async (oldUrl) => {
        const { operation, profiles } = await owner();
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const nextUrl = oldUrl === canonicalUrl ? enteredUrl : canonicalUrl;
        const existing = await profiles.adoptHomeProfile({
            descriptor: { v: 1, homeServerIdentityId: homeIdentity, canonicalServerUrl: oldUrl,
                revision: 7, endpoints: [{ kind: 'https', url: oldUrl }] }, source: 'qr',
        });
        const credentials = { token: 'saved-account-token' };
        await TokenStorage.setCredentialsForServerUrl(oldUrl, { serverId: homeIdentity }, credentials);
        const confirmCanonicalUrl = vi.fn(async () => false);
        expect(await operation.connectHomeAtAddress(input({ serverUrl: nextUrl, confirmCanonicalUrl })))
            .toEqual({ kind: 'declined' });
        expect(confirmCanonicalUrl).toHaveBeenCalledWith({ previousUrl: oldUrl, nextUrl, ...(oldUrl !== canonicalUrl ? { advertisedUrl: canonicalUrl } : {}) });
        expect(boundary.fetch.mock.calls.some(([, init]) => new Headers(init?.headers).has('Authorization'))).toBe(false);
        expect(profiles.getServerProfileById(existing.id)).toEqual(existing);
        expect(await TokenStorage.getCredentialsForServerUrl(oldUrl, { serverId: homeIdentity })).toEqual(credentials);
    });

    it('rejects a different authenticated Home claiming the incumbent identity publicly when Keep is chosen', async () => {
        const { operation, profiles } = await owner();
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const existing = await profiles.adoptHomeProfile({
            descriptor: { v: 1, homeServerIdentityId: homeIdentity, canonicalServerUrl: canonicalUrl,
                revision: 7, endpoints: [{ kind: 'https', url: canonicalUrl }] }, source: 'qr',
        });
        const credentials = { token: 'saved-account-token' };
        await TokenStorage.setCredentialsForServerUrl(canonicalUrl, { serverId: homeIdentity }, credentials);
        const immediateFetch = boundary.fetch.getMockImplementation()!;
        boundary.fetch.mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
            if (String(url).endsWith('/v1/features/authenticated')) return response(200, createRootLayoutFeaturesResponse({
                capabilities: { serverIdentity: { serverIdentityId: 'srv_other_home' } },
            }));
            return immediateFetch(url, init);
        });
        const confirmCanonicalUrl = async (change?: { previousUrl: string; nextUrl: string }) => Boolean(change);
        expect(await operation.connectHomeAtAddress(input({ confirmCanonicalUrl })))
            .toMatchObject({ kind: 'identity_mismatch' });
        expect(profiles.getServerProfileById(existing.id)).toEqual(existing);
        expect(await TokenStorage.getCredentialsForServerUrl(canonicalUrl, { serverId: homeIdentity })).toEqual(credentials);
    });

    it('requires alias consent even for a retained pre-fix profile whose canonical credential URL is incoherent', async () => {
        const { operation, profiles } = await owner();
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        await profiles.adoptHomeProfile({ descriptor: { serverUrl: canonicalUrl, canonicalServerUrl: canonicalUrl,
            homeServerIdentityId: homeIdentity }, source: 'manual' });
        await TokenStorage.setCredentialsForServerUrl(canonicalUrl, { serverId: homeIdentity }, { token: 'retained-home-token' });
        const retained = await profiles.adoptHomeProfile({ descriptor: { serverUrl: enteredUrl,
            homeServerIdentityId: homeIdentity }, source: 'manual' });
        expect(await TokenStorage.getCredentialsForServerUrl(canonicalUrl, { serverId: homeIdentity })).toBeNull();
        expect(await operation.connectHomeAtAddress(input({ serverUrl: 'https://new-alias.example.test',
            confirmCanonicalUrl: async () => false }))).toEqual({ kind: 'declined' });
        expect(profiles.getServerProfileById(retained.id)).toEqual(retained);
        expect(boundary.fetch.mock.calls.some(([, init]) => new Headers(init?.headers).has('Authorization'))).toBe(false);
    });

    it('keeps the saved main address for an Action without forwarding its credential to the address it named', async () => {
        const { operation, profiles } = await owner();
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const existing = await profiles.adoptHomeProfile({ descriptor: {
            v: 1, homeServerIdentityId: homeIdentity, canonicalServerUrl: canonicalUrl,
            revision: 7, endpoints: [{ kind: 'https', url: canonicalUrl }],
        }, source: 'qr' });
        advertisedFeatures = { ...featurePayload(), homeConnectionDescriptor: {
            ...existing.homeConnectionDescriptor!, revision: 8, endpoints: [{ kind: 'https', url: enteredUrl }],
        } };
        const credentials = { token: 'canonical-home-token' };
        await TokenStorage.setCredentialsForServerUrl(canonicalUrl, { serverId: homeIdentity }, credentials);
        const confirmCanonicalUrl = vi.fn(async () => true);
        expect((await operation.connectHomeAtAddress({ ...input({ confirmCanonicalUrl }), useMainAddress: true })).kind).toBe('connected');
        expect(confirmCanonicalUrl).not.toHaveBeenCalled();
        expect(boundary.fetch.mock.calls.some(([, init]) => new Headers(init?.headers).has('Authorization'))).toBe(false);
        expect(await TokenStorage.getCredentialsForServerUrl(canonicalUrl, { serverId: homeIdentity })).toEqual(credentials);
        expect(profiles.getServerProfileById(existing.id)).toEqual({ ...existing, addressSelection: {
            serverIdentityId: homeIdentity, enteredUrl, canonicalServerUrl: canonicalUrl, useCanonical: true, selectedBy: 'person',
        } });
    });

    it('uses the main address when an Action explicitly accepts it over a kept address', async () => {
        const { profiles } = await owner();
        const { resolveHomeConnectionAddress } = await import('@/sync/domains/server/homeAddressSelection');
        const descriptor = { v: 1 as const, homeServerIdentityId: homeIdentity, canonicalServerUrl: canonicalUrl,
            revision: 7, endpoints: [{ kind: 'https' as const, url: canonicalUrl }] };
        const saved = await profiles.adoptHomeProfile({
            descriptor, source: 'manual', descriptorAuthority: 'current_connection_observation',
            addressSelection: {
                serverIdentityId: homeIdentity, canonicalServerUrl: canonicalUrl, enteredUrl, useCanonical: false, selectedBy: 'person',
            },
        });
        expect(resolveHomeConnectionAddress(saved)).toBe(enteredUrl);
        const { createMachineConnectionActionDeps } = await import('@/sync/ops/actions/machineConnectionActionDeps');
        expect(await createMachineConnectionActionDeps().homeConnect?.({
            address: enteredUrl, acceptCanonicalUrl: true,
        }, { surface: 'ui' })).toMatchObject({ kind: 'connected', serverId: saved.id });
        const updated = profiles.getServerProfileById(saved.id)!;
        expect(resolveHomeConnectionAddress(updated)).toBe(canonicalUrl);
        expect(updated.addressSelection).toMatchObject({ useCanonical: true, selectedBy: 'person' });
    });

    it.each(['identity_mismatch', 'missing_descriptor', 'cancelled'] as const)('preserves the saved Home and credential when the fresh observation is %s', async (failure) => {
        const { operation, profiles } = await owner();
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const oldUrl = 'https://old-home.example.test';
        const existing = await profiles.adoptHomeProfile({
            descriptor: { v: 1, homeServerIdentityId: homeIdentity, canonicalServerUrl: oldUrl,
                revision: 7, endpoints: [{ kind: 'https', url: oldUrl }] }, source: 'qr',
        });
        const credentials = { token: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJhY2NvdW50X2EifQ.sig' };
        await TokenStorage.setCredentialsForServerUrl(oldUrl, { serverId: homeIdentity }, credentials);
        const controller = new AbortController();
        const immediateFetch = boundary.fetch.getMockImplementation()!;
        boundary.fetch.mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
            if (String(url).endsWith('/v1/features/authenticated')) {
                if (failure === 'cancelled') controller.abort();
                const identity = failure === 'identity_mismatch' ? 'srv_other_home' : homeIdentity;
                return response(200, createRootLayoutFeaturesResponse({
                    capabilities: { server: { canonicalServerUrl: canonicalUrl }, serverIdentity: { serverIdentityId: identity } },
                    ...(failure !== 'missing_descriptor' ? { homeConnectionDescriptor: {
                        v: 1, homeServerIdentityId: identity, canonicalServerUrl: canonicalUrl,
                        revision: 8, endpoints: [{ kind: 'https', url: canonicalUrl }],
                    } } : {}),
                }));
            }
            return immediateFetch(url, init);
        });
        if (failure === 'cancelled') {
            await expect(operation.connectHomeAtAddress(input({ signal: controller.signal }))).rejects.toMatchObject({ name: 'AbortError' });
        } else {
            expect(await operation.connectHomeAtAddress(input())).toMatchObject({
                kind: failure === 'identity_mismatch' ? 'identity_mismatch' : 'unreachable',
            });
            if (failure === 'identity_mismatch') {
                const { createMachineConnectionActionDeps } = await import('@/sync/ops/actions/machineConnectionActionDeps');
                expect(await createMachineConnectionActionDeps().homeConnect?.({
                    address: enteredUrl, acceptCanonicalUrl: true,
                }, { surface: 'ui' })).toMatchObject({ kind: 'declined' });
            }
        }
        expect(profiles.getServerProfileById(existing.id)).toEqual(existing);
        expect(await TokenStorage.getCredentialsForServerUrl(oldUrl, { serverId: homeIdentity })).toEqual(credentials);
    });

    it('connects a Home advertising released 0.2.1 features without an update requirement', async () => {
        advertisedFeatures = RELEASED_SERVER_V0_2_1_FEATURES_JSON;
        const { operation, before, profileFacts } = await owner();
        expect((await operation.connectHomeAtAddress(input())).kind).toBe('connected');
        expect(profileFacts().length).toBe(before.length + 1);
    });

    it('aborts before persistence when cancelled during feature discovery', async () => {
        const controller = new AbortController();
        onFeaturesRequest = () => controller.abort();
        const { operation, before, profileFacts } = await owner();
        await expect(operation.connectHomeAtAddress(input({ signal: controller.signal })))
            .rejects.toMatchObject({ name: 'AbortError' });
        expect(profileFacts()).toEqual(before);
    });
});
