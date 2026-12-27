import * as React from 'react';
import { Platform } from 'react-native';
import { getPendingTerminalConnect } from '@/sync/domains/pending/pendingTerminalConnect';
import { clearTerminalConnectWebBootstrapHash, readTerminalConnectWebBootstrapHash } from '@/utils/path/terminalConnectWebBootstrap';
import { hasTerminalConnectWebQueryInput, parseTerminalConnectUrl, TERMINAL_CONNECT_WEB_PATH, type ParsedTerminalConnectUrl } from '@/utils/path/terminalConnectUrl';
import { usePendingTerminalConnect } from './usePendingTerminalConnect';

function scrubResumableRequest(request: ParsedTerminalConnectUrl) {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const pending = getPendingTerminalConnect();
    // Custody reads are Home-scoped. Keep the input until the target is focused and resumable.
    if (request.compatibility || (pending?.publicKeyB64Url === request.publicKeyB64Url
        && pending.serverIdentityId === request.serverIdentityId
        && pending.pairing?.secretB64Url === request.pairing?.secretB64Url)) {
        window.history.replaceState(null, '', window.location.pathname);
        clearTerminalConnectWebBootstrapHash();
    }
}

/** Web-only input/bootstrap adapter. Continuation and approval have no browser-location dependency. */
export function useTerminalConnectWebRequest(routerHash: string | undefined) {
    // A link opened in the tab that already shows this page changes only the part after '#', which the router doesn't tell.
    const [opened, setOpened] = React.useState<Readonly<{ hash: string; routerHash: string | undefined }> | null>(null);
    React.useEffect(() => {
        if (Platform.OS !== 'web' || typeof window === 'undefined') return;
        const readOpened = () => {
            const hash = window.location.hash.slice(1);
            if (hash) setOpened({ hash, routerHash });
        };
        window.addEventListener('hashchange', readOpened);
        return () => window.removeEventListener('hashchange', readOpened);
    }, [routerHash]);
    const routeHash = opened && opened.routerHash === routerHash ? opened.hash : routerHash;
    const processedInputRef = React.useRef<string | undefined>(undefined);
    const [request, setRequest] = React.useState<ParsedTerminalConnectUrl | null>(null);
    const [hashProcessed, setHashProcessed] = React.useState(false);
    const pending = usePendingTerminalConnect(hashProcessed && request === null && !routeHash && !processedInputRef.current);
    React.useEffect(() => {
        if (Platform.OS !== 'web' || typeof window === 'undefined') return;
        if (hashProcessed && (!routeHash || processedInputRef.current === routeHash)) return;
        const search = window.location.search;
        processedInputRef.current = routeHash || window.location.hash
            || (hasTerminalConnectWebQueryInput(search) ? search : undefined);
        let sourceUrl = routeHash
            ? new URL(`${TERMINAL_CONNECT_WEB_PATH}#${routeHash}`, window.location.href).href
            : window.location.href;
        let parsed = parseTerminalConnectUrl(sourceUrl);
        if (!parsed && !processedInputRef.current) {
            try {
                const hash = window.sessionStorage ? readTerminalConnectWebBootstrapHash(window.sessionStorage) : null;
                if (hash) {
                    processedInputRef.current = hash;
                    sourceUrl = new URL(`${TERMINAL_CONNECT_WEB_PATH}${hash.startsWith('#') ? hash : `#${hash}`}`, window.location.href).href;
                    parsed = parseTerminalConnectUrl(sourceUrl);
                }
            } catch {
                // The visible URL remains authoritative when browser storage is unavailable.
            }
        }
        if (parsed) scrubResumableRequest(parsed);
        setRequest(parsed);
        setHashProcessed(true);
    }, [hashProcessed, routeHash]);
    const scrubIfResumable = React.useCallback(() => {
        if (request) scrubResumableRequest(request);
    }, [request]);
    return { request: request ?? pending, hashProcessed, scrubIfResumable, hasDirectInput: Boolean(request || processedInputRef.current || routeHash) };
}
