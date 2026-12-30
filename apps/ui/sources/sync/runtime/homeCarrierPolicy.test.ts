import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { IrohError } from '@happier-dev/iroh-native';

import { probeServerFeaturesAtUrl, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';

const acquireBrowserSpy = vi.hoisted(() => vi.fn());
const acquireNativeSpy = vi.hoisted(() => vi.fn());
const nativeCertificate = vi.hoisted(() => ({
    prepareBinding: vi.fn(async (_origin: string, _attemptId: string | null): Promise<HomeCertificateBindingResolution> => ({ status: 'unbound' })),
    async startEndpoint(origin: string, bindingId: string) {
        return { handle: `${origin}/${bindingId}`, port: Number(new URL(origin).port), capability: bindingId, direct: true as const };
    },
    async stopEndpoint() {},
    async isEndpointListening() { return true; },
}));
vi.mock('./homeClientCertificates/native', () => ({ homeClientCertificateNative: nativeCertificate }));

// Only the carrier acquisition (worker/wasm) is a boundary here; the real
// eligibility decision and the real host decision run beneath it.
vi.mock('@/sync/runtime/browserIroh/homeCarrier/browserHomeCarrier', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/sync/runtime/browserIroh/homeCarrier/browserHomeCarrier')>()),
    acquireBrowserIrohHomeCarrier: (input: unknown) => acquireBrowserSpy(input),
}));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return await createReactNativeWebMock();
});

import {
    acquireEligibleHomeCarrier,
    drainRetainedHomeCarrierReleases,
    isTransientHomeCarrierFailure,
    withApprovedHomeCertificateDispatch,
} from './homeCarrierPolicy';
import { prepareHomeClientCertificateEndpoint } from './homeClientCertificates/runtime';
import { createHomeCertificateAttempt } from './homeClientCertificates/selection';
import type { HomeCertificateBindingResolution } from './homeClientCertificates/types';
import { createIrohHomeTunnelSupervisor } from './nativeIrohTunnels/supervisor';
import type { IrohHomeTunnelAcquireInput } from './nativeIrohTunnels/types';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import {
    peekServerReachabilityState,
    recoverServerReachabilityCarrier,
    resetServerReachabilitySupervisors,
} from './connectivity/serverReachabilitySupervisorPool';

const TAURI_INTERNALS_KEY = '__TAURI_INTERNALS__';
const BROWSER_USER_AGENT =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko)'
    + ' Chrome/150.0.0.0 Safari/537.36';

/** Describes the host through the same boundary globals the real host decision reads. */
function setHost(kind: 'browser' | 'desktop' | 'no_shared_worker'): void {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: BROWSER_USER_AGENT } });
    if (kind === 'no_shared_worker') {
        Reflect.deleteProperty(globalThis, 'SharedWorker');
    } else {
        Object.defineProperty(globalThis, 'SharedWorker', { configurable: true, value: function SharedWorkerStub() {} });
    }
    if (kind === 'desktop') {
        (globalThis as Record<string, unknown>)[TAURI_INTERNALS_KEY] = { invoke: () => null };
    } else {
        Reflect.deleteProperty(globalThis, TAURI_INTERNALS_KEY);
    }
}

const endpoint = { endpointId: 'a'.repeat(64), relayUrls: ['https://relay.example.test/'] };
const baseInput = {
    acquireNative: (input: IrohHomeTunnelAcquireInput) => acquireNativeSpy(input),
    applicationCarrierEligibility: 'automatic' as const,
    descriptor: {
        v: 1 as const,
        homeServerIdentityId: 'srv_home_a',
        canonicalServerUrl: 'https://canonical.example.test',
        revision: 7,
        endpoints: [
            { kind: 'iroh' as const, ...endpoint },
            { kind: 'https' as const, url: 'https://public.example.test' },
        ],
    },
    verification: { kind: 'authenticated' as const, token: 'home-token' },
};

/** A declared origin at the fetch boundary: public identity plus readiness, recording every credential. */
function serveHome(options: Readonly<{ identity?: string; readinessStatus?: number }> = {}): Array<{ url: string; authorization: string | null }> {
    const requests: Array<{ url: string; authorization: string | null }> = [];
    setRuntimeFetch(async (input, init) => {
        const url = String(input);
        requests.push({ url, authorization: new Headers(init?.headers).get('Authorization') });
        return url.endsWith('/v1/features')
            ? new Response(JSON.stringify({
                features: {},
                capabilities: { serverIdentity: { serverIdentityId: options.identity ?? baseInput.descriptor.homeServerIdentityId } },
            }), { status: 200, headers: { 'content-type': 'application/json' } })
            : Response.json(options.readinessStatus === 401 ? { error: 'invalid_token' } : {}, { status: options.readinessStatus ?? 200 });
    });
    return requests;
}

const { HomeCarrierAuthenticationRefusal } = await import('./homeCarrier');

