import { MCP_OAUTH_AUTHORIZE_PATH } from '@happier-dev/protocol/mcp/mcpOAuthWebConsentV1';

/**
 * Read the MCP authorization intent from the current Web entry, including
 * Server-selected mounts. The consent flow binds the request to the active Home.
 */
export function readMcpOAuthAuthorizeReturnUrl(): URL | null {
    if (typeof window === 'undefined' || !window.location?.href) return null;
    const location = new URL(window.location.href);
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
