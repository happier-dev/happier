import { resolveDefaultWebappUrl } from '@happier-dev/cli-common/happierCloud';
import { canonicalizeServerUrl } from './serverUrlCanonical';

export function resolveWebappUrlFromServerUrl(serverUrl: string): string {
    const normalized = String(serverUrl ?? '').trim();
    if (!normalized) return normalized;

    try {
        const parsed = new URL(normalized);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return normalized;
        }
        return resolveDefaultWebappUrl(`${parsed.origin}${parsed.pathname}`);
    } catch {
        return normalized;
    }
}

/** Use an app route and a Home address; the browser resolves its own Account. */
export function buildHomeApplicationUrl(routePath: string, serverUrl: string): string | null {
    const home = canonicalizeServerUrl(serverUrl);
    if (!home || !routePath.startsWith('/') || /^[\/][\/\\]/u.test(routePath)) return null;
    const webapp = new URL(resolveWebappUrlFromServerUrl(home));
    const url = new URL(routePath, webapp);
    if (url.origin !== webapp.origin || url.hash) return null;
    url.searchParams.set('server', home);
    return url.href;
}
