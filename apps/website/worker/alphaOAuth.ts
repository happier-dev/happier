import { base64url, utf8 } from './email/encoding.ts';

export const alphaOAuthRoutes = { discord: '/api/alpha/discord', github: '/api/alpha/github' } as const;

type Provider = keyof typeof alphaOAuthRoutes;
export type AlphaOAuthError = 'access_denied' | 'invalid_state' | 'unavailable';
type Result = AlphaOAuthError | 'joined' | 'no_verified_email';
type Grant = { code: string; verifier: string; redirectUri: string };
type OAuthFlow = {
    clientId: string;
    authorizeUrl: string;
    scope: string;
    complete(grant: Grant): Promise<Result>;
};

const cookieAttributes = 'Path=/; HttpOnly; Secure; SameSite=Lax';
const cookieLifetimeSeconds = 600;

export function oauthCallbackPath(provider: Provider): string {
    return `${alphaOAuthRoutes[provider]}/callback`;
}

function redirect(provider: Provider, location: string, value: string, maxAge: number): Response {
    return new Response(null, {
        status: 302,
        headers: {
            'Cache-Control': 'no-store',
            Location: location,
            'Referrer-Policy': 'no-referrer',
            'Set-Cookie': `__Host-alpha-${provider}=${value}; ${cookieAttributes}; Max-Age=${maxAge}`,
        },
    });
}

export function oauthFailure(step: string, status?: number): 'unavailable' {
    if (status === undefined) console.warn(`alpha ${step} failed`);
    else console.warn(`alpha ${step} failed`, status);
    return 'unavailable';
}

export async function handleAlphaOAuth(request: Request, url: URL, provider: Provider, flow?: OAuthFlow): Promise<Response> {
    const result = (value: Result) => redirect(provider, `/?alpha=${provider}-${value}#alpha`, '', 0);
    if (!flow) return result('unavailable');

    const callbackPath = oauthCallbackPath(provider);
    const redirectUri = new URL(callbackPath, url.origin).href;
    try {
        if (url.pathname !== callbackPath) {
            const state = base64url(crypto.getRandomValues(new Uint8Array(32)));
            const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
            const digest = await crypto.subtle.digest('SHA-256', utf8.encode(verifier));
            const authorize = new URL(flow.authorizeUrl);
            authorize.search = new URLSearchParams({
                client_id: flow.clientId,
                response_type: 'code',
                scope: flow.scope,
                redirect_uri: redirectUri,
                state,
                code_challenge_method: 'S256',
                code_challenge: base64url(new Uint8Array(digest)),
            }).toString();
            return redirect(provider, authorize.href, `${state}.${verifier}`, cookieLifetimeSeconds);
        }

        const prefix = `__Host-alpha-${provider}=`;
        const cookieValue = request.headers.get('Cookie')?.split(';')
            .map(entry => entry.trim()).find(entry => entry.startsWith(prefix))?.slice(prefix.length);
        const cookie = cookieValue?.match(/^([\w-]{43})\.([\w-]{43})$/);
        if (!cookie || url.searchParams.get('state') !== cookie[1]) return result('invalid_state');
        if (url.searchParams.get('error') === 'access_denied') return result('access_denied');
        const code = url.searchParams.get('code');
        if (!code || url.searchParams.has('error')) return result('unavailable');

        return result(await flow.complete({ code, verifier: cookie[2], redirectUri }));
    } catch {
        return result(oauthFailure(`${provider} OAuth`));
    }
}
