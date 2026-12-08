import { interceptUnsavedChangesBrowserPopState } from '@/utils/navigation/runGuardedNavigation';
import { BROWSER_HISTORY_NAVIGATION_CHANGED, readBrowserHistoryIndex, trackBrowserHistoryNavigation } from '@/utils/navigation/browserHistoryNavigation';

let browserWindow: Window | null = null;
let releaseBrowserHistoryNavigation: (() => void) | null = null;
let admittedEntryHref: string | null = null;
let currentBrowserPosition: number | undefined;
let restoringOverlayPosition: number | undefined;

export type WorkspaceBrowserHistoryBinding = Readonly<{
    acceptPopState?: (state: unknown, event: PopStateEvent) => boolean;
    hasBrowserBackLayer?: () => boolean;
    dispatchBrowserBackToLayerStack?: () => boolean;
}>;

let workspaceHistoryBinding: WorkspaceBrowserHistoryBinding | null = null;

export function readAdmittedWorkspaceEntryHref(): string | null {
    return admittedEntryHref;
}

export function setAdmittedWorkspaceEntryHref(href: string | null): void {
    admittedEntryHref = href;
}

function onWorkspacePopState(event: PopStateEvent): void {
    const position = readBrowserHistoryIndex({ state: event.state });
    // Overlay custody is document-wide, including phone routes rendered by Expo
    // without a workspace transport. Restore the native entry before dismissing,
    // so the next Back traverses normally and closing a control adds no history.
    if (restoringOverlayPosition !== undefined && position !== undefined) {
        event.stopImmediatePropagation();
        if (position !== restoringOverlayPosition) {
            window.history.go(restoringOverlayPosition - position);
        } else {
            restoringOverlayPosition = undefined;
            workspaceHistoryBinding?.dispatchBrowserBackToLayerStack?.();
        }
        return;
    }
    if (position !== undefined && currentBrowserPosition !== undefined
        && position < currentBrowserPosition && workspaceHistoryBinding?.hasBrowserBackLayer?.()) {
        event.stopImmediatePropagation();
        restoringOverlayPosition = currentBrowserPosition;
        window.history.go(currentBrowserPosition - position);
        return;
    }
    currentBrowserPosition = position;
    admittedEntryHref = null;
    if (workspaceHistoryBinding?.acceptPopState?.(event.state, event)) {
        event.stopImmediatePropagation();
        return;
    }
    // Only an unbound/unrecognized entry has no direction-aware owner.
    interceptUnsavedChangesBrowserPopState(event);
}

function projectAdmittedEntryUrl(target: Window, url: string | URL): string | URL {
    const entryHref = admittedEntryHref;
    const { location } = target;
    if (!entryHref || location.pathname + location.search + location.hash !== entryHref) return url;
    const candidate = new URL(url, location.href);
    if (candidate.origin !== location.origin) return url;
    // Expo can publish a navigator's index or serialize the same child query
    // differently while the authenticated shell and its replacement are mounting.
    const path = candidate.pathname;
    const entry = new URL(entryHref, location.href);
    if (path === '/' || entry.pathname.startsWith(`${path}/`)) return entryHref;
    if (path !== entry.pathname) return url;
    candidate.searchParams.sort();
    entry.searchParams.sort();
    return candidate.search === entry.search && candidate.hash === entry.hash ? entryHref : url;
}

/** App-entry bootstrap: one capture owner, before Expo evaluates its history mirror. */
export function installWorkspaceBrowserHistory(): void {
    if (typeof window === 'undefined' || !window.history || typeof window.addEventListener !== 'function' || browserWindow === window) return;
    browserWindow?.removeEventListener('popstate', onWorkspacePopState, true);
    releaseBrowserHistoryNavigation?.();
    browserWindow = window;
    admittedEntryHref = null;
    restoringOverlayPosition = undefined;
    const target = window;
    releaseBrowserHistoryNavigation = trackBrowserHistoryNavigation(target.history,
        () => {
            currentBrowserPosition = readBrowserHistoryIndex(target.history);
            const { pathname, search, hash } = target.location;
            if (admittedEntryHref !== null && pathname + search + hash !== admittedEntryHref) admittedEntryHref = null;
            target.dispatchEvent(new Event(BROWSER_HISTORY_NAVIGATION_CHANGED));
        },
        url => projectAdmittedEntryUrl(target, url));
    currentBrowserPosition = readBrowserHistoryIndex(target.history);
    window.addEventListener('popstate', onWorkspacePopState, true);
}

/** Bind the mounted workspace transport to the already-installed browser owner. */
export function bindWorkspaceBrowserHistory(binding: WorkspaceBrowserHistoryBinding): () => void {
    installWorkspaceBrowserHistory();
    workspaceHistoryBinding = binding;
    return () => { if (workspaceHistoryBinding === binding) workspaceHistoryBinding = null; };
}
