import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { readServerConfig } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';
import { GSC_OAUTH_SCOPE } from '@happier-dev/plugins-seo/identity';

export { GSC_OAUTH_SCOPE };
export const GSC_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';

export type GscOAuthWebClient = Readonly<{ clientId: string; clientSecret: string }>;

export function readGscOAuthWebClient(env: NodeJS.ProcessEnv): GscOAuthWebClient | null {
    const value: unknown = readServerConfig(env, SERVER_CONFIG.HAPPIER_GSC_OAUTH_WEB_CLIENT);
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || !('clientId' in value) || typeof value.clientId !== 'string' || !value.clientId.trim()
        || !('clientSecret' in value) || typeof value.clientSecret !== 'string' || !value.clientSecret.trim()) return null;
    return { clientId: value.clientId, clientSecret: value.clientSecret };
}

type Grant = Readonly<{ kind: 'authorizationCode'; code: string; verifier: string; redirectUri: string }>
    | Readonly<{ kind: 'refreshToken'; refreshToken: string }>;

export async function exchangeGscOAuthGrant(input: Readonly<{
    client: GscOAuthWebClient;
    grant: Grant;
    fetcher: typeof fetch;
    signal?: AbortSignal;
}>): Promise<Readonly<{ accessToken: string; refreshToken: string; expiresAtMs: number }>> {
    const { client, grant, fetcher, signal } = input;
    const form = new URLSearchParams({ client_id: client.clientId, client_secret: client.clientSecret,
        ...(grant.kind === 'authorizationCode' ? {
            grant_type: 'authorization_code', code: grant.code, code_verifier: grant.verifier, redirect_uri: grant.redirectUri,
        } : { grant_type: 'refresh_token', refresh_token: grant.refreshToken }),
    });
    const response = await fetcher(GSC_OAUTH_TOKEN_URL, { method: 'POST', redirect: 'error', signal,
        headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString() });
    if (response.status === 400 || response.status === 401 || response.status === 403) {
        throw new PluginError({ code: 'reconnect_required' });
    }
    if (response.status !== 200) throw new PluginError({ code: 'gsc_unavailable' });
    let payload: unknown;
    try { payload = await response.json(); }
    catch { throw new PluginError({ code: 'gsc_invalid_response' }); }
    if (!payload || typeof payload !== 'object' || !('access_token' in payload)
        || typeof payload.access_token !== 'string' || !payload.access_token
        || !('token_type' in payload) || typeof payload.token_type !== 'string'
        || payload.token_type.toLowerCase() !== 'bearer'
        || !('expires_in' in payload) || typeof payload.expires_in !== 'number'
        || !Number.isSafeInteger(payload.expires_in) || payload.expires_in <= 0) {
        throw new PluginError({ code: 'gsc_invalid_response' });
    }
    if (grant.kind === 'authorizationCode' && (!('scope' in payload) || typeof payload.scope !== 'string'
        || !payload.scope.split(' ').includes(GSC_OAUTH_SCOPE))) {
        throw new PluginError({ code: 'gsc_access_denied' });
    }
    const refreshToken = 'refresh_token' in payload && typeof payload.refresh_token === 'string'
        ? payload.refresh_token : grant.kind === 'refreshToken' ? grant.refreshToken : null;
    if (!refreshToken) throw new PluginError({ code: 'reconnect_required' });
    return { accessToken: payload.access_token, refreshToken, expiresAtMs: Date.now() + payload.expires_in * 1000 };
}
