import { describe, expect, it, vi } from 'vitest';
import type { ConnectedAccountAuthenticationContext } from '@happier-dev/plugin-sdk/connected-accounts';
import { gscAccount } from './gscAccount.js';

const scope = 'https://www.googleapis.com/auth/webmasters.readonly';

describe('Google Search Console Connected Account', () => {
    it('uses the Home confidential exchange for offline Google sign-in and local refresh', async () => {
        expect(gscAccount.declaration.authentication.defaultModeId).toBe('oauth');
        const values = new Map<string, string>();
        const store = { async get(key: string) { return values.get(key) ?? null; },
            async set(key: string, value: string) { values.set(key, value); },
            async delete(key: string) { values.delete(key); } };
        const exchange = vi.fn(async (request: { clientId: string; grant: { kind: string } }) => request.grant.kind === 'authorizationCode'
            ? { accessToken: 'access-one', refreshToken: 'refresh-one', expiresAtMs: Date.now() - 1 }
            : { accessToken: 'access-two', refreshToken: 'refresh-one', expiresAtMs: Date.now() + 3600000 });
        const configuration = { target: { kind: 'account', modeId: 'oauth' },
            async getPublicOAuthClient() { return { clientId: 'home-client', scopes: [scope] }; },
            exchangeConfidentialOAuth: exchange };
        const signal = new AbortController().signal;
        const authentication = { service: { pluginId: 'happier.seo', localId: 'gsc' },
            attempt: { kind: 'connect', attemptId: 'attempt' }, attemptCredentials: store,
            configuration, signal } as unknown as ConnectedAccountAuthenticationContext;
        const mode = gscAccount.runtime.authentication.modes.oauth;
        expect(mode.kind).toBe('oauthAuthorizationCode');
        if (mode.kind !== 'oauthAuthorizationCode') throw new Error('OAuth mode unavailable');
        const begun = await mode.begin({ callbackUrl: 'https://home.example/oauth/connected-account/callback',
            state: 'state', pkce: { challenge: 'challenge', method: 'S256' } }, authentication);
        expect(begun.status).toBe('awaitingOAuthRedirect');
        if (begun.status !== 'awaitingOAuthRedirect') throw new Error('OAuth did not begin');
        const authorization = new URL(begun.authorizationUrl);
        expect(authorization.searchParams.get('access_type')).toBe('offline');
        expect(authorization.searchParams.get('prompt')).toBe('consent');
        expect(authorization.searchParams.get('scope')).toBe(scope);
        expect((await mode.complete({ code: 'code', callbackUrl: 'https://home.example/oauth/connected-account/callback',
            state: 'state', pkceVerifier: 'verifier' }, authentication)).status).toBe('connected');
        expect(exchange.mock.calls[0]?.[0]).toMatchObject({ clientId: 'home-client', grant: {
            kind: 'authorizationCode', code: 'code', verifier: 'verifier' } });
        const account = { account: { service: { pluginId: 'happier.seo', localId: 'gsc' }, accountId: 'one' },
            configuration, credentials: store, stagedCredentials: store, signal } as unknown as Parameters<typeof gscAccount.runtime.refresh>[0];
        expect((await gscAccount.runtime.refresh(account)).status).toBe('connected');
        expect(exchange.mock.calls[1]?.[0]).toMatchObject({ clientId: 'home-client', grant: {
            kind: 'refreshToken', refreshToken: 'refresh-one' } });
        const materialized = await gscAccount.runtime.materialize({ kind: 'httpHeaders',
            origin: 'https://www.googleapis.com', headerNames: ['authorization'] },
        account as Parameters<typeof gscAccount.runtime.materialize>[1]);
        expect(materialized).toEqual({ kind: 'httpHeaders', headers: { authorization: 'Bearer access-two' } });
    });
});
