import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server as SocketServer } from 'socket.io';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { IrohError } from '@happier-dev/iroh-native';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { createAddressTakeoverHarness, credentials, HOME } from '@/dev/testkit/harness/addressTakeoverHarness';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'android' }));

const harness = await createAddressTakeoverHarness();
const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
const serverRuntime = await import('@/sync/domains/server/serverRuntime');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { apiSocket } = await import('@/sync/api/session/apiSocket');
const { getIrohHomeTunnelRuntime, disposeIrohHomeTunnelRuntime } = await import('@/sync/runtime/nativeIrohTunnels/runtime');
const { readHomeAdmission } = await import('@/sync/runtime/connectivity/homeAdmissionReadiness');
const { acquireServerReachabilitySupervisor, peekServerReachabilityState } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
const { restoreConnectionToActiveServer, retryActiveServerConnection, switchConnectionToActiveServer, getAppliedActiveServerSnapshot, isAppliedActiveServerCredentialAdmitted, disconnectActiveServerConnection } = await import('./connectionManager');

const endpointId = 'a'.repeat(64);
const eventually = { timeout: 5_000 };
const dispose = new Set<() => Promise<unknown>>();

afterEach(async () => {
    await disconnectActiveServerConnection();
    apiSocket.disconnect();
    await disposeIrohHomeTunnelRuntime();
    // The connection manager remains loaded and keeps the last requested generation.
    await harness.dispose({ preserveGenerations: true });
    await Promise.all([...dispose].map(release => release()));
    dispose.clear();
});

const discoveryOrigin = 'https://descriptor-recovery.example.test';
const oldDirectAddress = '192.0.2.1:3110';
const newDirectAddress = '192.0.2.1:3111';

