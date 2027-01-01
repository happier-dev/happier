import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IrohError } from '@happier-dev/iroh-native';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createSocketIoBoundaryStub, resolveSocketIoBoundaryHomeUrl } from '@/dev/testkit/mocks/socketIo';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createMachineReadBatchResponseFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createDeferred } from '@/dev/testkit';
import {
    adoptHomeProfile,
    getActiveServerSnapshot,
    resetServerProfilesRuntimeForTests,
    setActiveServerId,
    upsertServerProfile,
} from '@/sync/domains/server/serverProfiles';
import { requestPeerRouteGrantV2 } from '@/sync/domains/machines/peer/mediation/stream/productionRouteHttp';
import { resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import {
    peekServerReachabilityState,
    resetServerReachabilitySupervisors,
    setServerReachabilityNetworkAllowed,
} from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { disposeIrohHomeTunnelRuntime, getIrohHomeTunnelRuntime } from '@/sync/runtime/nativeIrohTunnels/runtime';
import type { IrohNativeLifecycleModule } from '@/sync/runtime/nativeIrohTunnels/supervisor';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { createServerRequestWithServerScope } from './createServerRequestWithServerScope';
import { resetSessionByIdHttpReadsForTests } from '@/sync/engine/sessions/sessionByIdHttp';
import { resolveServerAccountRequestContext, ServerScopedTransportUnavailableError } from './resolveServerAccountRequestContext';
import { machineRpcWithServerScope } from './serverScopedMachineRpc';
import { resetScopedMachineTransportCacheForTests } from './serverScopedRpcPool';
import { serverScopedRpcSocketPool } from './serverScopedRpcSocketPool';
import { sessionRpcWithServerScope } from './serverScopedSessionRpc';
import { sessionArchiveWithServerScope } from '@/sync/ops/sessions';
import { archiveSessionWithPendingState, isSessionArchivePending } from '@/components/sessions/sessionStopArchiveFlow';
import { storage } from '@/sync/domains/state/storage';
import { getAppliedActiveServerSnapshot, publishAppliedActiveServerSnapshot } from '../appliedActiveServerRuntime';

/**
 * Composed transport authority gate: a non-focused Iroh-only Home must serve scoped
 * HTTP and Socket.IO/RPC through its verified loopback runtime origin while stable
 * identity, auth audience, and reachability stay keyed by the canonical Home URL.
 * Fail-closed Iroh verification failures never degrade to another carrier; pure
 * availability failures may fall back only to a descriptor-proven HTTPS endpoint.
 */

const TOKEN_B = `hdr.${btoa(JSON.stringify({ sub: 'account-b' }))}.sig`;
const HOME_B_ID = 'srv_home_b';
const HOME_B_URL = 'http://127.0.0.1:3010';
const IROH_ENDPOINT_ID = 'b'.repeat(64);
const LEASE_RUNTIME_ORIGIN = 'http://127.0.0.1:43111';
const HTTPS_RUNTIME_ORIGIN = 'https://home-b.example.test/api';
const ioSpy = vi.hoisted(() => vi.fn());

// Socket.IO is the external network boundary; scoped transport and pool custody stay real.
vi.mock('socket.io-client', () => ({ io: (...args: unknown[]) => ioSpy(...args) }));

function nativeLease() {
    return {
        leaseId: 'lease-home-b', homeServerIdentityId: HOME_B_ID, homeEndpointId: IROH_ENDPOINT_ID,
        runtimeOrigin: LEASE_RUNTIME_ORIGIN, carrier: 'iroh' as const, observedPath: 'direct' as const, startedAtMs: 1,
    };
}

const ensureHomeTunnel = vi.fn<IrohNativeLifecycleModule['ensureHomeTunnel']>();
const releaseHomeTunnel = vi.fn<IrohNativeLifecycleModule['releaseHomeTunnel']>();
const operationFetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const httpRequests: Array<{ url: string; authorization: string | null }> = [];
/** Who answers at each address, as the public features read names it. */
const homeIdentityByOrigin = new Map<string, string>();

function jsonResponse(value: unknown): Response {
    return new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

async function prepareHome(httpsEndpoint?: string): Promise<void> {
    await adoptHomeProfile({ source: 'qr', descriptor: {
        v: 1, homeServerIdentityId: HOME_B_ID, canonicalServerUrl: HOME_B_URL, revision: 3,
        endpoints: [
            { kind: 'iroh', endpointId: IROH_ENDPOINT_ID, relayUrls: ['https://relay.example.test'] },
            ...(httpsEndpoint ? [{ kind: 'https' as const, url: httpsEndpoint }] : []),
        ],
    } });
    // Real credential ownership/read/write/classification over the harness's OS storage boundaries.
    expect(await TokenStorage.setCredentialsForServerUrl(HOME_B_URL, { serverId: HOME_B_ID }, { token: TOKEN_B })).toBe(true);
    expect(getActiveServerSnapshot().serverUrl).toBe('https://home-a.example.test');
}

function expectHomeAudience(): void {
    expect(httpRequests).toContainEqual({ url: `${LEASE_RUNTIME_ORIGIN}/v1/auth/ping`, authorization: `Bearer ${TOKEN_B}` });
    expect(httpRequests.map(({ url }) => url)).toContain(`${LEASE_RUNTIME_ORIGIN}/v1/features`);
    expect(httpRequests.every(({ url }) => !url.startsWith(HOME_B_URL))).toBe(true);
}

describe('scoped transport authority for non-focused Iroh Homes', () => {
    const previousScope = process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;

    beforeEach(async () => {
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = `iroh_${crypto.randomUUID()}`;
        resetServerProfilesRuntimeForTests();
        resetServerFeaturesClientForTests();
        resetSessionByIdHttpReadsForTests();
        resetScopedMachineTransportCacheForTests();
        setServerReachabilityNetworkAllowed(true);
        ensureHomeTunnel.mockReset();
        ensureHomeTunnel.mockResolvedValue(nativeLease());
        releaseHomeTunnel.mockReset();
        releaseHomeTunnel.mockResolvedValue(undefined);
        operationFetch.mockReset();
        operationFetch.mockImplementation(async (url) => { throw new Error(`Unexpected Home operation: ${url}`); });
        ioSpy.mockReset();
        httpRequests.length = 0;
        homeIdentityByOrigin.clear();
        homeIdentityByOrigin.set(LEASE_RUNTIME_ORIGIN, HOME_B_ID);
        // HTTP is external. Native adapter, probes, identity checks and reachability remain real.
        setRuntimeFetch(async (input, init) => {
            const url = String(input);
            httpRequests.push({ url, authorization: new Headers(init?.headers).get('Authorization') });
            for (const [origin, serverIdentityId] of homeIdentityByOrigin) {
                if (url === `${origin}/health` || url === `${origin}/v1/auth/ping`) return jsonResponse({});
                if (url === `${origin}/v1/features`) {
                    return jsonResponse({ features: {}, capabilities: { serverIdentity: { serverIdentityId } } });
                }
            }
            return await operationFetch(url, init);
        });
        getIrohHomeTunnelRuntime({ native: { ensureHomeTunnel, releaseHomeTunnel } });
        const focused = await upsertServerProfile({ serverUrl: 'https://home-a.example.test', name: 'Home A' });
        await setActiveServerId(focused.id);
    });

    afterEach(async () => {
        // Drain the physical socket's transferred carrier custody before disposing the native owner.
        await serverScopedRpcSocketPool.stopAll();
        await disposeIrohHomeTunnelRuntime();
        await resetServerReachabilitySupervisors();
        resetSessionByIdHttpReadsForTests();
        resetScopedMachineTransportCacheForTests();
        resetServerFeaturesClientForTests();
        resetServerProfilesRuntimeForTests();
        resetRuntimeFetch();
        if (previousScope === undefined) delete process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
        else process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = previousScope;
    });

    it('resolves the scoped context with a verified Iroh runtime origin and release ownership', async () => {
        await prepareHome();
        const context = await resolveServerAccountRequestContext({ serverId: HOME_B_ID });
        expect(context.scope).toBe('scoped');
        if (context.scope !== 'scoped') throw new Error('expected scoped context');
        expect(context.targetServerId).toBe(HOME_B_ID);
        expect(context.targetServerUrl).toBe(HOME_B_URL);
        expect(context.targetAccountId).toBe('account-b');
        expect(context.encryption).toBeNull();
        expect(ensureHomeTunnel).toHaveBeenCalledWith({
            homeServerIdentityId: HOME_B_ID, endpointId: IROH_ENDPOINT_ID,
            policy: 'automatic', relayUrls: ['https://relay.example.test'], directAddresses: undefined,
        });
        expect(context.runtimeOrigin).toBe(LEASE_RUNTIME_ORIGIN);
        expect(context.carrier).toBe('iroh');
        expectHomeAudience();
        await Promise.all([context.release?.(), context.release?.()]);
        expect(releaseHomeTunnel).toHaveBeenCalledTimes(1);
    });

    it('fails closed when Iroh verification rejects the Home identity', async () => {
        await prepareHome();
        ensureHomeTunnel.mockResolvedValue({ ...nativeLease(), homeServerIdentityId: 'srv_wrong_home' });
        await expect(resolveServerAccountRequestContext({ serverId: HOME_B_ID }))
            .rejects.toMatchObject({ name: 'IrohError', code: 'identity_mismatch' });
        expect(httpRequests).toEqual([]);
        expect(releaseHomeTunnel).toHaveBeenCalledWith('lease-home-b');
    });

    it('reports typed transport unavailability when pure Iroh unavailability has no independent HTTPS ingress', async () => {
        await prepareHome();
        ensureHomeTunnel.mockRejectedValue(new IrohError('unavailable', 'Native transport unavailable'));
        await expect(resolveServerAccountRequestContext({ serverId: HOME_B_ID }))
            .rejects.toBeInstanceOf(ServerScopedTransportUnavailableError);
        expect(httpRequests).toEqual([]);
    });

    it('falls back to a descriptor-proven independent HTTPS endpoint after pure Iroh unavailability', async () => {
        await prepareHome(' HTTPS://Home-B.Example.test:443/api/// ');
        homeIdentityByOrigin.set(HTTPS_RUNTIME_ORIGIN, HOME_B_ID);
        ensureHomeTunnel.mockRejectedValue(new IrohError('unavailable', 'Native transport unavailable'));
        const context = await resolveServerAccountRequestContext({ serverId: HOME_B_ID });
        if (context.scope !== 'scoped') throw new Error('expected scoped context');
        expect(context.targetServerUrl).toBe(HOME_B_URL);
        expect(context.targetAccountId).toBe('account-b');
        expect(context.runtimeOrigin).toBe(HTTPS_RUNTIME_ORIGIN);
        expect(context.carrier).toBe('https');
        // The address had to name the saved Home before it was used.
        expect(httpRequests.map(({ url }) => url)).toContain(`${HTTPS_RUNTIME_ORIGIN}/v1/features`);
        await context.release?.();
        expect(releaseHomeTunnel).not.toHaveBeenCalled();
    });

    it('refuses the independent HTTPS endpoint when another Home answers there', async () => {
        await prepareHome(HTTPS_RUNTIME_ORIGIN);
        homeIdentityByOrigin.set(HTTPS_RUNTIME_ORIGIN, 'srv_wrong_home');
        ensureHomeTunnel.mockRejectedValue(new IrohError('unavailable', 'Native transport unavailable'));
        await expect(resolveServerAccountRequestContext({ serverId: HOME_B_ID })).rejects.toMatchObject({ code: 'identity_mismatch' });
        expect(operationFetch).not.toHaveBeenCalled();
    });

    it('serves scoped session RPC for a non-focused Iroh-only Home through the verified loopback origin', async () => {
        await prepareHome();
        const sessionBoundary = createSessionReadBatchHttpBoundary(request => {
            if (request.path === '/v2/sessions/session-1') return jsonResponse({ session: {
                id: 'session-1', seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
                archivedAt: null, metadata: 'metadata', metadataVersion: 1, agentState: null,
                agentStateVersion: 0, pendingCount: 0, pendingVersion: 0, encryptionMode: 'plain', dataEncryptionKey: null,
            } });
            return undefined;
        });
        operationFetch.mockImplementation(async (url, init) => {
            const target = new URL(url);
            const response = await sessionBoundary.handle({ home: HOME_B_ID, accountId: 'account-b',
                url: target, path: target.pathname, method: init?.method ?? 'GET', headers: new Headers(init?.headers),
                signal: init?.signal, body: init?.body ? JSON.parse(String(init.body)) : undefined });
            if (!response) throw new Error(`Unexpected session request: ${url}`);
            return response;
        });
        const { socket } = createSocketIoBoundaryStub();
        socket.emitWithAck.mockResolvedValue({ ok: true, result: { watched: true } });
        ioSpy.mockReturnValue(socket);
        await expect(sessionRpcWithServerScope({
            sessionId: 'session-1', serverId: HOME_B_ID, method: 'session.permission.remote.grants.list',
            payload: { sessionId: 'session-1' }, timeoutMs: 5_000,
        })).resolves.toEqual({ watched: true });
        expectHomeAudience();
        expect(ioSpy).toHaveBeenCalledTimes(1);
        expect(resolveSocketIoBoundaryHomeUrl(String(ioSpy.mock.calls[0]?.[0]))).toBe(LEASE_RUNTIME_ORIGIN);
        expect(peekServerReachabilityState(HOME_B_URL)?.phase).toBe('online');
        // Logical RPC completion leaves the pooled physical socket's native carrier alive.
        expect(releaseHomeTunnel).not.toHaveBeenCalled();
        await serverScopedRpcSocketPool.stopAll();
        expect(socket.connected).toBe(false);
        expect(releaseHomeTunnel).toHaveBeenCalledTimes(1);
    });

    it('serves scoped HTTP for a non-focused Iroh-only Home through the verified loopback origin', async () => {
        await prepareHome();
        const entered = createDeferred<void>();
        const releaseBody = createDeferred<void>();
        const sourceResponse = new Response(new ReadableStream<Uint8Array>({ async start(body) {
            body.enqueue(new TextEncoder().encode('{"ok":'));
            await releaseBody.promise;
            body.enqueue(new TextEncoder().encode('true}'));
            body.close();
        } }), { headers: { 'Content-Type': 'application/json' } });
        operationFetch.mockImplementation(async (url) => {
            if (url === `${LEASE_RUNTIME_ORIGIN}/v1/example`) { entered.resolve(); return sourceResponse; }
            throw new Error(`Unexpected scoped HTTP request: ${url}`);
        });
        const request = createServerRequestWithServerScope({
            serverId: HOME_B_ID, activeRequest: async () => { throw new Error('non-focused HTTP must not use active request'); },
        });
        let settled = false;
        const pending = request('/v1/example', { method: 'GET' }).finally(() => { settled = true; });
        try {
            await entered.promise;
            expect(settled).toBe(false);
            expect(releaseHomeTunnel).not.toHaveBeenCalled();
            releaseBody.resolve();
            const response = await pending;
            expect(response.status).toBe(200);
            await expect(response.json()).resolves.toEqual({ ok: true });
        } finally { releaseBody.resolve(); await pending; }
        expectHomeAudience();
        expect(httpRequests).toContainEqual({ url: `${LEASE_RUNTIME_ORIGIN}/v1/example`, authorization: `Bearer ${TOKEN_B}` });
        expect(releaseHomeTunnel).toHaveBeenCalledTimes(1);
    });

    it('mints a peer-route grant for a non-focused Iroh-only Home through the verified loopback origin', async () => {
        await prepareHome();
        const clientEndpointId = 'a'.repeat(64);
        const machineEndpointId = 'b'.repeat(64);
        const ephemeralPublicKeyBase64Url = Buffer.from(new Uint8Array(1952).fill(7)).toString('base64url');
        operationFetch.mockImplementation(async (url, init) => {
            if (url !== `${LEASE_RUNTIME_ORIGIN}/v1/machines/peer/mediation/route-grants`) throw new Error(`Unexpected grant request: ${url}`);
            expect(init?.method).toBe('POST');
            expect(JSON.parse(String(init?.body))).toMatchObject({ ephemeralPublicKeyBase64Url, machineId: 'machine-b', endpointFingerprint: machineEndpointId });
            return jsonResponse({ ok: true, grant: {
                payload: {
                    v: 2, grantId: 'grant-v2', accountId: 'account-b', machineId: 'machine-b',
                    flowKind: 'bounded_transfer', routeKind: 'iroh_peer', scope: { kind: 'bounded_transfer', mode: 'carrier' },
                    iat: 1_000, exp: 301_000, aud: 'happier-daemon-route-grant', endpointFingerprint: machineEndpointId,
                    proofKind: 'ephemeral_ml_dsa_65', ephemeralPublicKeyBase64Url,
                    iroh: {
                        initiator: { kind: 'account_client', endpointId: clientEndpointId },
                        target: { machineId: 'machine-b', endpointId: machineEndpointId }, operationKind: 'finite_transfer',
                    },
                },
                signature: { keyId: 'key-1', alg: 'ml-dsa-65', valueBase64Url: Buffer.from(new Uint8Array(3309).fill(4)).toString('base64url') },
            } });
        });
        const result = await requestPeerRouteGrantV2({
            authority: { request: createServerRequestWithServerScope({
                serverId: HOME_B_ID, activeRequest: async () => { throw new Error('non-focused grant must not use active request'); },
            }) },
            request: {
                v: 2, kind: 'ephemeral_ml_dsa_65', ephemeralPublicKeyBase64Url, machineId: 'machine-b',
                flowKind: 'bounded_transfer', routeKind: 'iroh_peer', endpointFingerprint: machineEndpointId,
                ttlMs: 300_000, scope: { kind: 'bounded_transfer', mode: 'carrier' },
                iroh: {
                    initiator: { kind: 'account_client', endpointId: clientEndpointId },
                    target: { machineId: 'machine-b', endpointId: machineEndpointId }, operationKind: 'finite_transfer',
                },
            }, timeoutMs: 5_000,
        });
        expect(result).toMatchObject({ ok: true, value: { payload: { grantId: 'grant-v2', accountId: 'account-b', ephemeralPublicKeyBase64Url } } });
        expectHomeAudience();
        expect(httpRequests).toContainEqual({ url: `${LEASE_RUNTIME_ORIGIN}/v1/machines/peer/mediation/route-grants`, authorization: `Bearer ${TOKEN_B}` });
        expect(releaseHomeTunnel).toHaveBeenCalledTimes(1);
    });

    it('does not issue a machine RPC when content preparation fails and releases carrier custody', async () => {
        await prepareHome();
        const { socket } = createSocketIoBoundaryStub();
        ioSpy.mockReturnValue(socket);
        operationFetch.mockImplementation(async (url, init) => {
            if (url === `${LEASE_RUNTIME_ORIGIN}/v1/machines/read-batch` && init?.method === 'POST') return createMachineReadBatchResponseFixture(init.body, () => null);
            if (url === `${LEASE_RUNTIME_ORIGIN}/v1/machines/machine-1`) return jsonResponse({ machine: null });
            throw new Error(`Unexpected machine request: ${url}`);
        });
        const onIssued = vi.fn();
        await expect(machineRpcWithServerScope({
            serverId: HOME_B_ID, machineId: 'machine-1', method: 'machine.test', payload: {}, timeoutMs: 5_000, onIssued,
        })).rejects.toMatchObject({ rpcErrorCode: RPC_ERROR_CODES.FORBIDDEN });
        expectHomeAudience();
        expect(onIssued).not.toHaveBeenCalled();
        expect(socket.emitWithAck).not.toHaveBeenCalled();
        // Machine content and socket readiness prepare in parallel. No RPC is
        // issued; the physical pool remains the owner of a transferred lease.
        await serverScopedRpcSocketPool.stopAll();
        expect(releaseHomeTunnel).toHaveBeenCalledTimes(1);
    });

    it('releases the Iroh lease when the caller aborts during scoped context acquisition', async () => {
        await prepareHome();
        const controller = new AbortController();
        let allocationEntered!: () => void;
        const entered = new Promise<void>((resolve) => { allocationEntered = resolve; });
        let completeAllocation!: (lease: ReturnType<typeof nativeLease>) => void;
        const allocated = new Promise<ReturnType<typeof nativeLease>>((resolve) => { completeAllocation = resolve; });
        let released!: () => void;
        const releaseCompleted = new Promise<void>((resolve) => { released = resolve; });
        ensureHomeTunnel.mockImplementation(async () => { allocationEntered(); return await allocated; });
        releaseHomeTunnel.mockImplementation(async () => { released(); });
        const onIssued = vi.fn();
        const request = machineRpcWithServerScope({
            serverId: HOME_B_ID, machineId: 'machine-1', method: 'machine.test', payload: {}, timeoutMs: 5_000,
            signal: controller.signal, onIssued,
        });
        const rejection = expect(request).rejects.toMatchObject({ name: 'AbortError', code: 'MACHINE_RPC_ABORTED' });
        await entered;
        controller.abort();
        completeAllocation(nativeLease());
        await rejection;
        // The caller fence can settle first; the real late context still must release its native lease.
        await releaseCompleted;
        expectHomeAudience();
        expect(ioSpy).not.toHaveBeenCalled();
        expect(onIssued).not.toHaveBeenCalled();
        expect(releaseHomeTunnel).toHaveBeenCalledTimes(1);
    });

    it('releases the Iroh lease returned after a Session Watch cancels discovery', async () => {
        await prepareHome();
        const controller = new AbortController();
        const entered = createDeferred<void>();
        const allocated = createDeferred<ReturnType<typeof nativeLease>>();
        ensureHomeTunnel.mockImplementation(async () => { entered.resolve(); return await allocated.promise; });
        const onIssued = vi.fn();
        const request = sessionRpcWithServerScope({
            sessionId: 'session-watch', serverId: HOME_B_ID, method: 'session.test', payload: {},
            signal: controller.signal, onIssued,
        }).catch((error: unknown) => error);
        let outcome: unknown;
        void request.then(value => { outcome = value; });
        try {
            await entered.promise;
            controller.abort();
            await vi.waitFor(() => expect(outcome).toMatchObject({ name: 'AbortError', code: 'SOCKET_RPC_ABORTED' }));
        } finally {
            allocated.resolve(nativeLease());
            await request;
            await vi.waitFor(() => expect(releaseHomeTunnel).toHaveBeenCalledTimes(1));
        }
        expect(ioSpy).not.toHaveBeenCalled();
        expect(onIssued).not.toHaveBeenCalled();
    });

    it('settles archive admission at its deadline while native Iroh acquisition is still pending', async () => {
        await prepareHome();
        let allocationEntered!: () => void;
        const entered = new Promise<void>((resolve) => { allocationEntered = resolve; });
        let completeAllocation!: (lease: ReturnType<typeof nativeLease>) => void;
        const allocated = new Promise<ReturnType<typeof nativeLease>>((resolve) => { completeAllocation = resolve; });
        let released!: () => void;
        const releaseCompleted = new Promise<void>((resolve) => { released = resolve; });
        ensureHomeTunnel.mockImplementation(async () => { allocationEntered(); return await allocated; });
        releaseHomeTunnel.mockImplementation(async () => { released(); });
        const address = { serverId: HOME_B_ID, sessionId: 'session-archive-native' };
        let settled = false;
        vi.useFakeTimers();
        const pending = archiveSessionWithPendingState(address, () => sessionArchiveWithServerScope(address.sessionId, {
            serverId: address.serverId,
        })).then((result) => { settled = true; return result; });
        try {
            await entered;
            expect(isSessionArchivePending(address)).toBe(true);
            await vi.advanceTimersByTimeAsync(75_000);
            expect(settled).toBe(true);
            await expect(pending).resolves.toEqual({ success: false, code: 'session_archive_timeout' });
            expect(isSessionArchivePending(address)).toBe(false);
            expect(operationFetch).not.toHaveBeenCalled();
        } finally {
            // The shared native dial is not cancelled globally. Its eventual
            // context must still return its lease after this caller has left.
            completeAllocation(nativeLease());
            await pending;
            await releaseCompleted;
            vi.useRealTimers();
        }
        expect(releaseHomeTunnel).toHaveBeenCalledTimes(1);
        expect(operationFetch).not.toHaveBeenCalled();
    });

    it('does not acquire a native carrier for an already cancelled context', async () => {
        await prepareHome();
        const controller = new AbortController();
        const reason = new Error('Caller left the operation');
        controller.abort(reason);
        await expect(resolveServerAccountRequestContext({ serverId: HOME_B_ID, signal: controller.signal }))
            .rejects.toBe(reason);
        expect(ensureHomeTunnel).not.toHaveBeenCalled();
        expect(httpRequests).toEqual([]);
    });

    it('releases the Iroh lease returned after the Machine RPC setup deadline', async () => {
        await prepareHome();
        const entered = createDeferred<void>();
        const allocated = createDeferred<ReturnType<typeof nativeLease>>();
        ensureHomeTunnel.mockImplementation(async () => { entered.resolve(); return await allocated.promise; });
        const onIssued = vi.fn();
        vi.useFakeTimers();
        try {
            const request = machineRpcWithServerScope({
                serverId: HOME_B_ID, machineId: 'machine-1', method: 'machine.test', payload: {}, timeoutMs: 5_000, onIssued,
            });
            const rejection = expect(request).rejects.toMatchObject({ code: 'MACHINE_RPC_TIMEOUT', timeoutMs: 5_000 });
            await entered.promise;
            await vi.advanceTimersByTimeAsync(5_000);
            await rejection;
            allocated.resolve(nativeLease());
            await vi.waitFor(() => expect(releaseHomeTunnel).toHaveBeenCalledTimes(1));
            expect(ioSpy).not.toHaveBeenCalled();
            expect(onIssued).not.toHaveBeenCalled();
        } finally {
            allocated.resolve(nativeLease());
            vi.useRealTimers();
        }
    });

    it('reports a late native carrier release failure after caller cancellation', async () => {
        await prepareHome();
        let allocationEntered!: () => void;
        const entered = new Promise<void>((resolve) => { allocationEntered = resolve; });
        let completeAllocation!: (lease: ReturnType<typeof nativeLease>) => void;
        const allocated = new Promise<ReturnType<typeof nativeLease>>((resolve) => { completeAllocation = resolve; });
        ensureHomeTunnel.mockImplementation(async () => { allocationEntered(); return await allocated; });
        releaseHomeTunnel.mockRejectedValueOnce(new Error('Native carrier release failed'));
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const controller = new AbortController();
        const reason = new Error('Caller left the operation');
        const pending = resolveServerAccountRequestContext({ serverId: HOME_B_ID, signal: controller.signal });
        const outcome = expect(pending).rejects.toBe(reason);
        try {
            await entered;
            controller.abort(reason);
            await outcome;
            completeAllocation(nativeLease());
            await vi.waitFor(() => expect(warning).toHaveBeenCalled());
            // The warning is observable without publishing native errors,
            // which may contain private endpoint or credential information.
            expect(warning).toHaveBeenCalledWith(expect.any(String));
            expect(operationFetch).not.toHaveBeenCalled();
        } finally {
            completeAllocation(nativeLease());
            await pending.catch(() => undefined);
            warning.mockRestore();
        }
    });

    it.each(['focused', 'remote'] as const)('settles a cancelled %s context before a native dial rejects late', async (focus) => {
        await prepareHome();
        const previousApplied = getAppliedActiveServerSnapshot();
        if (focus === 'focused') {
            storage.getState().resetEndpointConnectivity();
            publishAppliedActiveServerSnapshot({ serverId: HOME_B_ID, serverUrl: HOME_B_URL, generation: previousApplied.generation + 1 }, false);
        }
        const controller = new AbortController();
        const reason = new Error('Caller left the operation');
        let allocationEntered!: () => void;
        const entered = new Promise<void>((resolve) => { allocationEntered = resolve; });
        let failAllocation!: (error: Error) => void;
        const allocated = new Promise<ReturnType<typeof nativeLease>>((_, reject) => { failAllocation = reject; });
        ensureHomeTunnel.mockImplementation(async () => { allocationEntered(); return await allocated; });
        const pending = resolveServerAccountRequestContext({ serverId: HOME_B_ID, preferScoped: true, signal: controller.signal });
        const outcome = expect(pending).rejects.toBe(reason);
        try {
            await entered;
            controller.abort(reason);
            await outcome;
        } finally {
            // The late rejection remains observed by context settlement rather
            // than becoming an unhandled rejection after caller cancellation.
            failAllocation(new IrohError('unavailable', 'Late native dial failure'));
            await allocated.catch(() => undefined);
            publishAppliedActiveServerSnapshot(previousApplied, false);
        }
        expect(operationFetch).not.toHaveBeenCalled();
        expect(releaseHomeTunnel).not.toHaveBeenCalled();
    });
});
