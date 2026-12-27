import { MCP_OAUTH_AUTHORIZE_PATH } from '@happier-dev/protocol/mcp/mcpOAuthWebConsentV1';

/** Preserve only a Home MCP authorization request through Web sign-in. */
export function readMcpOAuthAuthorizeReturnUrl(): URL | null {
    if (typeof window === 'undefined' || !window.location?.href) return null;
    const location = new URL(window.location.href);
    const mount = String(process.env.EXPO_BASE_URL ?? '').trim().replace(/^\/+|\/+$/u, '');
    const landing = location.pathname.replace(/\/(?:index\.html)?$/u, '');
    if (landing !== '' && landing !== '/ui' && landing !== `/${mount}`) return null;
    const returnTo = location.searchParams.get('returnTo');
    if (!returnTo) return null;
    try {
        const url = new URL(returnTo);
        return (url.protocol === 'https:' || url.protocol === 'http:')
            && url.pathname.endsWith(MCP_OAUTH_AUTHORIZE_PATH) && !url.username && !url.password && !url.hash
            ? url
            : null;
    } catch {
        return null;
    }
}
