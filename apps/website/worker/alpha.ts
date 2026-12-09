import { admitAlphaContact, confirmAlphaContact, normalizeAlphaEmail, unsubscribeAlphaContact, type AlphaDatabase } from './email/contacts.ts';
import { confirmTemplate } from './email/confirmTemplate.ts';
import { base64url, importHmacKey, utf8 } from './email/encoding.ts';
import { CONFIRM_LIFETIME_MS, CONFIRM_PATH, makeListLink, UNSUBSCRIBE_PATH, verifyListToken, type EmailLinkResult } from './email/links.ts';
import { sendListEmail } from './email/ses.ts';

export interface AlphaEnv {
    ALPHA_DB?: AlphaDatabase;
    ALPHA_FROM?: string;
    ALPHA_LIST_SIGNING_KEY?: string;
    SES_REGION?: string;
    AWS_SES_ACCESS_KEY_ID?: string;
    AWS_SES_SECRET_ACCESS_KEY?: string;
    ALPHA_EMAIL_RATE_LIMITER?: { limit(input: { key: string }): Promise<{ success: boolean }> };
    DISCORD_CLIENT_ID?: string;
    DISCORD_CLIENT_SECRET?: string;
    DISCORD_GUILD_ID?: string;
    DISCORD_ALPHA_ROLE_ID?: string;
    DISCORD_BOT_TOKEN?: string;
}

const DISCORD_API = 'https://discord.com/api/v10';
const discordHttpHeaders = { 'User-Agent': 'DiscordBot (https://happier.dev, 1.0)' };
const DISCORD_CALLBACK_PATH = '/api/alpha/discord/callback';
const DISCORD_COOKIE = '__Host-alpha-discord';
const DISCORD_COOKIE_ATTRIBUTES = 'Path=/; HttpOnly; Secure; SameSite=Lax';
const DISCORD_COOKIE_LIFETIME_SECONDS = 600;

const emailErrorStatus = { invalid_email: 400, rate_limited: 429, unavailable: 503 } as const;
type EmailError = keyof typeof emailErrorStatus;
type DiscordResult = 'joined' | 'invalid_state' | 'access_denied' | 'unavailable';

const noStore = { 'Cache-Control': 'no-store' };

// Upstream calls use redirect: 'manual' so credentials never follow a redirect; a 3xx is
// not ok and is logged below. ('error' throws in Workers without fetch_redirect_error.)
// Upstream failures surface to the visitor only as "unavailable"; log the step and
// the provider's status and error text (never credentials) so Workers Logs show why.
async function logUpstreamFailure(step: string, response: Response | { errorName: string }, includeDetail = true): Promise<void> {
    if ('errorName' in response) {
        console.warn(`alpha ${step} failed`, response.errorName);
        return;
    }
    const detail = includeDetail ? (await response.text().catch(() => '')).slice(0, 300) : '';
    console.warn(`alpha ${step} failed`, response.status, detail);
}

function emailResult(error?: EmailError): Response {
    return error
        ? Response.json({ error }, { status: emailErrorStatus[error], headers: noStore })
        : Response.json({ state: 'confirm_sent' }, { headers: noStore });
}

function consentSource(request: Request, origin: string): string {
    const referer = request.headers.get('Referer');
    const url = referer && URL.canParse(referer) ? new URL(referer) : null;
    return url?.origin === origin ? url.pathname : '/';
}

async function submitEmail(request: Request, url: URL, env: AlphaEnv): Promise<Response> {
    if (request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
        return emailResult('invalid_email');
    }

    const payload: unknown = await request.json().catch(() => null);
    if (!payload || typeof payload !== 'object') return emailResult('invalid_email');
    if ('website' in payload && typeof payload.website === 'string' && payload.website !== '') return emailResult();
    const email = 'email' in payload && typeof payload.email === 'string' ? normalizeAlphaEmail(payload.email) : null;
    if (!email) return emailResult('invalid_email');

    const {
        ALPHA_DB: db, ALPHA_FROM: from, ALPHA_LIST_SIGNING_KEY: secret, SES_REGION: region,
        AWS_SES_ACCESS_KEY_ID: accessKey, AWS_SES_SECRET_ACCESS_KEY: secretKey, ALPHA_EMAIL_RATE_LIMITER: limiter,
    } = env;
    const ip = request.headers.get('CF-Connecting-IP');
    if (!db || !from || !secret || !region || !accessKey || !secretKey || !limiter || !ip) {
        console.warn('alpha email not configured', {
            db: Boolean(db), from: Boolean(from), signingKey: Boolean(secret), region: Boolean(region),
            accessKey: Boolean(accessKey), secretKey: Boolean(secretKey), limiter: Boolean(limiter), ip: Boolean(ip),
        });
        return emailResult('unavailable');
    }

    try {
        if (!(await limiter.limit({ key: ip })).success) return emailResult('rate_limited');
        const now = Date.now();
        const contact = await admitAlphaContact(db, email, consentSource(request, url.origin), new Date(now).toISOString());
        if (!contact) return emailResult();

        const key = await importHmacKey(utf8.encode(secret));
        const [confirm, unsubscribe] = await Promise.all([
            makeListLink(url.origin, key, contact.id, 'confirm', now),
            makeListLink(url.origin, key, contact.id, 'unsubscribe'),
        ]);
        const response = await sendListEmail({ region, accessKey, secretKey }, {
            from, to: email, unsubscribe, ...confirmTemplate({ origin: url.origin, email, confirmUrl: confirm }),
        }).catch((error: unknown) => ({ errorName: error instanceof Error ? error.name : 'unknown' }));
        if ('errorName' in response || !response.ok) {
            // SES errors can contain recipient data. Keep the provider status only.
            await logUpstreamFailure('SES send', response, false);
            return emailResult('unavailable');
        }
        return emailResult();
    } catch (error) {
        console.warn('alpha email threw', error instanceof Error ? error.name : 'unknown');
        return emailResult('unavailable');
    }
}

