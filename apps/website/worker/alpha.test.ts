import { afterEach, describe, expect, it, vi } from 'vitest';

import worker from './index';

const origin = 'https://next.happier.dev';
const discordApi = 'https://discord.com/api/v10';
const callbackPath = '/api/alpha/discord/callback';
const assets = { fetch: async () => new Response('asset fallback', { status: 404 }) };
const assetsEnv = { ASSETS: assets };
const emailEnv = {
    ...assetsEnv,
    KIT_FORM_ID: '101',
    KIT_API_KEY: 'fixture-kit-key',
    ALPHA_EMAIL_RATE_LIMITER: { limit: async () => ({ success: true }) },
};
const discordEnv = {
    ...assetsEnv,
    DISCORD_CLIENT_ID: '201',
    DISCORD_CLIENT_SECRET: 'fixture-discord-client',
    DISCORD_GUILD_ID: '202',
    DISCORD_ALPHA_ROLE_ID: '203',
    DISCORD_BOT_TOKEN: 'fixture-bot',
};

afterEach(() => vi.unstubAllGlobals());

function mockUpstream(...responses: Response[]) {
    // Mirrors the Workers runtime at our compatibility date: without the
    // fetch_redirect_error flag, redirect: 'error' throws before any request is sent.
    const outbound = vi.fn<typeof fetch>(async (_input, init) => {
        if (init?.redirect === 'error') {
            throw new TypeError('Invalid redirect value. Use "follow" or "manual". To use "error", enable the fetch_redirect_error compatibility flag.');
        }
        const response = responses.shift();
        if (!response) throw new Error('Unexpected upstream request');
        return response;
    });
    vi.stubGlobal('fetch', outbound);
    return outbound;
}

