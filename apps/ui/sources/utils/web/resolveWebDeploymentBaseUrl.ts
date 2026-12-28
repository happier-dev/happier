/**
 * Expo inlines the export's experiments.baseUrl as EXPO_BASE_URL.
 * Resolve assets from that base so navigation and deep links cannot move them.
 */
export function resolveWebDeploymentBaseUrl(exportBasePath = process.env.EXPO_BASE_URL): string {
    const origin = (globalThis as { location?: { origin?: unknown } }).location?.origin;
    if (typeof origin !== 'string' || origin.length === 0) {
        return '';
    }
    const basePath = String(exportBasePath ?? '').trim().replace(/^\/+|\/+$/gu, '');
    return basePath === '' ? origin : `${origin}/${basePath}`;
}