async function startSavedIrohHome({ holdPublicHealth = false, irohEndpointPublished = true, directPortChanged = false, irohOnly = false } = {}) {
    harness.prepare();
    const health = createDeferred<void>();
    if (!holdPublicHealth) health.resolve();
    const publicRequests: Array<{ path: string; hasBearer: boolean }> = [];
    const publicServer = createServer((request, response) => {
        const path = request.url ?? '';
        publicRequests.push({ path, hasBearer: Boolean(request.headers.authorization) });
        if (path === '/health' && !irohOnly) {
            void health.promise.then(() => response.writeHead(200).end());
        } else {
            response.writeHead(404).end();
        }
    });
    let irohServing = true;
    const irohRequests: Array<{ path: string; hasBearer: boolean }> = [];
    const irohListener = createServer((request, response) => {
        const path = request.url ?? '';
        irohRequests.push({ path, hasBearer: request.headers.authorization === `Bearer ${credentials.token}` });
        if (!irohServing) {
            response.writeHead(503).end();
            return;
        }
        const body = path.startsWith('/v1/features')
            ? createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: HOME } } })
            : path.startsWith('/v1/account/encryption') ? createPlainAccountEncryptionCurrentnessFixture() : { ok: true };
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
    const sockets = new SocketServer(irohListener, { path: '/v1/updates/' });
    dispose.add(async () => {
        health.resolve();
        publicServer.closeAllConnections();
        irohListener.closeAllConnections();
        await Promise.all([new Promise<void>(resolve => publicServer.close(() => resolve())), sockets.close()]);
    });
    const listen = async (server: typeof publicServer) => {
        await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
        return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    };
    const [canonicalServerUrl, irohOrigin] = await Promise.all([listen(publicServer), listen(irohListener)]);
    const descriptor = { v: 1 as const, homeServerIdentityId: HOME, canonicalServerUrl, revision: 1,
        endpoints: directPortChanged
            ? [{ kind: 'iroh' as const, endpointId, directAddresses: [oldDirectAddress] }, { kind: 'https' as const, url: discoveryOrigin }]
            : [{ kind: 'iroh' as const, endpointId, relayUrls: ['https://relay.example.test/'] }] };
    let discoveryReady = false;
    const discoveryRequests: boolean[] = [];
    if (directPortChanged) {
        setRuntimeFetch(async (input, init) => {
            const url = new URL(String(input));
            if (url.origin !== discoveryOrigin) return await fetch(input, init);
            if (!discoveryReady || (url.pathname !== '/v1/features' && url.pathname !== '/v1/features/authenticated')) {
                return new Response(null, { status: 503 });
            }
            const signed = new Headers(init?.headers).get('authorization') === `Bearer ${credentials.token}`;
            discoveryRequests.push(signed);
            return Response.json(createRootLayoutFeaturesResponse({
                capabilities: { serverIdentity: { serverIdentityId: HOME } },
                ...(signed ? { homeConnectionDescriptor: {
                    ...descriptor, revision: 2,
                    endpoints: [{ kind: 'iroh', endpointId, directAddresses: [newDirectAddress] }, { kind: 'https', url: discoveryOrigin }],
                } } : {}),
            }));
        });
    }
    const profile = await adoptHomeProfile({ descriptor, source: 'qr' });
    await serverRuntime.setActiveServer({ serverId: profile.id });
    await TokenStorage.setCredentialsForServerUrl(canonicalServerUrl, { serverId: profile.id }, credentials);
    const releaseFailedDial = createDeferred<void>();
    if (!irohOnly) releaseFailedDial.resolve();
    dispose.add(async () => releaseFailedDial.resolve());
    let failedDials = 0;
    let endpointAvailable = irohEndpointPublished;
    const native = {
        ensureHomeTunnel: async (target: { homeServerIdentityId: string; endpointId: string; directAddresses?: readonly string[] }) => {
            if (!endpointAvailable || (directPortChanged && !target.directAddresses?.includes(newDirectAddress))) {
                failedDials += 1;
                await releaseFailedDial.promise;
                throw new IrohError('home_unreachable', 'The Home endpoint is not published yet');
            }
            return { leaseId: 'native-home-loopback', homeServerIdentityId: target.homeServerIdentityId,
                homeEndpointId: target.endpointId, runtimeOrigin: irohOrigin, carrier: 'iroh' as const,
                observedPath: 'relay' as const, startedAtMs: 1 };
        },
        releaseHomeTunnel: async () => {},
    };
    const runtime = getIrohHomeTunnelRuntime({ native });
    const isAdmitted = () => isAppliedActiveServerCredentialAdmitted(profile.id, credentials);
    const expectConnected = async () => {
        await vi.waitFor(() => expect(isAdmitted()).toBe(true), eventually);
        expect(serverRuntime.getActiveServerSnapshot()).toMatchObject({ carrier: 'iroh', runtimeOrigin: irohOrigin });
        expect(irohRequests).toContainEqual({ path: '/v1/auth/ping', hasBearer: true });
        expect(publicRequests.some(request => request.hasBearer)).toBe(false);
    };
    const expectInitialFailure = async () => {
        await expect(restoreConnectionToActiveServer(credentials)).rejects.toBeDefined();
        expect(readHomeAdmission(serverRuntime.getActiveServerSnapshot())?.verdict).toMatchObject({
            kind: 'unavailable', code: 'home_unreachable', carrier: 'iroh', retryable: true,
        });
        expect(isAdmitted()).toBe(false);
    };
    return { serverProfileId: profile.id, canonicalServerUrl, publicRequests, health, expectInitialFailure, expectConnected,
        failedDials: () => failedDials, runtime, irohOrigin, discoveryRequests, releaseFailedDial,
        stopIrohEndpoint: () => { endpointAvailable = false; irohServing = false; },
        publishIrohEndpoint: () => { endpointAvailable = true; irohServing = true; discoveryReady = true; } };
}

