import { randomUUID } from 'node:crypto';
import { HAPPIER_CLOUD_ORIGIN } from '@happier-dev/cli-common/happierCloud';
import { gscServiceRef } from '@happier-dev/plugins-seo/identity';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { GSC_OAUTH_SCOPE, GSC_OAUTH_TOKEN_URL } from '@/app/growth/gscOAuth';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { registerGscOAuthRoutes } from './registerGscOAuthRoutes';

let harness: LightSqliteHarness;
beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'gsc-oauth-routes-',
    initAuth: false, initEncrypt: false, initFiles: false }); }, 120_000);
afterEach(() => { vi.unstubAllGlobals(); });
afterAll(async () => { await harness.close(); });

it('stops the held Google exchange when the caller leaves', async () => {
    const client = { clientId: 'home-web', clientSecret: 'test-only' };
    harness.resetEnv({ HAPPIER_GSC_OAUTH_WEB_CLIENT: JSON.stringify(client) });
    const requestHome = globalThis.fetch;
    let googleSignal: AbortSignal | null | undefined;
    vi.stubGlobal('fetch', vi.fn(async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
        expect(String(url)).toBe(GSC_OAUTH_TOKEN_URL);
        googleSignal = init?.signal;
        return await new Promise<Response>((resolve, reject) => {
            const release = setTimeout(() => resolve(new Response(null, { status: 503 })), 5_000);
            googleSignal?.addEventListener('abort', () => { clearTimeout(release); reject(googleSignal?.reason); }, { once: true });
        });
    }));
    await withAuthenticatedTestApp(registerGscOAuthRoutes, async app => {
        const home = await app.listen({ host: '127.0.0.1', port: 0 });
        const caller = new AbortController();
        const answer = requestHome(`${home}/v1/connect/qualified/oauth/token`, { method: 'POST', signal: caller.signal,
            headers: { 'content-type': 'application/json', 'x-test-user-id': randomUUID() },
            body: JSON.stringify({ service: { pluginId: 'happier.seo', localId: 'gsc' }, modeId: 'oauth', clientId: client.clientId,
                grant: { kind: 'refreshToken', refreshToken: 'test-refresh' } }) });
        const left = expect(answer).rejects.toThrow();
        await vi.waitFor(() => expect(globalThis.fetch).toHaveBeenCalledOnce());
        expect(googleSignal?.aborted).not.toBe(true);
        caller.abort();
        await left;
        await vi.waitFor(() => expect(googleSignal?.aborted).toBe(true));
    });
});

it.each([HAPPIER_CLOUD_ORIGIN, 'https://api-alpha.happier.dev'])(
    'keeps Google OAuth grants at the owner’s Home when the deployment is %s', async cloud => {
        const client = { clientId: 'home-web', clientSecret: 'test-only' };
        const { id } = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'e2ee' } });
        const google = vi.fn(async () => Response.json({
            access_token: 'google-access', token_type: 'Bearer', expires_in: 3600,
            scope: GSC_OAUTH_SCOPE, refresh_token: 'google-refresh',
        }));
        vi.stubGlobal('fetch', google);
        const grants = [
            { kind: 'authorizationCode', code: 'google-code', verifier: 'test-verifier', redirectUri: 'https://own.example/return' },
            { kind: 'refreshToken', refreshToken: 'retained-refresh' },
        ];
        const env = { HAPPIER_GSC_OAUTH_WEB_CLIENT: JSON.stringify(client) };
        const exchange = async (expected: 'accepted' | 'refused') =>
            await withAuthenticatedTestApp(registerGscOAuthRoutes, async app => {
                for (const grant of grants) {
                    const response = await app.inject({
                        method: 'POST', url: '/v1/connect/qualified/oauth/token', headers: { 'x-test-user-id': id },
                        payload: { service: gscServiceRef, modeId: 'oauth', clientId: client.clientId, grant },
                    });
                    if (expected === 'accepted') {
                        expect(response.statusCode).toBe(200);
                        expect(response.json()).toMatchObject({ accessToken: 'google-access', refreshToken: 'google-refresh' });
                    } else {
                        expect.soft(response.statusCode).toBe(503);
                        expect.soft(response.json()).toEqual({ error: 'broker_operation_unavailable' });
                    }
                }
            });
        for (const broker of [undefined, 'https://broker.example.test']) {
            harness.resetEnv({ ...env, HAPPIER_CANONICAL_SERVER_URL: 'https://own.example',
                HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: broker });
            await exchange('accepted');
        }
        expect(google).toHaveBeenCalledTimes(4);
        google.mockClear();

        harness.resetEnv({ ...env, HAPPIER_CANONICAL_SERVER_URL: 'https://own.example',
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: 'https://broker.example.test',
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: 'configured-Broker-token' });
        await exchange('accepted');
        expect(google).toHaveBeenCalledTimes(2);
        google.mockClear();

        harness.resetEnv({ ...env, HAPPIER_CANONICAL_SERVER_URL: cloud });
        await exchange('refused');
        expect(google).not.toHaveBeenCalled();
    },
);