function linkResult(state: EmailLinkResult, oneClick: boolean): Response {
    if (oneClick) {
        const status = state === 'unsubscribed' ? 200 : state === 'unavailable' ? 503 : 400;
        return new Response(null, { status, headers: noStore });
    }
    return new Response(null, {
        status: 302,
        headers: { ...noStore, Location: `/?alpha=email-${state}#alpha`, 'Referrer-Policy': 'no-referrer' },
    });
}

async function handleEmailLink(request: Request, url: URL, env: AlphaEnv, purpose: 'confirm' | 'unsubscribe') {
    const oneClick = request.method === 'POST';
    const { ALPHA_DB: db, ALPHA_LIST_SIGNING_KEY: secret } = env;
    if (!db || !secret) {
        console.warn('alpha email not configured', { db: Boolean(db), signingKey: Boolean(secret) });
        return linkResult('unavailable', oneClick);
    }

    try {
        const now = Date.now();
        const token = await verifyListToken(secret, url.searchParams.get('t') ?? '', purpose, now);
        if (token.state !== 'valid') return linkResult(token.state, oneClick);
        if (purpose === 'unsubscribe' && !oneClick) {
            // Link scanners and prefetchers open links with GET. Ask on the page instead; its button
            // posts the same RFC 8058 one-click form a mail provider sends.
            const step = new URLSearchParams({ alpha: 'email-unsubscribe', t: url.searchParams.get('t') ?? '' });
            return new Response(null, {
                status: 302,
                headers: { ...noStore, Location: `/?${step}#alpha`, 'Referrer-Policy': 'no-referrer' },
            });
        }
        if (oneClick) {
            const form = await request.formData().catch(() => null);
            if (form?.get('List-Unsubscribe') !== 'One-Click') return linkResult('invalid', true);
        }
        const timestamp = new Date(now).toISOString();
        if (purpose === 'unsubscribe') {
            const contact = await unsubscribeAlphaContact(db, token.id, timestamp);
            return linkResult(contact ? 'unsubscribed' : 'invalid', oneClick);
        }
        const issuedAt = new Date(token.expiry - CONFIRM_LIFETIME_MS).toISOString();
        const contact = await confirmAlphaContact(db, token.id, issuedAt, timestamp);
        return linkResult(contact ? 'confirmed' : 'invalid', false);
    } catch (error) {
        console.warn('alpha email link threw', error instanceof Error ? error.name : 'unknown');
        return linkResult('unavailable', oneClick);
    }
}

function discordRedirect(location: string, cookie: string, maxAge: number): Response {
    return new Response(null, {
        status: 302,
        headers: {
            ...noStore,
            Location: location,
            'Referrer-Policy': 'no-referrer',
            'Set-Cookie': `${DISCORD_COOKIE}=${cookie}; ${DISCORD_COOKIE_ATTRIBUTES}; Max-Age=${maxAge}`,
        },
    });
}

function discordResult(result: DiscordResult): Response {
    return discordRedirect(`/?alpha=discord-${result}#alpha`, '', 0);
}

