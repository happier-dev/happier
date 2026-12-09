import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';

import worker from './index';

const origin = 'https://next.happier.dev';
const discordApi = 'https://discord.com/api/v10';
const callbackPath = '/api/alpha/discord/callback';
const assets = { fetch: async () => new Response('asset fallback', { status: 404 }) };
const assetsEnv = { ASSETS: assets };
const emailEnv = {
    ...assetsEnv,
    SES_REGION: 'eu-north-1',
    ALPHA_FROM: 'Happier <hello@happier.dev>',
    AWS_SES_ACCESS_KEY_ID: 'fixture-access',
    AWS_SES_SECRET_ACCESS_KEY: 'fixture-secret',
    ALPHA_LIST_SIGNING_KEY: 'fixture-signing-key',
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

let sqlite: DatabaseSync | undefined;
afterEach(() => {
    sqlite?.close();
    sqlite = undefined;
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

function listEnv() {
    const db = new DatabaseSync(':memory:');
    sqlite = db;
    db.exec(readFileSync(new URL('../migrations/0001_alpha_contacts.sql', import.meta.url), 'utf8'));
    return {
        ...emailEnv,
        ALPHA_DB: {
            prepare(sql: string) {
                const statement = db.prepare(sql);
                return {
                    bind(...values: string[]) {
                        return {
                            async first<T>() { return (statement.get(...values) ?? null) as T | null; },
                        };
                    },
                };
            },
        },
    };
}

function contact() {
    return sqlite?.prepare('SELECT * FROM alpha_contacts').get();
}

function mailLinks(init: RequestInit | undefined) {
    const mime = Buffer.from(JSON.parse(String(init?.body)).Content.Raw.Data, 'base64').toString();
    const [headers, plainPart, htmlPart] = mime.split(/\r\n--[^\r\n]+\r\n/);
    const plain = Buffer.from(plainPart.split('\r\n\r\n')[1], 'base64').toString();
    const html = Buffer.from(htmlPart.split('\r\n\r\n')[1].split('\r\n--')[0], 'base64').toString();
    const confirm = plain.match(/https:\/\/[^\s]+\/api\/alpha\/confirm\?t=[^\s]+/)![0];
    const unsubscribe = headers.match(/List-Unsubscribe: <([^>]+)>/)![1];
    return { headers, confirm, unsubscribe, html };
}

function follow(link: string, env: ReturnType<typeof listEnv>, method = 'GET') {
    return worker.fetch(new Request(link, method === 'POST'
        ? { method, body: new URLSearchParams({ 'List-Unsubscribe': 'One-Click' }) }
        : { method }), env);
}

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

function postEmail(body: unknown, env: typeof emailEnv & { ALPHA_DB?: ReturnType<typeof listEnv>['ALPHA_DB'] } = emailEnv) {
    return worker.fetch(new Request(`${origin}/api/alpha/email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.1', Referer: `${origin}/features/?ref=alpha` },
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
    it('rejects invalid addresses before accessing the list', async () => {
        const outbound = mockUpstream();
        const response = await postEmail({ email: 'first@@example.test', website: '' });
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'invalid_email' });
        expect(outbound).not.toHaveBeenCalled();
    });

    it('returns the normal success shape for a filled honeypot and skips the list', async () => {
        const outbound = mockUpstream();
        const response = await postEmail({ email: 'invalid', website: 'bot.example.test' });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ state: 'confirm_sent' });
        expect(outbound).not.toHaveBeenCalled();
    });

    it('uses the client IP at admission and stops before writing when limited', async () => {
        const outbound = mockUpstream();
        const limit = vi.fn(async () => ({ success: false }));
        const response = await postEmail({ email: 'alpha@example.test', website: '' }, {
            ...listEnv(),
            ALPHA_EMAIL_RATE_LIMITER: { limit },
        });
        expect(limit).toHaveBeenCalledWith({ key: '192.0.2.1' });
        expect(response.status).toBe(429);
        expect(await response.json()).toEqual({ error: 'rate_limited' });
        expect(outbound).not.toHaveBeenCalled();
    });

    it('stores a normalized pending address and sends signed multipart confirmation through SES', async () => {
        const env = listEnv();
        const outbound = mockUpstream(Response.json({ MessageId: 'message' }));
        const response = await postEmail({ email: ' Alpha+test@Example.TEST ' }, env);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ state: 'confirm_sent' });
        expect(contact()).toMatchObject({ email: 'alpha+test@example.test', status: 'pending', consent_source: '/features/' });

        const [[url, init]] = outbound.mock.calls;
        expect(String(url)).toBe('https://email.eu-north-1.amazonaws.com/v2/email/outbound-emails');
        expect(init).toMatchObject({ method: 'POST', redirect: 'manual' });
        const headers = new Headers(init?.headers);
        const date = headers.get('x-amz-date')!;
        const scope = `${date.slice(0, 8)}/eu-north-1/ses/aws4_request`;
        const names = 'content-type;host;x-amz-date';
        const hash = (value: string) => createHash('sha256').update(value).digest('hex');
        const hmac = (key: string | Buffer, value: string) => createHmac('sha256', key).update(value).digest();
        const canonical = [
            'POST', '/v2/email/outbound-emails', '',
            `content-type:application/json\nhost:email.eu-north-1.amazonaws.com\nx-amz-date:${date}\n`,
            names, hash(String(init?.body)),
        ].join('\n');
        const signingKey = ['eu-north-1', 'ses', 'aws4_request']
            .reduce<Buffer>(hmac, hmac(`AWS4${emailEnv.AWS_SES_SECRET_ACCESS_KEY}`, date.slice(0, 8)));
        const signature = hmac(signingKey, ['AWS4-HMAC-SHA256', date, scope, hash(canonical)].join('\n')).toString('hex');
        expect(headers.get('Authorization')).toBe(
            `AWS4-HMAC-SHA256 Credential=fixture-access/${scope}, SignedHeaders=${names}, Signature=${signature}`,
        );
        const mail = mailLinks(init);
        expect(mail.headers).toContain('List-Unsubscribe-Post: List-Unsubscribe=One-Click');
        expect(mail.unsubscribe).toContain(`${origin}/api/alpha/unsubscribe?t=`);
        expect(mail.html).toContain(mail.confirm);
    });

    it('resends pending mail, confirms once, and gives confirmed contacts the same response without sending', async () => {
        const env = listEnv();
        const outbound = mockUpstream(new Response(), new Response());
        const first = await postEmail({ email: 'alpha@example.test' }, env);
        const initial = contact();
        await postEmail({ email: 'alpha@example.test' }, env);
        expect(contact()?.id).toBe(initial?.id);
        expect(outbound).toHaveBeenCalledTimes(2);
        const { confirm } = mailLinks(outbound.mock.calls[1][1]);
        const result = await follow(confirm, env);
        expect(result.status).toBe(302);
        expect(result.headers.get('Location')).toBe('/?alpha=email-confirmed#alpha');
        expect(contact()).toMatchObject({ status: 'confirmed', confirmed_at: expect.any(String) });
        const after = await postEmail({ email: 'ALPHA@example.test' }, env);
        expect(after.status).toBe(first.status);
        expect([...after.headers]).toEqual([...first.headers]);
        expect(await after.text()).toBe(await first.text());
        expect(outbound).toHaveBeenCalledTimes(2);
    });

    it('rejects expired, tampered, and wrong-purpose confirmation links', async () => {
        const env = listEnv();
        vi.useFakeTimers({ toFake: ['Date'] });
        const now = new Date();
        const outbound = mockUpstream(new Response());
        await postEmail({ email: 'alpha@example.test' }, env);
        const { confirm, unsubscribe } = mailLinks(outbound.mock.calls[0][1]);
        const at = confirm.lastIndexOf('.') + 1;
        const tampered = confirm.slice(0, at) + (confirm[at] === 'A' ? 'B' : 'A') + confirm.slice(at + 1);
        for (const link of [tampered, unsubscribe.replace('/unsubscribe?', '/confirm?')]) {
            expect((await follow(link, env)).headers.get('Location')).toBe('/?alpha=email-invalid#alpha');
        }
        vi.setSystemTime(new Date(now.getTime() + 7 * 86400_000));
        expect((await follow(confirm, env)).headers.get('Location')).toBe('/?alpha=email-expired#alpha');
        expect(contact()?.status).toBe('pending');
    });

    it('opening the unsubscribe link only asks the visitor to confirm, so a link scanner cannot opt them out', async () => {
        const env = listEnv();
        const outbound = mockUpstream(new Response());
        await postEmail({ email: 'alpha@example.test' }, env);
        const { confirm, unsubscribe } = mailLinks(outbound.mock.calls[0][1]);
        await follow(confirm, env);
        const opened = await follow(unsubscribe, env);
        expect(opened.status).toBe(302);
        expect(opened.headers.get('Referrer-Policy')).toBe('no-referrer');
        const step = new URL(opened.headers.get('Location')!, origin);
        expect(`${step.pathname}${step.hash}`).toBe('/#alpha');
        expect(step.searchParams.get('alpha')).toBe('email-unsubscribe');
        expect(step.searchParams.get('t')).toBe(new URL(unsubscribe).searchParams.get('t'));
        expect(contact()?.status).toBe('confirmed');
        // The dialog's button posts the same one-click form a mail provider sends.
        expect((await follow(unsubscribe, env, 'POST')).status).toBe(200);
        expect(contact()?.status).toBe('unsubscribed');
        const forged = unsubscribe.slice(0, -1) + (unsubscribe.endsWith('A') ? 'B' : 'A');
        expect((await follow(forged, env)).headers.get('Location')).toBe('/?alpha=email-invalid#alpha');
    });

    it('unsubscribes through one-click POST and lets the visitor opt in again', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const env = listEnv();
        const outbound = mockUpstream(new Response(), new Response());
        await postEmail({ email: 'alpha@example.test' }, env);
        const { confirm, unsubscribe } = mailLinks(outbound.mock.calls[0][1]);
        await follow(confirm, env);
        vi.setSystemTime(Date.now() + 365 * 86400_000);
        const result = await follow(unsubscribe, env, 'POST');
        expect(result.status).toBe(200);
        expect(result.headers.get('Location')).toBeNull();
        expect(contact()).toMatchObject({ status: 'unsubscribed', unsubscribed_at: expect.any(String) });
        await postEmail({ email: 'alpha@example.test' }, env);
        expect(contact()?.status).toBe('pending');
        expect(outbound).toHaveBeenCalledTimes(2);
        const next = mailLinks(outbound.mock.calls[1][1]);
        await follow(next.confirm, env);
        expect(contact()?.status).toBe('confirmed');
    });

    it('does not let an earlier confirmation override a later opt-out', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const env = listEnv();
        const outbound = mockUpstream(new Response(), new Response());
        await postEmail({ email: 'alpha@example.test' }, env);
        const first = mailLinks(outbound.mock.calls[0][1]);
        vi.setSystemTime(Date.now() + 1000);
        const malformed = await worker.fetch(new Request(first.unsubscribe, { method: 'POST' }), env);
        expect(malformed.status).toBe(400);
        expect(contact()?.status).toBe('pending');
        await follow(first.unsubscribe, env, 'POST');
        vi.setSystemTime(Date.now() + 1000);
        await postEmail({ email: 'alpha@example.test' }, env);
        expect((await follow(first.confirm, env)).headers.get('Location')).toBe('/?alpha=email-invalid#alpha');
        expect(contact()?.status).toBe('pending');
        await follow(mailLinks(outbound.mock.calls[1][1]).confirm, env);
        expect(contact()?.status).toBe('confirmed');
    });

    it('logs a failed SES transport without exposing the upstream exception message', async () => {
        const env = listEnv();
        vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('private upstream detail'); }));
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const response = await postEmail({ email: 'alpha@example.test' }, env);
        expect(response.status).toBe(503);
        expect(warn.mock.calls).toEqual([['alpha SES send failed', 'TypeError']]);
        expect(contact()?.status).toBe('pending');
    });

    it.each([302, 429, 500])('returns unavailable and leaves a retryable pending row when SES returns %i', async (status) => {
        const env = listEnv();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const outbound = mockUpstream(new Response('upstream detail', { status }), new Response());
        const response = await postEmail({ email: 'alpha@example.test' }, env);
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({ error: 'unavailable' });
        expect(outbound.mock.calls[0][1]?.redirect).toBe('manual');
        expect(warn).toHaveBeenCalledWith('alpha SES send failed', status, '');
        expect(contact()?.status).toBe('pending');
        expect((await postEmail({ email: 'alpha@example.test' }, env)).status).toBe(200);
    });

    it('fails closed with the configuration warning when email bindings are missing', async () => {
        const outbound = mockUpstream();
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const response = await postEmail({ email: 'alpha@example.test' });
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({ error: 'unavailable' });
        expect(warn).toHaveBeenCalledWith('alpha email not configured', expect.any(Object));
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
