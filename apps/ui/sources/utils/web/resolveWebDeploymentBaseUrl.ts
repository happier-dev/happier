/**
 * Expo inlines the export's experiments.baseUrl as EXPO_BASE_URL.
 * Resolve assets from that base so navigation and deep links cannot move them.
 */
export function resolveWebDeploymentBaseUrl(): string {
    const origin = (globalThis as { location?: { origin?: unknown } }).location?.origin;
    if (typeof origin !== 'string' || origin.length === 0) {
        return '';
    }
    const basePath = String(process.env.EXPO_BASE_URL ?? '').trim().replace(/^\/+|\/+$/u, '');
    return basePath === '' ? origin : `${origin}/${basePath}`;
}
