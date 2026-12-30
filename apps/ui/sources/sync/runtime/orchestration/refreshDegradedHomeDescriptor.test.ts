import { afterEach, expect, it, vi } from 'vitest';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import * as profiles from '@/sync/domains/server/serverProfiles';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { refreshAuthenticatedServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { resetServerReachabilitySupervisors } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { refreshDegradedHomeDescriptor } from './refreshDegradedHomeDescriptor';

const gateway = 'https://declared.example.test';
const native = vi.hoisted(() => ({ protected: false }));
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({ homeClientCertificateNative: {
    async prepareBinding(origin: string) {
        return native.protected && origin === 'https://declared.example.test'
            ? { status: 'ready', bindingId: 'approved' } : { status: 'unbound' };
    },
    async startEndpoint() { return { handle: '1', port: 49_151, capability: 'local-header' }; },
    async stopEndpoint() {},
    async isEndpointListening() { return true; },
} }));

const descriptor = { v: 1 as const, homeServerIdentityId: 'srv_degraded',
    canonicalServerUrl: 'https://canonical.example.test', revision: 7,
    endpoints: [{ kind: 'iroh' as const, endpointId: 'a'.repeat(64) },
        { kind: 'https' as const, url: 'https://declared.example.test' }] };
afterEach(async () => { resetRuntimeFetch(); resetServerFeaturesClientForTests();
    profiles.resetServerProfilesRuntimeForTests(); await resetServerReachabilitySupervisors(); vi.restoreAllMocks(); });

it.each(['unchanged', 'https-only', 'protected', 'protected-wrong-home', 'stale', 'equal-conflict', 'absent', 'wrong-home', 'no-https'] as const)(
    'refreshes a degraded Home once and renegotiates only an adopted higher revision: %s', async (scenario) => {
        native.protected = scenario.startsWith('protected');
        const wrongHome = scenario.endsWith('wrong-home');
        const switches = scenario === 'https-only' || scenario === 'protected';
        const original = scenario === 'no-https' ? { ...descriptor, endpoints: descriptor.endpoints.slice(0, 1) } : descriptor;
        const home = await profiles.adoptHomeProfile({ descriptor: original, source: 'manual',
            descriptorAuthority: 'current_connection_observation' });
        await profiles.setActiveServerId(home.id, { scope: 'device' });
        const next = switches || scenario === 'stale' || scenario === 'equal-conflict'
            ? { ...descriptor, revision: switches ? 8 : scenario === 'stale' ? 6 : 7,
                endpoints: descriptor.endpoints.slice(1) } : descriptor;
        const urls: string[] = [];
        setRuntimeFetch(async (input, init) => {
            const url = String(input); urls.push(url);
            if (native.protected && new Headers(init?.headers).get('x-happier-home-client-certificate-admission') !== 'local-header') {
                return new Response('Client certificate required', { status: 400 });
            }
            return Response.json(url.includes('/v1/features') ? createRootLayoutFeaturesResponse({
                capabilities: { serverIdentity: { serverIdentityId: wrongHome ? 'srv_other' : descriptor.homeServerIdentityId } },
                ...(scenario === 'absent' ? {} : { homeConnectionDescriptor: next }),
            }) : { ok: true });
        });
        expect(await refreshDegradedHomeDescriptor(home, { token: 'synthetic-token' })).toBe(switches);
        expect(urls.filter(url => url.endsWith('/v1/features/authenticated'))).toHaveLength(
            scenario === 'no-https' || wrongHome ? 0 : 1);
        expect(urls.every(url => new URL(url).origin === (native.protected ? 'http://127.0.0.1:49151' : gateway))).toBe(true);
        expect(profiles.getServerProfileById(home.id)?.homeConnectionDescriptor).toEqual(switches ? next : original);
    });


