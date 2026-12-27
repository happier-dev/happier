import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { GSC_OAUTH_TOKEN_URL } from '@/app/growth/gscOAuth';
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
