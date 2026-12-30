import * as React from 'react';
import { Platform } from 'react-native';
import { isSameTerminalConnectRequest } from '@/sync/domains/pending/pendingTerminalConnect.shared';
import { clearTerminalConnectWebBootstrapHash, readTerminalConnectWebBootstrapHash } from '@/utils/path/terminalConnectWebBootstrap';
import { hasTerminalConnectWebQueryInput, parseTerminalConnectUrl, TERMINAL_CONNECT_WEB_PATH, type ParsedTerminalConnectUrl } from '@/utils/path/terminalConnectUrl';

function webHashUrl(hash: string): string {
    return new URL(`${TERMINAL_CONNECT_WEB_PATH}#${hash.replace(/^#/, '')}`, window.location.href).href;
}

/** Web input adapter. The continuation owns the question after intake. */
export function useTerminalConnectWebRequest(routerHash: string | undefined) {
    // Undefined is before the first browser read. Null is an address without fresh input.
    const [input, setInput] = React.useState<string | null>();
    React.useEffect(() => {
        if (Platform.OS !== 'web' || typeof window === 'undefined') return;
        const read = (hash: string | undefined) => {
            const { href, search } = new URL(window.location.href);
            let source: string | undefined;
            if (hash) source = webHashUrl(hash);
            else if (hasTerminalConnectWebQueryInput(search)) source = href;
            else {
                try {
                    const stashed = readTerminalConnectWebBootstrapHash(window.sessionStorage);
                    if (stashed) source = webHashUrl(stashed);
                } catch { /* The browser denies storage. */ }
            }
            setInput(source ?? null);
        };
        read(routerHash || new URL(window.location.href).hash);
        const readOpened = () => {
            if (window.location.hash) read(window.location.hash);
        };
        window.addEventListener('hashchange', readOpened);
        return () => window.removeEventListener('hashchange', readOpened);
    }, [routerHash]);
    const request = React.useMemo(() => input ? parseTerminalConnectUrl(input) : undefined, [input]);
    const scrubIfResumable = React.useCallback((captured: ParsedTerminalConnectUrl) => {
        if (Platform.OS !== 'web' || typeof window === 'undefined') return;
        // The continuation may have taken custody after a different link reached the browser.
        const { hash, href, pathname, search } = new URL(window.location.href);
        if (isSameTerminalConnectRequest(parseTerminalConnectUrl(href), captured)) {
            window.history.replaceState(null, '', hash ? pathname + search : pathname);
        }
        clearTerminalConnectWebBootstrapHash(hash => isSameTerminalConnectRequest(parseTerminalConnectUrl(webHashUrl(hash)), captured));
        // Compatibility problems have no durable request, so the owner keeps their presentation.
        setInput(previous => previous && isSameTerminalConnectRequest(parseTerminalConnectUrl(previous), captured)
            ? null : previous);
    }, []);
    return { request, hashProcessed: input !== undefined, scrubIfResumable };
}
