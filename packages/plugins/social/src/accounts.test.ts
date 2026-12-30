import { describe, expect, it, vi } from 'vitest';
import type { ConnectedAccountAuthenticationContext, ConnectedAccountMutationContext,
    ConnectedAccountReadContext } from '@happier-dev/plugin-sdk/connected-accounts';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import * as social from './accounts.js';

function setup(responses: ReadonlyArray<Record<string, unknown>>, refusedPath?: string) {
    const pending = [...responses];
    const calls: HttpRequest[] = [];
    const retained = new Map<string, string>();
    const store = {
        async get(key: string) { return retained.get(key) ?? null; },
        async set(key: string, value: string) { retained.set(key, value); },
        async delete(key: string) { retained.delete(key); },
    };
    const context = {
        signal: new AbortController().signal,
        configuration: {
            values: { clientId: 'developer-app' },
            getSecret: async (name: string) => name === 'clientSecret' ? 'test-secret' : null,
        },
        attemptCredentials: store, credentials: store, stagedCredentials: store,
        services: { http: { async request(request: HttpRequest) {
            calls.push(request);
            if (refusedPath === new URL(request.url).pathname) {
                return { status: 401, finalUrl: request.url, headers: {},
                    body: Buffer.from(JSON.stringify({ error: 'ExpiredToken', message: 'Token has expired' })) };
            }
            return { status: 200, finalUrl: request.url, headers: {}, body: Buffer.from(JSON.stringify(pending.shift())) };
        } } },
    } as unknown as ConnectedAccountAuthenticationContext & ConnectedAccountReadContext & ConnectedAccountMutationContext;
    return { calls, context, retained };
}

const begin = { callbackUrl: 'https://example.test/connected-account/callback', state: 'host-state',
    pkce: { challenge: 'host-challenge', method: 'S256' as const } };
const complete = { callbackUrl: begin.callbackUrl, state: begin.state, code: 'provider-code', pkceVerifier: 'host-verifier' };

describe('BYO Connected Account OAuth', () => {
    it('uses the host PKCE challenge and retains the original X grant across refresh', async () => {
        expect(social).toHaveProperty('connectedAccounts');
        const { calls, context, retained } = setup([
            { access_token: 'access', refresh_token: 'refresh', expires_in: 3600, token_type: 'bearer' },
            { data: { id: '1', username: 'alice', name: 'Alice' } },
            { access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600, token_type: 'bearer' },
        ]);
        const runtime = social.connectedAccounts.x.runtime;
        const mode = runtime.authentication.modes.oauth;
        if (mode.kind !== 'oauthAuthorizationCode') throw new Error('Missing X OAuth mode');
        const pending = await mode.begin(begin, context);
        expect(pending.status).toBe('awaitingOAuthRedirect');
        if (pending.status !== 'awaitingOAuthRedirect') throw new Error(pending.status);
        const url = new URL(pending.authorizationUrl);
        expect(url.searchParams.get('code_challenge')).toBe('host-challenge');
        expect(url.searchParams.get('client_id')).toBe('developer-app');
        expect(url.searchParams.has('client_secret')).toBe(false);
        await expect(mode.complete(complete, context)).resolves.toMatchObject({ status: 'connected', providerIdentity: { accountId: '1' } });
        const form = new URLSearchParams(Buffer.from(calls[0]!.body!).toString());
        expect(form.get('code_verifier')).toBe('host-verifier');
        expect(calls[0]!.headers?.authorization).toMatch(/^Basic /u);
        await expect(runtime.refresh(context)).resolves.toMatchObject({ status: 'connected', providerIdentity: { accountId: '1' } });
        expect(retained.get('token')).toBe('new-access');
        expect(retained.get('refreshToken')).toBe('new-refresh');
        expect(calls).toHaveLength(3);
    });

    it('reports reconnect when LinkedIn grants no programmatic refresh token', async () => {
        const { calls, context } = setup([
            { access_token: 'access', expires_in: 3600 },
            { sub: 'person', name: 'Alice' },
        ]);
        const runtime = social.connectedAccounts.linkedin.runtime;
        const mode = runtime.authentication.modes.oauth;
        if (mode.kind !== 'oauthAuthorizationCode') throw new Error('Missing LinkedIn OAuth mode');
        await mode.begin(begin, context);
        await expect(mode.complete(complete, context)).resolves.toMatchObject({ status: 'connected', providerIdentity: { accountId: 'person' } });
        await expect(runtime.refresh(context)).resolves.toMatchObject({ status: 'reconnectRequired' });
        expect(calls).toHaveLength(2);
    });

    it('keeps a Facebook Page usable after the sign-in that connected it has run out', async () => {
        const { context, retained } = setup([
            { access_token: 'short-user' },
            { access_token: 'long-user', expires_in: 1 },
            { data: [{ id: 'page', name: 'Our Page', access_token: 'page-token', tasks: ['CREATE_CONTENT'] }] },
        ]);
        Object.assign(context.configuration.values, { pageId: 'page' });
        const runtime = social.connectedAccounts['facebook-pages'].runtime;
        const mode = runtime.authentication.modes.oauth;
        if (mode.kind !== 'oauthAuthorizationCode') throw new Error('Missing Facebook OAuth mode');
        await mode.begin(begin, context);
        await expect(mode.complete(complete, context)).resolves.toMatchObject({ status: 'connected', providerIdentity: { accountId: 'page' } });
        expect(retained.get('token')).toBe('page-token');
        const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
        try {
            await expect(runtime.status(context)).resolves.toMatchObject({ status: 'connected' });
            await expect(runtime.materialize({ kind: 'environment', keys: [social.SOCIAL_GRANT_KEY] }, context)).resolves.toBeDefined();
        } finally { clock.mockRestore(); }
    });
});