describe('active Iroh Home admission during restart', () => {
    it('continues warm Iroh recovery when the foreground reprobe and first Retry fail', async () => {
        const home = await startSavedIrohHome({ irohOnly: true });
        await restoreConnectionToActiveServer(credentials);
        await home.expectConnected();

        const nativeTarget = serverRuntime.captureActiveServerRuntimeTarget();
        const shareUrl = 'https://share.example.test';
        await serverRuntime.setServerProfileShareableUrl(home.serverProfileId, shareUrl, { validatedAgainstServerUrl: home.canonicalServerUrl });
        const selection = serverRuntime.getActiveServerSnapshot();
        expect(selection.activeShareableServerUrl).toBe(shareUrl);
        expect(serverRuntime.captureActiveServerRuntimeTarget()).toEqual(nativeTarget);
        expect(selection.generation).not.toBe(nativeTarget.generation);
        await switchConnectionToActiveServer();
        expect(getAppliedActiveServerSnapshot().generation).toBe(selection.generation);

        home.runtime.markSuspended();
        home.stopIrohEndpoint();
        await home.runtime.markForeground();
        await vi.waitFor(() => expect(home.failedDials()).toBe(1), eventually);
        expect(serverRuntime.getActiveServerSnapshot().runtimeOrigin).toBeUndefined();
        home.releaseFailedDial.resolve();
        await vi.waitFor(() => expect(home.failedDials()).toBeGreaterThanOrEqual(2), eventually);
        home.publishIrohEndpoint();

        await vi.waitFor(() => expect(serverRuntime.getActiveServerSnapshot().runtimeOrigin).toBe(home.irohOrigin), eventually);
        await home.expectConnected();
    }, 20_000);

    it('redials the verified fresh direct port from the declared HTTPS address on cold recovery', async () => {
        const home = await startSavedIrohHome({ directPortChanged: true });
        await expect(restoreConnectionToActiveServer(credentials)).rejects.toBeDefined();
        expect(home.failedDials()).toBeGreaterThan(0);
        home.publishIrohEndpoint();

        await home.expectConnected();
        expect(home.discoveryRequests).toEqual(expect.arrayContaining([false, true]));
        expect(home.discoveryRequests[0]).toBe(false);
    }, 20_000);

    it('can admit a saved Home through its published Iroh endpoint', async () => {
        const home = await startSavedIrohHome();
        await restoreConnectionToActiveServer(credentials);
        await home.expectConnected();
    }, 20_000);

    it('recovers admission while the unauthenticated reachability scope is already online', async () => {
        const home = await startSavedIrohHome({ irohEndpointPublished: false });
        const observer = await acquireServerReachabilitySupervisor({ serverUrl: home.canonicalServerUrl, token: null });
        dispose.add(observer.release);
        expect(peekServerReachabilityState(home.canonicalServerUrl, null)?.phase).toBe('online');
        expect(home.publicRequests).toContainEqual({ path: '/health', hasBearer: false });
        await home.expectInitialFailure();
        home.publishIrohEndpoint();
        try {
            await home.expectConnected();
        } finally {
            // Same fixture's manual path makes a lack of automatic recovery distinguishable from a broken carrier.
            if (!isAppliedActiveServerCredentialAdmitted(serverRuntime.getActiveServerSnapshot().serverId, credentials)) {
                await retryActiveServerConnection();
                await home.expectConnected();
            }
        }
    }, 20_000);

    it('recovers after public health answers before the restarted Iroh endpoint is published', async () => {
        const home = await startSavedIrohHome({ holdPublicHealth: true, irohEndpointPublished: false });
        await home.expectInitialFailure();
        const publicObserver = acquireServerReachabilitySupervisor({ serverUrl: home.canonicalServerUrl, token: null });
        await vi.waitFor(() => expect(home.publicRequests).toContainEqual({ path: '/health', hasBearer: false }), eventually);
        home.health.resolve();
        dispose.add((await publicObserver).release);
        expect(peekServerReachabilityState(home.canonicalServerUrl, null)?.phase).toBe('online');
        await vi.waitFor(() => expect(home.failedDials()).toBeGreaterThanOrEqual(2), eventually);
        home.publishIrohEndpoint();
        try {
            await home.expectConnected();
        } finally {
            if (!isAppliedActiveServerCredentialAdmitted(serverRuntime.getActiveServerSnapshot().serverId, credentials)) {
                await retryActiveServerConnection();
                await home.expectConnected();
            }
        }
    }, 20_000);
});
