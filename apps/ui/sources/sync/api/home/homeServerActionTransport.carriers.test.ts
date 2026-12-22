import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IrohError } from '@happier-dev/iroh-native';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { HomeGovernanceProjectionV1Schema, HomeMtlsTestResultV1Schema, NO_HOME_CAPABILITIES_V1 } from '@happier-dev/protocol/home/governance';
import { installTokenStorageTestIsolation, installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import type { IrohNativeLifecycleModule } from '@/sync/runtime/nativeIrohTunnels/supervisor';
import { createBrowserIrohSharedEndpointOwner } from '@/sync/runtime/browserIroh/sharedEndpointOwner';
import { createBrowserIrohWorkerConnectionHandler, type BrowserIrohMessagePort } from '@/sync/runtime/browserIroh/workerConnection';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { homeGovernanceProjectionFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import type { HomeClientCertificateNative } from '@/sync/runtime/homeClientCertificates/types';

const nativeStorage = new Map<string, string>();
const platform = vi.hoisted(() => ({ os: 'ios' as 'ios' | 'web' }));
const nativeCertificate = vi.hoisted(() => ({
    prepareBinding: vi.fn<HomeClientCertificateNative['prepareBinding']>(),
    startEndpoint: vi.fn<NonNullable<HomeClientCertificateNative['startEndpoint']>>(),
    stopEndpoint: vi.fn<NonNullable<HomeClientCertificateNative['stopEndpoint']>>(),
    isEndpointListening: vi.fn<NonNullable<HomeClientCertificateNative['isEndpointListening']>>(),
}));
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({ homeClientCertificateNative: nativeCertificate }));
installTokenStorageWebPlatformMocks({
    reactNative: async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
        Platform: { get OS() { return platform.os; } },
    }),
    secureStore: async () => ({
        getItemAsync: async (key: string) => nativeStorage.get(key) ?? null,
        setItemAsync: async (key: string, value: string) => { nativeStorage.set(key, value); },
        deleteItemAsync: async (key: string) => { nativeStorage.delete(key); },
    }),
});
installTokenStorageTestIsolation('home-action-carriers');
const { createAccountTokenForTests } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const {
    adoptHomeProfile, captureActiveServerRuntimeTarget, publishActiveServerRuntimeOrigin,
    releaseActiveServerRuntimeOrigin, setActiveServerId, upsertServerProfile,
} = await import('@/sync/domains/server/serverProfiles');
const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { acquireEligibleHomeCarrier } = await import('@/sync/runtime/homeCarrierPolicy');
const { disposeIrohHomeTunnelRuntime, getIrohHomeTunnelRuntime } = await import('@/sync/runtime/nativeIrohTunnels/runtime');
const { resetRuntimeFetch, setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { resetServerReachabilitySupervisors, setServerReachabilityNetworkAllowed } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
const { resolvePackagedBrowserIrohEndpointClient, resetPackagedBrowserIrohEndpointClientForTests } = await import('@/sync/runtime/browserIroh/endpointClient');
const { requestHomeDomain } = await import('./homeServerActionTransport');
let restoreBrowserStorage: (() => void) | undefined;
const runtimeFetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const ensureHomeTunnel = vi.fn<IrohNativeLifecycleModule['ensureHomeTunnel']>();
const releaseHomeTunnel = vi.fn<IrohNativeLifecycleModule['releaseHomeTunnel']>();
const runtimeOrigin = 'http://127.0.0.1:49152';
const endpointId = 'a'.repeat(64);
const canonicalUrl = 'https://server-a.example';
const token = createAccountTokenForTests('account-a');

async function prepareHome() {
    const active = await upsertServerProfile({ serverUrl: 'https://other.example', name: 'Other' });
    await setActiveServerId(active.id);
    await adoptHomeProfile({ source: 'qr', descriptor: {
        v: 1, homeServerIdentityId: 'srv_server_a', canonicalServerUrl: canonicalUrl, revision: 1,
        endpoints: [{ kind: 'iroh', endpointId, relayUrls: ['https://relay.example'] }],
    } });
    await TokenStorage.setCredentialsForServerUrl(canonicalUrl, { serverId: 'srv_server_a' }, { token });
}

function projection() {
    return homeGovernanceProjectionFixture({
        viewer: { accountId: 'account-a', homeRole: 'owner', status: 'active' },
        capabilities: { ...NO_HOME_CAPABILITIES_V1, viewAdministration: true },
        activeOwnerCount: 1,
    });
}

const scope = { serverId: 'srv_server_a', accountId: 'account-a' } as const;

function governanceRequest(signal?: AbortSignal) {
    return requestHomeDomain({
        scope,
        path: '/v1/home/governance/get',
        effect: 'read',
        input: {},
        schema: HomeGovernanceProjectionV1Schema,
        ...(signal ? { signal } : {}),
    });
}

beforeEach(async () => {
    platform.os = 'ios';
    nativeStorage.clear();
    nativeCertificate.prepareBinding.mockReset().mockResolvedValue({ status: 'unbound' });
    nativeCertificate.startEndpoint.mockReset();
    nativeCertificate.stopEndpoint.mockReset().mockResolvedValue(undefined);
    nativeCertificate.isEndpointListening.mockReset().mockResolvedValue(true);
    runtimeFetchMock.mockReset();
    releaseHomeTunnel.mockReset();
    releaseHomeTunnel.mockResolvedValue(undefined);
    ensureHomeTunnel.mockReset();
    ensureHomeTunnel.mockResolvedValue({ leaseId: 'home-lease', homeServerIdentityId: 'srv_server_a',
        homeEndpointId: endpointId, runtimeOrigin, carrier: 'iroh', observedPath: 'direct', startedAtMs: 1 });
    getIrohHomeTunnelRuntime({ native: { ensureHomeTunnel, releaseHomeTunnel } });
    setServerReachabilityNetworkAllowed(true);
    setRuntimeFetch(async (input, init) => {
        const url = String(input);
        if (url.endsWith('/v1/features')) return Response.json(createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: 'srv_server_a' } } }));
        if (url.endsWith('/health') || url.endsWith('/v1/auth/ping')) return Response.json({});
        return runtimeFetchMock(url, init);
    });
    await prepareHome();
});
afterEach(async () => {
    if (typeof globalThis.SharedWorker === 'function') {
        const client = resolvePackagedBrowserIrohEndpointClient();
        await client.releaseAll();
        client.close();
        resetPackagedBrowserIrohEndpointClientForTests();
    }
    await disposeIrohHomeTunnelRuntime();
    await resetServerReachabilitySupervisors();
    resetRuntimeFetch();
    restoreBrowserStorage?.();
    restoreBrowserStorage = undefined;
    platform.os = 'ios';
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('Home family transport composition', () => {
    it('uses the saved native certificate to verify and test an Iroh-preferred Home with mandatory TLS evidence', async () => {
        const gatewayOrigin = 'https://gateway.example:8443';
        const gateway = `${gatewayOrigin}/happier`;
        const localGateway = 'http://127.0.0.1:49153/happier';
        const admissionHeader = 'x-happier-home-client-certificate-admission';
        const requestPath = '/v1/home/mtls/test';
        await adoptHomeProfile({ source: 'url', descriptorAuthority: 'current_connection_observation', descriptor: {
            v: 1, homeServerIdentityId: 'srv_server_a', canonicalServerUrl: canonicalUrl, revision: 3,
            endpoints: [
                { kind: 'iroh', endpointId, relayUrls: ['https://relay.example'] },
                { kind: 'https', url: gateway },
            ],
        } });
        nativeCertificate.prepareBinding.mockImplementation(async origin => origin === gatewayOrigin
            ? { status: 'ready', bindingId: 'gateway-binding' } : { status: 'unbound' });
        nativeCertificate.startEndpoint.mockResolvedValue({ handle: 'native-cert-endpoint', port: 49_153, capability: 'local-admission' });
        const answer = { status: 'recognized', identity: { displayName: 'Operator' }, eligibility: 'existing' };
        const calls: Array<Readonly<{ url: string; headers: Headers }>> = [];
        setRuntimeFetch(async (input, init) => {
            const url = String(input);
            const headers = new Headers(init?.headers);
            calls.push({ url, headers });
            if (!url.startsWith(`${localGateway}/`) || headers.get(admissionHeader) !== 'local-admission') {
                throw new Error('The gateway requires a native client certificate');
            }
            if (url.endsWith('/v1/features')) {
                return Response.json(createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: 'srv_server_a' } } }));
            }
            return Response.json(answer);
        });

        await expect(requestHomeDomain({
            scope, path: requestPath, input: {}, effect: 'read', schema: HomeMtlsTestResultV1Schema, certificateEvidence: true,
            requestAuthority: {
                request: async () => { throw new Error('The ordinary Home carrier must not issue Test'); },
                assertCurrent: () => undefined,
                credentials: { token },
                expectedServerUrl: canonicalUrl,
            },
        })).resolves.toEqual({ ok: true, value: answer });
        expect(calls.map(({ url, headers }) => [url, headers.get('Authorization')])).toEqual([
            [`${localGateway}/v1/features`, null],
            [`${localGateway}${requestPath}`, `Bearer ${token}`],
        ]);
        expect(nativeCertificate.stopEndpoint).toHaveBeenCalledWith('native-cert-endpoint');
    });

    it.each([
        { admission: 'verified', route: '/operator', verifyBeforeTest: false },
        { admission: 'unchecked', route: '/operator', verifyBeforeTest: true },
        { admission: 'verified', route: '/other', verifyBeforeTest: true },
    ])('tests through the gateway with $admission HTTPS admission at $route', async ({ admission, route, verifyBeforeTest }) => {
        resetServerFeaturesClientForTests();
        const gateway = `${canonicalUrl}/operator`;
        const selectedOrigin = `${canonicalUrl}${route}`;
        const descriptor: HomeConnectionDescriptorV1 = {
            v: 1, homeServerIdentityId: 'srv_server_a', canonicalServerUrl: canonicalUrl, revision: 3,
            endpoints: [
                ...(admission === 'verified' ? [{ kind: 'iroh' as const, endpointId, relayUrls: ['https://relay.example'] }] : []),
                { kind: 'https', url: selectedOrigin },
            ],
        };
        const issued: Array<{ url: string; method: string; authorization: string | null }> = [];
        const answer = { status: 'recognized', identity: { displayName: 'Operator' }, eligibility: 'existing' };
        setRuntimeFetch(async (input, init) => {
            const url = String(input);
            issued.push({ url, method: init?.method ?? 'GET', authorization: new Headers(init?.headers).get('authorization') });
            return Response.json(url.endsWith('/v1/features')
                ? createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: 'srv_server_a' } } })
                : url.endsWith('/v1/auth/ping') ? {} : answer);
        });

        const acquired = await acquireEligibleHomeCarrier({
            descriptor, verification: { kind: 'authenticated', token },
            acquireNative: async () => { throw new IrohError('unavailable', 'System Iroh tunnel unavailable'); },
        });
        expect(acquired).toMatchObject({ kind: 'https', runtimeOrigin: selectedOrigin });
        if (acquired.kind !== 'https') throw new Error('Expected HTTPS admission');
        expect(issued.map(request => request.url)).toEqual(admission === 'verified'
            ? [`${selectedOrigin}/v1/features`, `${selectedOrigin}/v1/auth/ping`] : []);

        const profile = await adoptHomeProfile({ source: 'url', descriptorAuthority: 'current_connection_observation', descriptor: {
            ...descriptor,
            endpoints: [...descriptor.endpoints.filter(endpoint => endpoint.kind !== 'https'), { kind: 'https', url: gateway }],
        } });
        await setActiveServerId(profile.id);
        const publication = { target: captureActiveServerRuntimeTarget(), leaseId: 'gateway-https' };
        expect(publishActiveServerRuntimeOrigin({ ...publication, ...acquired, carrier: 'https' })).toBe(true);
        issued.length = 0;
        try {
            await expect(requestHomeDomain({
                scope, path: '/v1/home/mtls/test', input: {}, effect: 'read', schema: HomeMtlsTestResultV1Schema, certificateEvidence: true,
                requestAuthority: {
                    request: async () => { throw new Error('The ordinary Home carrier must not issue Test'); },
                    assertCurrent: () => undefined,
                    credentials: { token },
                    expectedServerUrl: canonicalUrl,
                },
            })).resolves.toEqual({ ok: true, value: answer });
            expect(issued).toEqual([
                ...(verifyBeforeTest ? [{ url: `${gateway}/v1/features`, method: 'GET', authorization: null }] : []),
                { url: `${gateway}/v1/home/mtls/test`, method: 'POST', authorization: `Bearer ${token}` },
            ]);
        } finally {
            releaseActiveServerRuntimeOrigin(publication);
        }
    });

    it('requires captured operator authority before accessing the certificate gateway', async () => {
        const gateway = 'https://gateway.example:8443/happier';
        await adoptHomeProfile({ source: 'url', descriptorAuthority: 'current_connection_observation', descriptor: {
            v: 1, homeServerIdentityId: 'srv_server_a', canonicalServerUrl: canonicalUrl, revision: 2,
            endpoints: [
                { kind: 'iroh', endpointId, relayUrls: ['https://relay.example'] },
                { kind: 'https', url: gateway },
            ],
        } });
        const input = {
            scope,
            path: '/v1/home/mtls/test',
            effect: 'read',
            input: {},
            schema: HomeMtlsTestResultV1Schema,
            certificateEvidence: true,
        } as const;
        const answer = { status: 'recognized', identity: { displayName: 'Operator' }, eligibility: 'existing' };
        runtimeFetchMock.mockImplementation(async () => Response.json(answer));

        await expect(requestHomeDomain(input)).resolves.toEqual({
            ok: true, value: { status: 'unavailable', reason: 'connection_required' },
        });
        expect(ensureHomeTunnel).not.toHaveBeenCalled();
        expect(runtimeFetchMock).not.toHaveBeenCalled();

        const ordinaryRequest = vi.fn(async () => Response.json({}));
        const captured = { ...input, requestAuthority: {
            request: ordinaryRequest,
            assertCurrent: () => undefined,
            credentials: { token },
            expectedServerUrl: canonicalUrl,
            prepareRequest: async (_path: string, init: RequestInit) => {
                const headers = new Headers(init.headers);
                headers.set('x-test-invocation-proof', 'captured');
                return { ...init, headers };
            },
        } };
        await expect(requestHomeDomain(captured)).resolves.toEqual({ ok: true, value: answer });
        expect(ordinaryRequest).not.toHaveBeenCalled();
        expect(ensureHomeTunnel).not.toHaveBeenCalled();
        const [url, init] = runtimeFetchMock.mock.calls[0]!;
        expect(url).toBe(`${gateway}/v1/home/mtls/test`);
        expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${token}`);
        expect(new Headers(init?.headers).get('x-test-invocation-proof')).toBe('captured');

        // The native fetch adapter observes the redirect manually. The exact
        // request policy must refuse it before the physical next request.
        runtimeFetchMock.mockClear().mockResolvedValueOnce(new Response(null, {
            status: 307,
            headers: { location: `${gateway}/substitute` },
        }));
        await expect(requestHomeDomain(captured)).resolves.toMatchObject({ ok: false });
        expect(runtimeFetchMock.mock.calls.map(([endpoint]) => endpoint)).toEqual([`${gateway}/v1/home/mtls/test`]);
    });

    it('travels the native Iroh runtime origin the scoped transport resolved', async () => {
        runtimeFetchMock.mockResolvedValue(new Response(JSON.stringify(projection()), { status: 200 }));

        await expect(governanceRequest()).resolves.toEqual({ ok: true, value: projection() });

        const [url, init] = runtimeFetchMock.mock.calls[0]!;
        // Identity and audience stay the canonical Home URL; only the reachable
        // origin is the resolved Iroh one.
        expect(url).toBe(`${runtimeOrigin}/v1/home/governance/get`);
        expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${token}`);
        expect(ensureHomeTunnel).toHaveBeenCalledWith(expect.objectContaining({ homeServerIdentityId: 'srv_server_a', endpointId }));
    });

    it('travels a browser Iroh Home through its real worker, carrier and HTTP owners', async () => {
        platform.os = 'web';
        vi.stubGlobal('location', { origin: 'https://ui.example.test' });
        restoreBrowserStorage = installLocalStorageMock().restore;
        await TokenStorage.setCredentialsForServerUrl(canonicalUrl, { serverId: 'srv_server_a' }, { token });
        const written: string[] = [];
        const owner = createBrowserIrohSharedEndpointOwner({
            randomBytes: length => new Uint8Array(length).fill(1),
            bindEndpoint: async ({ relayUrls }) => ({
                endpointId: 'browser-endpoint', appliedRelayUrls: () => relayUrls, applyRelayUrls: async () => {},
                closeConnection: async () => {}, close: async () => {},
                openStream: async input => {
                    let request = '';
                    let answer: Uint8Array | undefined;
                    return {
                        remoteEndpointId: input.endpointId, observedPath: 'relay',
                        write: async bytes => { request += new TextDecoder().decode(bytes); },
                        finishWrite: async () => {}, cancel: () => {}, close: async () => {},
                        read: async maxBytes => {
                            if (answer === undefined) {
                                written.push(request);
                                const body = JSON.stringify(request.includes('/v1/home/governance/get') ? projection() :
                                    request.includes('/v1/features') ? { features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_server_a' } } } : {});
                                answer = new TextEncoder().encode(`HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: ${new TextEncoder().encode(body).length}\r\n\r\n${body}`);
                            }
                            const bytes = answer.subarray(0, maxBytes);
                            answer = answer.subarray(bytes.length);
                            return { bytes, done: bytes.length === 0 };
                        },
                    };
                },
            }),
        });
        const handler = createBrowserIrohWorkerConnectionHandler(owner);
        // SharedWorker is the browser process boundary. Its command handler,
        // endpoint ownership, stream codec and Home carrier stay real.
        vi.stubGlobal('SharedWorker', class {
            port: BrowserIrohMessagePort;
            onerror = null;
            constructor() {
                const pageListeners: Array<(event: { data: unknown }) => void> = [];
                const workerListeners: Array<(event: { data: unknown }) => void> = [];
                this.port = { postMessage: data => workerListeners.forEach(listener => listener({ data })),
                    addEventListener: (_type, listener) => { pageListeners.push(listener); } };
                handler({ postMessage: data => pageListeners.forEach(listener => listener({ data })),
                    addEventListener: (_type, listener) => { workerListeners.push(listener); } });
            }
        });

        await expect(governanceRequest()).resolves.toEqual({ ok: true, value: projection() });

        const operation = written.find(request => request.startsWith('POST /v1/home/governance/get '));
        expect(operation).toContain('host: server-a.example');
        expect(operation).toContain(`Bearer ${token}`);
        expect(operation?.split('\r\n\r\n')[1]).toBe('2\r\n{}\r\n0');
        expect(runtimeFetchMock).not.toHaveBeenCalled();
        expect(ensureHomeTunnel).not.toHaveBeenCalled();
        expect(owner.status().leaseCount).toBe(0);
    });

    it('releases the scoped lease after the answer is read, on success and on refusal alike', async () => {
        runtimeFetchMock.mockResolvedValueOnce(new Response(JSON.stringify(projection()), { status: 200 }));
        await expect(governanceRequest()).resolves.toMatchObject({ ok: true });
        expect(releaseHomeTunnel).toHaveBeenCalledTimes(1);

        runtimeFetchMock.mockResolvedValueOnce(
            new Response(JSON.stringify({ error: 'home_governance_forbidden' }), { status: 403 }),
        );
        await expect(governanceRequest()).resolves.toMatchObject({ ok: false });
        expect(releaseHomeTunnel).toHaveBeenCalledTimes(2);
    });

    it('lets a caller\'s cancellation surface as cancellation and still releases the lease', async () => {
        const controller = new AbortController();
        runtimeFetchMock.mockImplementation(async () => {
            controller.abort();
            const aborted = new Error('aborted');
            aborted.name = 'AbortError';
            throw aborted;
        });

        // Cancellation is the caller's own supersession, not a Home failure: it
        // must not be reported as an unreachable Home the caller would retry.
        await expect(governanceRequest(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
        expect(releaseHomeTunnel).toHaveBeenCalledTimes(1);
    });
});