it('reuses the manual Bluesky session across two Action grants and persists only login fields', async () => {
    const { calls, context, retained } = setup([
        { did: 'did:plc:alice', handle: 'alice.bsky.social', accessJwt: 'access-jwt', refreshJwt: 'refresh-jwt' },
    ]);
    const runtime = social.connectedAccounts.bluesky.runtime;
    const mode = runtime.authentication.modes['app-password'];
    if (mode.kind !== 'manual') throw new Error('Missing Bluesky app password mode');
    await expect(mode.complete({ fields: { handle: 'alice.bsky.social', appPassword: 'test-password' } }, context))
        .resolves.toMatchObject({ status: 'connected', providerIdentity: { accountId: 'did:plc:alice' } });
    const request = { kind: 'environment' as const, keys: [social.SOCIAL_GRANT_KEY] };
    const first = await runtime.materialize(request, context);
    await expect(runtime.materialize(request, context)).resolves.toEqual(first);
    expect([...retained.keys()].sort()).toEqual(['appPassword', 'handle', 'serviceUrl']);
    expect(calls.map(call => call.url)).toEqual(['https://bsky.social/xrpc/com.atproto.server.createSession']);
});

it('signs in again after Bluesky refuses a health refresh', async () => {
    const handle = 'reconnect.bsky.social';
    const did = 'did:plc:reconnect';
    const expired = 'header.' + Buffer.from(JSON.stringify({ exp: 1 })).toString('base64url') + '.signature';
    const { calls, context } = setup([
        { did, handle, accessJwt: expired, refreshJwt: 'old-refresh' },
        { did, handle, accessJwt: 'new-access', refreshJwt: 'new-refresh' },
    ], '/xrpc/com.atproto.server.refreshSession');
    const runtime = social.connectedAccounts.bluesky.runtime;
    const mode = runtime.authentication.modes['app-password'];
    if (mode.kind !== 'manual') throw new Error('Missing Bluesky app password mode');
    const login = { fields: { handle, appPassword: 'fixture-password' } };
    expect((await mode.complete(login, context)).status).toBe('connected');
    expect((await runtime.status(context)).status).toBe('reconnectRequired');
    expect((await mode.complete(login, context)).status).toBe('connected');
    expect((await runtime.status(context)).status).toBe('connected');
    expect(calls.map(call => new URL(call.url).pathname)).toEqual([
        '/xrpc/com.atproto.server.createSession',
        '/xrpc/com.atproto.server.refreshSession',
        '/xrpc/com.atproto.server.createSession',
    ]);
});
