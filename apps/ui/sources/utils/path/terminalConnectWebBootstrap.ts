export const TERMINAL_CONNECT_WEB_BOOTSTRAP_STORAGE_KEY = 'happier:terminalConnect:webBootstrapHash:v1';

function normalizeWebPathname(raw: string): string {
    let path = String(raw ?? '');
    if (!path.startsWith('/')) path = `/${path}`;
    return path.replace(/\/+$/, '') || '/';
}

function isTerminalConnectPath(pathname: string): boolean {
    return normalizeWebPathname(pathname) === '/terminal/connect';
}

/**
 * Work around Expo Router's initial web linking handling when a deep-link includes a hash fragment.
 *
 * We stash the fragment in sessionStorage and remove it from the visible URL *before* the router initializes.
 * The terminal connect route reads the stashed fragment. It stays until the question is answered or the saved
 * request takes over, because the router keeps it out of the address and a reload must still have it.
 */
export function bootstrapTerminalConnectWebHash(params: Readonly<{
    url: URL;
    sessionStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
    history: Pick<History, 'replaceState'>;
}>): void {
    if (!isTerminalConnectPath(params.url.pathname)) {
        // A link its page never read must not be asked on a later visit.
        invalidateTerminalConnectWebBootstrapHash(params.sessionStorage);
        return;
    }
    const hash = String(params.url.hash ?? '');
    if (!hash) return;
    // Key links (`#key=`) and descriptor links (`#v4=`, buildTerminalConnectWebHref) both carry the pairing payload.
    if (!/[#&](?:key|v4)=/.test(hash)) return;

    try {
        params.sessionStorage.setItem(TERMINAL_CONNECT_WEB_BOOTSTRAP_STORAGE_KEY, hash);
    } catch {
        // Keep the hash visible when storage cannot take custody.
        return;
    }

    try {
        const normalizedPath = normalizeWebPathname(params.url.pathname);
        const search = String(params.url.search ?? '');
        params.history.replaceState(null, '', `${normalizedPath}${search}`);
    } catch {
        invalidateTerminalConnectWebBootstrapHash(params.sessionStorage);
    }
}

function invalidateTerminalConnectWebBootstrapHash(
    sessionStorage: Pick<Storage, 'setItem' | 'removeItem'>,
): void {
    try { sessionStorage.setItem(TERMINAL_CONNECT_WEB_BOOTSTRAP_STORAGE_KEY, ''); } catch { /* best-effort tombstone */ }
    try { sessionStorage.removeItem(TERMINAL_CONNECT_WEB_BOOTSTRAP_STORAGE_KEY); } catch { /* tombstone remains */ }
}

export function readTerminalConnectWebBootstrapHash(sessionStorage: Pick<Storage, 'getItem'>): string | null {
    try { return sessionStorage.getItem(TERMINAL_CONNECT_WEB_BOOTSTRAP_STORAGE_KEY) || null; } catch { return null; }
}

/** Drops this tab's stashed link. A platform without browser storage never stashed one. */
export function clearTerminalConnectWebBootstrapHash(matches?: (hash: string) => boolean): void {
    try {
        if (typeof window === 'undefined' || !window.sessionStorage) return;
        if (matches) {
            const hash = readTerminalConnectWebBootstrapHash(window.sessionStorage);
            if (!hash || !matches(hash)) return;
        }
        invalidateTerminalConnectWebBootstrapHash(window.sessionStorage);
    } catch { /* The browser denies storage, so nothing was stashed. */ }
}
