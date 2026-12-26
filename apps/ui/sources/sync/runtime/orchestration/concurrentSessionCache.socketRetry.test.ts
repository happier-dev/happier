import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_MANAGED_CONNECTION_POLICY } from '@happier-dev/connection-supervisor';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createConcurrentCacheNetworkHarness } from '@/dev/testkit/harness/concurrentCacheNetworkHarness';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const h = await createConcurrentCacheNetworkHarness('cache-socket-retry');
beforeEach(() => h.reset());
afterEach(() => h.cleanup());
afterAll(() => h.dispose());

describe('cold secondary HTTPS recovery', () => {
    async function selectHome(kind: 'HTTPS-only' | 'mixed') {
        const { homeA, homeB, homeC } = h;
        const identity = 'srv_cold_https_home';
        const canonicalServerUrl = kind === 'mixed' ? 'https://advertised-secondary.example.test' : homeB.serverUrl;
        const descriptor: HomeConnectionDescriptorV1 = {
            v: 1, revision: 1, homeServerIdentityId: identity, canonicalServerUrl,
            endpoints: [
                ...(kind === 'mixed' ? [{ kind: 'iroh' as const, endpointId: 'b'.repeat(64), relayUrls: ['https://relay.example.test'] }] : []),
                { kind: 'https', url: homeB.serverUrl },
            ],
        };
        const profile = await h.profiles.adoptHomeProfile({ descriptor, source: 'url', addressSelection: {
            serverIdentityId: identity, enteredUrl: homeB.serverUrl, canonicalServerUrl, useCanonical: false,
        } });
        expect(await h.TokenStorage.setCredentialsForServerUrl(profile.serverUrl, { serverId: profile.id }, { token: homeB.token }))
            .toBe(true);
        await h.select([homeA.id, profile.id, homeC.id]);
        const scope = h.profiles.resolveServerProfileScopeIdForIdentifier(profile.id);
        const homeBRequests = () => h.httpRequests.filter(request => request.url.origin === homeB.serverUrl);
        return { identity, descriptor, profile, scope, homeBRequests };
    }

    it.each([
        { kind: 'HTTPS-only', foreground: false },
        { kind: 'mixed', foreground: false },
        { kind: 'mixed', foreground: true },
    ] as const)('loads rows after the saved address returns ($kind, foreground: $foreground)', async ({ kind, foreground }) => {
        const { homeB, homeC } = h;
        const { identity, descriptor, scope, homeBRequests } = await selectHome(kind);
        const sessionId = 'returned-secondary-session';
        h.setSessions(homeB, [h.session({ id: sessionId })]);
        let reachable = false;
        h.setResponder(async input => {
            const url = new URL(String(input));
            if (url.origin !== homeB.serverUrl) return null;
            if (!reachable) throw new TypeError('Failed to fetch');
            if (url.pathname !== '/v1/features' && url.pathname !== '/v1/features/authenticated') return null;
            return Response.json(createRootLayoutFeaturesResponse({
                capabilities: { serverIdentity: { serverIdentityId: identity } }, homeConnectionDescriptor: descriptor,
            }));
        });

        vi.useFakeTimers();
        try {
            h.startConcurrentSessionCacheSync();
            await vi.waitFor(() => expect(homeBRequests().length).toBeGreaterThan(0));
            if (kind === 'mixed') {
                await vi.waitFor(() => expect(h.storage.getState().concurrentSessionListCacheByServerId[scope]?.listObservation?.phase)
                    .toBe('offline'));
                expect(homeBRequests().some(request => request.url.pathname === '/v1/features')).toBe(true);
                expect(homeBRequests().every(request => !new Headers(request.init?.headers).has('authorization'))).toBe(true);
            } else {
                const paths = homeBRequests().map(request => request.url.pathname);
                expect(paths.filter(path => path === '/v1/auth/ping')).toHaveLength(1);
                expect(paths).not.toContain('/v1/features');
            }
            await h.ready(homeC);
            const otherSocket = h.socket(homeC).socket;
            expect(h.storage.getState().ordinarySessionListMembershipByServerId[scope] ?? []).toEqual([]);

            const { backoffMaxMs, jitterRatio } = DEFAULT_MANAGED_CONNECTION_POLICY;
            if (foreground) {
                h.pool.setServerReachabilityNetworkAllowed(false);
                const requestCount = homeBRequests().length;
                await vi.advanceTimersByTimeAsync(backoffMaxMs * (1 + jitterRatio));
                expect(homeBRequests()).toHaveLength(requestCount);
                reachable = true;
                h.pool.setServerReachabilityNetworkAllowed(true);
                await h.pool.recheckPlainHttpHomesOnReturn();
            } else {
                reachable = true;
                await vi.advanceTimersByTimeAsync(backoffMaxMs * (1 + jitterRatio));
                expect(otherSocket.disconnect).not.toHaveBeenCalled();
            }
            await vi.waitFor(() => expect(h.storage.getState().ordinarySessionListMembershipByServerId[scope] ?? [],
                `Secondary requests: ${homeBRequests().map(request => request.url.pathname).join(', ')}`).toEqual([sessionId]));
            expect(h.network.socketBoundaries.filter(boundary => boundary.serverUrl === homeB.serverUrl)).toHaveLength(1);
            if (kind === 'mixed') {
                expect(h.httpRequests.some(request => request.url.origin === descriptor.canonicalServerUrl)).toBe(false);
            }
        } finally {
            h.stopConcurrentSessionCacheSync();
            vi.useRealTimers();
        }
    });

    it.each(['identity', 'certificate'] as const)('ends recovery at a %s refusal', async refusal => {
        const { descriptor, profile, scope, homeBRequests } = await selectHome('mixed');
        let refusing = false;
        h.setResponder(async (input) => {
            const url = new URL(String(input));
            if (url.origin !== h.homeB.serverUrl) return null;
            if (!refusing) throw new TypeError('Failed to fetch');
            if (url.pathname !== '/v1/features') return null;
            if (refusal === 'certificate') return new Response(null, { status: 400 });
            return Response.json(createRootLayoutFeaturesResponse({
                capabilities: { serverIdentity: { serverIdentityId: 'srv_different_home' } },
            }));
        });
        vi.useFakeTimers();
        try {
            h.startConcurrentSessionCacheSync();
            await vi.waitFor(() => expect(h.storage.getState().concurrentSessionListCacheByServerId[scope]?.listObservation?.phase)
                .toBe('offline'));
            const beforeRefusal = homeBRequests().length;
            refusing = true;
            const { backoffMaxMs, jitterRatio } = DEFAULT_MANAGED_CONNECTION_POLICY;
            await vi.advanceTimersByTimeAsync(backoffMaxMs * (1 + jitterRatio));
            await h.pool.recheckPlainHttpHomesOnReturn();
            await vi.advanceTimersByTimeAsync(backoffMaxMs * (1 + jitterRatio));
            expect(homeBRequests()).toHaveLength(beforeRefusal + 1);
            expect(homeBRequests().every(request => !new Headers(request.init?.headers).has('authorization'))).toBe(true);
            expect(h.httpRequests.some(request => request.url.origin === descriptor.canonicalServerUrl)).toBe(false);
            expect(h.network.socketBoundaries.some(boundary => boundary.serverUrl === profile.serverUrl)).toBe(false);
        } finally {
            h.stopConcurrentSessionCacheSync();
            vi.useRealTimers();
        }
    });

    it.each(['deselected', 'signed out', 'focused'] as const)('cancels a held carrier verification when the secondary Home is %s', async action => {
        const { profile, scope, homeBRequests } = await selectHome('mixed');
        let recovering = false;
        let verificationSignal: AbortSignal | undefined;
        h.setResponder(async (input, init) => {
            if (new URL(String(input)).origin !== h.homeB.serverUrl) return null;
            if (!recovering) throw new TypeError('Failed to fetch');
            verificationSignal = init?.signal ?? undefined;
            return await new Promise<Response>((_resolve, reject) => {
                verificationSignal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
            });
        });
        vi.useFakeTimers();
        try {
            h.startConcurrentSessionCacheSync();
            await vi.waitFor(() => expect(h.storage.getState().concurrentSessionListCacheByServerId[scope]?.listObservation?.phase)
                .toBe('offline'));
            recovering = true;
            const { backoffMaxMs, jitterRatio } = DEFAULT_MANAGED_CONNECTION_POLICY;
            await vi.advanceTimersByTimeAsync(backoffMaxMs * (1 + jitterRatio));
            expect(verificationSignal?.aborted).toBe(false);
            const requestCount = homeBRequests().length;
            if (action === 'signed out') {
                expect(await h.TokenStorage.removeCredentialsForServerUrl(profile.serverUrl, { serverId: profile.id })).toBe(true);
            } else if (action === 'deselected') {
                await h.select([h.homeA.id, h.homeC.id]);
            } else {
                const { publishApplyingActiveServerId } = await import('./appliedActiveServerRuntime');
                publishApplyingActiveServerId(profile.id, h.profiles.getActiveServerSnapshot().generation + 1);
            }
            await vi.advanceTimersByTimeAsync(backoffMaxMs * (1 + jitterRatio));
            expect(verificationSignal?.aborted).toBe(true);
            expect(homeBRequests()).toHaveLength(requestCount);
        } finally {
            h.stopConcurrentSessionCacheSync();
            vi.useRealTimers();
        }
    });
});

