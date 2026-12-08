export interface AlphaEnv {
    KIT_FORM_ID?: string;
    KIT_API_KEY?: string;
    ALPHA_EMAIL_RATE_LIMITER?: { limit(input: { key: string }): Promise<{ success: boolean }> };
    DISCORD_CLIENT_ID?: string;
    DISCORD_CLIENT_SECRET?: string;
    DISCORD_GUILD_ID?: string;
    DISCORD_ALPHA_ROLE_ID?: string;
    DISCORD_BOT_TOKEN?: string;
}

const KIT_API = 'https://api.kit.com/v4';
const DISCORD_API = 'https://discord.com/api/v10';
const discordHttpHeaders = { 'User-Agent': 'DiscordBot (https://happier.dev, 1.0)' };
const DISCORD_CALLBACK_PATH = '/api/alpha/discord/callback';
const DISCORD_COOKIE = '__Host-alpha-discord';
const DISCORD_COOKIE_ATTRIBUTES = 'Path=/; HttpOnly; Secure; SameSite=Lax';
const DISCORD_COOKIE_LIFETIME_SECONDS = 600;
const EMAIL_ADDRESS = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

const emailErrorStatus = { invalid_email: 400, rate_limited: 429, unavailable: 503 } as const;
type EmailError = keyof typeof emailErrorStatus;
type DiscordResult = 'joined' | 'invalid_state' | 'access_denied' | 'unavailable';

const noStore = { 'Cache-Control': 'no-store' };

// Upstream calls use redirect: 'manual' so credentials never follow a redirect; a 3xx is
// not ok and is logged below. ('error' throws in Workers without fetch_redirect_error.)
// Upstream failures surface to the visitor only as "unavailable"; log the step and
// the provider's status and error text (never credentials) so Workers Logs show why.
async function logUpstreamFailure(step: string, response: Response): Promise<void> {
    const detail = (await response.text().catch(() => '')).slice(0, 300);
    console.warn(`alpha ${step} failed`, response.status, detail);
}

function emailResult(error?: EmailError): Response {
    return error
        ? Response.json({ error }, { status: emailErrorStatus[error], headers: noStore })
        : Response.json({ state: 'confirm_sent' }, { headers: noStore });
}

async function submitEmail(request: Request, env: AlphaEnv): Promise<Response> {
    if (request.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
        return emailResult('invalid_email');
    }

    const payload: unknown = await request.json().catch(() => null);
    if (!payload || typeof payload !== 'object') return emailResult('invalid_email');
    if ('website' in payload && typeof payload.website === 'string' && payload.website !== '') return emailResult();
    const email = 'email' in payload && typeof payload.email === 'string' ? payload.email.trim() : '';
    if (email.length > 254 || !EMAIL_ADDRESS.test(email)) return emailResult('invalid_email');

    const { KIT_FORM_ID: formId, KIT_API_KEY: apiKey, ALPHA_EMAIL_RATE_LIMITER: limiter } = env;
    const ip = request.headers.get('CF-Connecting-IP');
    if (!formId || !/^\d+$/.test(formId) || !apiKey || !limiter || !ip) {
        console.warn('alpha email not configured', { formId: Boolean(formId), apiKey: Boolean(apiKey), limiter: Boolean(limiter), ip: Boolean(ip) });
        return emailResult('unavailable');
    }

    try {
        if (!(await limiter.limit({ key: ip })).success) return emailResult('rate_limited');
        const headers = { 'X-Kit-Api-Key': apiKey, 'Content-Type': 'application/json' };
        // Kit defaults API-created subscribers to confirmed. Create new subscribers
        // as inactive so the form's confirmation email can perform double opt-in.
        const subscriber = await fetch(`${KIT_API}/subscribers`, {
            method: 'POST', headers, redirect: 'manual',
            body: JSON.stringify({ email_address: email, state: 'inactive' }),
        });
        if (subscriber.status === 422) return emailResult('invalid_email');
        if (subscriber.status === 429) return emailResult('rate_limited');
        if (!subscriber.ok) { await logUpstreamFailure('kit subscriber', subscriber); return emailResult('unavailable'); }

        const form = await fetch(`${KIT_API}/forms/${formId}/subscribers`, {
            method: 'POST', headers, redirect: 'manual',
            body: JSON.stringify({ email_address: email }),
        });
        if (form.status === 429) return emailResult('rate_limited');
        if (!form.ok) { await logUpstreamFailure('kit form', form); return emailResult('unavailable'); }
        return emailResult();
    } catch (error) {
        console.warn('alpha email threw', error instanceof Error ? error.message : String(error));
        return emailResult('unavailable');
    }
}

function base64url(bytes: Uint8Array): string {
    return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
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
        if (request.method === 'POST') return submitEmail(request, env);
        return new Response(null, { status: 405, headers: { ...noStore, Allow: 'POST' } });
    }
    if (url.pathname === '/api/alpha/discord' || url.pathname === DISCORD_CALLBACK_PATH) {
        if (request.method === 'GET') return handleDiscord(request, url, env);
        return new Response(null, { status: 405, headers: { ...noStore, Allow: 'GET' } });
    }
}
