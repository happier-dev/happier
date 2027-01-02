import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createConcurrentCacheNetworkHarness } from '@/dev/testkit/harness/concurrentCacheNetworkHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { BrowserIrohClientError, type BrowserIrohEndpointClient, type BrowserIrohStream } from '@/sync/runtime/browserIroh/endpointClient';
import type { BrowserIrohHomeCarrierRequest } from '@/sync/runtime/browserIroh/homeCarrier/browserHomeCarrier';
import { runtimeFetch } from '@/utils/system/runtimeFetch';

const browserEndpoint = vi.hoisted(() => ({ acquire: vi.fn() }));

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/sync/runtime/browserIroh/hostEligibility', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/runtime/browserIroh/hostEligibility')>(),
    resolveBrowserIrohHostDecision: () => ({ eligible: true }),
}));
vi.mock('@/sync/runtime/browserIroh/homeCarrier/browserHomeCarrierRuntime', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/runtime/browserIroh/homeCarrier/browserHomeCarrierRuntime')>(),
    browserIrohHomeCarrierOwner: () => browserEndpoint,
}));

const h = await createConcurrentCacheNetworkHarness('browser-home-release');
const { apiSocket } = await import('./apiSocket');
const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
const { createBrowserIrohHomeCarrierOwner } = await import('@/sync/runtime/browserIroh/homeCarrier/browserHomeCarrierRuntime');
const { commitHomeApplicationCarrierEligibility, retryActiveServerConnection, isAppliedActiveServerRuntimeAvailable } =
    await import('@/sync/runtime/orchestration/connectionManager');

const homeServerIdentityId = 'srv_browser_release';
let rollbackCredentials: (() => Promise<boolean>) | undefined;

beforeEach(() => h.reset());
afterEach(async () => {
    await h.cleanup();
    await rollbackCredentials?.();
    rollbackCredentials = undefined;
    const profile = h.profiles.getServerProfileById(homeServerIdentityId);
    if (profile) await h.profiles.removeServerProfile(profile.id);
    browserEndpoint.acquire.mockReset();
});
afterAll(() => h.dispose());

const endpointId = 'a'.repeat(64);
const leaseHeader = 'x-browser-test-lease';
const observationPath = '/v1/browser-carrier-observation';
const overlappingPath = `${observationPath}?overlap=1`;

function decodeChunkedBody(chunks: Buffer): string {
    let remaining = chunks;
    const body: Buffer[] = [];
    for (;;) {
        const separator = remaining.indexOf('\r\n');
        const size = Number.parseInt(remaining.subarray(0, separator).toString(), 16);
        if (size === 0) return Buffer.concat(body).toString();
        if (separator < 0 || !Number.isFinite(size)) throw new Error('Invalid HTTP chunk at the worker boundary');
        const start = separator + 2;
        body.push(remaining.subarray(start, start + size));
        remaining = remaining.subarray(start + size + 2);
    }
}

