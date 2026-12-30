import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDeferred } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { getServerFeaturesSnapshot, probeServerFeaturesAtUrl, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { apiSocket } from '@/sync/api/session/apiSocket';
import {
    adoptHomeProfile,
    captureActiveServerRuntimeTarget,
    getActiveServerSnapshot,
    publishActiveServerRuntimeOrigin,
    releaseActiveServerRuntimeOrigin,
    removeServerProfile,
    setActiveServerId,
    type ServerProfile,
} from '@/sync/domains/server/serverProfiles';
import { resetServerReachabilitySupervisors, startServerReachabilitySupervisor, waitForServerReachable } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { acquireEligibleHomeCarrier } from '@/sync/runtime/homeCarrierPolicy';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

import { createServerFetchAtEndpoint, serverFetch } from './client';

const socketDialUrls = vi.hoisted(() => [] as string[]);
// Socket.IO construction is the network boundary. The real readiness pool,
// socket orchestration and publication admission remain exercised below.
vi.mock('socket.io-client', () => ({ io: (url: string) => {
    socketDialUrls.push(url);
    throw new Error('Unexpected socket network dial');
} }));

afterEach(async () => {
    apiSocket.disconnect();
    await resetServerReachabilitySupervisors();
    resetRuntimeFetch();
    resetServerFeaturesClientForTests();
    socketDialUrls.length = 0;
});

const sharedLoopbackUrl = 'http://127.0.0.1:3005';
const remoteRuntimeOrigin = 'http://127.0.0.1:45103';
const localIdentity = 'srv_publication_local';
const remoteIdentity = 'srv_publication_ssh';

async function seedHomesAtSharedLoopback() {
    const local: ServerProfile = {
        id: 'local-home', name: 'Local Home', serverUrl: sharedLoopbackUrl, canonicalServerUrl: sharedLoopbackUrl,
        serverIdentityId: localIdentity, createdAt: 1, updatedAt: 1, lastUsedAt: 0,
    };
    const remote: ServerProfile = {
        ...local, id: 'remote-home', name: 'SSH Home', serverIdentityId: remoteIdentity,
        homeConnectionDescriptor: {
            v: 1, canonicalServerUrl: sharedLoopbackUrl, homeServerIdentityId: remoteIdentity, revision: 1,
            endpoints: [{ kind: 'iroh', endpointId: 'c'.repeat(64) }],
        },
    };
    await seedPersistedHomeProfilesForTests({ profiles: [local, remote], activeServerId: remote.id });
    return { local, remote };
}

function replyForHome(serverIdentityId: string): Response {
    return Response.json(createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId } } }));
}

