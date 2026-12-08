import { describe, expect, it, vi } from 'vitest';

import { exchangeGscOAuthGrant } from './gscOAuth';

describe('Home-owned Google Search Console OAuth exchange', () => {
    const client = { clientId: 'google-web-client', clientSecret: 'home-only-secret' };

    it('exchanges an authorization code with the Home secret and requires offline read access', async () => {
        const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
            expect(Object.fromEntries(new URLSearchParams(init?.body as string))).toEqual({
                grant_type: 'authorization_code', client_id: client.clientId, client_secret: client.clientSecret,
                code: 'code-one', code_verifier: 'verifier-one', redirect_uri: 'https://home.example/oauth/connected-account/callback',
            });
            return Response.json({ access_token: 'access-one', refresh_token: 'refresh-one', token_type: 'Bearer',
                expires_in: 3600, scope: 'https://www.googleapis.com/auth/webmasters.readonly' });
        });
        const result = await exchangeGscOAuthGrant({ client, grant: { kind: 'authorizationCode', code: 'code-one',
            verifier: 'verifier-one', redirectUri: 'https://home.example/oauth/connected-account/callback' }, fetcher });
        expect(result).toMatchObject({ accessToken: 'access-one', refreshToken: 'refresh-one' });
        expect(fetcher).toHaveBeenCalledTimes(1);
    });

    it('refreshes with the same Home secret and refuses a withdrawn grant', async () => {
        const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
            expect(Object.fromEntries(new URLSearchParams(init?.body as string))).toEqual({
                grant_type: 'refresh_token', client_id: client.clientId, client_secret: client.clientSecret,
                refresh_token: 'refresh-one',
            });
            return Response.json({ access_token: 'access-two', token_type: 'Bearer', expires_in: 3600 });
        });
        await expect(exchangeGscOAuthGrant({ client, grant: { kind: 'refreshToken', refreshToken: 'refresh-one' }, fetcher }))
            .resolves.toMatchObject({ accessToken: 'access-two', refreshToken: 'refresh-one' });
        fetcher.mockResolvedValueOnce(Response.json({ error: 'invalid_grant' }, { status: 400 }));
        await expect(exchangeGscOAuthGrant({ client, grant: { kind: 'refreshToken', refreshToken: 'refresh-one' }, fetcher }))
            .rejects.toMatchObject({ code: 'reconnect_required' });
    });
});