describe('acquireEligibleHomeCarrier', () => {
    beforeEach(() => {
        acquireBrowserSpy.mockReset();
        acquireNativeSpy.mockReset();
        nativeCertificate.prepareBinding.mockReset();
        setHost('browser');
        setRuntimeFetch(async () => new Response('{}', { status: 503 }));
    });

    afterEach(async () => {
        await resetServerReachabilitySupervisors();
        resetRuntimeFetch();
        resetServerFeaturesClientForTests();
        Reflect.deleteProperty(globalThis, TAURI_INTERNALS_KEY);
        Reflect.deleteProperty(globalThis, 'navigator');
        Reflect.deleteProperty(globalThis, 'SharedWorker');
    });

    it('issues a certificate operation only at the M14 gateway after public Home verification', async () => {
        const applicationUrl = 'https://public.example.test:8443/happier';
        const requests = serveHome();
        const operationInput = {
            target: { status: 'ready' as const, applicationUrl },
            canonicalAuthUrl: baseInput.descriptor.canonicalServerUrl,
            expectedHome: {
                serverIdentityId: baseInput.descriptor.homeServerIdentityId,
                verification: baseInput.verification,
            },
            credentials: { token: 'home-token' },
        };
        await withApprovedHomeCertificateDispatch(operationInput, async request => {
            await expect(request('/../v1/auth/mtls', { method: 'POST' }, async response => response.text()))
                .rejects.toThrow();
            await expect(request('/v1/auth/mtls', { method: 'POST' }, async response => response.json())).resolves.toEqual({});
        });

        expect(requests).toEqual([
            { url: applicationUrl + '/v1/features', authorization: null },
            { url: applicationUrl + '/v1/auth/ping', authorization: 'Bearer home-token' },
            { url: applicationUrl + '/v1/auth/mtls', authorization: 'Bearer home-token' },
        ]);
        expect(acquireBrowserSpy).not.toHaveBeenCalled();
        expect(acquireNativeSpy).not.toHaveBeenCalled();

        const wrongHome = serveHome({ identity: 'wrong-home' });
        await expect(withApprovedHomeCertificateDispatch(operationInput, async request => {
            await request('/v1/auth/mtls', { method: 'POST' }, async response => response.json());
        })).rejects.toMatchObject({ message: expect.stringContaining('identity-mismatch') });
        expect(wrongHome).toEqual([{ url: applicationUrl + '/v1/features', authorization: null }]);
    });

    it.each([
        ['Account Security Connect', 'authenticated'],
        ['Account Security Replace', 'authenticated'],
        ['first-key step-up', 'authenticated'],
        ['keyed enrollment', 'enrollment'],
        ['keyless sign-in', 'enrollment'],
    ] as const)('counts exact certificate requests for %s on a verified and a different binding', async (_action, mode) => {
        const applicationUrl = 'https://cert-action.example.test:8443';
        const canonicalServerUrl = 'https://cert-auth.example.test';
        const descriptor = {
            ...baseInput.descriptor, canonicalServerUrl,
            endpoints: [baseInput.descriptor.endpoints[0]!, { kind: 'https' as const, url: applicationUrl }],
        };
        const verification = mode === 'authenticated' ? baseInput.verification : { kind: 'enrollment' as const };
        nativeCertificate.prepareBinding.mockImplementation(async (_origin, attemptId) => ({
            status: 'ready', bindingId: attemptId ? 'replacement' : 'active',
        }));
        const held = await prepareHomeClientCertificateEndpoint(applicationUrl, null);
        if (!held) throw new Error('Expected the native certificate endpoint');
        let profileId: string | undefined;
        const profiles = await import('@/sync/domains/server/serverProfiles');
        const requests: Array<{ path: string; admission: string | null; authorization: string | null }> = [];
        setRuntimeFetch(async (input, init) => {
            const { origin, pathname } = new URL(String(input));
            expect(origin).toBe(applicationUrl);
            const headers = new Headers(init?.headers);
            requests.push({ path: pathname, admission: headers.get('x-happier-home-client-certificate-admission'), authorization: headers.get('Authorization') });
            return Response.json(pathname === '/v1/features' ? {
                features: {}, capabilities: { serverIdentity: { serverIdentityId: descriptor.homeServerIdentityId } },
            } : {});
        });
        try {
            const carrier = await acquireEligibleHomeCarrier({ ...baseInput, descriptor, verification });
            expect(carrier).toEqual({ kind: 'https', runtimeOrigin: applicationUrl, verifiedHttpsBindingId: held.bindingId });
            const profile = await profiles.adoptHomeProfile({ source: 'manual', descriptor });
            profileId = profile.id;
            await profiles.setActiveServerId(profile.id, { scope: 'device' });
            expect(profiles.publishActiveServerRuntimeOrigin({
                target: profiles.captureActiveServerRuntimeTarget(),
                leaseId: held.endpoint.leaseId,
                runtimeOrigin: applicationUrl,
                carrier: 'https',
                certificateEndpoint: held,
                verifiedHttpsBindingId: 'verifiedHttpsBindingId' in carrier ? carrier.verifiedHttpsBindingId : undefined,
            })).toBe(true);
            const admissionRequests = requests.splice(0);
            expect(admissionRequests.filter(request => request.path === '/v1/features')).toHaveLength(1);
            const dispatch = (certificateAttempt?: ReturnType<typeof createHomeCertificateAttempt>) => withApprovedHomeCertificateDispatch({
                target: { status: 'ready', applicationUrl }, canonicalAuthUrl: canonicalServerUrl,
                expectedHome: { serverIdentityId: descriptor.homeServerIdentityId, verification },
                credentials: mode === 'authenticated' ? { token: 'home-token' } : null,
                certificateAttempt,
            }, request => request('/v1/auth/mtls', { method: 'POST' }, async response => response.json()));
            await expect(dispatch()).resolves.toEqual({});
            const existing = requests.splice(0);
            await expect(dispatch(createHomeCertificateAttempt(applicationUrl, 'replace-attempt'))).resolves.toEqual({});
            const readinessPath = mode === 'authenticated' ? '/v1/auth/ping' : '/health';
            const authorization = mode === 'authenticated' ? 'Bearer home-token' : null;
            expect(requests).toEqual([
                { path: '/v1/features', admission: 'replacement', authorization: null },
                { path: readinessPath, admission: 'replacement', authorization },
                { path: '/v1/auth/mtls', admission: 'replacement', authorization },
            ]);
            expect(existing).toEqual([{ path: '/v1/auth/mtls', admission: 'active', authorization }]);
        } finally {
            if (profileId) await profiles.removeServerProfile(profileId);
            await held.endpoint.release();
        }
    });

    it.each([
        ['strict observation on the exact address', 'error', 'https://observed.example.test:8443/home', 0],
        ['redirect-follow observation', undefined, 'https://observed.example.test:8443/home', 1],
        ['strict observation on a neighboring port', 'error', 'https://observed.example.test:9443/home', 1],
        ['strict observation on a neighboring prefix', 'error', 'https://observed.example.test:8443/other', 1],
    ] as const)('uses only an exact strict identity proof and still checks readiness after %s', async (_label, redirect, applicationUrl, featuresCount) => {
        const observedUrl = 'https://observed.example.test:8443/home';
        const canonicalServerUrl = 'https://canonical-observed.example.test';
        const serverIdentityId = 'srv_observed_home';
        nativeCertificate.prepareBinding.mockResolvedValue({ status: 'ready', bindingId: 'native-held' });
        const held = await prepareHomeClientCertificateEndpoint(observedUrl, null);
        if (!held) throw new Error('Expected the observed native certificate endpoint');
        const requests: string[] = [];
        setRuntimeFetch(async input => {
            const url = String(input);
            requests.push(url);
            if (url.endsWith('/v1/features')) {
                return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId } } });
            }
            expect(url).toBe(`${applicationUrl}/v1/auth/ping`);
            return Response.json({ error: 'invalid_token' }, { status: 401 });
        });
        try {
            await expect(probeServerFeaturesAtUrl({
                endpointUrl: canonicalServerUrl, runtimeOrigin: observedUrl, serverId: serverIdentityId,
                certificateEndpoint: held, redirect,
            })).resolves.toMatchObject({ status: 'ready', serverIdentityId });
            expect(requests.splice(0)).toEqual([`${observedUrl}/v1/features`]);
            await expect(withApprovedHomeCertificateDispatch({
                target: { status: 'ready', applicationUrl },
                canonicalAuthUrl: canonicalServerUrl,
                expectedHome: { serverIdentityId, verification: baseInput.verification },
                credentials: { token: 'home-token' },
            }, request => request('/v1/auth/mtls', { method: 'POST' }, async response => response.json())))
                .rejects.toThrow('auth-failed');
            expect(requests).toEqual([
                ...Array.from({ length: featuresCount }, () => `${applicationUrl}/v1/features`),
                `${applicationUrl}/v1/auth/ping`,
            ]);
        } finally {
            await held.endpoint.release();
        }
    });

    it('prefers verified declared HTTPS in browsers without acquiring the relay carrier', async () => {
        acquireBrowserSpy.mockResolvedValue({
            leaseId: 'working-browser-relay', homeServerIdentityId: baseInput.descriptor.homeServerIdentityId,
            endpointId: endpoint.endpointId, release: async () => {},
        });
        const requests = serveHome();

        await expect(acquireEligibleHomeCarrier(baseInput)).resolves.toEqual({
            kind: 'https', runtimeOrigin: 'https://public.example.test', verifiedHttpsBindingId: null,
        });
        expect(requests).toEqual([
            { url: 'https://public.example.test/v1/features', authorization: null },
            { url: 'https://public.example.test/v1/auth/ping', authorization: 'Bearer home-token' },
        ]);
        expect(acquireBrowserSpy).not.toHaveBeenCalled();
        expect(acquireNativeSpy).not.toHaveBeenCalled();
    });

    it('stops browser selection when the gateway turns its certificate away, and sends no sign-in', async () => {
        const authorizations: Array<string | null> = [];
        setRuntimeFetch(async (_input, init) => {
            authorizations.push(new Headers(init?.headers).get('Authorization'));
            return new Response('<html><body><h1>400 Bad Request</h1>The SSL certificate error</body></html>',
                { status: 400, headers: { 'content-type': 'text/html' } });
        });

        await expect(acquireEligibleHomeCarrier(baseInput)).resolves.toMatchObject({
            kind: 'fail_closed', fallbackAllowed: false, error: { code: 'client_certificate_rejected' },
        });
        expect(authorizations.every(value => value === null)).toBe(true);
        expect(acquireBrowserSpy).not.toHaveBeenCalled();
    });

    it.each(['auth', 'identity'])('stops browser selection on a declared HTTPS %s refusal', async (refusal) => {
        const requests = serveHome(refusal === 'auth' ? { readinessStatus: 401 } : { identity: 'wrong-home' });

        await expect(acquireEligibleHomeCarrier(baseInput)).resolves.toMatchObject({ kind: 'fail_closed', fallbackAllowed: false });
        if (refusal === 'identity') expect(requests.every((request) => request.authorization === null)).toBe(true);
        expect(acquireBrowserSpy).not.toHaveBeenCalled();
        expect(acquireNativeSpy).not.toHaveBeenCalled();
    });

    it.each([
        ['after a relay outage', () => acquireNativeSpy.mockRejectedValue(new IrohError('home_unreachable', 'relay unavailable'))],
        ['after a degraded lease', () => acquireNativeSpy.mockResolvedValue({
            leaseId: 'degraded', homeServerIdentityId: baseInput.descriptor.homeServerIdentityId, endpointId: endpoint.endpointId,
            runtimeOrigin: 'http://127.0.0.1:43123', status: 'degraded', release: async () => {},
        })],
    ])('publishes native HTTPS %s only for the same Home, and sends a wrong Home no credential', async (_name, arrange) => {
        setHost('desktop');
        arrange();

        serveHome();
        await expect(acquireEligibleHomeCarrier(baseInput)).resolves.toEqual({
            kind: 'https', runtimeOrigin: 'https://public.example.test', verifiedHttpsBindingId: null,
        });

        const wrongHome = serveHome({ identity: 'wrong-home' });
        await expect(acquireEligibleHomeCarrier(baseInput)).resolves.toMatchObject({ kind: 'fail_closed', fallbackAllowed: false });
        expect(wrongHome.map((request) => request.authorization)).toEqual([null]);
    });

    it('carries missing browser relays through enrollment only when no application route can recover', async () => {
        const { resolveHomeEnrollmentTransport } = await import('@/auth/enrollment/homeEnrollmentTransport');
        const iroh = { kind: 'iroh' as const, endpointId: endpoint.endpointId };
        const privateOnly = { ...baseInput.descriptor, endpoints: [iroh] };
        await expect.soft(resolveHomeEnrollmentTransport(privateOnly)).resolves.toMatchObject({
            ok: false, reason: 'relays_missing',
        });

        const withHttps = { ...privateOnly, endpoints: [iroh, { kind: 'https' as const, url: 'https://public.example.test' }] };
        serveHome({ readinessStatus: 503 });
        await expect(resolveHomeEnrollmentTransport(withHttps)).resolves.toMatchObject({
            ok: false, reason: 'iroh_transport_unavailable',
        });
        resetServerFeaturesClientForTests();
        serveHome();
        const recovered = await resolveHomeEnrollmentTransport(withHttps);
        expect(recovered).toMatchObject({ ok: true, transport: { runtimeOrigin: 'https://public.example.test' } });
        if (recovered.ok) await recovered.transport.close();
    });

    it('reaches a Home without relays at the local address that served this page, and only that Home', async () => {
        const { resolveHomeEnrollmentTransport } = await import('@/auth/enrollment/homeEnrollmentTransport');
        const descriptor = { ...baseInput.descriptor, canonicalServerUrl: 'http://127.0.0.1:3005',
            endpoints: [{ kind: 'iroh' as const, endpointId: endpoint.endpointId }] };
        try {
            vi.stubGlobal('document', {});
            vi.stubGlobal('window', { location: new URL('http://127.0.0.1:3005/') });
            serveHome();
            const local = await resolveHomeEnrollmentTransport(descriptor);
            expect(local).toMatchObject({ ok: true, transport: { runtimeOrigin: 'http://127.0.0.1:3005', carrier: 'https' } });
            if (local.ok) await local.transport.close();

            resetServerFeaturesClientForTests();
            const otherHome = serveHome({ identity: 'wrong-home' });
            await expect(acquireEligibleHomeCarrier({ ...baseInput, descriptor })).resolves.toMatchObject({ reason: 'relays_missing' });
            expect(otherHome.map((request) => request.authorization)).toEqual([null]);

            resetServerFeaturesClientForTests();
            serveHome({ readinessStatus: 503 });
            const restarting = await acquireEligibleHomeCarrier({ ...baseInput, descriptor });
            expect(isTransientHomeCarrierFailure(restarting)).toBe(true);
            resetServerFeaturesClientForTests();
            serveHome({ readinessStatus: 401 });
            await expect(acquireEligibleHomeCarrier({ ...baseInput, descriptor })).resolves.toMatchObject({
                kind: 'fail_closed', error: expect.any(HomeCarrierAuthenticationRefusal) });

            vi.stubGlobal('window', { location: new URL('https://app.example.test/') });
            const elsewhere = serveHome();
            await expect(resolveHomeEnrollmentTransport(descriptor)).resolves.toMatchObject({ ok: false, reason: 'relays_missing' });
            expect(elsewhere).toEqual([]);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it.each([
        { gateway: 'https://kept.example.test:8443/happier' },
        { gateway: 'https://public.example.test' },
        { gateway: baseInput.descriptor.canonicalServerUrl },
        { gateway: 'https://kept.example.test:9443/happier' },
        { gateway: 'https://kept.example.test:8443/other' },
    ])('honors the kept route on a mixed Home before and after reopening ($gateway)', async ({ gateway }) => {
        setHost('desktop');
        const profiles = await import('@/sync/domains/server/serverProfiles');
        const { resolveHomeAuthenticationTarget } = await import('@/auth/flows/resolveHomeAuthenticationTarget');
        const kept = 'https://kept.example.test:8443/happier';
        const descriptor = { ...baseInput.descriptor, endpoints: [baseInput.descriptor.endpoints[0]!, { kind: 'https' as const, url: gateway }] };
        const profile = await profiles.adoptHomeProfile({
            source: 'url', descriptor, descriptorAuthority: 'current_connection_observation',
            addressSelection: {
                serverIdentityId: descriptor.homeServerIdentityId, enteredUrl: kept,
                canonicalServerUrl: descriptor.canonicalServerUrl, useCanonical: false,
            },
        });
        acquireNativeSpy.mockResolvedValue({
            leaseId: 'native-alternative', homeServerIdentityId: descriptor.homeServerIdentityId, endpointId: endpoint.endpointId,
            runtimeOrigin: 'http://127.0.0.1:43123', status: 'ready', release: async () => {},
        });
        const checkRoutes = async () => {
            const target = resolveHomeAuthenticationTarget({ kind: 'saved_profile', profileRef: profile.id });
            expect.soft(target).toMatchObject({
                endpointUrl: kept,
                certificateTarget: { status: gateway === kept ? 'ready' : 'confirmation_required', applicationUrl: gateway },
            });
            const requests = serveHome();
            const carrier = await acquireEligibleHomeCarrier({ ...baseInput, descriptor });
            if (carrier.kind === 'native_iroh') await carrier.release();
            expect.soft(carrier).toMatchObject({ kind: 'https', runtimeOrigin: kept });
            expect.soft(requests).toEqual([
                { url: kept + '/v1/features', authorization: null },
                { url: kept + '/v1/auth/ping', authorization: 'Bearer home-token' },
            ]);
        };
        try {
            await checkRoutes();
            profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
            resetServerFeaturesClientForTests();
            await checkRoutes();
        } finally {
            await profiles.removeServerProfile(profile.id);
        }
    });

    it.each([
        { canonicalServerUrl: 'http://192.168.1.5:3005', endpoints: [{ kind: 'iroh' as const, ...endpoint }] },
        { canonicalServerUrl: 'https://canonical.example.test', endpoints: [{ kind: 'iroh' as const, ...endpoint }] },
        { canonicalServerUrl: 'http://192.168.1.5:3005', endpoints: [{ kind: 'https' as const, url: 'http://192.168.1.6:3005' }] },
    ])('allows certificate sign-in at a kept HTTPS address without a declared HTTPS gateway ($canonicalServerUrl, $endpoints.0.kind)', async ({ canonicalServerUrl, endpoints }) => {
        const profiles = await import('@/sync/domains/server/serverProfiles');
        const { resolveHomeAuthenticationTarget } = await import('@/auth/flows/resolveHomeAuthenticationTarget');
        const kept = 'https://kept.example.test:8443/happier';
        const descriptor = { ...baseInput.descriptor, canonicalServerUrl, endpoints };
        const profile = await profiles.adoptHomeProfile({
            source: 'url', descriptor, descriptorAuthority: 'current_connection_observation',
            addressSelection: {
                serverIdentityId: descriptor.homeServerIdentityId, enteredUrl: kept,
                canonicalServerUrl, useCanonical: false,
            },
        });
        const target = { kind: 'saved_profile', profileRef: profile.id } as const;
        const expected = { endpointUrl: kept, certificateTarget: { status: 'ready', applicationUrl: kept } };
        try {
            expect.soft(resolveHomeAuthenticationTarget(target)).toMatchObject(expected);
            profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
            expect.soft(resolveHomeAuthenticationTarget(target)).toMatchObject(expected);
        } finally {
            await profiles.removeServerProfile(profile.id);
        }
    });

    it.each(['first discovery', 'first QR'] as const)('keeps an older Home address on Standard only after %s', async entry => {
        const profiles = await import('@/sync/domains/server/serverProfiles');
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const store = getStorage();
        const previous = store.getState().localSettings;
        const address = entry === 'first discovery' ? 'https://older.example.test:8443/happier' : 'http://127.0.0.1:3005';
        const descriptor = baseInput.descriptor;
        const target = { canonicalServerUrl: descriptor.canonicalServerUrl, serverIdentityId: descriptor.homeServerIdentityId };
        const old = await profiles.upsertServerProfile({ serverUrl: address, source: 'manual' });
        await profiles.setServerProfileIdentityForUrl(address, descriptor.homeServerIdentityId);
        store.setState({ localSettings: { ...previous, homeApplicationCarrierEligibility: 'standard_only' } });
        try {
            if (entry === 'first discovery') {
                expect(await profiles.reconcileServerProfileHomeConnectionDescriptor({
                    serverUrl: address, observedServerIdentityId: descriptor.homeServerIdentityId, descriptor,
                })).toMatchObject({ kind: 'applied' });
            } else {
                await profiles.adoptHomeProfile({ descriptor, source: 'qr', descriptorAuthority: 'current_connection_observation' });
            }
            profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
            expect.soft(profiles.getSavedHomeConnectionSnapshot(target)).toMatchObject({
                chosenRuntimeOrigin: address, runtimeOriginWasKept: true,
            });
            serveHome();
            await expect(acquireEligibleHomeCarrier({ ...baseInput, applicationCarrierEligibility: 'standard_only' }))
                .resolves.toMatchObject({ kind: 'https', runtimeOrigin: address });
        } finally {
            store.setState({ localSettings: previous });
            await profiles.removeServerProfile(old.id);
        }
    });

    it.each(['typed address', 'QR adoption', 'link with a bound certificate'] as const)('keeps the correct route after a gateway moves following %s', async entry => {
        setHost('desktop');
        const profiles = await import('@/sync/domains/server/serverProfiles');
        const { connectHomeAtAddress } = await import('@/sync/ops/home/connectHomeAtAddress');
        const canonicalServerUrl = 'http://127.0.0.1:3005';
        const gateway = 'https://public.example.test:8443/happier';
        const movedGateway = 'https://moved.example.test:9443/happier';
        const homeId = baseInput.descriptor.homeServerIdentityId;
        const describeHome = (url: string, revision: number) => ({
            ...baseInput.descriptor, canonicalServerUrl, revision,
            endpoints: [{ kind: 'iroh' as const, ...endpoint }, { kind: 'https' as const, url }],
        });
        const descriptor = describeHome(gateway, 7);
        const moved = describeHome(movedGateway, 8);
        const target = { canonicalServerUrl, serverIdentityId: homeId };
        const manual = entry === 'typed address';
        const pairingLink = entry === 'link with a bound certificate';
        const enteredAddress = pairingLink ? 'https://link-entry.example.test:10443/happier' : gateway;
        acquireNativeSpy.mockResolvedValue({
            leaseId: 'native-home', homeServerIdentityId: homeId, endpointId: endpoint.endpointId,
            runtimeOrigin: 'http://127.0.0.1:43123', status: 'ready', release: async () => {},
        });
        const serveDescriptor = (published: typeof descriptor) => setRuntimeFetch(async input => {
            const path = new URL(String(input)).pathname;
            if (path.endsWith('/health')) return Response.json({ status: 'ok' });
            return Response.json({
                features: {},
                capabilities: { server: { canonicalServerUrl }, serverIdentity: { serverIdentityId: homeId } },
                homeConnectionDescriptor: published,
            });
        });
        serveDescriptor(descriptor);
        let profileId: string;
        if (manual || pairingLink) {
            if (pairingLink) nativeCertificate.prepareBinding.mockResolvedValueOnce({ status: 'ready', bindingId: 'original' });
            const confirmCanonicalUrl = vi.fn(async () => false);
            const connected = await connectHomeAtAddress({
                serverUrl: enteredAddress, source: manual ? 'manual' : 'url', confirmCanonicalUrl,
                ...(pairingLink ? { expectedServerIdentityId: homeId, advisoryDescriptor: descriptor } : {}),
            });
            if (connected.kind !== 'connected') throw new Error(`The Home did not connect: ${connected.kind}`);
            if (pairingLink) expect(nativeCertificate.prepareBinding).toHaveBeenCalledWith(new URL(enteredAddress).origin, null);
            expect(confirmCanonicalUrl).not.toHaveBeenCalled();
            profileId = connected.profile.id;
            expect(await profiles.reconcileServerProfileHomeConnectionDescriptor({
                serverUrl: enteredAddress, observedServerIdentityId: homeId, descriptor,
            })).toMatchObject({ kind: 'applied' });
        } else {
            const profile = await profiles.adoptHomeProfile({
                source: 'qr', descriptor, descriptorAuthority: 'current_connection_observation',
            });
            profileId = profile.id;
        }
        const checkRoutes = async (published: typeof descriptor, expectedAddress: string) => {
            expect.soft(profiles.getSavedHomeConnectionAddress(target)).toBe(expectedAddress);
            const saved = profiles.getServerProfileById(profileId)!;
            expect.soft(profiles.resolveSavedHomeAuthenticationAddresses(saved).certificateTarget).toEqual(
                manual && published.revision === moved.revision
                    ? { status: 'confirmation_required', applicationUrl: movedGateway }
                    : { status: 'ready', applicationUrl: published.revision === moved.revision ? movedGateway : gateway },
            );
            const separateLinkAddress = pairingLink && published.revision === descriptor.revision;
            const requests = serveHome();
            const carrier = await acquireEligibleHomeCarrier({
                ...baseInput, descriptor: published,
                applicationCarrierEligibility: separateLinkAddress ? 'standard_only' : 'automatic',
            });
            if (carrier.kind === 'native_iroh') await carrier.release();
            const direct = manual || separateLinkAddress;
            expect.soft(carrier).toMatchObject(direct ? { kind: 'https', runtimeOrigin: expectedAddress } : { kind: 'native_iroh' });
            expect.soft(requests.map(({ url }) => url)).toEqual(direct
                ? [expectedAddress + '/v1/features', expectedAddress + '/v1/auth/ping'] : []);
        };
        const reload = () => {
            profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
            resetServerFeaturesClientForTests();
        };
        try {
            await checkRoutes(descriptor, enteredAddress);
            reload();
            await checkRoutes(descriptor, enteredAddress);

            serveDescriptor(moved);
            await profiles.reconcileServerProfileHomeConnectionDescriptor({
                serverUrl: enteredAddress, observedServerIdentityId: homeId, descriptor: moved, reachedDirectly: !manual,
            });
            await vi.waitFor(() => expect(profiles.getServerProfileById(profileId)?.homeConnectionDescriptor?.revision).toBe(moved.revision));
            reload();
            await checkRoutes(moved, manual ? gateway : movedGateway);

            if (entry === 'QR adoption') {
                await profiles.removeServerProfile(profileId);
                const freshScan = await profiles.adoptHomeProfile({
                    descriptor: moved, source: 'qr', descriptorAuthority: 'current_connection_observation',
                    reachedApplicationOrigin: movedGateway,
                });
                profileId = freshScan.id;
                reload();
                await checkRoutes(moved, movedGateway);
            }
        } finally {
            await profiles.removeServerProfile(profileId);
        }
    });

    it('keeps strict gateway repair on the retained HTTPS address of a mixed Home', async () => {
        setHost('desktop');
        const { resolveHomeEnrollmentTransport } = await import('@/auth/enrollment/homeEnrollmentTransport');
        const profiles = await import('@/sync/domains/server/serverProfiles');
        const address = 'https://kept.example.test:8443/happier';
        const profile = await profiles.adoptHomeProfile({
            source: 'url', descriptor: baseInput.descriptor, addressSelection: {
                serverIdentityId: baseInput.descriptor.homeServerIdentityId, enteredUrl: address,
                canonicalServerUrl: baseInput.descriptor.canonicalServerUrl, useCanonical: false,
            },
        });
        const requests: string[] = [];
        setRuntimeFetch(async (input) => {
            requests.push(String(input));
            return new Response(null, { status: 400 });
        });
        try {
            await expect(resolveHomeEnrollmentTransport(baseInput.descriptor, { certificate: {} })).resolves.toMatchObject({
                ok: false, reason: 'client_certificate', certificateRepair: { address, failure: { code: 'http_bad_request' } },
            });
            expect(requests).toEqual([address + '/v1/features']);
            expect(acquireNativeSpy).not.toHaveBeenCalled();
        } finally {
            await profiles.removeServerProfile(profile.id);
        }
    });

    it('settles unavailable when the declared HTTPS origin cannot prove its Home after a native outage', async () => {
        setHost('desktop');
        acquireNativeSpy.mockRejectedValue(new IrohError('unavailable', 'relay unavailable'));

        await expect(acquireEligibleHomeCarrier(baseInput)).resolves.toMatchObject({ kind: 'unavailable' });
    });

    it('verifies the same-computer listener for a completed Personal Home without advertising it to other devices', async () => {
        setHost('desktop');
        const profiles = await import('@/sync/domains/server/serverProfiles');
        const descriptor = {
            ...baseInput.descriptor,
            canonicalServerUrl: 'http://127.0.0.1:3005',
            endpoints: [{ kind: 'iroh' as const, endpointId: endpoint.endpointId }],
        };
        const input = { ...baseInput, descriptor };
        acquireNativeSpy.mockRejectedValue(new IrohError('home_unreachable', 'Home tunnel has no reachable address'));
        const learned = await profiles.adoptHomeProfile({ source: 'qr', descriptor });
        const noLocalReceiptRequests = serveHome();
        await expect(acquireEligibleHomeCarrier(input)).resolves.toMatchObject({ kind: 'unavailable' });
        expect(noLocalReceiptRequests).toEqual([]);

        const completed = await profiles.adoptPersonalHomeProfileAndComplete({ source: 'desktop-personal-home', descriptor });
        expect(completed.id).toBe(learned.id);
        expect(profiles.buildHomeConnectionDescriptorForProfile(completed)).toEqual(descriptor);

        const sameHome = serveHome();
        await expect(acquireEligibleHomeCarrier(input)).resolves.toEqual({
            kind: 'https', runtimeOrigin: descriptor.canonicalServerUrl,
        });
        expect(sameHome).toEqual([
            { url: `${descriptor.canonicalServerUrl}/v1/features`, authorization: null },
            { url: `${descriptor.canonicalServerUrl}/v1/auth/ping`, authorization: 'Bearer home-token' },
        ]);

        const wrongHome = serveHome({ identity: 'wrong-home' });
        await expect(acquireEligibleHomeCarrier(input)).resolves.toMatchObject({ kind: 'fail_closed', fallbackAllowed: false });
        expect(wrongHome.map(request => request.authorization)).toEqual([null]);
        await profiles.removeServerProfile(completed.id);
    });

    it.each(['browser', 'desktop'] as const)('proves the address a person kept before its first credential, and never signs to another or unreadable Home there (%s)', async (host) => {
        setHost(host);
        const profiles = await import('@/sync/domains/server/serverProfiles');
        const kept = 'http://192.0.2.10:3005';
        const home = await profiles.adoptHomeProfile({ source: 'url', descriptor: baseInput.descriptor, addressSelection: {
            serverIdentityId: baseInput.descriptor.homeServerIdentityId, enteredUrl: kept,
            canonicalServerUrl: baseInput.descriptor.canonicalServerUrl, useCanonical: false } });
        try {
            const sameHome = serveHome();
            await expect(acquireEligibleHomeCarrier(baseInput)).resolves.toEqual({ kind: 'https', runtimeOrigin: kept });
            expect(sameHome).toEqual([
                { url: `${kept}/v1/features`, authorization: null },
                { url: `${kept}/v1/auth/ping`, authorization: 'Bearer home-token' },
            ]);

            const wrongHome = serveHome({ identity: 'wrong-home' });
            await expect(acquireEligibleHomeCarrier(baseInput)).resolves.toMatchObject({ kind: 'fail_closed', fallbackAllowed: false });
            expect(wrongHome).toEqual([{ url: `${kept}/v1/features`, authorization: null }]);

            const unreadable: Array<string | null> = [];
            setRuntimeFetch(async (_input, init) => {
                unreadable.push(new Headers(init?.headers).get('Authorization'));
                return new Response('{}', { status: 503 });
            });
            await expect(acquireEligibleHomeCarrier(baseInput)).resolves.toMatchObject({ kind: 'unavailable' });
            expect(unreadable).toEqual([null]);
            // The person chose this address: an unproven one never moves them to another route.
            expect(acquireBrowserSpy).not.toHaveBeenCalled();
            expect(acquireNativeSpy).not.toHaveBeenCalled();
        } finally {
            await profiles.removeServerProfile(home.id);
        }
    });

    it('proves the Home once when Standard only reaches declared HTTPS without the browser preference', async () => {
        const { getStorage } = await import('@/sync/domains/state/storageStore');
        const store = getStorage();
        const previous = store.getState().localSettings;
        store.setState({ localSettings: { ...previous, homeApplicationCarrierEligibility: 'standard_only' } });
        try {
            const sameHome = serveHome();
            await expect(acquireEligibleHomeCarrier(baseInput)).resolves.toEqual({
                kind: 'https', runtimeOrigin: 'https://public.example.test', verifiedHttpsBindingId: null,
            });
            expect(sameHome.filter((request) => request.url.endsWith('/v1/features'))).toHaveLength(1);

            serveHome({ identity: 'wrong-home' });
            await expect(acquireEligibleHomeCarrier(baseInput)).resolves.toMatchObject({ kind: 'fail_closed', fallbackAllowed: false });
            expect(acquireBrowserSpy).not.toHaveBeenCalled();
            expect(acquireNativeSpy).not.toHaveBeenCalled();
        } finally {
            store.setState({ localSettings: previous });
        }
    });

    it.each([
        { name: 'the saved address', status: 200 },
        { name: 'the saved address with an expired sign-in', status: 401 },
        { name: 'a prepared personal certificate endpoint', status: 200, certificate: true },
        { name: 'a request-scoped personal certificate endpoint', status: 200, certificate: true, requestScoped: true },
        { name: 'a different verified runtime address', status: 200, alternateAddress: true },
    ])('retries paused Home admission after a verified read at $name', async ({ status, certificate, alternateAddress, requestScoped }) => {
        vi.useFakeTimers();
        vi.setSystemTime(0);
        const jitter = vi.spyOn(Math, 'random').mockReturnValue(0.75);
        const controller = new AbortController();
        const runtimeOrigin = certificate ? 'https://public.example.test:8443' : 'https://public.example.test';
        const serverUrl = alternateAddress ? baseInput.descriptor.canonicalServerUrl : runtimeOrigin;
        if (certificate) {
            setHost('desktop');
            nativeCertificate.prepareBinding.mockResolvedValue({ status: 'ready', bindingId: 'native-held' });
        }
        const prepared = certificate && !requestScoped ? await prepareHomeClientCertificateEndpoint(runtimeOrigin, null) : null;
        if (certificate && !requestScoped) expect(prepared?.bindingId).toBe('native-held');
        const token = baseInput.verification.token;
        const input = {
            ...baseInput,
            applicationCarrierEligibility: 'standard_only' as const,
            descriptor: {
                ...baseInput.descriptor,
                canonicalServerUrl: serverUrl,
                endpoints: [baseInput.descriptor.endpoints[0]!, { kind: 'https' as const, url: runtimeOrigin }],
            },
        };
        let available = false;
        const signed: Array<{ url: string; binding: string | null }> = [];
        setRuntimeFetch(async (request, init) => {
            const url = String(request);
            const headers = new Headers(init?.headers);
            if (headers.has('Authorization')) {
                signed.push({ url, binding: headers.get('x-happier-home-client-certificate-admission') });
            }
            if (!available) throw new TypeError('Failed to fetch');
            if (url === runtimeOrigin + '/v1/features') {
                return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: input.descriptor.homeServerIdentityId } } });
            }
            if (url === runtimeOrigin + '/v1/auth/ping') {
                return Response.json(status === 401 ? { error: 'invalid_token' } : {}, { status });
            }
            throw new Error(`Unexpected Home request ${url}`);
        });
        const outcome = vi.fn();
        const recovery = recoverServerReachabilityCarrier({
            serverUrl, token, signal: controller.signal,
            admit: async (signal) => {
                const verdict = await acquireEligibleHomeCarrier({ ...input, certificate: { signal }, probeReadinessOnce: true });
                if (verdict.kind !== 'https') throw verdict;
                return verdict;
            },
            isTransient: (verdict) => isTransientHomeCarrierFailure(verdict as Awaited<ReturnType<typeof acquireEligibleHomeCarrier>>),
            release: async () => {},
        }).then(outcome, outcome);
        try {
            await vi.advanceTimersByTimeAsync(180_000);
            const paused = peekServerReachabilityState(serverUrl, token);
            expect(paused).toMatchObject({ phase: 'offline' });
            expect(paused?.nextRetryAt).toBeGreaterThan(Date.now() + 5_000);

            await expect(acquireEligibleHomeCarrier(input)).resolves.toMatchObject({ kind: 'unavailable' });
            expect(peekServerReachabilityState(serverUrl, token)?.nextRetryAt).toBe(paused?.nextRetryAt);
            expect(signed).toEqual([]);

            available = true;
            const read = await acquireEligibleHomeCarrier(input);
            const binding = certificate ? 'native-held' : null;
            const ping = { url: runtimeOrigin + '/v1/auth/ping', binding };
            const healthyReadiness = certificate || alternateAddress;
            if (healthyReadiness) {
                expect(read).toEqual({
                    kind: 'https', runtimeOrigin,
                    verifiedHttpsBindingId: binding,
                });
                expect(signed[0]).toEqual(ping);
            }
            await vi.advanceTimersByTimeAsync(5_000);
            expect(outcome).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(
                status === 401 ? { kind: 'fail_closed', fallbackAllowed: false } : { kind: 'https', runtimeOrigin },
            ));

            const expectedPings = healthyReadiness ? [ping, ping] : [ping];
            expect(signed).toEqual(expectedPings);
            await vi.advanceTimersByTimeAsync(60_000);
            expect(signed).toEqual(expectedPings);
        } finally {
            controller.abort();
            await recovery;
            await prepared?.endpoint.release();
            jitter.mockRestore();
            vi.useRealTimers();
        }
    });

    it('verifies the browser preference once rather than twice', async () => {
        const requests = serveHome();

        await acquireEligibleHomeCarrier(baseInput);
        expect(requests.filter((request) => request.url.endsWith('/v1/features'))).toHaveLength(1);
    });

    it('leaves a Standard Home with no Iroh endpoint unprobed', async () => {
        const requests = serveHome();

        await expect(acquireEligibleHomeCarrier({
            ...baseInput,
            descriptor: { ...baseInput.descriptor, endpoints: [{ kind: 'https', url: 'https://public.example.test' }] },
        })).resolves.toEqual({ kind: 'https', runtimeOrigin: 'https://public.example.test' });
        expect(requests).toEqual([]);
    });

    it('returns only the acquired browser carrier when the browser carrier is eligible', async () => {
        const release = vi.fn(async () => {});
        const carrier = {
            leaseId: 'browser-lease',
            homeServerIdentityId: baseInput.descriptor.homeServerIdentityId,
            endpointId: endpoint.endpointId,
            release,
        };
        acquireBrowserSpy.mockResolvedValue(carrier);

        const acquired = await acquireEligibleHomeCarrier(baseInput);
        expect(acquired).toEqual({
            kind: 'browser_iroh',
            carrier: { ...carrier, release: expect.any(Function) },
            release: expect.any(Function),
        });
        if (acquired.kind !== 'browser_iroh') return;
        expect(acquired.carrier.release).toBe(acquired.release);
        expect(acquireNativeSpy).not.toHaveBeenCalled();
    });

    it('returns only the acquired native runtime origin when the browser host is ineligible', async () => {
        const release = vi.fn(async () => {});
        const lease = {
            leaseId: 'native-lease',
            homeServerIdentityId: baseInput.descriptor.homeServerIdentityId,
            endpointId: endpoint.endpointId,
            runtimeOrigin: 'http://127.0.0.1:43123',
            status: 'ready',
            release,
        };
        setHost('desktop');
        acquireNativeSpy.mockResolvedValue(lease);

        const acquired = await acquireEligibleHomeCarrier(baseInput);
        expect(acquired).toEqual({
            kind: 'native_iroh',
            lease: { ...lease, release: expect.any(Function) },
            release: expect.any(Function),
        });
        if (acquired.kind !== 'native_iroh') return;
        expect(acquired.lease.release).toBe(acquired.release);
        expect(acquireBrowserSpy).not.toHaveBeenCalled();
    });

    it('retries a failed native lease release on the next explicit release, then stays released', async () => {
        const release = vi.fn()
            .mockRejectedValueOnce(new Error('native release failed'))
            .mockResolvedValueOnce(undefined);
        setHost('desktop');
        acquireNativeSpy.mockResolvedValue({
            leaseId: 'native-release-retry',
            homeServerIdentityId: baseInput.descriptor.homeServerIdentityId,
            endpointId: endpoint.endpointId,
            runtimeOrigin: 'http://127.0.0.1:43123',
            status: 'ready',
            release,
        });

        const acquired = await acquireEligibleHomeCarrier(baseInput);
        expect(acquired.kind).toBe('native_iroh');
        if (acquired.kind !== 'native_iroh') return;
        await expect(acquired.release()).rejects.toThrow('native release failed');
        await expect(acquired.release()).resolves.toBeUndefined();
        await expect(acquired.release()).resolves.toBeUndefined();
        expect(release).toHaveBeenCalledTimes(2);
    });

    it('fails closed and releases a browser carrier whose returned endpoint differs from the requested endpoint', async () => {
        const release = vi.fn(async () => {});
        acquireBrowserSpy.mockResolvedValue({ leaseId: 'wrong-browser', endpointId: 'b'.repeat(64), release });

        await expect(acquireEligibleHomeCarrier(baseInput)).resolves.toMatchObject({
            kind: 'fail_closed',
            fallbackAllowed: false,
        });
        expect(release).toHaveBeenCalledTimes(1);
    });

    it('releases a native carrier that is not ready and uses declared HTTPS', async () => {
        const release = vi.fn(async () => {});
        setHost('desktop');
        serveHome();
        acquireNativeSpy.mockResolvedValue({
            leaseId: 'not-ready-native',
            homeServerIdentityId: baseInput.descriptor.homeServerIdentityId,
            endpointId: endpoint.endpointId,
            runtimeOrigin: 'http://127.0.0.1:43123',
            status: 'degraded',
            release,
        });

        await expect(acquireEligibleHomeCarrier(baseInput)).resolves.toEqual({
            kind: 'https', runtimeOrigin: 'https://public.example.test', verifiedHttpsBindingId: null,
        });
        expect(release).toHaveBeenCalledTimes(1);
    });

    it('returns independently trusted HTTPS only for an allowed Iroh fallback', async () => {
        setHost('desktop');
        serveHome();
        acquireNativeSpy.mockRejectedValue(new IrohError('unavailable', 'native unavailable'));

        await expect(acquireEligibleHomeCarrier({
            ...baseInput,
            descriptor: {
                ...baseInput.descriptor,
                endpoints: [
                    { kind: 'iroh', ...endpoint },
                    { kind: 'https', url: 'HTTPS://Public.Example.test:443/api///' },
                ],
            },
        })).resolves.toEqual({
            kind: 'https',
            runtimeOrigin: 'https://public.example.test/api',
            verifiedHttpsBindingId: null,
        });
    });

    it('uses declared HTTPS after the native supervisor starts a tunnel whose health probe fails', async () => {
        setHost('desktop');
        serveHome();
        const releaseHomeTunnel = vi.fn(async () => undefined);
        const supervisor = createIrohHomeTunnelSupervisor({
            native: {
                ensureHomeTunnel: vi.fn(async (request: { homeServerIdentityId: string; endpointId: string }) => ({
                    leaseId: 'native-started-before-health-failure',
                    homeServerIdentityId: request.homeServerIdentityId,
                    homeEndpointId: request.endpointId,
                    runtimeOrigin: 'http://127.0.0.1:43124',
                    carrier: 'iroh' as const,
                    observedPath: 'direct' as const,
                    startedAtMs: 1,
                })),
                releaseHomeTunnel,
            },
            probe: async () => ({ ok: false, reason: 'health-unavailable' }),
        });

        const result = await acquireEligibleHomeCarrier({
            ...baseInput,
            acquireNative: async (input) => {
                const lease = await supervisor.ensureTunnel({
                    remoteHostId: input.homeServerIdentityId,
                    purpose: 'home',
                    homeServerIdentityId: input.homeServerIdentityId,
                    endpointId: input.endpoint.endpointId,
                    canonicalServerUrl: input.canonicalServerUrl,
                    policy: input.policy ?? 'automatic',
                    ...(input.endpoint.relayUrls ? { relayUrls: input.endpoint.relayUrls } : {}),
                    ...(input.endpoint.directAddresses ? { directAddresses: input.endpoint.directAddresses } : {}),
                    verification: input.verification,
                });
                if (!lease.localUrl) throw new Error('test supervisor returned no local origin');
                return {
                    ...lease,
                    runtimeOrigin: lease.localUrl,
                    release: async () => await supervisor.releaseTunnel(lease.leaseId),
                };
            },
        });

        expect(result).toEqual({ kind: 'https', runtimeOrigin: 'https://public.example.test', verifiedHttpsBindingId: null });
        expect(releaseHomeTunnel).toHaveBeenCalledTimes(1);
        expect(releaseHomeTunnel).toHaveBeenCalledWith('native-started-before-health-failure');
        expect(supervisor.listTunnels().leases).toEqual([]);
    });

    it('does not let unavailable cleanup mask a post-acquisition health failure', async () => {
        setHost('desktop');
        serveHome();
        const releaseHomeTunnel = vi.fn()
            .mockRejectedValueOnce(new IrohError('unavailable', 'desktop stop command unavailable'))
            .mockResolvedValueOnce(undefined);
        const supervisor = createIrohHomeTunnelSupervisor({
            native: {
                ensureHomeTunnel: vi.fn(async (request: { homeServerIdentityId: string; endpointId: string }) => ({
                    leaseId: 'native-started-before-cleanup-failure',
                    homeServerIdentityId: request.homeServerIdentityId,
                    homeEndpointId: request.endpointId,
                    runtimeOrigin: 'http://127.0.0.1:43125',
                    carrier: 'iroh' as const,
                    observedPath: 'direct' as const,
                    startedAtMs: 1,
                })),
                releaseHomeTunnel,
            },
            probe: async () => ({ ok: false, reason: 'health-unavailable' }),
        });

        const result = await acquireEligibleHomeCarrier({
            ...baseInput,
            acquireNative: async (input) => {
                const lease = await supervisor.ensureTunnel({
                    remoteHostId: input.homeServerIdentityId,
                    purpose: 'home',
                    homeServerIdentityId: input.homeServerIdentityId,
                    endpointId: input.endpoint.endpointId,
                    canonicalServerUrl: input.canonicalServerUrl,
                    policy: input.policy ?? 'automatic',
                    ...(input.endpoint.relayUrls ? { relayUrls: input.endpoint.relayUrls } : {}),
                    ...(input.endpoint.directAddresses ? { directAddresses: input.endpoint.directAddresses } : {}),
                    verification: input.verification,
                });
                if (!lease.localUrl) throw new Error('test supervisor returned no local origin');
                return {
                    ...lease,
                    runtimeOrigin: lease.localUrl,
                    release: async () => await supervisor.releaseTunnel(lease.leaseId),
                };
            },
        });

        expect(result).toEqual({ kind: 'https', runtimeOrigin: 'https://public.example.test', verifiedHttpsBindingId: null });
        expect(releaseHomeTunnel).toHaveBeenCalledTimes(1);
        expect(supervisor.listTunnels().leases).toEqual([
            expect.objectContaining({ status: 'failed' }),
        ]);
        await supervisor.dispose();
        expect(releaseHomeTunnel).toHaveBeenCalledTimes(2);
    });

    it('treats missing browser carrier capability as unavailable without attempting the native carrier', async () => {
        setHost('no_shared_worker');
        setRuntimeFetch(async (input) => new Response(JSON.stringify(String(input).endsWith('/v1/features')
            ? { features: {}, capabilities: { serverIdentity: { serverIdentityId: baseInput.descriptor.homeServerIdentityId } } }
            : { ok: true }), { status: 200, headers: { 'content-type': 'application/json' } }));

        await expect(acquireEligibleHomeCarrier(baseInput)).resolves.toEqual({
            kind: 'https',
            runtimeOrigin: 'https://public.example.test',
            verifiedHttpsBindingId: null,
        });
        expect(acquireBrowserSpy).not.toHaveBeenCalled();
        expect(acquireNativeSpy).not.toHaveBeenCalled();
    });

    it('treats an eligible browser host without relay reachability as unavailable without attempting either carrier', async () => {

        const result = await acquireEligibleHomeCarrier({
            ...baseInput,
            descriptor: {
                ...baseInput.descriptor,
                endpoints: [{ kind: 'iroh', ...endpoint, relayUrls: [] }],
            },
        });

        expect(result).toMatchObject({
            kind: 'unavailable',
            error: { name: 'IrohError', code: 'unavailable' },
        });
        expect(acquireBrowserSpy).not.toHaveBeenCalled();
        expect(acquireNativeSpy).not.toHaveBeenCalled();
    });

    it('fails typed when the browser carrier is unsupported and no trusted HTTPS origin exists', async () => {
        setHost('no_shared_worker');

        const result = await acquireEligibleHomeCarrier({
            ...baseInput,
            descriptor: {
                ...baseInput.descriptor,
                endpoints: [{ kind: 'iroh', ...endpoint }],
            },
        });

        expect(result).toMatchObject({
            kind: 'unavailable',
            error: { name: 'IrohError', code: 'unavailable' },
        });
        expect(acquireBrowserSpy).not.toHaveBeenCalled();
        expect(acquireNativeSpy).not.toHaveBeenCalled();
    });

    it.each([
        ['credential', { verification: { kind: 'authenticated' as const, token: '' } }],
        ['identity', { descriptor: { ...baseInput.descriptor, homeServerIdentityId: '' } }],
        ['endpoint', {
            descriptor: {
                ...baseInput.descriptor,
                endpoints: [{ kind: 'iroh' as const, ...endpoint, endpointId: '' }],
            },
        }],
    ])('keeps a missing browser %s fail-closed', async (_name, override) => {
        const result = await acquireEligibleHomeCarrier({ ...baseInput, ...override });

        expect(result).toMatchObject({ kind: 'fail_closed', fallbackAllowed: false });
        expect(acquireBrowserSpy).not.toHaveBeenCalled();
        expect(acquireNativeSpy).not.toHaveBeenCalled();
    });

    it('returns fail-closed for identity failure even when HTTPS is independently trusted', async () => {
        const error = new IrohError('identity_mismatch', 'wrong endpoint');
        setHost('desktop');
        acquireNativeSpy.mockRejectedValue(error);

        await expect(acquireEligibleHomeCarrier(baseInput)).resolves.toEqual({
            kind: 'fail_closed',
            error,
            fallbackAllowed: false,
        });
    });

    it('settles unavailable when an allowed fallback has no trusted HTTPS destination', async () => {
        const error = new IrohError('unavailable', 'native unavailable');
        setHost('desktop');
        acquireNativeSpy.mockRejectedValue(error);

        await expect(acquireEligibleHomeCarrier({
            ...baseInput,
            descriptor: {
                ...baseInput.descriptor,
                endpoints: [
                    { kind: 'iroh', ...endpoint },
                    { kind: 'https', url: 'http://not-independent.example.test' },
                ],
            },
        })).resolves.toEqual({
            kind: 'unavailable',
            error,
        });
    });
});
