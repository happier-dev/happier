export const MCP_OAUTH_AUTHORIZE_PATH = '/oauth/mcp/authorize';

/** Preserve only a Home MCP authorization request through Web sign-in. */
export function readMcpOAuthAuthorizeReturnUrl(): URL | null {
    if (typeof window === 'undefined' || !window.location?.href) return null;
    const location = new URL(window.location.href);
    if (location.pathname !== '/' && location.pathname !== '/index.html') return null;
    const returnTo = location.searchParams.get('returnTo');
    if (!returnTo) return null;
    try {
        const url = new URL(returnTo);
        return (url.protocol === 'https:' || url.protocol === 'http:')
            && url.pathname === MCP_OAUTH_AUTHORIZE_PATH && !url.username && !url.password && !url.hash
            ? url
            : null;
    } catch {
        return null;
    }
}
