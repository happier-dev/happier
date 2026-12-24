import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
    vi.clearAllMocks();
});

describe('serverFetch auth invalidation', () => {
    it('invalidates stored credentials when the server returns 401 for an authenticated request', async () => {
        vi.doMock('@/sync/domains/server/serverRuntime', () => ({
            getActiveServerSnapshot: () => ({
                serverId: 'server-a',
                serverUrl: 'http://localhost:3012',
                kind: 'custom',
                generation: 1,
            }),
        }));

        const invalidateCredentialsTokenForServerUrl = vi.fn(async () => true);
        vi.doMock('@/auth/storage/tokenStorage', () => ({
            TokenStorage: {
                getCredentials: vi.fn(async () => ({ token: 'token-invalid', secret: 'secret-a' })),
                invalidateCredentialsTokenForServerUrl,
            },
        }));

        const fetchMock = vi.fn(async (input: unknown) => {
            const url = String(input);
            if (url.endsWith('/health')) {
                return { ok: true, status: 200, headers: new Headers() };
            }
            if (url.endsWith('/v1/auth/ping')) {
                return { ok: true, status: 200, headers: new Headers() };
            }
            return Response.json({ error: 'Invalid token', code: 'invalid-token' }, { status: 401 });
        });
        vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

        const { serverFetch } = await import('./client');
        const resp = await serverFetch('/v1/machines');

        expect(resp.status).toBe(401);
        expect(invalidateCredentialsTokenForServerUrl).toHaveBeenCalledTimes(1);
        expect(invalidateCredentialsTokenForServerUrl).toHaveBeenCalledWith(
            'http://localhost:3012',
            'token-invalid',
            { serverId: 'server-a' },
        );
    });

    it('invalidates stored credentials when includeAuth=false but an Authorization header is present', async () => {
        vi.doMock('@/sync/domains/server/serverRuntime', () => ({
            getActiveServerSnapshot: () => ({
                serverId: 'server-a',
                serverUrl: 'http://localhost:3012',
                kind: 'custom',
                generation: 1,
            }),
        }));

        const invalidateCredentialsTokenForServerUrl = vi.fn(async () => true);
        vi.doMock('@/auth/storage/tokenStorage', () => ({
            TokenStorage: {
                getCredentials: vi.fn(async () => null),
                invalidateCredentialsTokenForServerUrl,
            },
        }));

        const fetchMock = vi.fn(async (input: unknown) => {
            const url = String(input);
            if (url.endsWith('/health')) {
                return { ok: true, status: 200, headers: new Headers() };
            }
            if (url.endsWith('/v1/auth/ping')) {
                return { ok: true, status: 200, headers: new Headers() };
            }
            return Response.json({ error: 'Invalid token', code: 'invalid-token' }, { status: 401 });
        });
        vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

        const { serverFetch } = await import('./client');
        const resp = await serverFetch('/v1/machines', {
            headers: {
                Authorization: 'Bearer token-invalid',
            },
        }, { includeAuth: false });

        expect(resp.status).toBe(401);
        expect(invalidateCredentialsTokenForServerUrl).toHaveBeenCalledTimes(1);
        expect(invalidateCredentialsTokenForServerUrl).toHaveBeenCalledWith(
            'http://localhost:3012',
            'token-invalid',
            { serverId: 'server-a' },
        );
    });

    it('retries idempotent requests once with refreshed credentials after invalidating a rejected token', async () => {
        vi.doMock('@/sync/domains/server/serverRuntime', () => ({
            getActiveServerSnapshot: () => ({
                serverId: 'server-a',
                serverUrl: 'http://localhost:3012',
                kind: 'custom',
                generation: 1,
            }),
        }));

        const invalidateCredentialsTokenForServerUrl = vi.fn(async () => true);
        const getCredentials = vi.fn(async () => ({ token: 'token-refreshed', secret: 'secret-a' }));
        vi.doMock('@/auth/storage/tokenStorage', () => ({
            TokenStorage: {
                getCredentials,
                invalidateCredentialsTokenForServerUrl,
            },
        }));

        let profileCalls = 0;
        const fetchMock = vi.fn(async (input: unknown) => {
            const url = String(input);
            if (url.endsWith('/health')) {
                return { ok: true, status: 200, headers: new Headers() };
            }
            if (url.endsWith('/v1/auth/ping')) {
                return { ok: true, status: 200, headers: new Headers() };
            }
            if (new URL(url).pathname === '/v1/account/profile') {
                const response = profileCalls === 0
                    ? Response.json({ error: 'Invalid token', code: 'invalid-token' }, { status: 401 })
                    : { ok: true, status: 200, headers: new Headers() };
                profileCalls += 1;
                return response;
            }
            return { ok: true, status: 200, headers: new Headers() };
        });
        vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

        const { serverFetch } = await import('./client');
        const resp = await serverFetch('/v1/account/profile', {
            method: 'GET',
            headers: {
                Authorization: 'Bearer token-invalid',
            },
        }, { includeAuth: false });

        expect(resp.status).toBe(200);
        expect(invalidateCredentialsTokenForServerUrl).toHaveBeenCalledTimes(1);
        expect(invalidateCredentialsTokenForServerUrl).toHaveBeenCalledWith(
            'http://localhost:3012',
            'token-invalid',
            { serverId: 'server-a' },
        );
        expect(getCredentials).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls.filter(([input]) => new URL(String(input)).pathname === '/v1/account/profile')).toHaveLength(2);
    });

    it.each([
        { reason: 'an internal fault of the Home', body: JSON.stringify({ error: 'Authentication failed' }), rejected: false },
        { reason: 'a proxy in front of the Home', body: '<html>401</html>', rejected: false },
        { reason: 'a deleted Account', body: JSON.stringify({ error: 'Invalid token', code: 'account-not-found' }), rejected: true },
        { reason: 'a Home older than refusal codes', body: JSON.stringify({ error: 'Invalid token' }), rejected: true },
    ])('removes the saved sign-in and its key only when the Home rejected it: $reason', async ({ body, rejected }) => {
        vi.doMock('@/sync/domains/server/serverRuntime', () => ({
            getActiveServerSnapshot: () => ({
                serverId: 'server-a',
                serverUrl: 'http://localhost:3012',
                kind: 'custom',
                generation: 1,
            }),
        }));
        const invalidateCredentialsTokenForServerUrl = vi.fn(async () => true);
        vi.doMock('@/auth/storage/tokenStorage', () => ({
            TokenStorage: {
                getCredentials: vi.fn(async () => ({ token: 'token-a', secret: 'secret-a' })),
                invalidateCredentialsTokenForServerUrl,
            },
        }));
        vi.stubGlobal('fetch', vi.fn(async (input: unknown) => new URL(String(input)).pathname === '/v1/machines'
            ? new Response(body, { status: 401 })
            : new Response(null, { status: 200 })) as unknown as typeof fetch);

        const { serverFetch } = await import('./client');
        const response = await serverFetch('/v1/machines');

        expect(response.status).toBe(401);
        expect(await response.text()).toBe(body);
        expect(invalidateCredentialsTokenForServerUrl).toHaveBeenCalledTimes(rejected ? 1 : 0);
    });
});
