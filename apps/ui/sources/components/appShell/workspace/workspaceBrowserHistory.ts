import { interceptUnsavedChangesBrowserPopState } from '@/utils/navigation/runGuardedNavigation';
import {
    BROWSER_HISTORY_NAVIGATION_CHANGED,
    readBrowserHistoryIndex,
    readBrowserHistoryNavigationAvailability,
    trackBrowserHistoryNavigation,
} from '@/utils/navigation/browserHistoryNavigation';

let browserWindow: Window | null = null;
let releaseBrowserHistoryNavigation: (() => void) | null = null;
let admittedEntryHref: string | null = null;
const admittedEntryListeners = new Set<() => void>();
const WORKSPACE_ENTRY_KEY = '__happierWorkspaceBrowserEntry';
const RETAINED_DETAILS_BACK_KEY = '__happierWorkspaceRetainedDetailsBack';
const WIZARD_ENTRY_KEY = '__happierWizardBrowserEntry';
let currentBrowserPosition: number | undefined;
let restoringOverlayPosition: number | undefined;
let returningFromDiscardedWizardEntry: number | undefined;

export type WorkspaceBrowserHistoryBinding = Readonly<{
    acceptPopState?: (state: unknown, event: PopStateEvent) => boolean;
    hasBrowserBackLayer?: () => boolean;
    dispatchBrowserBackToLayerStack?: () => boolean;
}>;

let workspaceHistoryBinding: WorkspaceBrowserHistoryBinding | null = null;
type ArmedWizardBrowserEntry = { position: number | undefined; onBack: () => void };
let armedWizardBrowserEntry: ArmedWizardBrowserEntry | null = null;

function readWizardEntryPosition(state: unknown): number | undefined {
    const position = readBrowserHistoryIndex({ state });
    return position !== undefined && state !== null && typeof state === 'object'
        && (state as Record<string, unknown>)[WIZARD_ENTRY_KEY] === position ? position : undefined;
}

function withoutWizardEntry(state: unknown): unknown {
    if (state === null || typeof state !== 'object' || !(WIZARD_ENTRY_KEY in state)) return state;
    const clean = { ...state } as Record<string, unknown>;
    delete clean[WIZARD_ENTRY_KEY];
    return clean;
}

export function readWorkspaceBrowserEntryKey(state: unknown): string | null {
    if (!state || typeof state !== 'object') return null;
    const key = (state as Record<string, unknown>)[WORKSPACE_ENTRY_KEY];
    return typeof key === 'string' ? key : null;
}

export function hasWorkspaceRetainedDetailsBack(state: unknown): boolean {
    return state !== null && typeof state === 'object'
        && (state as Record<string, unknown>)[RETAINED_DETAILS_BACK_KEY] === true;
}

export function attachWorkspaceBrowserEntryKey(state: unknown, key: string, retainedDetailsBack = false): Record<string, unknown> {
    const next: Record<string, unknown> = {
        ...(state && typeof state === 'object' ? state : {}), [WORKSPACE_ENTRY_KEY]: key,
    };
    if (retainedDetailsBack) next[RETAINED_DETAILS_BACK_KEY] = true;
    else delete next[RETAINED_DETAILS_BACK_KEY];
    return next;
}

export function readAdmittedWorkspaceEntryHref(): string | null {
    return admittedEntryHref;
}

export function subscribeAdmittedWorkspaceEntryHref(listener: () => void): () => void {
    admittedEntryListeners.add(listener);
    return () => { admittedEntryListeners.delete(listener); };
}

export function setAdmittedWorkspaceEntryHref(href: string | null): void {
    if (admittedEntryHref === href) return;
    admittedEntryHref = href;
    for (const listener of admittedEntryListeners) listener();
}

function returnFromWizardEntry(from: number, to: number): void {
    returningFromDiscardedWizardEntry = to;
    window.history.go(to - from);
}

