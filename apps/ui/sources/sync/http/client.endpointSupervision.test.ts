import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { getActiveServerSnapshot, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

const token = createAccountTokenForTests('endpoint-account');
const replacementToken = createAccountTokenForTests('endpoint-replacement-account');
beforeEach(async () => {
    await upsertAndActivateServer({ serverUrl: 'https://api.example.test', name: 'Endpoint Home' });
    vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token });
});

afterEach(async () => {
    vi.useRealTimers();
    const { resetServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
    await resetServerReachabilitySupervisors();
    const { stopAllEndpointSupervisorsForTests } = await import('@/sync/runtime/connectivity/endpointSupervisorPool');
    await stopAllEndpointSupervisorsForTests();
    resetRuntimeFetch();

    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('serverFetch endpoint supervision', () => {
    it.each(['canonical', 'legacy'] as const)('suppresses stale maintenance evidence through %s HTTP after supervision restarts', async transport => {
        vi.useFakeTimers();
        const domain = createDeferred<Response>();
        setRuntimeFetch(async input => String(input).endsWith('/resource') ? domain.promise : new Response(null, { status: 200 }));
        const pool = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        const { acquireEndpointSupervisor } = await import('@/sync/runtime/connectivity/endpointSupervisorPool');
        const endpoint = await acquireEndpointSupervisor({ serverId: getActiveServerSnapshot().serverId, endpoint: 'https://api.example.test', tokenOverride: token });
        try {
            const { createServerFetchAtEndpoint } = await import('./client');
            const { runtimeFetchWithServerReachability } = await import('@/sync/runtime/connectivity/serverReachabilityRuntimeFetch');
            const pending = transport === 'canonical'
                ? createServerFetchAtEndpoint({ endpointUrl: 'https://api.example.test', credentials: { token }, superviseReachability: true })('/resource')
                : runtimeFetchWithServerReachability({ serverUrl: 'https://api.example.test', token, url: 'https://api.example.test/resource', init: {} });
            await vi.advanceTimersByTimeAsync(0);
            const previous = pool.peekServerReachabilityScope('https://api.example.test', token);
            // The selected route goes away, then its replacement starts a new supervision.
            await pool.withdrawServerReachabilityTransport('https://api.example.test', token);
            await pool.startServerReachabilitySupervisor({ serverUrl: 'https://api.example.test', token,
                runtimeOrigin: 'https://replacement-transport.example.test' });
            expect(pool.peekServerReachabilityScope('https://api.example.test', token)?.generation).not.toBe(previous?.generation);
            domain.resolve(new Response(null, { status: 503, headers: { 'Retry-After': '2' } }));
            await expect(pending).resolves.toHaveProperty('status', 503);
            expect(pool.peekServerReachabilityState('https://api.example.test', token)?.phase).toBe('online');
            expect(endpoint.supervisor.getState().phase).toBe('online');
        } finally { await endpoint.release({ immediate: true }); }
    });
    it.each(['canonical', 'legacy'] as const)('keeps unqualified service failures operation-scoped through %s HTTP', async transport => {
        vi.useFakeTimers();
        let response = new Response(null, { status: 503 });
        setRuntimeFetch(async input => String(input).endsWith('/resource') ? response : new Response(null, { status: 200 }));
        const { acquireEndpointSupervisor } = await import('@/sync/runtime/connectivity/endpointSupervisorPool');
        const { peekServerReachabilityState } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        const endpoint = await acquireEndpointSupervisor({ serverId: getActiveServerSnapshot().serverId, endpoint: 'https://api.example.test', tokenOverride: token });
        const { createServerFetchAtEndpoint } = await import('./client');
        const { runtimeFetchWithServerReachability } = await import('@/sync/runtime/connectivity/serverReachabilityRuntimeFetch');
        const request = transport === 'canonical'
            ? createServerFetchAtEndpoint({ endpointUrl: 'https://api.example.test', credentials: { token }, superviseReachability: true })
            : (path: string, init?: RequestInit) => runtimeFetchWithServerReachability({ serverUrl: 'https://api.example.test', token,
                url: `https://api.example.test${path}`, init: init ?? {} });
        try {
            for (const status of [403, 500, 503]) {
                response = new Response(null, { status });
                await expect(request('/resource')).resolves.toHaveProperty('status', status);
                expect(peekServerReachabilityState('https://api.example.test', token)?.phase).toBe('online');
                expect(endpoint.supervisor.getState().phase).toBe('online');
                await expect(request('/unrelated-write', { method: 'POST' })).resolves.toHaveProperty('status', 200);
            }
        } finally { await endpoint.release({ immediate: true }); }
    });

    it.each(['canonical', 'legacy'] as const)('publishes qualified maintenance evidence through %s HTTP', async transport => {
        vi.useFakeTimers();
        setRuntimeFetch(async input => String(input).endsWith('/resource')
            ? new Response(null, { status: 503, headers: { 'Retry-After': '2' } }) : new Response(null, { status: 200 }));
        const { acquireEndpointSupervisor } = await import('@/sync/runtime/connectivity/endpointSupervisorPool');
        const { peekServerReachabilityState } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        const endpoint = await acquireEndpointSupervisor({ serverId: getActiveServerSnapshot().serverId, endpoint: 'https://api.example.test', tokenOverride: token });
        try {
            const { createServerFetchAtEndpoint } = await import('./client');
            const { runtimeFetchWithServerReachability } = await import('@/sync/runtime/connectivity/serverReachabilityRuntimeFetch');
            const pending = transport === 'canonical'
                ? createServerFetchAtEndpoint({ endpointUrl: 'https://api.example.test', credentials: { token }, superviseReachability: true })('/resource')
                : runtimeFetchWithServerReachability({ serverUrl: 'https://api.example.test', token,
                    url: 'https://api.example.test/resource', init: {} });
            await expect(pending).resolves.toHaveProperty('status', 503);
            expect(peekServerReachabilityState('https://api.example.test', token)).toMatchObject({ phase: 'offline', nextRetryAt: Date.now() + 2000 });
            expect(endpoint.supervisor.getState().phase).toBe('offline');
        } finally { await endpoint.release({ immediate: true }); }
    });
    it('dispatches a canonically ready actual bearer even when the facade credential was rejected', async () => {
        vi.useFakeTimers();
        setRuntimeFetch(async (input, init) => String(input).endsWith('/v1/auth/ping')
            && new Headers(init?.headers).get('Authorization') === `Bearer ${replacementToken}`
            ? Response.json({ error: 'invalid_token' }, { status: 401 }) : new Response(null, { status: 200 }));
        const { acquireServerReachabilitySupervisor } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        const { acquireEndpointSupervisor } = await import('@/sync/runtime/connectivity/endpointSupervisorPool');
        const actualHome = await acquireServerReachabilitySupervisor({ serverUrl: 'https://api.example.test', token });
        const endpoint = await acquireEndpointSupervisor({ serverId: getActiveServerSnapshot().serverId, endpoint: 'https://api.example.test', tokenOverride: replacementToken });
        expect(endpoint.supervisor.getState().phase).toBe('auth_failed');
        const client = await import('./client');
        const outcome = await client.serverFetch('/v1/sessions', { headers: { Authorization: `Bearer ${token}` } }, { includeAuth: false }).catch((error: unknown) => error);
        await endpoint.release({ immediate: true });
        await actualHome.release();
        expect(outcome).toHaveProperty('status', 200);
    });

    it.each(['before', 'after'] as const)('keeps an actual bearer response scoped when the facade rebinds %s dispatch', async (rebind) => {
        vi.useFakeTimers();
        const domain = createDeferred<Response>();
        setRuntimeFetch(async (input) => String(input).endsWith('/v1/sessions') ? domain.promise : new Response(null, { status: 200 }));
        const { acquireServerReachabilitySupervisor, peekServerReachabilityScope, peekServerReachabilityState } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        const { acquireEndpointSupervisor } = await import('@/sync/runtime/connectivity/endpointSupervisorPool');
        const actualHome = await acquireServerReachabilitySupervisor({ serverUrl: 'https://api.example.test', token });
        const key = { serverId: getActiveServerSnapshot().serverId, endpoint: 'https://api.example.test' };
        const firstEndpoint = await acquireEndpointSupervisor({ ...key, tokenOverride: rebind === 'before' ? replacementToken : token });
        const client = await import('./client');
        const request = client.serverFetch('/v1/sessions', { headers: { Authorization: `Bearer ${token}` } }, { includeAuth: false });
        await vi.advanceTimersByTimeAsync(0);
        const secondEndpoint = rebind === 'after' ? await acquireEndpointSupervisor({ ...key, tokenOverride: replacementToken }) : null;
        expect(peekServerReachabilityScope('https://api.example.test', replacementToken)?.generation).toBe(peekServerReachabilityScope('https://api.example.test', token)?.generation);
        domain.resolve(Response.json({ error: 'invalid_token' }, { status: 401 }));
        await expect(request).resolves.toHaveProperty('status', 401);
        await vi.advanceTimersByTimeAsync(0);
        const actualPhase = peekServerReachabilityState('https://api.example.test', token)?.phase;
        const replacementPhase = peekServerReachabilityState('https://api.example.test', replacementToken)?.phase;
        await secondEndpoint?.release({ immediate: true });
        await firstEndpoint.release({ immediate: true });
        await actualHome.release();
        expect(replacementPhase).toBe('online');
        expect(actualPhase).toBe('auth_failed');
    });

    it.each([403, 500, 502, 503, 504])('reports domain HTTP %s through canonical Home without treating authorization as authentication', async (status) => {
        vi.useFakeTimers();
        setRuntimeFetch(async (input) => String(input).endsWith('/v1/sessions')
            ? new Response(null, { status, headers: { 'Retry-After': '2' } })
            : new Response(null, { status: 200 }));
        const { acquireEndpointSupervisor } = await import('@/sync/runtime/connectivity/endpointSupervisorPool');
        const { peekServerReachabilityState } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        const endpoint = await acquireEndpointSupervisor({ serverId: getActiveServerSnapshot().serverId, endpoint: 'https://api.example.test', tokenOverride: token });
        const client = await import('./client');
        await expect(client.serverFetch('/v1/sessions', { headers: { Authorization: `Bearer ${token}` } }, { includeAuth: false })).resolves.toHaveProperty('status', status);
        await vi.advanceTimersByTimeAsync(0);
        const state = peekServerReachabilityState('https://api.example.test', token);
        const projectedState = endpoint.supervisor.getState();
        const serviceUnavailable = status === 502 || status === 503 || status === 504;
        expect(state?.phase).toBe(serviceUnavailable ? 'offline' : 'online');
        expect(projectedState.phase).toBe(state?.phase);
        if (serviceUnavailable) expect(state?.nextRetryAt).toBe(Date.now() + 2000);
        if (status === 500) {
            // Approval execution can fail in a domain while its terminal
            // Artifact write still needs the same responding Home immediately.
            await expect(client.serverFetch('/v1/artifacts', { method: 'POST' })).resolves.toHaveProperty('status', 200);
        }
        await endpoint.release({ immediate: true });
    });

    it('keeps explicit Home restart evidence without a retry-after header', async () => {
        vi.useFakeTimers();
        setRuntimeFetch(async (input) => String(input).endsWith('/v1/sessions')
            ? new Response(null, { status: 503, headers: { 'X-Happier-Retry-Reason': 'server_restarting' } })
            : new Response(null, { status: 200 }));
        const { acquireEndpointSupervisor } = await import('@/sync/runtime/connectivity/endpointSupervisorPool');
        const { peekServerReachabilityState } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        const endpoint = await acquireEndpointSupervisor({ serverId: getActiveServerSnapshot().serverId, endpoint: 'https://api.example.test', tokenOverride: token });
        try {
            const { serverFetch } = await import('./client');
            await expect(serverFetch('/v1/sessions')).resolves.toHaveProperty('status', 503);
            await vi.advanceTimersByTimeAsync(0);
            expect(peekServerReachabilityState('https://api.example.test', token)).toMatchObject({ phase: 'offline', reason: 'server_restarting' });
        } finally { await endpoint.release({ immediate: true }); }
    });

    it('keeps the request pending under canonical offline supervision until caller cancellation', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(0);

        const client = await import('./client');
        const runtimeFetchMock = vi.fn(async (input: RequestInfo | URL) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : String(input);
            if (url.includes('/health') || url.includes('/v1/auth/ping')) {
                throw new TypeError('Network request failed');
            }
            return new Response(null, { status: 200, headers: new Headers() });
        });
        setRuntimeFetch(runtimeFetchMock);

        const { acquireEndpointSupervisor } = await import('@/sync/runtime/connectivity/endpointSupervisorPool');
        const lease = await acquireEndpointSupervisor({
            serverId: getActiveServerSnapshot().serverId,
            endpoint: 'https://api.example.test',
            tokenOverride: token,
        });

        expect(lease.supervisor.getState().phase).toBe('offline');
        const callsBefore = runtimeFetchMock.mock.calls.length;

        const cancellation = new AbortController();
        let settled = false;
        const promise = client.serverFetch('/v1/sessions', {
            signal: cancellation.signal,
            headers: {
                Authorization: `Bearer ${token}`,
            },
        }, { includeAuth: false }).finally(() => { settled = true; });
        const assertion = expect(promise).rejects.toMatchObject({
            name: 'AbortError',
        });
        await vi.advanceTimersByTimeAsync(20_000);
        expect(settled).toBe(false);
        cancellation.abort();
        await assertion;

        expect(runtimeFetchMock.mock.calls.length).toBeGreaterThanOrEqual(callsBefore);
        expect(runtimeFetchMock.mock.calls.some((call) => String(call[0]).includes('/v1/sessions'))).toBe(false);

        await lease.release({ immediate: true });
        vi.useRealTimers();
    });

    it('reports failures to the endpoint supervisor when runtimeFetch throws during an online phase', async () => {
        vi.useFakeTimers();
        let homeGone = false;
        const client = await import('./client');
        const runtimeFetchMock = vi.fn(async (input: RequestInfo | URL) => {
            const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : String(input);
            const check = url.includes('/health') || url.includes('/v1/auth/ping');
            if (check && !homeGone) return new Response(null, { status: 200, headers: new Headers() });
            // One failed request asks the Home again; only a Home that doesn't answer that is offline.
            homeGone = true;
            throw new Error(
                'Request failed: https://user:pass@api.example.test/v1/sessions?access_token=secret Authorization: Bearer very-secret-token',
            );
        });
        setRuntimeFetch(runtimeFetchMock);

        const { acquireEndpointSupervisor } = await import('@/sync/runtime/connectivity/endpointSupervisorPool');
        const lease = await acquireEndpointSupervisor({
            serverId: getActiveServerSnapshot().serverId,
            endpoint: 'https://api.example.test',
            tokenOverride: token,
        });

        expect(lease.supervisor.getState().phase).toBe('online');

        await expect(client.serverFetch('/v1/sessions', {
            headers: {
                Authorization: `Bearer ${token}`,
            },
        }, { includeAuth: false })).rejects.toThrow(
            'Request failed',
        );
        await vi.advanceTimersByTimeAsync(0);
        const { peekServerReachabilityState } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        const canonicalState = peekServerReachabilityState('https://api.example.test', token);
        expect(canonicalState?.phase).toBe('offline');
        expect(lease.supervisor.getState().phase).toBe('offline');
        const message = canonicalState?.lastErrorMessage ?? '';
        expect(lease.supervisor.getState().lastErrorMessage).toBe(message);
        expect(message).not.toContain('user:pass');
        expect(message).not.toContain('access_token=secret');
        expect(message).not.toContain('very-secret-token');
        await lease.release({ immediate: true });
    });
});
