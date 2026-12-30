import type { WorkspaceUrlTransport } from './workspaceNavigationAdapter';
import type { WorkspaceNavigationEntry } from './workspaceNavigationHistory';
import { interceptUnsavedChangesBrowserPopState } from '@/utils/navigation/runGuardedNavigation';
import { readBrowserHistoryIndex, readBrowserHistoryNavigationAvailability } from '@/utils/navigation/browserHistoryNavigation';
import { attachWorkspaceBrowserEntryKey, hasWorkspaceRetainedDetailsBack, readAdmittedWorkspaceEntryHref, readWorkspaceBrowserEntryKey, setAdmittedWorkspaceEntryHref } from './workspaceBrowserHistory';

export { bindWorkspaceBrowserHistory, installWorkspaceBrowserHistory } from './workspaceBrowserHistory';

type BrowserHistoryBoundary = Pick<History, 'state' | 'pushState' | 'replaceState' | 'go'>;

/**
 * Expo mirrors the URL and can use one Expo ID for several native entries.
 * Each workspace key identifies the in-memory view for one native entry.
 */
export function createWorkspaceBrowserTransport(input: Readonly<{
    history: BrowserHistoryBoundary;
    getHref: () => string;
    mirror: (href: string, entry?: WorkspaceNavigationEntry) => void;
    createId: () => string;
    accept: (href: string, entry?: WorkspaceNavigationEntry, position?: number) => boolean | void;
    /** Settles the shared decision against the still-current destination, including cancellation. */
    guard?: (direction: -1 | 1, proceed: () => void, intent?: 'traversal', entry?: WorkspaceNavigationEntry) => boolean | Promise<boolean>;
    needsGuard?: (direction: -1 | 1) => boolean;
}>): WorkspaceUrlTransport & Readonly<{
    enterHref: (href: string, replace: boolean, admitted?: boolean) => void;
    readAdmittedHref: () => string | null;
    retainCurrentHref: () => (() => void) | undefined;
    acceptPopState: (state: unknown, event?: PopStateEvent) => boolean;
}> {
    // Workspace positions address restored views; native positions measure traversal deltas.
    // A reload rebuilds the former, but must never reset the latter's coordinate system.
    const entries = new Map<string, Readonly<{ entry: WorkspaceNavigationEntry; position: number; browserPosition: number }>>();
    let currentPosition: number | null = null;
    let authorizedPosition: number | null = null;
    let pending: { sourcePosition: number; delta: number; deciding: boolean; entry?: WorkspaceNavigationEntry } | null = null;
    const writeHref = (href: string, replace: boolean, retainedDetailsBack = false) => {
        pending = null;
        authorizedPosition = null;
        const state = replace ? input.history.state : null;
        const key = readWorkspaceBrowserEntryKey(state) ?? input.createId();
        const next = attachWorkspaceBrowserEntryKey(state, key, retainedDetailsBack);
        if (replace) input.history.replaceState(next, '', href);
        else input.history.pushState(next, '', href);
        return key;
    };
    return {
        readAdmittedHref() {
            return readAdmittedWorkspaceEntryHref();
        },
        retainCurrentHref() {
            if (readAdmittedWorkspaceEntryHref() !== null) return;
            const href = input.getHref();
            if (href.split(/[?#]/)[0] === '/') return;
            setAdmittedWorkspaceEntryHref(href);
            return () => { if (readAdmittedWorkspaceEntryHref() === href) setAdmittedWorkspaceEntryHref(null); };
        },
        enterHref(href, replace, admitted = false) {
            setAdmittedWorkspaceEntryHref(null);
            const key = writeHref(href, replace);
            // Retain the exact address as serialized by the browser on its first write.
            if (admitted) setAdmittedWorkspaceEntryHref(input.getHref());
            // A replaced unbound URL must not retain the old tab's identity.
            entries.delete(key);
            currentPosition = readBrowserHistoryIndex(input.history) ?? null;
            input.mirror(href);
        },
        canTraverse(direction) {
            const availability = readBrowserHistoryNavigationAvailability(input.history);
            return availability ? direction === -1 ? availability.canNavigateBack : availability.canNavigateForward : undefined;
        },
        hasRetainedDetailsBack() {
            return hasWorkspaceRetainedDetailsBack(input.history.state);
        },
        adoptCurrent(entry, position) {
            pending = null;
            authorizedPosition = null;
            currentPosition = readBrowserHistoryIndex(input.history) ?? position;
            const state = input.history.state;
            const existingKey = readWorkspaceBrowserEntryKey(state);
            const key = existingKey ?? input.createId();
            entries.set(key, { entry, position, browserPosition: currentPosition });
            if (existingKey === null) input.history.replaceState(attachWorkspaceBrowserEntryKey(state, key), '', input.getHref());
            this.retainCurrentHref();
        },
        commit(href, entry, replace, position) {
            setAdmittedWorkspaceEntryHref(null);
            // The adapter already admitted the opener as the preceding entry.
            // Keep that fact on the native entry that survives a page reload.
            const retainedDetailsBack = entry.target.kind === 'sessionDetails' && entry.retainedFromTabId !== undefined;
            const key = writeHref(href, replace, retainedDetailsBack);
            currentPosition = readBrowserHistoryIndex(input.history) ?? position;
            entries.set(key, { entry, position, browserPosition: currentPosition });
            // The workspace admitted this URL. Expo may still serialize its parent
            // while its hidden scene mounts, just as on initial entry.
            this.retainCurrentHref();
            input.mirror(href, entry);
        },
        traverse(direction) { input.history.go(direction); },
        acceptPopState(state, event) {
            const key = readWorkspaceBrowserEntryKey(state);
            const found = key ? entries.get(key) : undefined;
            const browserPosition = readBrowserHistoryIndex({ state }) ?? found?.browserPosition;
            if (browserPosition === undefined) {
                // Only a genuinely unannotated entry has unknown direction.
                // Reload loses workspace views, not the native traversal coordinates.
                if (event && interceptUnsavedChangesBrowserPopState(event)) {
                    // The unannotated fallback restored the source with a push.
                    // Its native coordinate changed; the workspace view did not.
                    currentPosition = readBrowserHistoryIndex(input.history) ?? currentPosition;
                    return true;
                }
                // A reload retires this page's entry map, not the browser's
                // history. Admit its URL through the same destination owner;
                // acceptance adopts the current entry without pushing another.
                if (input.accept(input.getHref()) !== true) return false;
                input.mirror(input.getHref());
                return true;
            }
            if (pending) {
                const decision = pending;
                if (browserPosition !== decision.sourcePosition) {
                    // Repeated traversal while the decision is open restores the
                    // same source, without replacing its original continuation.
                    if (currentPosition !== null) input.history.go(currentPosition - browserPosition);
                    return true;
                }
                if (decision.deciding) return true;
                decision.deciding = true;
                const direction = decision.delta < 0 ? -1 : 1;
                const proceed = () => {
                    if (pending !== decision) return;
                    pending = null;
                    authorizedPosition = decision.sourcePosition + decision.delta;
                    input.history.go(decision.delta);
                };
                const result = input.guard
                    ? input.guard(direction, proceed, decision.delta === -1 ? 'traversal' : undefined, decision.entry)
                    : proceed();
                // Keep editing/refused Save end this traversal. A later gesture
                // must get its own direction and continuation, not this target.
                void Promise.resolve(result).then(() => {
                    if (pending === decision) pending = null;
                }, () => {
                    if (pending === decision) pending = null;
                });
                return true;
            }
            const direction = currentPosition !== null && browserPosition < currentPosition ? -1 : 1;
            if (currentPosition !== null && browserPosition !== currentPosition && authorizedPosition !== browserPosition
                && input.guard && (input.needsGuard?.(direction) ?? true)) {
                const delta = browserPosition - currentPosition;
                pending = { sourcePosition: currentPosition, delta, deciding: false, entry: found?.entry };
                // Native pop already changed the URL. Restore the source without adding
                // an entry before asking its editor to leave.
                input.history.go(-delta);
                return true;
            }
            pending = null;
            authorizedPosition = null;
            currentPosition = browserPosition;
            if (found) input.accept(input.getHref(), found.entry, found.position);
            else if (input.accept(input.getHref()) !== true) return false;
            input.mirror(input.getHref());
            return true;
        },
    };
}
