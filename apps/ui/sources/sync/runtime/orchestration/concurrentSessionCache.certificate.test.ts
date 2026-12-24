import { afterEach, expect, it, vi } from 'vitest';

import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const ADMISSION = 'x-happier-home-client-certificate-admission';
const GATEWAY = 'https://gateway.example.test:8443';
// The device's certificate store and the connection it opens with a certificate are outside the App.
const device = vi.hoisted(() => ({
    bindingId: 'approved' as string | null,
    expired: false,
    lanes: new Map<string, string>(),
    opened: 0,
    async prepareBinding(origin: string, attempt: string | null) {
        if (!origin.includes('gateway')) return { status: 'unbound' };
        if (attempt) return { status: 'ready', bindingId: 'renewed' };
        return device.expired ? { status: 'failed', code: 'client_certificate_expired' } : { status: 'ready', bindingId: device.bindingId };
    },
    async startEndpoint(_origin: string, bindingId: string) {
        const handle = `lane-${device.opened += 1}`;
        device.lanes.set(handle, bindingId);
        return { handle, port: 0, capability: handle, direct: true };
    },
    async stopEndpoint(handle: string) { device.lanes.delete(handle); },
    async isEndpointListening(_origin: string, bindingId: string) { return [...device.lanes.values()].includes(bindingId); },
    async commitTrial() {
        const previousBindingId = device.bindingId;
        device.bindingId = 'renewed';
        device.expired = false;
        return { status: 'committed', previousBindingId,
            binding: { label: 'Renewed', issuer: null, expiresAt: null, status: 'available', managed: false, locked: false } };
    },
}));
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({ homeClientCertificateNative: device }));

let cleanup = async () => {};
afterEach(async () => { await cleanup(); });

it.each([
    { name: 'while both are connected', expired: false },
    { name: 'after a start with the expired one, when neither could connect', expired: true },
])('opens every Home behind one address with the replaced certificate, $name', async ({ expired }) => {
    process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT = '1';
    Object.assign(device, { bindingId: 'approved', expired });
    device.lanes.clear();
    const network = await installSessionOpsNetworkBoundary();
    const focused = await network.addHome('https://focused.example.test', 'account-focused');
    const { adoptHomeProfile, ...profiles } = await import('@/sync/domains/server/serverProfiles');
    /** A Home the person reaches through the shared gateway instead of its own address. */
    async function addBehindGateway(name: 'a' | 'b') {
        const canonicalServerUrl = `https://${name}.example.test`;
        const serverIdentityId = `srv_${name}`;
        const home = await network.addHome(canonicalServerUrl, `account-${name}`, { serverIdentityId });
        await adoptHomeProfile({
            descriptor: { serverUrl: canonicalServerUrl, canonicalServerUrl, homeServerIdentityId: serverIdentityId },
            addressSelection: { enteredUrl: `${GATEWAY}/${name}`, canonicalServerUrl, serverIdentityId, useCanonical: false },
            source: 'manual',
        });
        return { id: profiles.resolveServerProfileScopeIdForIdentifier(home.id), address: `${GATEWAY}/${name}` };
    }
    const first = await addBehindGateway('a');
    const second = await addBehindGateway('b');
    const other = await network.addHome('https://other.example.test', 'account-other');
    await profiles.setActiveServerId(focused.id, { scope: 'device' });
    await profiles.updateHomeViewState(state => ({
        ...state,
        groups: [{ id: 'main', name: 'Main', serverIds: [focused.id, first.id, second.id, other.id], presentation: 'grouped' }],
        activeTargetKind: 'group', activeTargetId: 'main',
    }));
    /** Certificate each Home was last reached with, by its address. */
    const reachedWith = new Map<string, string | null>();
    network.setHttpResponder(async (input, init) => {
        const url = new URL(String(input));
        const lane = new Headers(init?.headers).get(ADMISSION);
        const certificate = lane ? device.lanes.get(lane) ?? null : null;
        if (url.origin === GATEWAY && !certificate) return new Response('No required SSL certificate was sent', { status: 400 });
        const path = url.pathname.replace(/^\/[ab](?=\/)/, '');
        if (path.startsWith('/v1/features')) {
            const serverIdentityId = url.origin === GATEWAY ? `srv_${url.pathname[1]}` : undefined;
            return Response.json(createRootLayoutFeaturesResponse(serverIdentityId ? { capabilities: { serverIdentity: { serverIdentityId } } } : {}));
        }
        if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
        if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
        if (path === '/v1/machines') {
            reachedWith.set(url.href.slice(0, url.href.indexOf('/v1/machines')), certificate);
            return Response.json([]);
        }
        if (path === '/v2/sessions' || path === '/v2/sessions/active') {
            return Response.json({ sessions: [], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false });
        }
        return Response.json({}, { status: 404 });
    });
    const bridge = await loadSyncSingletonForTests();
    const cache = await import('./concurrentSessionCache');
    const pool = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
    pool.setServerReachabilityNetworkAllowed(true);
    cleanup = async () => {
        cache.stopConcurrentSessionCacheSync();
        await pool.resetServerReachabilitySupervisors();
        await network.dispose();
        bridge.dispose();
        delete process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT;
    };
    const online = (home: { id: string }) => cache.isConcurrentSessionListQueryHomeOnline(home.id);

    cache.startConcurrentSessionCacheSync();
    await vi.waitFor(() => expect(reachedWith.get(other.serverUrl)).toBeNull(), { timeout: 5_000 });
    if (expired) {
        await vi.waitFor(() => expect([first, second].map(home => cache.getConcurrentSessionListQueryHomeAvailability(home.id)))
            .toEqual(['offline', 'offline']), { timeout: 5_000 });
    } else {
        await vi.waitFor(() => expect([first, second].map(home => reachedWith.get(home.address)))
            .toEqual(['approved', 'approved']), { timeout: 5_000 });
    }
    reachedWith.clear();
    const otherDials = () => network.socketDials.mock.calls.filter(([url]) => url.startsWith(other.serverUrl)).length;
    const dialedBefore = otherDials();

    const { replaceSavedHomeCertificate } = await import('@/sync/ops/home/replaceSavedHomeCertificate');
    const { createHomeCertificateAttempt } = await import('@/sync/runtime/homeClientCertificates/selection');
    await expect(replaceSavedHomeCertificate(first.address, createHomeCertificateAttempt(GATEWAY, 'attempt'))).resolves.toBeNull();

    await vi.waitFor(() => expect([first, second].map(home => reachedWith.get(home.address)))
        .toEqual(['renewed', 'renewed']), { timeout: 5_000 });
    expect([first, second, other].map(online)).toEqual([true, true, true]);
    expect(otherDials()).toBe(dialedBefore);
    expect(reachedWith.has(other.serverUrl)).toBe(false);
});