describe('focused Home transport publication admission', () => {
    it.each([false, true])('does not inherit prior online readiness after unpublication (stale capture: %s)', async (staleCapture) => {
        const home = await adoptHomeProfile({ source: 'manual', descriptor: {
            v: 1, homeServerIdentityId: 'srv_publication_prior_online', canonicalServerUrl: 'https://prior-identity.example.test',
            revision: 1, endpoints: [{ kind: 'iroh', endpointId: 'b'.repeat(64) }],
        } });
        await setActiveServerId(home.id, { scope: 'device' });
        const target = captureActiveServerRuntimeTarget();
        publishActiveServerRuntimeOrigin({ target, leaseId: 'prior-live', carrier: 'iroh', runtimeOrigin: 'http://127.0.0.1:45102' });
        setRuntimeFetch(async () => new Response('{"ok":true}', { status: 200 }));
        await startServerReachabilitySupervisor({ serverUrl: home.serverUrl, token: 'prior-token', runtimeOrigin: 'http://127.0.0.1:45102' });
        await waitForServerReachable({ serverUrl: home.serverUrl, token: 'prior-token', timeoutMs: 1000 });
        releaseActiveServerRuntimeOrigin({ target, leaseId: 'prior-live' });
        const snapshot = getActiveServerSnapshot();
        apiSocket.initialize({
            endpoint: snapshot.serverUrl, token: 'prior-token', serverId: snapshot.serverId, generation: snapshot.generation,
            ...(staleCapture ? { carrier: 'iroh' as const, runtimeOrigin: 'http://127.0.0.1:45102' } : {}),
        }, null);
        expect(socketDialUrls).toEqual([]);
    });

    it('fences HTTP and socket readiness after Iroh unpublication until policy publishes a permitted endpoint', async () => {
        const descriptor = {
            v: 1 as const,
            homeServerIdentityId: 'srv_publication_recovery',
            canonicalServerUrl: 'https://identity.example.test',
            revision: 1,
            endpoints: [
                { kind: 'iroh' as const, endpointId: 'a'.repeat(64) },
                { kind: 'https' as const, url: 'https://ingress.example.test' },
            ],
        };
        const home = await adoptHomeProfile({ descriptor, source: 'manual' });
        await setActiveServerId(home.id, { scope: 'device' });
        const target = captureActiveServerRuntimeTarget();
        publishActiveServerRuntimeOrigin({
            target, leaseId: 'native-live', carrier: 'iroh', runtimeOrigin: 'http://127.0.0.1:45101',
        });
        const requests: string[] = [];
        // The only substituted boundary is network I/O. Real profile, request,
        // socket and reachability owners execute; 503 keeps Socket.IO unopened.
        setRuntimeFetch(async (input) => {
            requests.push(String(input));
            return new Response('{}', { status: 503, headers: { 'content-type': 'application/json' } });
        });
        const snapshot = getActiveServerSnapshot();
        apiSocket.initialize({
            endpoint: descriptor.canonicalServerUrl, token: 'test-token',
            serverId: snapshot.serverId, generation: snapshot.generation,
            carrier: 'iroh', runtimeOrigin: snapshot.runtimeOrigin,
        }, null);
        await serverFetch('/health', undefined, { includeAuth: false, retry: 'none' });
        expect(requests.some((url) => url.startsWith('http://127.0.0.1:45101/'))).toBe(true);

        releaseActiveServerRuntimeOrigin({ target, leaseId: 'native-live' });
        apiSocket.updateToken('replacement-token');
        await expect(serverFetch('/health', undefined, { includeAuth: false, retry: 'none' }))
            .rejects.toMatchObject({ name: 'ServerScopedTransportUnavailableError' });
        expect(requests.some((url) => url.startsWith(descriptor.canonicalServerUrl))).toBe(false);
        expect(requests.some((url) => url.startsWith('https://ingress.example.test'))).toBe(false);

        // HTTPS-only policy is independently valid. Its admitted ingress, not
        // the canonical authentication audience, resumes these same consumers.
        const httpsDescriptor = { ...descriptor, endpoints: [descriptor.endpoints[1]!] };
        const admitted = await acquireEligibleHomeCarrier({
            applicationCarrierEligibility: 'automatic',
            descriptor: httpsDescriptor, verification: { kind: 'authenticated', token: 'test-token' },
        });
        expect(admitted.kind).toBe('https');
        if (admitted.kind !== 'https') throw new Error('HTTPS policy must select the declared ingress');
        publishActiveServerRuntimeOrigin({ target, leaseId: 'https-admitted', carrier: 'https', runtimeOrigin: admitted.runtimeOrigin });
        await serverFetch('/health', undefined, { includeAuth: false, retry: 'none' });
        expect(requests.some((url) => url.startsWith('https://ingress.example.test/'))).toBe(true);
        expect(requests.some((url) => url.startsWith(descriptor.canonicalServerUrl))).toBe(false);
        releaseActiveServerRuntimeOrigin({ target, leaseId: 'https-admitted' });
    });

    it.each([false, true])('only sends an SSH Home sign-in through its selected transport (local profile removed: %s)', async (removeLocal) => {
        const { local, remote } = await seedHomesAtSharedLoopback();
        if (removeLocal) await removeServerProfile(local.id);
        const requests: { origin: string; authorization: string }[] = [];
        setRuntimeFetch(async (input, init) => {
            const origin = new URL(String(input)).origin;
            const authorization = new Headers(init?.headers).get('authorization');
            if (authorization) requests.push({ origin, authorization });
            return replyForHome(origin === remoteRuntimeOrigin ? remoteIdentity : localIdentity);
        });
        const direct = createServerFetchAtEndpoint({
            endpointUrl: sharedLoopbackUrl, serverId: remote.id, credentials: { token: 'ssh-token' },
        });
        const outcome = await direct('/v1/account/profile', undefined, { retry: 'none' }).catch((error: unknown) => error);
        expect(requests).toEqual([]);
        expect(outcome).toMatchObject({ name: 'ServerScopedTransportUnavailableError' });

        const target = captureActiveServerRuntimeTarget();
        publishActiveServerRuntimeOrigin({ target, leaseId: 'shared-loopback-lease', carrier: 'iroh', runtimeOrigin: remoteRuntimeOrigin });
        try {
            const scoped = createServerFetchAtEndpoint({
                endpointUrl: sharedLoopbackUrl, runtimeOrigin: remoteRuntimeOrigin, serverId: remote.id,
                credentials: { token: 'ssh-token' },
            });
            await expect(scoped('/v1/account/profile', undefined, { retry: 'none' })).resolves.toMatchObject({ ok: true });
            expect(requests).toEqual([{ origin: remoteRuntimeOrigin, authorization: 'Bearer ssh-token' }]);
        } finally {
            releaseActiveServerRuntimeOrigin({ target, leaseId: 'shared-loopback-lease' });
        }
    });

    it.each(['focused', 'captured route', 'address only'] as const)('signs requests to the Home this app verified at its own loopback address (%s)', async (way) => {
        const { local, remote } = await seedHomesAtSharedLoopback();
        // The Home on this computer publishes Iroh for other devices, while an app opened here reaches it directly.
        await removeServerProfile(local.id);
        const authorizations: (string | null)[] = [];
        setRuntimeFetch(async (_input, init) => {
            authorizations.push(new Headers(init?.headers).get('authorization'));
            return replyForHome(remoteIdentity);
        });
        const target = captureActiveServerRuntimeTarget();
        publishActiveServerRuntimeOrigin({ target, leaseId: 'verified-loopback', carrier: 'https', runtimeOrigin: sharedLoopbackUrl });
        // A captured route stays valid when this Home is no longer the focused one.
        if (way === 'captured route') releaseActiveServerRuntimeOrigin({ target, leaseId: 'verified-loopback' });
        try {
            const request = way === 'focused' ? serverFetch : createServerFetchAtEndpoint({
                endpointUrl: sharedLoopbackUrl, serverId: remote.id, credentials: { token: 'home-token' },
                ...(way === 'captured route' ? { runtimeOrigin: sharedLoopbackUrl } : {}),
            });
            await expect(request('/v1/account/profile', way === 'focused' ? { headers: { Authorization: 'Bearer home-token' } } : undefined, {
                retry: 'none', ...(way === 'focused' ? { includeAuth: false } : {}),
            })).resolves.toMatchObject({ ok: true });
            expect(authorizations.filter(Boolean)).toEqual(['Bearer home-token']);
        } finally {
            releaseActiveServerRuntimeOrigin({ target, leaseId: 'verified-loopback' });
        }
    });

    it('does not fetch an unfocused SSH Home feature snapshot from the shared local address', async () => {
        const { local, remote } = await seedHomesAtSharedLoopback();
        await setActiveServerId(local.id);
        const requests: string[] = [];
        setRuntimeFetch(async (input) => {
            requests.push(String(input));
            return replyForHome(localIdentity);
        });
        await expect(getServerFeaturesSnapshot({ serverId: remote.id })).resolves.toMatchObject({ status: 'error' });
        expect(requests).toEqual([]);
    });

    it.each([false, true])('keeps a direct loopback probe distinct from the focused SSH Home features (local profile removed: %s)', async (removeLocal) => {
        const { local } = await seedHomesAtSharedLoopback();
        if (removeLocal) await removeServerProfile(local.id);
        const target = captureActiveServerRuntimeTarget();
        publishActiveServerRuntimeOrigin({ target, leaseId: 'shared-loopback-features', carrier: 'iroh', runtimeOrigin: remoteRuntimeOrigin });
        setRuntimeFetch(async (input) => replyForHome(
            new URL(String(input)).origin === remoteRuntimeOrigin ? remoteIdentity : localIdentity,
        ));
        try {
            await expect(getServerFeaturesSnapshot()).resolves.toMatchObject({ status: 'ready', serverIdentityId: remoteIdentity });
            await expect(probeServerFeaturesAtUrl(sharedLoopbackUrl)).resolves.toMatchObject({
                status: 'ready', serverIdentityId: localIdentity,
            });
        } finally {
            releaseActiveServerRuntimeOrigin({ target, leaseId: 'shared-loopback-features' });
        }
    });

    it('does not coalesce outstanding feature reads for different identities at a shared address', async () => {
        const { local } = await seedHomesAtSharedLoopback();
        const target = captureActiveServerRuntimeTarget();
        publishActiveServerRuntimeOrigin({ target, leaseId: 'concurrent-loopback-features', carrier: 'iroh', runtimeOrigin: remoteRuntimeOrigin });
        const remoteStarted = createDeferred<void>();
        const remoteReply = createDeferred<Response>();
        setRuntimeFetch(async (input) => {
            if (new URL(String(input)).origin === remoteRuntimeOrigin) {
                remoteStarted.resolve();
                return await remoteReply.promise;
            }
            return replyForHome(localIdentity);
        });
        const first = getServerFeaturesSnapshot();
        try {
            await remoteStarted.promise;
            await expect(getServerFeaturesSnapshot({ serverId: local.id, timeoutMs: 1000 }))
                .resolves.toMatchObject({ status: 'ready', serverIdentityId: localIdentity });
        } finally {
            remoteReply.resolve(replyForHome(remoteIdentity));
            await first;
            releaseActiveServerRuntimeOrigin({ target, leaseId: 'concurrent-loopback-features' });
        }
        await expect(first).resolves.toMatchObject({ status: 'ready', serverIdentityId: remoteIdentity });
    });

    it('refuses a published SSH Home feature answer naming the local identity', async () => {
        await seedHomesAtSharedLoopback();
        const target = captureActiveServerRuntimeTarget();
        publishActiveServerRuntimeOrigin({ target, leaseId: 'wrong-loopback-identity', carrier: 'iroh', runtimeOrigin: remoteRuntimeOrigin });
        setRuntimeFetch(async () => replyForHome(localIdentity));
        try {
            await expect(getServerFeaturesSnapshot()).resolves.toMatchObject({ status: 'error', reason: 'identity_conflict' });
        } finally {
            releaseActiveServerRuntimeOrigin({ target, leaseId: 'wrong-loopback-identity' });
        }
    });

    it('keeps explicit first-contact HTTPS requests independent from a focused Home awaiting publication', async () => {
        const home = await adoptHomeProfile({ source: 'manual', descriptor: {
            v: 1, homeServerIdentityId: 'srv_publication_first_contact', canonicalServerUrl: 'https://other-identity.example.test',
            revision: 1, endpoints: [{ kind: 'https', url: 'https://other-ingress.example.test' }],
        } });
        await setActiveServerId(home.id, { scope: 'device' });
        const requests: string[] = [];
        setRuntimeFetch(async (input) => {
            requests.push(String(input));
            return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
        });
        const request = createServerFetchAtEndpoint({ endpointUrl: 'https://enrollment.example.test', credentials: null });
        await request('/v1/features', undefined, { includeAuth: false, retry: 'none' });
        expect(requests).toEqual(['https://enrollment.example.test/v1/features']);
    });
});
