import { handleGithub, type AlphaGithubEnv } from './alphaGithub.ts';
import { alphaOAuthRoutes, handleAlphaOAuth, oauthCallbackPath, oauthFailure } from './alphaOAuth.ts';
import { admitAlphaContact, confirmAlphaContact, normalizeAlphaEmail, unsubscribeAlphaContact } from './email/contacts.ts';
import { confirmTemplate } from './email/confirmTemplate.ts';
import { importHmacKey, utf8 } from './email/encoding.ts';
import { CONFIRM_LIFETIME_MS, CONFIRM_PATH, makeListLink, UNSUBSCRIBE_PATH, verifyListToken, type EmailLinkResult } from './email/links.ts';
import { sendListEmail } from './email/ses.ts';

export interface AlphaEnv extends AlphaGithubEnv {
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
const emailErrorStatus = { invalid_email: 400, rate_limited: 429, unavailable: 503 } as const;
type EmailError = keyof typeof emailErrorStatus;

const noStore = { 'Cache-Control': 'no-store' };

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
            // An SES error's body can contain recipient data. Keep the status and the error's name, which can't.
            if ('errorName' in response) console.warn('alpha SES send failed', response.errorName);
            else console.warn('alpha SES send failed', response.status, response.headers.get('x-amzn-errortype')?.match(/^\w+/)?.[0] ?? '');
            return emailResult('unavailable');
        }
        return emailResult();
    } catch (error) {
        console.warn('alpha email threw', error instanceof Error ? error.name : 'unknown');
        return emailResult('unavailable');
    }
}

function linkResult(state: EmailLinkResult, post: boolean): Response {
    if (post) {
        const status = state === 'confirmed' || state === 'unsubscribed' ? 200 : state === 'expired' ? 410 : state === 'unavailable' ? 503 : 400;
        return new Response(null, { status, headers: noStore });
    }
    return new Response(null, {
        status: 302,
        headers: { ...noStore, Location: `/?alpha=email-${state}#alpha`, 'Referrer-Policy': 'no-referrer' },
    });
}

async function handleEmailLink(request: Request, url: URL, env: AlphaEnv, purpose: 'confirm' | 'unsubscribe') {
    const post = request.method === 'POST';
    const { ALPHA_DB: db, ALPHA_LIST_SIGNING_KEY: secret } = env;
    if (!db || !secret) {
        console.warn('alpha email not configured', { db: Boolean(db), signingKey: Boolean(secret) });
        return linkResult('unavailable', post);
    }

    try {
        const now = Date.now();
        const token = await verifyListToken(secret, url.searchParams.get('t') ?? '', purpose, now);
        if (token.state !== 'valid') {
            return linkResult(post && purpose === 'unsubscribe' ? 'invalid' : token.state, post);
        }
        if (!post) {
            // Mail scanners open links with GET, which changes nothing. The page itself posts the change.
            const step = new URLSearchParams({ alpha: `email-${purpose}`, t: url.searchParams.get('t') ?? '' });
            return new Response(null, {
                status: 302,
                headers: { ...noStore, Location: `/?${step}#alpha`, 'Referrer-Policy': 'no-referrer' },
            });
        }
        const timestamp = new Date(now).toISOString();
        if (purpose === 'unsubscribe') {
            const form = await request.formData().catch(() => null);
            if (form?.get('List-Unsubscribe') !== 'One-Click') return linkResult('invalid', true);
            const contact = await unsubscribeAlphaContact(db, token.id, timestamp);
            return linkResult(contact ? 'unsubscribed' : 'invalid', true);
        }
        const issuedAt = new Date(token.expiry - CONFIRM_LIFETIME_MS).toISOString();
        const contact = await confirmAlphaContact(db, token.id, issuedAt, timestamp);
        return linkResult(contact ? 'confirmed' : 'invalid', true);
    } catch (error) {
        console.warn('alpha email link threw', error instanceof Error ? error.name : 'unknown');
        return linkResult('unavailable', post);
    }
}