it('reads the declared HTTPS descriptor while an admitted Iroh feature read is still pending', async () => {
    native.protected = false;
    const home = await profiles.adoptHomeProfile({ descriptor, source: 'manual',
        descriptorAuthority: 'current_connection_observation' });
    await profiles.setActiveServerId(home.id, { scope: 'device' });
    const replacement = { ...descriptor, revision: 8, endpoints: descriptor.endpoints.slice(1) };
    const credentials = { token: 'synthetic-token' };
    let reachedIncumbent = false;
    const releaseIncumbent = createDeferred<void>();
    const incumbentOrigin = 'http://127.0.0.1:49152';
    let reachedAuthenticatedFront = false;
    const features = (observed: typeof descriptor) => Response.json(createRootLayoutFeaturesResponse({
        capabilities: { serverIdentity: { serverIdentityId: descriptor.homeServerIdentityId } },
        homeConnectionDescriptor: observed,
    }));
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        if (url.origin === incumbentOrigin && url.pathname === '/v1/features/authenticated') {
            reachedIncumbent = true;
            await releaseIncumbent.promise;
            return features(descriptor);
        }
        if (url.origin !== gateway) return new Response(null, { status: 404 });
        if (url.pathname === '/v1/features/authenticated' && new Headers(init?.headers).get('authorization') === 'Bearer synthetic-token') {
            reachedAuthenticatedFront = true;
        }
        return features(replacement);
    });
    const incumbent = refreshAuthenticatedServerFeaturesSnapshot({
        credentials, serverId: home.id, force: true,
        scopedTransport: { canonicalServerUrl: descriptor.canonicalServerUrl,
            runtimeOrigin: incumbentOrigin, carrier: 'iroh', release: async () => {} },
    });
    let recovery: Promise<boolean> | undefined;
    try {
        await vi.waitFor(() => expect(reachedIncumbent).toBe(true));
        recovery = refreshDegradedHomeDescriptor(home, credentials);
        await vi.waitFor(() => expect(reachedAuthenticatedFront).toBe(true));
        await expect(recovery).resolves.toBe(true);
        expect(profiles.getServerProfileById(home.id)?.homeConnectionDescriptor).toEqual(replacement);
    } finally {
        releaseIncumbent.resolve();
        await Promise.allSettled([incumbent, recovery]);
    }
    expect(profiles.getServerProfileById(home.id)?.homeConnectionDescriptor).toEqual(replacement);
});

it.each([
    ['public', 'sign-out'], ['public', 'switch'], ['signed', 'sign-out'], ['signed', 'switch'],
] as const)('discards a held %s observation after Account %s', async (hold, change) => {
    native.protected = false;
    const home = await profiles.adoptHomeProfile({ descriptor, source: 'manual',
        descriptorAuthority: 'current_connection_observation' });
    await profiles.setActiveServerId(home.id, { scope: 'device' });
    const { admitHomeCredential } = await import('./homeAccountChange');
    const credentials = { token: 'synthetic-first-account' };
    admitHomeCredential(home.id, credentials);
    const held = createDeferred<void>();
    const allowed = createDeferred<void>();
    const signed: string[] = [];
    setRuntimeFetch(async (input, init) => {
        const observation = String(input).endsWith('/authenticated') ? 'signed' : 'public';
        if (observation === 'signed') signed.push(new Headers(init?.headers).get('authorization') ?? '');
        if (observation === hold) {
            held.resolve();
            await allowed.promise;
        }
        return Response.json(createRootLayoutFeaturesResponse({
            capabilities: { serverIdentity: { serverIdentityId: descriptor.homeServerIdentityId } },
            homeConnectionDescriptor: { ...descriptor, revision: 8, endpoints: descriptor.endpoints.slice(1) },
        }));
    });
    const recovery = refreshDegradedHomeDescriptor(home, credentials);
    try {
        await held.promise;
        admitHomeCredential(home.id, change === 'sign-out' ? null : { token: 'synthetic-next-account' });
        allowed.resolve();
        await expect(recovery).resolves.toBe(false);
        expect(signed).toEqual(hold === 'public' ? [] : ['Bearer synthetic-first-account']);
        expect(profiles.getServerProfileById(home.id)?.homeConnectionDescriptor).toEqual(descriptor);
    } finally {
        allowed.resolve();
        await recovery.catch(() => undefined);
    }
});
