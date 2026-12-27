import { resolveDefaultWebappUrl } from '@happier-dev/cli-common/happierCloud';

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