/** The worker stream boundary. HTTP encoding, issue checks and the carrier owner are real. */
async function prepareBrowserHome(outcome: 'replacement' | 'refusal' | 'unavailable', declaresHttps = false) {
    const acquiring = createDeferred<void>();
    const finishAcquisition = createDeferred<void>();
    const releasingIncumbent = createDeferred<void>();
    const finishIncumbentRelease = createDeferred<void>();
    const incumbentResponseHeld = createDeferred<void>();
    const finishIncumbentResponse = createDeferred<void>();
    const requests: Array<{ lease: string; path: string }> = [];
    const acquired: string[] = [];
    const released: string[] = [];
    let occurrence = 0;
    let streamSequence = 0;
    let httpsAvailable = false;
    const client: BrowserIrohEndpointClient = {
        async acquireLease(relayUrls) {
            const leaseId = `lease-${++occurrence}`;
            if (occurrence > 1) {
                acquiring.resolve();
                await finishAcquisition.promise;
                if (outcome === 'refusal') throw new BrowserIrohClientError('cancelled', 'Worker client changed while acquiring the lease');
                if (outcome === 'unavailable') throw new BrowserIrohClientError('endpoint_unavailable', 'Worker could not acquire another lease');
            }
            acquired.push(leaseId);
            return {
                leaseId,
                endpointId: 'local-browser-endpoint',
                appliedRelayUrls: [...relayUrls],
                async openStream(): Promise<BrowserIrohStream> {
                    if (released.includes(leaseId)) throw new Error('Opened a released browser lease');
                    const outgoing: Buffer[] = [];
                    let incoming: Buffer | undefined;
                    return {
                        streamId: `${leaseId}-${++streamSequence}`,
                        remoteEndpointId: endpointId,
                        observedPath: 'relay',
                        async write(bytes) { outgoing.push(Buffer.from(bytes)); },
                        async read(maxBytes) {
                            if (!incoming) {
                                const wire = Buffer.concat(outgoing);
                                const separator = wire.indexOf('\r\n\r\n');
                                const [line, ...fields] = wire.subarray(0, separator).toString().split('\r\n');
                                const [method, path] = line.split(' ');
                                const headers = new Headers();
                                for (const field of fields) {
                                    const colon = field.indexOf(':');
                                    headers.append(field.slice(0, colon), field.slice(colon + 1).trim());
                                }
                                headers.set(leaseHeader, leaseId);
                                requests.push({ lease: leaseId, path: new URL(path, h.homeA.serverUrl).pathname });
                                const requestBody = headers.get('transfer-encoding') === 'chunked'
                                    ? decodeChunkedBody(wire.subarray(separator + 4))
                                    : undefined;
                                const response = await runtimeFetch(new URL(path, h.homeA.serverUrl), { method, headers, body: requestBody });
                                const body = Buffer.from(await response.arrayBuffer());
                                const responseHeaders = [...response.headers].filter(([key]) => key !== 'content-length')
                                    .map(([key, value]) => `${key}: ${value}\r\n`).join('');
                                incoming = Buffer.concat([Buffer.from(
                                    `HTTP/1.1 ${response.status} Fixture\r\n${responseHeaders}Content-Length: ${body.length}\r\n\r\n`,
                                ), body]);
                            }
                            const bytes = incoming.subarray(0, maxBytes);
                            incoming = incoming.subarray(bytes.length);
                            return { bytes, done: bytes.length === 0 };
                        },
                        async finishWrite() {},
                        async cancel() {},
                        async close() {},
                    };
                },
                async release() {
                    if (outcome === 'replacement' && leaseId === 'lease-1' && occurrence > 1) {
                        releasingIncumbent.resolve();
                        await finishIncumbentRelease.promise;
                    }
                    released.push(leaseId);
                },
            };
        },
        async status() { return { state: 'ready', endpointId: 'local-browser-endpoint', appliedRelayUrls: [], leaseCount: occurrence }; },
        async releaseAll() {},
        close() {},
    };
    const owner = createBrowserIrohHomeCarrierOwner({ resolveEndpointClient: () => client, hostDecision: () => ({ eligible: true }) });
    browserEndpoint.acquire.mockImplementation((request: BrowserIrohHomeCarrierRequest) => owner.acquire(request));
    const profile = await h.profiles.adoptHomeProfile({ source: 'manual', descriptor: {
        v: 1, homeServerIdentityId, canonicalServerUrl: h.homeA.serverUrl,
        revision: 1, endpoints: [
            { kind: 'iroh', endpointId, relayUrls: ['https://relay.example.test/'] },
            ...(declaresHttps ? [{ kind: 'https' as const, url: h.homeA.serverUrl }] : []),
        ],
    } });
    const write = await h.TokenStorage.setCredentialsForServerUrlWithRollback(
        profile.serverUrl, { serverId: profile.id }, { token: h.homeA.token },
    );
    if (!write) throw new Error('Browser Home credential publication was refused');
    rollbackCredentials = write.rollback;
    await h.profiles.setActiveServerId(profile.id, { scope: 'device' });
    h.setResponder(async (input, init) => {
        const url = new URL(String(input));
        const lease = new Headers(init?.headers).get(leaseHeader);
        if (declaresHttps && lease === null && url.pathname === '/v1/features') {
            return httpsAvailable
                ? Response.json(createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: homeServerIdentityId } } }))
                : new Response(null, { status: 503 });
        }
        if (url.pathname !== observationPath) return null;
        if (lease === 'lease-1' && url.searchParams.has('overlap')) {
            incumbentResponseHeld.resolve();
            await finishIncumbentResponse.promise;
        }
        return Response.json({ lease });
    });
    await h.startFocused();
    const snapshot = h.profiles.getActiveServerSnapshot();
    expect(snapshot.carrier).toBe('iroh');
    const incumbent = apiSocket.createRequestForPreparedTarget({
        endpoint: snapshot.serverUrl, serverId: snapshot.serverId, generation: snapshot.generation,
        carrier: snapshot.carrier, homeCarrier: h.profiles.getActiveServerHomeCarrier(),
    });
    return {
        makeHttpsAvailable() { httpsAvailable = true; },
        acquiring, finishAcquisition, incumbent, requests, acquired, released, releasingIncumbent,
        finishIncumbentRelease, incumbentResponseHeld, finishIncumbentResponse,
    };
}