async function handleDiscord(request: Request, url: URL, env: AlphaEnv): Promise<Response> {
    const { DISCORD_CLIENT_ID: clientId, DISCORD_CLIENT_SECRET: clientSecret,
        DISCORD_GUILD_ID: guildId, DISCORD_ALPHA_ROLE_ID: roleId, DISCORD_BOT_TOKEN: botToken } = env;
    if (!clientId || !guildId || !roleId || !clientSecret || !botToken ||
        ![clientId, guildId, roleId].every(id => /^\d+$/.test(id))) {
        return discordResult('unavailable');
    }
    const redirectUri = new URL(DISCORD_CALLBACK_PATH, url.origin).href;

    try {
        if (url.pathname !== DISCORD_CALLBACK_PATH) {
            const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
            const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
            const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
            const authorize = new URL('https://discord.com/oauth2/authorize');
            authorize.search = new URLSearchParams({
                client_id: clientId,
                response_type: 'code',
                scope: 'identify guilds.join',
                redirect_uri: redirectUri,
                state,
                code_challenge_method: 'S256',
                code_challenge: base64url(new Uint8Array(digest)),
            }).toString();
            return discordRedirect(authorize.href, `${state}.${verifier}`, DISCORD_COOKIE_LIFETIME_SECONDS);
        }

        const cookiePrefix = `${DISCORD_COOKIE}=`;
        const cookieValue = request.headers.get('Cookie')?.split(';')
            .map(entry => entry.trim()).find(entry => entry.startsWith(cookiePrefix))?.slice(cookiePrefix.length);
        const cookie = cookieValue?.match(/^([\w-]{43})\.([\w-]{43})$/);
        if (!cookie || url.searchParams.get('state') !== cookie[1]) return discordResult('invalid_state');
        if (url.searchParams.get('error') === 'access_denied') return discordResult('access_denied');
        const code = url.searchParams.get('code');
        if (!code || url.searchParams.has('error')) return discordResult('unavailable');

        const tokenResponse = await fetch('https://discord.com/api/oauth2/token', {
            method: 'POST', headers: discordHttpHeaders, redirect: 'manual',
            body: new URLSearchParams({
                client_id: clientId, client_secret: clientSecret, grant_type: 'authorization_code',
                code, redirect_uri: redirectUri, code_verifier: cookie[2],
            }),
        });
        if (!tokenResponse.ok) { await logUpstreamFailure('discord token', tokenResponse); return discordResult('unavailable'); }
        const token: unknown = await tokenResponse.json();
        if (!token || typeof token !== 'object' || !('access_token' in token) ||
            typeof token.access_token !== 'string' || !token.access_token) return discordResult('unavailable');

        const userResponse = await fetch(`${DISCORD_API}/users/@me`, {
            headers: { ...discordHttpHeaders, Authorization: `Bearer ${token.access_token}` }, redirect: 'manual',
        });
        if (!userResponse.ok) { await logUpstreamFailure('discord user', userResponse); return discordResult('unavailable'); }
        const user: unknown = await userResponse.json();
        if (!user || typeof user !== 'object' || !('id' in user) ||
            typeof user.id !== 'string' || !/^\d+$/.test(user.id)) return discordResult('unavailable');

        const memberUrl = `${DISCORD_API}/guilds/${guildId}/members/${user.id}`;
        const botHeaders = { ...discordHttpHeaders, Authorization: `Bot ${botToken}`, 'Content-Type': 'application/json' };
        const member = await fetch(memberUrl, {
            method: 'PUT', headers: botHeaders, redirect: 'manual',
            body: JSON.stringify({ access_token: token.access_token, roles: [roleId] }),
        });
        if (member.status === 201) return discordResult('joined');
        if (member.status !== 204) { await logUpstreamFailure('discord member', member); return discordResult('unavailable'); }

        const role = await fetch(`${memberUrl}/roles/${roleId}`, {
            method: 'PUT', headers: botHeaders, redirect: 'manual',
        });
        if (role.status !== 204) { await logUpstreamFailure('discord role', role); return discordResult('unavailable'); }
        return discordResult('joined');
    } catch (error) {
        console.warn('alpha discord threw', error instanceof Error ? error.message : String(error));
        return discordResult('unavailable');
    }
}

export function handleAlpha(request: Request, url: URL, env: AlphaEnv): Response | Promise<Response> | undefined {
    if (url.pathname === '/api/alpha/email') {
        if (request.method === 'POST') return submitEmail(request, url, env);
        return new Response(null, { status: 405, headers: { ...noStore, Allow: 'POST' } });
    }
    if (url.pathname === CONFIRM_PATH || url.pathname === UNSUBSCRIBE_PATH) {
        const confirmed = url.pathname === CONFIRM_PATH;
        if (request.method === 'GET' || (!confirmed && request.method === 'POST')) {
            return handleEmailLink(request, url, env, confirmed ? 'confirm' : 'unsubscribe');
        }
        return new Response(null, { status: 405, headers: { ...noStore, Allow: confirmed ? 'GET' : 'GET, POST' } });
    }
    if (url.pathname === '/api/alpha/discord' || url.pathname === DISCORD_CALLBACK_PATH) {
        if (request.method === 'GET') return handleDiscord(request, url, env);
        return new Response(null, { status: 405, headers: { ...noStore, Allow: 'GET' } });
    }
}