function onWorkspacePopState(event: PopStateEvent): void {
    const position = readBrowserHistoryIndex({ state: event.state });
    if (returningFromDiscardedWizardEntry !== undefined) {
        const returnPosition = returningFromDiscardedWizardEntry;
        returningFromDiscardedWizardEntry = undefined;
        if (position === returnPosition) {
            currentBrowserPosition = position;
            event.stopImmediatePropagation();
            return;
        }
    }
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
    const previousPosition = currentBrowserPosition;
    currentBrowserPosition = position;
    setAdmittedWorkspaceEntryHref(null);
    const wizard = armedWizardBrowserEntry;
    if (wizard && position !== undefined && previousPosition === position + 1
        && wizard.position === previousPosition) {
        wizard.position = undefined;
        event.stopImmediatePropagation();
        wizard.onBack();
        return;
    }
    if (position !== undefined && previousPosition !== undefined && position !== previousPosition
        && readWizardEntryPosition(event.state) === position) {
        event.stopImmediatePropagation();
        if (position < previousPosition) {
            window.history.back();
        } else if (readBrowserHistoryNavigationAvailability({ state: event.state })?.canNavigateForward) {
            window.history.forward();
        } else {
            // Browsers cannot delete an entry. Return to the entry Forward left
            // when the closed workflow is the last one in history.
            returnFromWizardEntry(position, previousPosition);
        }
        return;
    }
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
    if (path === '/') return entryHref;
    if (entry.pathname.startsWith(`${path}/`)) {
        // A mounting parent repeats the entry's own query. One that names something else,
        // like a phone Session's Chat, is where the person went.
        return [...candidate.searchParams].every(([name, value]) => entry.searchParams.getAll(name).includes(value)) ? entryHref : url;
    }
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
    setAdmittedWorkspaceEntryHref(null);
    restoringOverlayPosition = undefined;
    returningFromDiscardedWizardEntry = undefined;
    const target = window;
    releaseBrowserHistoryNavigation = trackBrowserHistoryNavigation(target.history,
        () => {
            currentBrowserPosition = readBrowserHistoryIndex(target.history);
            const wizard = armedWizardBrowserEntry;
            if (wizard && readWizardEntryPosition(target.history.state) !== wizard.position) wizard.position = undefined;
            const { pathname, search, hash } = target.location;
            if (admittedEntryHref !== null && pathname + search + hash !== admittedEntryHref) setAdmittedWorkspaceEntryHref(null);
            target.dispatchEvent(new Event(BROWSER_HISTORY_NAVIGATION_CHANGED));
        },
        (state, url) => {
            const projected = url === undefined ? undefined : projectAdmittedEntryUrl(target, url);
            const clean = withoutWizardEntry(state);
            if (readWorkspaceBrowserEntryKey(clean) !== null) return { state: clean, url: projected };
            const sameAddress = projected === undefined || new URL(projected, target.location.href).href === target.location.href;
            if (sameAddress) {
                // Expo can replace its navigator state without leaving the native
                // entry. Preserve the owner only while mirroring that address.
                const key = readWorkspaceBrowserEntryKey(target.history.state);
                if (key !== null) return {
                    state: attachWorkspaceBrowserEntryKey(clean, key, hasWorkspaceRetainedDetailsBack(target.history.state)),
                    url: projected,
                };
                const position = readWizardEntryPosition(target.history.state);
                if (position !== undefined) {
                    const next = clean !== null && typeof clean === 'object' ? clean : {};
                    return { state: { ...next, [WIZARD_ENTRY_KEY]: position }, url: projected };
                }
            }
            return { state: clean, url: projected };
        });
    currentBrowserPosition = readBrowserHistoryIndex(target.history);
    target.addEventListener('popstate', onWorkspacePopState, true);
    // A reloaded document mounts Welcome with no in-progress wizard to restore.
    const reloadedWizardPosition = readWizardEntryPosition(target.history.state);
    if (reloadedWizardPosition !== undefined) returnFromWizardEntry(reloadedWizardPosition, reloadedWizardPosition - 1);
}

/** Bind the mounted workspace transport to the already-installed browser owner. */
export function bindWorkspaceBrowserHistory(binding: WorkspaceBrowserHistoryBinding): () => void {
    installWorkspaceBrowserHistory();
    workspaceHistoryBinding = binding;
    return () => { if (workspaceHistoryBinding === binding) workspaceHistoryBinding = null; };
}

/** Give the wizard one native entry for Back while its workflow is presented. */
export function bindWizardBrowserBack(onBack: () => void) {
    installWorkspaceBrowserHistory();
    const entry: ArmedWizardBrowserEntry = { position: undefined, onBack };
    armedWizardBrowserEntry = entry;
    return {
        arm() {
            if (armedWizardBrowserEntry !== entry) return;
            const { history } = window;
            const position = readBrowserHistoryIndex(history);
            if (position === undefined || entry.position === position) return;
            if (readWizardEntryPosition(history.state) === position) {
                entry.position = position;
                return;
            }
            entry.position = position + 1;
            const state = withoutWizardEntry(history.state);
            const next = state !== null && typeof state === 'object' ? { ...state } as Record<string, unknown> : {};
            delete next[WORKSPACE_ENTRY_KEY];
            history.pushState({ ...next, [WIZARD_ENTRY_KEY]: entry.position }, '');
        },
        close() {
            const position = entry.position;
            if (armedWizardBrowserEntry !== entry || position === undefined
                || position !== readWizardEntryPosition(window.history.state)) return;
            entry.position = undefined;
            returnFromWizardEntry(position, position - 1);
        },
        release() {
            if (armedWizardBrowserEntry === entry) armedWizardBrowserEntry = null;
        },
    };
}
