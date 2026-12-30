import { readServerConfig } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';
import type { GscOAuthWebClient } from '@happier-dev/plugins-seo/hosted';

export { exchangeGscOAuthGrant, GSC_OAUTH_SCOPE, GSC_OAUTH_TOKEN_URL, type GscOAuthWebClient } from '@happier-dev/plugins-seo/hosted';

export function readGscOAuthWebClient(env: NodeJS.ProcessEnv): GscOAuthWebClient | null {
    const value: unknown = readServerConfig(env, SERVER_CONFIG.HAPPIER_GSC_OAUTH_WEB_CLIENT);
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || !('clientId' in value) || typeof value.clientId !== 'string' || !value.clientId.trim()
        || !('clientSecret' in value) || typeof value.clientSecret !== 'string' || !value.clientSecret.trim()) return null;
    return { clientId: value.clientId, clientSecret: value.clientSecret };
}