function postEmail(body: unknown, env = emailEnv) {
    return worker.fetch(new Request(`${origin}/api/alpha/email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.1' },
        body: JSON.stringify(body),
    }), env);
}

async function startDiscord() {
    const response = await worker.fetch(new Request(`${origin}/api/alpha/discord`), discordEnv);
    expect(response.status).toBe(302);
    const authorize = new URL(response.headers.get('Location')!);
    const setCookie = response.headers.get('Set-Cookie')!;
    expect(setCookie).toMatch(/^__Host-[^=]+=/);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Lax');
    return { authorize, cookie: setCookie.split(';', 1)[0] };
}

function callback(cookie: string, query: Record<string, string>) {
    return worker.fetch(new Request(`${origin}${callbackPath}?${new URLSearchParams(query)}`, {
        headers: { Cookie: cookie },
    }), discordEnv);
}

describe('alpha email', () => {
    it('rejects invalid addresses before contacting Kit', async () => {
        const outbound = mockUpstream();
        const response = await postEmail({ email: 'first@@example.test', website: '' });
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'invalid_email' });
        expect(outbound).not.toHaveBeenCalled();
    });

    it('returns the normal success shape for a filled honeypot and skips Kit', async () => {
        const outbound = mockUpstream();
        const response = await postEmail({ email: 'invalid', website: 'bot.example.test' });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ state: 'confirm_sent' });
        expect(outbound).not.toHaveBeenCalled();
    });

    it('uses the client IP at admission and stops before Kit when limited', async () => {
        const outbound = mockUpstream();
        const limit = vi.fn(async () => ({ success: false }));
        const response = await postEmail({ email: 'alpha@example.test', website: '' }, {
            ...emailEnv,
            ALPHA_EMAIL_RATE_LIMITER: { limit },
        });
        expect(limit).toHaveBeenCalledWith({ key: '192.0.2.1' });
        expect(response.status).toBe(429);
        expect(await response.json()).toEqual({ error: 'rate_limited' });
        expect(outbound).not.toHaveBeenCalled();
    });

    it('upserts the subscriber as inactive before applying the double-opt-in form', async () => {
        const outbound = mockUpstream(new Response(null, { status: 201 }), new Response(null, { status: 201 }));
        const response = await postEmail({ email: ' alpha+test@example.test ', website: '' });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ state: 'confirm_sent' });
        expect(outbound.mock.calls.map(([url, init]) => [String(url), init?.method, JSON.parse(String(init?.body))])).toEqual([
            ['https://api.kit.com/v4/subscribers', 'POST', { email_address: 'alpha+test@example.test', state: 'inactive' }],
            ['https://api.kit.com/v4/forms/101/subscribers', 'POST', { email_address: 'alpha+test@example.test' }],
        ]);
        expect(new Headers(outbound.mock.calls[1][1]?.headers).get('X-Kit-Api-Key')).toBe(emailEnv.KIT_API_KEY);
    });

    it('does not report confirmation if Kit accepted the upsert but rejected the form', async () => {
        mockUpstream(new Response(null, { status: 200 }), new Response('private upstream detail', { status: 422 }));
        const response = await postEmail({ email: 'alpha@example.test', website: '' });
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({ error: 'unavailable' });
    });

    it('returns unavailable when Kit configuration is missing', async () => {
        const outbound = mockUpstream();
        const response = await postEmail({ email: 'alpha@example.test', website: '' }, { ...emailEnv, KIT_API_KEY: '' });
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({ error: 'unavailable' });
        expect(outbound).not.toHaveBeenCalled();
    });
});

describe('alpha Discord join', () => {
    it('clears the cookie and rejects a mismatched state before exchanging the code', async () => {
        const outbound = mockUpstream();
        const { cookie } = await startDiscord();
        const response = await callback(cookie, { code: 'fixture-code', state: 'different' });
        expect(response.status).toBe(302);
        expect(response.headers.get('Location')).toBe('/?alpha=discord-invalid_state#alpha');
        expect(response.headers.get('Set-Cookie')).toContain('Max-Age=0');
        expect(outbound).not.toHaveBeenCalled();
    });

    it('returns a retryable consent result when the visitor declines Discord authorization', async () => {
        const outbound = mockUpstream();
        const { authorize, cookie } = await startDiscord();
        const response = await callback(cookie, { error: 'access_denied', state: authorize.searchParams.get('state')! });
        expect(response.headers.get('Location')).toBe('/?alpha=discord-access_denied#alpha');
        expect(response.headers.get('Set-Cookie')).toContain('Max-Age=0');
        expect(outbound).not.toHaveBeenCalled();
    });

    it.each([201, 204])('assigns the alpha role when Discord member-add returns %i', async (membershipStatus) => {
        const replies = [
            Response.json({ access_token: 'fixture-access' }),
            Response.json({ id: '204' }),
            new Response(null, { status: membershipStatus }),
        ];
        if (membershipStatus === 204) replies.push(new Response(null, { status: 204 }));
        const outbound = mockUpstream(...replies);
        const { authorize, cookie } = await startDiscord();
        expect(`${authorize.origin}${authorize.pathname}`).toBe('https://discord.com/oauth2/authorize');
        expect(authorize.searchParams.get('scope')).toBe('identify guilds.join');
        expect(authorize.searchParams.get('redirect_uri')).toBe(`${origin}${callbackPath}`);
        expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
        const state = authorize.searchParams.get('state')!;
        expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
        const response = await callback(cookie, { code: 'fixture-code', state });
        expect(response.status).toBe(302);
        expect(response.headers.get('Location')).toBe('/?alpha=discord-joined#alpha');
        expect(response.headers.get('Set-Cookie')).toContain('Max-Age=0');

        const [token, user, member, role] = outbound.mock.calls;
        for (const [, init] of outbound.mock.calls) {
            expect(new Headers(init?.headers).get('User-Agent') ?? '').toMatch(/^DiscordBot \(https:\/\/happier\.dev, \d+\.\d+\)$/);
        }
        expect(token[0]).toBe('https://discord.com/api/oauth2/token');
        expect(token[1]?.method).toBe('POST');
        const form = new URLSearchParams(String(token[1]?.body));
        expect(form.get('code')).toBe('fixture-code');
        expect(form.get('redirect_uri')).toBe(`${origin}${callbackPath}`);
        const verifier = form.get('code_verifier')!;
        expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(verifier).not.toBe(state);
        const expectedChallenge = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))).toString('base64url');
        expect(authorize.searchParams.get('code_challenge')).toBe(expectedChallenge);
        expect(user[0]).toBe(`${discordApi}/users/@me`);
        expect(new Headers(user[1]?.headers).get('Authorization')).toBe('Bearer fixture-access');
        expect(member[0]).toBe(`${discordApi}/guilds/202/members/204`);
        expect(member[1]?.method).toBe('PUT');
        expect(new Headers(member[1]?.headers).get('Authorization')).toBe('Bot fixture-bot');
        expect(JSON.parse(String(member[1]?.body))).toEqual({ access_token: 'fixture-access', roles: ['203'] });
        if (membershipStatus === 204) {
            expect(role[0]).toBe(`${discordApi}/guilds/202/members/204/roles/203`);
            expect(role[1]?.method).toBe('PUT');
            expect(new Headers(role[1]?.headers).get('Authorization')).toBe('Bot fixture-bot');
        } else {
            expect(role).toBeUndefined();
        }
    });

    it('surfaces role assignment failure even if the visitor is already a guild member', async () => {
        mockUpstream(
            Response.json({ access_token: 'fixture-access' }), Response.json({ id: '204' }),
            new Response(null, { status: 204 }), new Response(null, { status: 403 }),
        );
        const { authorize, cookie } = await startDiscord();
        const response = await callback(cookie, { code: 'fixture-code', state: authorize.searchParams.get('state')! });
        expect(response.headers.get('Location')).toBe('/?alpha=discord-unavailable#alpha');
        expect(response.headers.get('Set-Cookie')).toContain('Max-Age=0');
    });

    it('redirects to unavailable when Discord configuration is missing', async () => {
        const outbound = mockUpstream();
        const response = await worker.fetch(new Request(`${origin}/api/alpha/discord`), assetsEnv);
        expect(response.status).toBe(302);
        expect(response.headers.get('Location')).toBe('/?alpha=discord-unavailable#alpha');
        expect(outbound).not.toHaveBeenCalled();
    });
});