describe('persistent secondary socket retry', () => {
    it('recovers socket construction refusal through the existing cache reconciliation', async () => {
        let first = true;
        h.network.setSocketConfigurator(() => { if (first) { first = false; throw new Error('Socket construction refused'); } });
        try {
            h.startConcurrentSessionCacheSync();
            await vi.waitFor(() => expect(h.network.socketBoundaries).toHaveLength(1));
            h.network.setSocketConfigurator(() => {});
            await h.profiles.upsertServerProfile({ serverUrl: h.homeB.serverUrl, name: 'Retry B' });
            await h.ready();
            expect(h.socket().socket.connected).toBe(true);
        } finally { h.network.setSocketConfigurator(() => {}); }
    });
    it('retries a silent secondary dial after the canonical peer-liveness window', async () => {
        const { SERVER_PEER_LIVENESS_WINDOW_MS } = await import('@/sync/runtime/connectivity/serverReachabilityTuning');
        const dialTimes: number[] = [];
        h.network.setSocketConfigurator(boundary => boundary.socket.connect.mockImplementation(() => { dialTimes.push(Date.now()); }));
        vi.useFakeTimers();
        try {
            await h.start();
            expect(dialTimes).toHaveLength(1);
            await vi.advanceTimersByTimeAsync(dialTimes[0] + SERVER_PEER_LIVENESS_WINDOW_MS + 250 - Date.now());
            expect(dialTimes).toHaveLength(2);
            expect(h.pool.peekServerReachabilityState(h.homeB.serverUrl, h.homeB.token)?.phase).toBe('online');
        } finally {
            h.stopConcurrentSessionCacheSync();
            h.network.setSocketConfigurator(() => {});
            vi.useRealTimers();
        }
    });
    it('keeps a resource denial scoped to the secondary snapshot read', async () => {
        await h.start(); await h.ready();
        h.setResponder(async input => new URL(String(input)).pathname === '/v2/sessions'
            ? new Response(null, { status: 403 }) : null);
        await h.refresh();
        expect(h.pool.peekServerReachabilityState(h.homeB.serverUrl, h.homeB.token)?.phase).toBe('online');
        expect(h.socket().socket.connected).toBe(true);
    });
    it.each([false, true])('retains escalating socket retry demand while HTTP stays online (prewarmed: %s)', async prewarmed => {
        let lease: Awaited<ReturnType<typeof h.pool.acquireServerReachabilitySupervisor>> | undefined;
        const dialTimes: number[] = [];
        const failureTimes: number[] = [];
        let healthy = false;
        h.network.setSocketConfigurator(boundary => {
            boundary.socket.connect.mockImplementation(() => {
                dialTimes.push(Date.now());
                if (healthy) boundary.trigger('connect');
                else setTimeout(() => { failureTimes.push(Date.now()); boundary.trigger('connect_error', new Error('WebSocket blocked')); }, 25);
            });
        });
        if (prewarmed) lease = await h.pool.acquireServerReachabilitySupervisor({ serverUrl: h.homeB.serverUrl, token: h.homeB.token });
        vi.useFakeTimers();
        const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
        try {
            await h.start();
            // The one fast retry follows the first refusal at once; every later one backs off.
            await vi.waitFor(() => expect(dialTimes).toHaveLength(2));
            await vi.advanceTimersByTimeAsync(25);
            for (const delay of [2000, 4000, 8000, 16000]) {
                const before = dialTimes.length;
                // Startup's waitFor advances its clock synchronously. Observe
                // each backoff in two phases after draining refusal delivery.
                await vi.advanceTimersByTimeAsync(delay / 2);
                expect(dialTimes).toHaveLength(before);
                await vi.advanceTimersByTimeAsync(delay / 2 + 25);
                expect(dialTimes, JSON.stringify({ now: Date.now(), dialTimes, failureTimes,
                    socketCount: h.network.socketBoundaries.length, state: h.pool.peekServerReachabilityState(h.homeB.serverUrl, h.homeB.token), timers: vi.getTimerCount() }))
                    .toHaveLength(before + 1);
            }
            expect(h.pool.peekServerReachabilityState(h.homeB.serverUrl, h.homeB.token)?.phase).toBe('online');
            const { createServerFetchAtEndpoint } = await import('@/sync/http/client');
            const request = createServerFetchAtEndpoint({ endpointUrl: h.homeB.serverUrl, credentials: { token: h.homeB.token }, superviseReachability: true });
            let admitted = false;
            const http = Promise.all([request('/v1/machines'), request('/ordinary-write', { method: 'POST' })]).then(() => { admitted = true; });
            await vi.advanceTimersByTimeAsync(0);
            expect(admitted).toBe(true);
            await http;
            h.pool.setServerReachabilityNetworkAllowed(false);
            const paused = dialTimes.length;
            const { DEFAULT_MANAGED_CONNECTION_POLICY: policy } = await import('@happier-dev/connection-supervisor');
            await vi.advanceTimersByTimeAsync(policy.backoffMaxMs * (1 + policy.jitterRatio) + 25);
            expect(dialTimes).toHaveLength(paused);
            healthy = true;
            h.pool.setServerReachabilityNetworkAllowed(true);
            await vi.advanceTimersByTimeAsync(0);
            await vi.waitFor(() => expect(dialTimes.length).toBeGreaterThan(paused));
            await h.ready();
            h.socket().trigger('disconnect', 'transport close');
            const connected = dialTimes.length;
            // A held connection starts the steps again: its first retry follows the close at once.
            await vi.advanceTimersByTimeAsync(25);
            expect(dialTimes).toHaveLength(connected + 1);
            h.stopConcurrentSessionCacheSync();
            const stopped = dialTimes.length;
            await vi.advanceTimersByTimeAsync(policy.backoffMaxMs * (1 + policy.jitterRatio) + 25);
            expect(dialTimes).toHaveLength(stopped);
        } finally {
            h.stopConcurrentSessionCacheSync();
            await lease?.release();
            h.network.setSocketConfigurator(() => {});
            random.mockRestore();
            vi.useRealTimers();
        }
    });
});
