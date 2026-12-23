/**
 * Happier Cloud status, as the monitor reports it: the healthchecks.io badge for the check named "Happier Cloud".
 * Both badge URLs are public and answer with `Access-Control-Allow-Origin: *` and `no-store`, so /status reads the JSON
 * straight from the page; the site serves no CSP that would need a `connect-src` for it (public/_headers).
 *
 * /status prerenders the SVG badge as its no-script state (pages/html/status.ts); its page script (pages/status.js)
 * asks checkCloudStatus about once a minute while the tab is visible.
 */
const BADGE = 'https://healthchecks.io/b/2/a5c2c79d-8540-4e3b-8584-63fec45d7563';
export const CLOUD_STATUS_JSON_URL = `${BADGE}.json`;
export const CLOUD_STATUS_BADGE_URL = `${BADGE}.svg`;

/** `unavailable` means the monitor could not be read. It never stands in for `up`. */
export type CloudStatus = 'up' | 'down' | 'unavailable';

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export async function checkCloudStatus(fetcher: Fetcher = (url, init) => fetch(url, init)): Promise<CloudStatus> {
    try {
        const response = await fetcher(CLOUD_STATUS_JSON_URL, { cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' });
        if (!response.ok) return 'unavailable';
        const body: unknown = await response.json();
        const status = typeof body === 'object' && body !== null ? (body as { status?: unknown }).status : undefined;
        return status === 'up' || status === 'down' ? status : 'unavailable';
    } catch {
        return 'unavailable';
    }
}
