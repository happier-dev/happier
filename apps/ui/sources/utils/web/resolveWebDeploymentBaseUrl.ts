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

/** The App's own page that holds foreign HTML; its frame leaves out allow-same-origin, so it can't act as the App. */
export function resolveWebSandboxPageUrl(hostOrigin: string, frame?: string): string {
    const url = new URL(`${resolveWebDeploymentBaseUrl()}/mcp-app-sandbox.html`, hostOrigin);
    const fragment = new URLSearchParams({ hostOrigin });
    // The browser records the fragment in resource timing without sending it to the server.
    if (frame !== undefined) fragment.set('frame', frame);
    url.hash = fragment.toString();
    return url.href;
}
