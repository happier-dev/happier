import { afterEach, expect, it, vi } from 'vitest';

import { answerDesktopHttpFetch, createDesktopHostInternals } from '@/dev/testkit/harness/desktopHttpHost';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const ADMISSION = 'x-happier-home-client-certificate-admission';
const GATEWAY = 'https://gateway.example.test:8443';
// The device's certificate store and the connection it opens with a certificate are outside the App.
const device = vi.hoisted(() => ({
    bindingId: 'approved' as string | null,
    expired: false,
    desktop: false,
    unchanged: false,
    certificate: 'approved',
    lanes: new Map<string, { bindingId: string; certificate: string }>(),
    opened: 0,
    async prepareBinding(origin: string, attempt: string | null) {
        if (!origin.includes('gateway')) return { status: 'unbound' };
        if (attempt) return { status: 'ready', bindingId: 'renewed' };
        if (!device.bindingId) return { status: 'unbound' };
        return device.expired ? { status: 'failed', code: 'client_certificate_expired' } : { status: 'ready', bindingId: device.bindingId };
    },
    async startEndpoint(_origin: string, bindingId: string) {
        const handle = `lane-${device.opened += 1}`;
        device.lanes.set(handle, { bindingId, certificate: device.desktop ? device.certificate : bindingId });
        if (device.desktop) return { handle, port: 49_161, host: true };
        return { handle, port: 0, capability: handle, direct: true };
    },
    async retireUpstreamConnections(handles: readonly string[]) {
        return handles.filter(handle => {
            const lane = device.lanes.get(handle);
            if (!lane || lane.certificate === device.certificate) return false;
            device.lanes.delete(handle);
            return true;
        });
    },
    async stopEndpoint(handle: string) { device.lanes.delete(handle); },
    async isEndpointListening(_origin: string, bindingId: string) { return [...device.lanes.values()].some(lane => lane.bindingId === bindingId); },
    async removeBinding() {
        const previousBindingId = device.bindingId;
        device.bindingId = null;
        return { status: 'removed', previousBindingId };
    },
    async commitTrial() {
        if (device.unchanged) return { status: 'unchanged' };
        const previousBindingId = device.bindingId;
        device.bindingId = 'renewed';
        device.expired = false;
        return { status: 'committed', previousBindingId,
            binding: { label: 'Renewed', issuer: null, expiresAt: null, status: 'available', managed: false, locked: false } };
    },
}));
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({ homeClientCertificateNative: device }));

let cleanup = async () => {};
afterEach(async () => { try { await cleanup(); } finally { vi.unstubAllGlobals(); } });

