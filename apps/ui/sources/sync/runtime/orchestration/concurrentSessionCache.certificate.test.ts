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
        if (!device.bindingId) return { status: 'unbound' };
        return device.expired ? { status: 'failed', code: 'client_certificate_expired' } : { status: 'ready', bindingId: device.bindingId };
    },
    async startEndpoint(_origin: string, bindingId: string) {
        const handle = `lane-${device.opened += 1}`;
        device.lanes.set(handle, bindingId);
        return { handle, port: 0, capability: handle, direct: true };
    },
    async stopEndpoint(handle: string) { device.lanes.delete(handle); },
    async isEndpointListening(_origin: string, bindingId: string) { return [...device.lanes.values()].includes(bindingId); },
    async removeBinding() {
        const previousBindingId = device.bindingId;
        device.bindingId = null;
        return { status: 'removed', previousBindingId };
    },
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
    { name: 'first added', bindingId: null, expired: false, removed: false },
    { name: 'replaced', bindingId: 'approved', expired: false, removed: false },
    { name: 'expired then replaced', bindingId: 'approved', expired: true, removed: false },
    { name: 'removed', bindingId: 'approved', expired: false, removed: true },
])('reopens both HTTPS Homes behind one gateway when a certificate is $name', async ({ bindingId, expired, removed }) => {
    process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT = '1';
    Object.assign(device, { bindingId, expired });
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
    const requests: { address: string; path: string; certificate: string | null }[] = [];
    const certificateFor = (headers?: HeadersInit) => {
        const lane = new Headers(headers).get(ADMISSION);
        return lane ? device.lanes.get(lane) ?? null : null;
    };
    const sockets: { address: string; certificate: string | null; disconnect: ReturnType<typeof vi.fn> }[] = [];
    network.setSocketConfigurator(({ serverUrl, options, socket }) => {
        // Socket.IO receives the gateway root and the Home prefix in the Engine.IO path.
        const { path, extraHeaders } = options as typeof options & { path?: string; extraHeaders?: Record<string, string> };
        const prefix = path?.match(/^\/[ab](?=\/)/)?.[0] ?? '';
        sockets.push({ address: serverUrl + prefix, certificate: certificateFor(extraHeaders), disconnect: socket.disconnect });
    });
    network.setHttpResponder(async (input, init) => {
        const url = new URL(String(input));
        const certificate = certificateFor(init?.headers);
        const path = url.pathname.replace(/^\/[ab](?=\/)/, '');
        const address = url.origin + url.pathname.slice(0, url.pathname.length - path.length);
        requests.push({ address, path, certificate });
        if (url.origin === GATEWAY && device.expired && !certificate) {
            return new Response('No required SSL certificate was sent', { status: 400 });
        }
        if (path.startsWith('/v1/features')) {
            const serverIdentityId = url.origin === GATEWAY ? `srv_${url.pathname[1]}` : undefined;
            return Response.json(createRootLayoutFeaturesResponse(serverIdentityId ? { capabilities: { serverIdentity: { serverIdentityId } } } : {}));
        }
        if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
        if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
        if (path === '/v1/machines') return Response.json([]);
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

    const routes = ['/v1/auth/ping', '/v2/sessions/active', '/v2/sessions', '/v1/machines'];
    function expectConversation(address: string, certificate: string | null, reads: typeof requests, dials: typeof sockets) {
        const homeReads = reads.filter(read => read.address === address);
        for (const path of routes) {
            expect(homeReads.filter(read => read.path === path).map(read => read.certificate), path)
                .toEqual(expect.arrayContaining([certificate]));
        }
        expect(homeReads.map(read => read.certificate)).toEqual(homeReads.map(() => certificate));
        expect(dials.filter(dial => dial.address === address).map(dial => dial.certificate)).toEqual([certificate]);
    }

    cache.startConcurrentSessionCacheSync();
    await vi.waitFor(() => expectConversation(other.serverUrl, null, requests, sockets), { timeout: 5_000 });
    if (expired) {
        await vi.waitFor(() => expect([first, second].map(home => cache.getConcurrentSessionListQueryHomeAvailability(home.id)))
            .toEqual(['offline', 'offline']), { timeout: 5_000 });
    } else {
        await vi.waitFor(() => {
            for (const { address } of [first, second]) expectConversation(address, bindingId, requests, sockets);
        }, { timeout: 5_000 });
    }
    const originalSockets = sockets.slice();
    const unrelated = originalSockets.find(socket => socket.address === other.serverUrl);
    const { replaceSavedHomeCertificate, removeSavedHomeCertificate } = await import('@/sync/ops/home/replaceSavedHomeCertificate');
    const { createHomeCertificateAttempt } = await import('@/sync/runtime/homeClientCertificates/selection');
    // Count only requests after the verified trial is committed, excluding the trial probes.
    const committedRequests = () => requests.filter((_, index) => index >= committedAt);
    let committedAt = requests.length;
    const commit = device.commitTrial;
    device.commitTrial = async () => {
        const result = await commit();
        committedAt = requests.length;
        return result;
    };
    try {
        await expect(removed
            ? removeSavedHomeCertificate(first.address)
            : replaceSavedHomeCertificate(first.address, createHomeCertificateAttempt(GATEWAY, 'attempt'))).resolves.toBeNull();

        await vi.waitFor(() => {
            for (const { address } of [first, second]) {
                expectConversation(address, removed ? null : 'renewed', committedRequests(), sockets.slice(originalSockets.length));
            }
        }, { timeout: 5_000 });
        expect([first, second, other].map(online)).toEqual([true, true, true]);
        expect(unrelated?.disconnect).toHaveBeenCalledTimes(0);
        expect(sockets.filter(socket => socket.address === other.serverUrl)).toHaveLength(1);
        expect(committedRequests().filter(read => read.address === other.serverUrl)).toHaveLength(0);
    } finally {
        device.commitTrial = commit;
    }
});