describe('focused browser Iroh re-lease', () => {
    it('serves the incumbent while a lease is prepared and fresh Sync reads use the successor', async () => {
        const {
            acquiring, finishAcquisition, incumbent, requests, released, releasingIncumbent,
            finishIncumbentRelease, incumbentResponseHeld, finishIncumbentResponse,
        } = await prepareBrowserHome('replacement');
        const retry = retryActiveServerConnection();
        const settlement = retry.then(() => ({ ok: true }), error => ({ error }));
        try {
            await Promise.race([acquiring.promise, settlement]);
            expect(released, 'the incumbent lease must still be held during replacement acquisition').toEqual([]);
            const response = await incumbent(observationPath, undefined, { retry: 'none' }).catch(() => null);
            expect.soft(await response?.json()).toEqual({ lease: 'lease-1' });
            const old = incumbent(overlappingPath, undefined, { retry: 'none' })
                .then(response => ({ response }), error => ({ error }));
            await Promise.race([incumbentResponseHeld.promise, old]);
            finishAcquisition.resolve();
            const release = await Promise.race([releasingIncumbent.promise.then(() => ({ releasing: true })), settlement]);
            expect(release).toEqual({ releasing: true });
            const successor = h.profiles.getActiveServerHomeCarrier();
            const successorLeaseId = successor && 'leaseId' in successor ? successor.leaseId : undefined;
            expect(successorLeaseId).toEqual(expect.any(String));
            expect(successorLeaseId).not.toBe('lease-1');
            const successors = Promise.allSettled([
                apiSocket.request(overlappingPath, undefined, { retry: 'none' }),
                apiSocket.request(overlappingPath, undefined, { retry: 'none' }),
            ]);
            await vi.waitFor(() => expect(h.requests(observationPath).some(({ url, init }) => (
                url.searchParams.has('overlap') && new Headers(init?.headers).get(leaseHeader) === successorLeaseId
            ))).toBe(true));
            const responses = await successors;
            expect(await Promise.all(responses.map(result => {
                if (result.status === 'rejected') throw result.reason;
                return result.value.json();
            }))).toEqual([{ lease: successorLeaseId }, { lease: successorLeaseId }]);
            finishIncumbentResponse.resolve();
            expect(await old).toMatchObject({ error: { name: 'StaleServerGenerationError' } });
            expect(released).not.toContain(successorLeaseId);
        } finally {
            finishAcquisition.resolve();
            finishIncumbentRelease.resolve();
            finishIncumbentResponse.resolve();
            await settlement;
        }
        expect(await settlement).toEqual({ ok: true });
        await expect(incumbent(observationPath, undefined, { retry: 'none' }))
            .rejects.toMatchObject({ name: 'StaleServerGenerationError' });
        expect(released).toContain('lease-1');
        const successor = h.profiles.getActiveServerHomeCarrier();
        const successorLeaseId = successor && 'leaseId' in successor ? successor.leaseId : undefined;
        expect(released).not.toContain(successorLeaseId);
        const readsBefore = requests.length;
        await expect(getSyncSingleton().refreshMachines()).resolves.toBeUndefined();
        expect(requests.slice(readsBefore)).toContainEqual({ lease: successorLeaseId, path: '/v1/machines' });
        expect(h.requests(observationPath).map(({ init }) => new Headers(init?.headers).get(leaseHeader)))
            .toEqual(['lease-1', 'lease-1', successorLeaseId]);
    });

    it('withdraws a refused browser lease and requires readmission before issuing more requests', async () => {
        const { acquiring, finishAcquisition, incumbent, released } = await prepareBrowserHome('refusal');
        const retry = retryActiveServerConnection();
        const settlement = retry.then(() => ({ ok: true }), error => ({ error }));
        try {
            await Promise.race([acquiring.promise, settlement]);
            expect.soft(released).toEqual([]);
        } finally {
            finishAcquisition.resolve();
        }
        expect(await settlement).toMatchObject({ error: { code: 'cancelled' } });
        expect.soft(released).toEqual(['lease-1']);
        expect.soft(isAppliedActiveServerRuntimeAvailable()).toBe(false);
        await expect(incumbent(observationPath, undefined, { retry: 'none' }))
            .rejects.toMatchObject({ name: 'StaleServerGenerationError' });
        await expect(apiSocket.request(observationPath, undefined, { retry: 'none' }))
            .rejects.toMatchObject({ name: 'StaleServerGenerationError' });
        expect(h.requests(observationPath)).toEqual([]);
    });

    it('reports an unavailable replacement while keeping the admitted browser lease available', async () => {
        const { acquiring, finishAcquisition, incumbent, released } = await prepareBrowserHome('unavailable');
        const retry = retryActiveServerConnection();
        const settlement = retry.then(() => ({ ok: true }), error => ({ error }));
        await Promise.race([acquiring.promise, settlement]);
        finishAcquisition.resolve();
        expect(await settlement).toMatchObject({ error: { code: 'transport_unavailable' } });

        expect.soft(released).toEqual([]);
        expect.soft(isAppliedActiveServerRuntimeAvailable()).toBe(true);
        const old = await incumbent(observationPath, undefined, { retry: 'none' }).catch(() => null);
        const fresh = await apiSocket.request(observationPath, undefined, { retry: 'none' }).catch(() => null);
        expect.soft(await old?.json()).toEqual({ lease: 'lease-1' });
        expect.soft(await fresh?.json()).toEqual({ lease: 'lease-1' });
        expect(h.requests(observationPath).map(({ init }) => new Headers(init?.headers).get(leaseHeader)))
            .toEqual(['lease-1', 'lease-1']);
    });

    it.each([
        { outcome: 'unavailable', declaresHttps: false, label: 'an unavailable replacement without HTTPS' },
        { outcome: 'replacement', declaresHttps: false, label: 'a successful late lease without HTTPS' },
        { outcome: 'replacement', declaresHttps: true, label: 'a successful late lease with verified HTTPS' },
    ] as const)('applies Standard only during $label', async ({ outcome, declaresHttps }) => {
        const { acquiring, finishAcquisition, finishIncumbentRelease, makeHttpsAvailable, acquired, released } =
            await prepareBrowserHome(outcome, declaresHttps);
        const priorEligibility = h.storage.getState().localSettings.homeApplicationCarrierEligibility;
        const writeEligibility = (homeApplicationCarrierEligibility: typeof priorEligibility) =>
            h.storage.getState().applyLocalSettings({ homeApplicationCarrierEligibility });
        const publications: Array<'iroh' | 'https' | undefined> = [];
        const unsubscribe = h.profiles.subscribeActiveServerRuntimeOrigin(snapshot => { publications.push(snapshot.carrier); });
        const retry = retryActiveServerConnection();
        const settlement = retry.then(() => ({ ok: true }), error => ({ error }));
        try {
            await Promise.race([acquiring.promise, settlement]);
            commitHomeApplicationCarrierEligibility('standard_only', writeEligibility);
            makeHttpsAvailable();
            finishIncumbentRelease.resolve();
            finishAcquisition.resolve();

            const result = await settlement;
            expect.soft(publications).not.toContain('iroh');
            if (outcome === 'replacement') expect.soft(acquired).toEqual(expect.arrayContaining(['lease-1', 'lease-2']));
            else expect.soft(acquired).toEqual(['lease-1']);
            expect.soft(released.slice().sort()).toEqual(acquired.slice().sort());
            expect.soft(isAppliedActiveServerRuntimeAvailable()).toBe(declaresHttps);
            const request = apiSocket.request(observationPath, undefined, { retry: 'none' });
            if (declaresHttps) {
                expect.soft(result).toEqual({ ok: true });
                expect.soft(publications.at(-1)).toBe('https');
                const response = await request.catch(() => null);
                expect.soft(await response?.json()).toEqual({ lease: null });
                expect(h.requests(observationPath).map(({ init }) => new Headers(init?.headers).get(leaseHeader)))
                    .toEqual([null]);
            } else {
                expect.soft(result).toMatchObject({ error: { code: 'transport_unavailable' } });
                await expect(request).rejects.toMatchObject({ name: 'StaleServerGenerationError' });
                expect(h.requests(observationPath)).toEqual([]);
            }
        } finally {
            finishIncumbentRelease.resolve();
            finishAcquisition.resolve();
            await settlement;
            unsubscribe();
            writeEligibility(priorEligibility);
        }
    });
});