it.each([
    { name: 'first added', bindingId: null, expired: false, removed: false },
    { name: 'replaced', bindingId: 'approved', expired: false, removed: false },
    { name: 'kept at a new address', bindingId: 'approved', expired: false, removed: false, changeAddress: true },
    { name: 'expired then replaced', bindingId: 'approved', expired: true, removed: false },
    { name: 'held then refused by a gateway requiring a certificate', bindingId: 'approved', expired: false, removed: false, refusal: 'The SSL certificate error' },
    { name: 'held then refused by a gateway returning a bare 400', bindingId: 'approved', expired: false, removed: false, refusal: 'Bad Request' },
    { name: 'removed', bindingId: 'approved', expired: false, removed: true },
    { name: 'renewed under the same desktop reference before automatic reconnect', bindingId: 'approved', expired: false, removed: false, desktop: true },
])('maintains the connections for HTTPS Homes when a certificate is $name', async ({ bindingId, expired, removed, desktop = false, refusal, changeAddress = false }) => {
    process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT = '1';
    Object.assign(device, { bindingId, expired, desktop, unchanged: refusal !== undefined, certificate: 'approved' });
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
    await profiles.setActiveServerId(desktop ? first.id : focused.id, { scope: 'device' });
    await profiles.updateHomeViewState(state => ({
        ...state,
        groups: [{ id: 'main', name: 'Main', serverIds: [focused.id, first.id, second.id, other.id], presentation: 'grouped' }],
        activeTargetKind: 'group', activeTargetId: 'main',
    }));
    const requests: { address: string; path: string; certificate: string | null }[] = [];
    const certificateFor = (headers?: HeadersInit) => {
        const lane = new Headers(headers).get(ADMISSION);
        return lane ? device.lanes.get(lane)?.certificate ?? null : null;
    };
    const sockets: { address: string; certificate: string | null; disconnect: ReturnType<typeof vi.fn>;
        trigger: (event: string, ...args: unknown[]) => void; connected: () => boolean }[] = [];
    network.setSocketConfigurator(({ serverUrl, options, socket, trigger }) => {
        // Socket.IO receives the gateway root and the Home prefix in the Engine.IO path.
        const { path, extraHeaders } = options as typeof options & { path?: string; extraHeaders?: Record<string, string> };
        const prefix = path?.match(/^\/[ab](?=\/)/)?.[0] ?? '';
        // The desktop transport registers for Manager close to finish a pending polling write.
        if (desktop) Object.assign(socket.io, { on: () => socket.io });
        sockets.push({ address: serverUrl + prefix, certificate: certificateFor(extraHeaders), disconnect: socket.disconnect, trigger, connected: () => socket.connected });
    });
    let gatewayRefuses = false;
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
            const serverIdentityId = url.origin === GATEWAY ? `srv_${url.pathname[1]}`
                : url.origin === 'https://a.example.test' ? 'srv_a' : undefined;
            return Response.json(createRootLayoutFeaturesResponse(serverIdentityId ? { capabilities: { serverIdentity: { serverIdentityId } } } : {}));
        }
        if (gatewayRefuses && address === first.address && path === '/v1/auth/ping' && certificate === 'approved') {
            return new Response(refusal, { status: 400, headers: { 'Content-Type': 'text/html' } });
        }
        if (path === '/health' || path === '/v1/auth/ping') return Response.json({});
        if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
        if (path === '/v1/machines') return Response.json([]);
        if (path === '/v2/sessions/read-batch') return null;
        if (address === 'https://a.example.test' && path === '/v2/sessions/new-address-session') {
            return Response.json({ session: createPlainSessionCurrentProjectionRecordFixture({
                id: 'new-address-session', seq: 1, updatedAt: 2,
            }) });
        }
        if (path === '/v2/sessions' || path === '/v2/sessions/active') {
            return Response.json({ sessions: [], nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false });
        }
        return Response.json({}, { status: 404 });
    });
    const host = createDesktopHostInternals(call => {
        if (call.command === 'desktop_http_cancel') return null;
        return answerDesktopHttpFetch(call, (url, init) => {
            const { certificateLease } = call.args.clientConfig as { certificateLease: string };
            const headers = new Headers(init?.headers);
            headers.set(ADMISSION, certificateLease);
            return network.request(url, { ...init, headers });
        });
    });
    const bridge = await loadSyncSingletonForTests();
    const connection = desktop ? await import('./connectionManager') : null;
    const cache = await import('./concurrentSessionCache');
    const pool = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
    pool.setServerReachabilityNetworkAllowed(true);
    cleanup = async () => {
        cache.stopConcurrentSessionCacheSync();
        await connection?.disconnectActiveServerConnection();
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

    if (desktop) {
        vi.stubGlobal('__TAURI_INTERNALS__', host.internals);
        await connection?.switchConnectionToActiveServer();
    }
    cache.startConcurrentSessionCacheSync();
    await vi.waitFor(() => expectConversation(other.serverUrl, null, requests, sockets), { timeout: 5_000 });
    if (desktop) {
        function connectedSocket(address: string) {
            const dial = sockets.filter(socket => socket.address === address).at(-1);
            expect(dial?.connected(), address).toBe(true);
            return dial!;
        }
        const original = await vi.waitFor(() => [first, second, { address: other.serverUrl }].map(home => connectedSocket(home.address)));
        const [initialLease] = device.lanes.keys();
        expect(device.lanes.size).toBe(1);
        original[1].trigger('disconnect', 'transport close');
        await vi.waitFor(() => expect(connectedSocket(second.address)).not.toBe(original[1]));
        expect(connectedSocket(first.address)).toBe(original[0]);
        expect([...device.lanes.keys()]).toEqual([initialLease]);

        for (const [dropped, certificate] of [[second, 'renewed'], [first, 'renewed-again']] as const) {
            const previous = [first, second].map(home => connectedSocket(home.address));
            const beforeReconnect = sockets.length;
            const beforeRequests = requests.length;
            device.certificate = certificate;
            connectedSocket(dropped.address).trigger('disconnect', 'transport close');
            await vi.waitFor(() => {
                const reads = requests.slice(beforeRequests);
                for (const [index, { address }] of [first, second].entries()) {
                    expect(reads).toContainEqual({ address, path: '/v1/auth/ping', certificate });
                    expect(connectedSocket(address)).not.toBe(previous[index]);
                }
            }, { timeout: 5_000 });
            expect(sockets.slice(beforeReconnect).map(dial => dial.address).sort()).toEqual([first.address, second.address].sort());
        }
        expect(original[2].disconnect).not.toHaveBeenCalled();
        return;
    }
    if (expired) {
        await vi.waitFor(() => expect([first, second].map(home => cache.getConcurrentSessionListQueryHomeAvailability(home.id)))
            .toEqual(['offline', 'offline']), { timeout: 5_000 });
    } else {
        await vi.waitFor(() => {
            for (const { address } of [first, second]) expectConversation(address, bindingId, requests, sockets);
        }, { timeout: 5_000 });
    }
    if (changeAddress) {
        const { storage } = await import('@/sync/domains/state/storage');
        const canonical = 'https://a.example.test';
        const descriptor = { serverUrl: canonical, canonicalServerUrl: canonical, homeServerIdentityId: 'srv_a' };
        const selection = { enteredUrl: first.address, canonicalServerUrl: canonical, serverIdentityId: 'srv_a', useCanonical: true };
        const initial = sockets.slice();
        const oldSocket = initial.find(socket => socket.address === first.address)!;
        expect(oldSocket.connected()).toBe(true);
        await adoptHomeProfile({ descriptor, addressSelection: selection, source: 'manual' });
        expect(profiles.getSavedHomeConnectionAddress({ canonicalServerUrl: canonical, serverIdentityId: 'srv_a' })).toBe(canonical);
        const replacement = await vi.waitFor(() => {
            const socket = sockets.slice(initial.length).find(dial => dial.address === canonical);
            expect(socket?.connected(), 'the secondary Home connects at its saved address').toBe(true);
            return socket!;
        }, { timeout: 5_000 });
        expect(oldSocket.connected()).toBe(false);
        await vi.waitFor(() => {
            expect(online(first)).toBe(true);
            expect(requests).toContainEqual({ address: canonical, path: '/v2/sessions', certificate: null });
        });
        replacement.trigger('update', { id: 'from-new-address', seq: 2, createdAt: 2, body: {
            t: 'new-session', id: 'new-address-session', seq: 1,
            metadata: JSON.stringify({ path: '/work', host: 'test' }), metadataVersion: 1,
            agentState: JSON.stringify({}), agentStateVersion: 1, encryptionMode: 'plain', dataEncryptionKey: null,
            active: true, activeAt: 2, createdAt: 1, updatedAt: 2,
        } });
        await vi.waitFor(() => {
            expect(requests.map(({ address, path }) => address + path)).toContain(canonical + '/v2/sessions/new-address-session');
            expect(storage.getState().sessionListRowsByServerId[first.id]?.['new-address-session']).toBeDefined();
        });

        await adoptHomeProfile({ descriptor, addressSelection: { ...selection }, source: 'manual' });
        await adoptHomeProfile({ descriptor, suggestedName: 'Renamed Home', source: 'manual' });
        await vi.waitFor(() => expect(
            storage.getState().concurrentSessionListCacheByServerId?.[first.id]?.serverName,
        ).toBe('Renamed Home'));
        expect(sockets.slice(initial.length).map(socket => socket.address)).toEqual([canonical]);
        for (const socket of initial.filter(socket => socket !== oldSocket)) {
            expect(socket.disconnect).not.toHaveBeenCalled();
            expect(socket.connected()).toBe(true);
        }
        expect(replacement.disconnect).not.toHaveBeenCalled();
        return;
    }
    if (refusal !== undefined) {
        const [heldLane] = device.lanes.keys();
        const healthySocket = sockets.find(socket => socket.address === second.address);
        expect(healthySocket?.connected()).toBe(true);
        gatewayRefuses = true;
        await pool.invalidateAllServerReachabilitySupervisors();
        await vi.waitFor(() => expect(cache.getConcurrentSessionListQueryHomeAvailability(first.id)).toBe('offline'));
        expect(device.lanes.has(heldLane)).toBe(true);
        expect(online(second)).toBe(true);
        const firstDialCount = sockets.filter(socket => socket.address === first.address).length;
        gatewayRefuses = false;

        const { replaceSavedHomeCertificate } = await import('@/sync/ops/home/replaceSavedHomeCertificate');
        const { createHomeCertificateAttempt } = await import('@/sync/runtime/homeClientCertificates/selection');
        await expect(replaceSavedHomeCertificate(first.address, createHomeCertificateAttempt(GATEWAY, 'attempt'))).resolves.toBeNull();
        await vi.waitFor(() => {
            expect(online(first)).toBe(true);
            expect(sockets.filter(socket => socket.address === first.address)).toHaveLength(firstDialCount + 1);
        });
        expect(healthySocket?.disconnect).not.toHaveBeenCalled();
        expect(sockets.filter(socket => socket.address === second.address)).toEqual([healthySocket]);
        return;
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
