import { handleAlphaOAuth, oauthFailure } from './alphaOAuth.ts';
import { admitVerifiedAlphaContact, normalizeAlphaEmail, type AlphaDatabase } from './email/contacts.ts';

export type AlphaGithubEnv = {
    ALPHA_DB?: AlphaDatabase;
    ALPHA_GITHUB_CLIENT_ID?: string;
    ALPHA_GITHUB_CLIENT_SECRET?: string;
};

const emailsUrl = 'https://api.github.com/user/emails';
const githubHeaders = { 'User-Agent': 'happier.dev', Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2026-03-10' };

export function handleGithub(request: Request, url: URL, env: AlphaGithubEnv): Promise<Response> {
    const { ALPHA_DB: db, ALPHA_GITHUB_CLIENT_ID: clientId, ALPHA_GITHUB_CLIENT_SECRET: clientSecret } = env;
    return handleAlphaOAuth(request, url, 'github', db && clientId && clientSecret ? {
        clientId,
        authorizeUrl: 'https://github.com/login/oauth/authorize',
        scope: 'user:email',
        async complete({ code, verifier, redirectUri }) {
            let step = 'github token';
            try {
                const tokenResponse = await fetch('https://github.com/login/oauth/access_token', {
                    method: 'POST',
                    headers: { Accept: 'application/json' },
                    redirect: 'manual',
                    body: new URLSearchParams({
                        client_id: clientId, client_secret: clientSecret,
                        code, redirect_uri: redirectUri, code_verifier: verifier,
                    }),
                });
                if (!tokenResponse.ok) return oauthFailure(step, tokenResponse.status);
                const token: unknown = await tokenResponse.json().catch(() => null);
                if (!token || typeof token !== 'object' || !('access_token' in token) ||
                    typeof token.access_token !== 'string' || !token.access_token) {
                    return oauthFailure(step, tokenResponse.status);
                }

                step = 'github emails';
                const verifiedEmail = await readVerifiedEmail(token.access_token);
                if (typeof verifiedEmail === 'string') return verifiedEmail;

                step = 'github contact';
                await admitVerifiedAlphaContact(db, verifiedEmail.email, 'github', new Date().toISOString());
                return 'joined';
            } catch {
                return oauthFailure(step);
            }
        },
    } : undefined);
}

async function readVerifiedEmail(token: string): Promise<{ email: string } | 'unavailable' | 'no_verified_email'> {
    const headers = { ...githubHeaders, Authorization: `Bearer ${token}` };
    let fallback: string | null = null;
    // The API paginates email addresses. Construct subsequent requests against
    // the same fixed endpoint instead of forwarding the bearer to a Link URL.
    for (let page = 1; ; page += 1) {
        const response = await fetch(page === 1 ? emailsUrl : `${emailsUrl}?page=${page}`, { headers, redirect: 'manual' });
        if (!response.ok) return oauthFailure('github emails', response.status);
        const addresses: unknown = await response.json().catch(() => null);
        if (!Array.isArray(addresses)) return oauthFailure('github emails', response.status);
        for (const address of addresses as unknown[]) {
            if (!address || typeof address !== 'object' || !('email' in address) ||
                typeof address.email !== 'string' || !('verified' in address) || address.verified !== true) continue;
            const email = normalizeAlphaEmail(address.email);
            if (!email || email.endsWith('@users.noreply.github.com')) continue;
            if ('primary' in address && address.primary === true) return { email };
            fallback ??= email;
        }
        if (!response.headers.get('Link')?.includes('rel="next"')) return fallback ? { email: fallback } : 'no_verified_email';
    }
}