async function handleDiscord(request: Request, url: URL, env: AlphaEnv): Promise<Response> {
    const { DISCORD_CLIENT_ID: clientId, DISCORD_CLIENT_SECRET: clientSecret,
        DISCORD_GUILD_ID: guildId, DISCORD_ALPHA_ROLE_ID: roleId, DISCORD_BOT_TOKEN: botToken } = env;
    const configured = clientId && guildId && roleId && clientSecret && botToken &&
        [clientId, guildId, roleId].every(id => /^\d+$/.test(id));
    return handleAlphaOAuth(request, url, 'discord', configured ? {
        clientId,
        authorizeUrl: 'https://discord.com/oauth2/authorize',
        scope: 'identify guilds.join',
        async complete({ code, verifier, redirectUri }) {
            const tokenResponse = await fetch('https://discord.com/api/oauth2/token', {
                method: 'POST', headers: discordHttpHeaders, redirect: 'manual',
                body: new URLSearchParams({
                    client_id: clientId, client_secret: clientSecret, grant_type: 'authorization_code',
                    code, redirect_uri: redirectUri, code_verifier: verifier,
                }),
            });
            if (!tokenResponse.ok) return oauthFailure('discord token', tokenResponse.status);
            const token: unknown = await tokenResponse.json();
            if (!token || typeof token !== 'object' || !('access_token' in token) ||
                typeof token.access_token !== 'string' || !token.access_token) return 'unavailable';

            const userResponse = await fetch(`${DISCORD_API}/users/@me`, {
                headers: { ...discordHttpHeaders, Authorization: `Bearer ${token.access_token}` }, redirect: 'manual',
            });
            if (!userResponse.ok) return oauthFailure('discord user', userResponse.status);
            const user: unknown = await userResponse.json();
            if (!user || typeof user !== 'object' || !('id' in user) ||
                typeof user.id !== 'string' || !/^\d+$/.test(user.id)) return 'unavailable';

            const memberUrl = `${DISCORD_API}/guilds/${guildId}/members/${user.id}`;
            const botHeaders = { ...discordHttpHeaders, Authorization: `Bot ${botToken}`, 'Content-Type': 'application/json' };
            const member = await fetch(memberUrl, {
                method: 'PUT', headers: botHeaders, redirect: 'manual',
                body: JSON.stringify({ access_token: token.access_token, roles: [roleId] }),
            });
            if (member.status === 201) return 'joined';
            if (member.status !== 204) return oauthFailure('discord member', member.status);

            const role = await fetch(`${memberUrl}/roles/${roleId}`, {
                method: 'PUT', headers: botHeaders, redirect: 'manual',
            });
            if (role.status !== 204) return oauthFailure('discord role', role.status);
            return 'joined';
        },
    } : undefined);
}

const alphaOAuthHandlers = [
    ['discord', handleDiscord],
    ['github', handleGithub],
] as const;

export function handleAlpha(request: Request, url: URL, env: AlphaEnv): Response | Promise<Response> | undefined {
    if (url.pathname === '/api/alpha/email') {
        if (request.method === 'POST') return submitEmail(request, url, env);
        return new Response(null, { status: 405, headers: { ...noStore, Allow: 'POST' } });
    }
    if (url.pathname === CONFIRM_PATH || url.pathname === UNSUBSCRIBE_PATH) {
        const confirmed = url.pathname === CONFIRM_PATH;
        if (request.method === 'GET' || request.method === 'POST') {
            return handleEmailLink(request, url, env, confirmed ? 'confirm' : 'unsubscribe');
        }
        return new Response(null, { status: 405, headers: { ...noStore, Allow: 'GET, POST' } });
    }
    for (const [provider, handler] of alphaOAuthHandlers) {
        if (url.pathname !== alphaOAuthRoutes[provider] && url.pathname !== oauthCallbackPath(provider)) continue;
        if (request.method === 'GET') return handler(request, url, env);
        return new Response(null, { status: 405, headers: { ...noStore, Allow: 'GET' } });
    }
}
