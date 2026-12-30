import type { UnsavedChangesDecision } from '@/utils/ui/promptUnsavedChangesAlert';

type RefLike<T> = { current: T };

export type ActiveUnsavedChangesGuard = Readonly<{
    isDirtyRef: RefLike<boolean>;
    ignoreRef?: RefLike<boolean> | null;
    requestDecision: () => Promise<UnsavedChangesDecision>;
    /** Flush editor-owned pending input before this locked dirty decision. */
    prepareGuard?: () => void | Promise<void>;
    /** Restorable content flushes locally; other forms use their existing departure decision. */
    preparePresentationTransfer?: () => boolean | Promise<boolean>;
    onDiscard?: () => void | Promise<void>;
    onSave?: () => boolean | Promise<boolean>;
    continueOnSave?: boolean;
    /** An authoring host's continuation for an app-initiated Back/history step. */
    onHistoryLeave?: () => void | Promise<void>;
    /** A host-owned internal Back step retains the same edited content. */
    canLeaveHistoryWithoutDiscard?: () => boolean;
    /** The workspace tab whose page holds the draft, also when a pane inside that page registered it. */
    tabId?: string | null;
    tag: string;
}>;

/** `history` lets the page choose its own Back step; `traversal` already names the entry it goes to. */
export type NavigationDepartureIntent = 'history' | 'traversal';

let activeUnsavedChangesGuard: ActiveUnsavedChangesGuard | null = null;
const mountedGuards = new Map<string | null, Set<ActiveUnsavedChangesGuard>>();
let activeBrowserEntry: Readonly<{ href: string; state: unknown }> | null = null;
let authorizedBrowserTraversal = false;
const guardsInFlight = new WeakSet<RefLike<boolean>>();
const guardsContinuing = new WeakSet<RefLike<boolean>>();

/** Only a backwards stack step may spend page-local history. */
export function isBackwardRouteRemovalAction(action: unknown): boolean {
    if (typeof action !== 'object' || action === null) return false;
    const type = (action as Readonly<{ type?: unknown }>).type;
    return type === 'GO_BACK' || type === 'POP';
}

export function getActiveUnsavedChangesGuard(): ActiveUnsavedChangesGuard | null {
    return activeUnsavedChangesGuard;
}

/** Mounted bodies retain their guard; shell-owned authoring has no destination tab. */
export function registerMountedTabUnsavedChangesGuard(tabId: string | null, guard: ActiveUnsavedChangesGuard): () => void {
    let guards = mountedGuards.get(tabId);
    if (!guards) {
        guards = new Set();
        mountedGuards.set(tabId, guards);
    }
    const registered = guards;
    registered.add(guard);
    return () => {
        registered.delete(guard);
        if (registered.size === 0 && mountedGuards.get(tabId) === registered) mountedGuards.delete(tabId);
    };
}

function mountedGuardsForTab(tabId: string): ActiveUnsavedChangesGuard[] {
    return [...mountedGuards].flatMap(([key, guards]) => [...guards].filter(guard => key === tabId || guard.tabId === tabId));
}

/** A hidden tab with unsaved work keeps its page mounted. */
export function mountedTabHoldsUnsavedWork(tabId: string): boolean {
    return mountedGuardsForTab(tabId).some(guard => guard.isDirtyRef.current && !guard.ignoreRef?.current);
}

export async function prepareMountedTabPresentationTransfer(tabId: string): Promise<boolean> {
    for (const guard of mountedGuardsForTab(tabId)) if (!await preparePresentationTransfer(guard)) return false;
    return true;
}

/** The Home ended this sign-in, so its workspace goes now. Restorable drafts flush locally and nobody is asked. */
export async function flushMountedWindowDrafts(): Promise<void> {
    const guards = [...mountedGuards.values()].flatMap(bucket => [...bucket]).concat(activeUnsavedChangesGuard ?? []);
    await Promise.allSettled(guards.map(async guard => await guard.preparePresentationTransfer?.()));
}

/** A full window releases every retained editor and its active form through the same guard owner. */
export async function prepareMountedWindowPresentationTransfer(): Promise<boolean> {
    const guards = new Set([...mountedGuards.values()].flatMap(bucket => [...bucket]));
    if (activeUnsavedChangesGuard) guards.add(activeUnsavedChangesGuard);
    for (const guard of guards) if (!await preparePresentationTransfer(guard)) return false;
    return true;
}

async function preparePresentationTransfer(guard: ActiveUnsavedChangesGuard | null | undefined): Promise<boolean> {
    if (!guard) return true;
    if (guard.preparePresentationTransfer) {
        try { return await guard.preparePresentationTransfer(); } catch { return false; }
    }
    let admitted = false;
    await runUnsavedChangesGuard(guard, () => { admitted = true; });
    return admitted;
}

const removalsSpentOnPage = new WeakSet<object>();

/** The navigator tells every guard of a page about one removal; a step that kept the page has already answered it. */
export function spendRouteRemovalOnPage(action: unknown): void {
    if (typeof action === 'object' && action !== null) removalsSpentOnPage.add(action);
}

export function isRouteRemovalSpentOnPage(action: unknown): boolean {
    return typeof action === 'object' && action !== null && removalsSpentOnPage.has(action);
}

export function setActiveUnsavedChangesGuard(guard: ActiveUnsavedChangesGuard): void {
    activeUnsavedChangesGuard = guard;
    authorizedBrowserTraversal = false;
    activeBrowserEntry = typeof window !== 'undefined' && window.history && window.location
        ? { href: `${window.location.pathname}${window.location.search}${window.location.hash}`, state: window.history.state }
        : null;
}

export function clearActiveUnsavedChangesGuard(): void {
    activeUnsavedChangesGuard = null;
    activeBrowserEntry = null;
    authorizedBrowserTraversal = false;
}

/** Genuinely unannotated popstate: restore before catalog/URL admission. */
export function interceptUnsavedChangesBrowserPopState(event: PopStateEvent): boolean {
    if (authorizedBrowserTraversal) {
        // WorkspaceProvider is the sole browser history consumer. This is the
        // traversal whose dirty decision has already settled.
        authorizedBrowserTraversal = false;
        return false;
    }
    const guard = activeUnsavedChangesGuard;
    const entry = activeBrowserEntry;
    if (!guard || !entry || guard.ignoreRef?.current || (!guard.isDirtyRef.current && !guard.prepareGuard)) return false;
    event.stopImmediatePropagation();
    // Without native coordinates the popped entry stays directly behind this
    // restored one. Annotated entries restore through workspaceBrowserTransport.
    window.history.pushState(entry.state, '', entry.href);
    void runUnsavedChangesGuard(guard, () => {
        // Resume the unannotated entry that actually popped, rather than an
        // app-level Back destination inferred from the workspace's view history.
        authorizedBrowserTraversal = true;
        window.history.go(-1);
    });
    return true;
}

/** Close requires the mounted guard's ordinary continuation, including Save-and-retry semantics. */
export async function prepareMountedTabClose(tabId: string): Promise<boolean> {
    let admitted = false;
    await runGuardedTabNavigation([tabId], () => { admitted = true; });
    return admitted;
}

/** Moves a page that keeps its editor mounted. Its edits stay, so every navigation owner below admits this move unasked. */
export function navigateRetainingDraft<T>(isDirtyRef: RefLike<boolean>, navigate: () => T): T {
    const nested = guardsContinuing.has(isDirtyRef);
    guardsContinuing.add(isDirtyRef);
    try {
        return navigate();
    } finally {
        if (!nested) guardsContinuing.delete(isDirtyRef);
    }
}

export function runUnsavedChangesGuard(
    guard: ActiveUnsavedChangesGuard,
    navigate: () => void | Promise<void>,
    intent?: NavigationDepartureIntent,
): true | Promise<boolean> {
    const continueNavigation = (continuation = navigate) => navigateRetainingDraft(guard.isDirtyRef, continuation);
    if (guard.ignoreRef?.current || guardsContinuing.has(guard.isDirtyRef)) {
        const continuation = navigate();
        return continuation
            ? continuation.then(() => true)
            : true;
    }

    if (intent && guard.canLeaveHistoryWithoutDiscard?.()) {
        try {
            const continuation = continueNavigation(intent === 'history' && guard.onHistoryLeave ? guard.onHistoryLeave : navigate);
            return continuation ? continuation.then(() => true, () => false) : true;
        } catch {
            return Promise.resolve(false);
        }
    }

    if (!guard.isDirtyRef.current && !guard.prepareGuard) {
        const continuation = navigate();
        return continuation
            ? continuation.then(() => true)
            : true;
    }

    // An accepted departure may re-enter through the workspace router. Its
    // dirty decision is already settled; only unresolved dirty exits serialize.
    if (guardsInFlight.has(guard.isDirtyRef)) {
        return Promise.resolve(false);
    }

    guardsInFlight.add(guard.isDirtyRef);

    const run = async (): Promise<boolean> => {
        try {
            await guard.prepareGuard?.();
        } catch {
            return false;
        }

        if (!guard.isDirtyRef.current) {
            try {
                await continueNavigation();
            } catch {
                return false;
            }
            return true;
        }

        let decision: UnsavedChangesDecision;
        try {
            decision = await guard.requestDecision();
        } catch {
            return false;
        }

        if (decision === 'keepEditing') {
            return false;
        }

        if (decision === 'discard') {
            const wasDirty = guard.isDirtyRef.current;
            const wasIgnored = guard.ignoreRef?.current;
            try {
                guard.isDirtyRef.current = false;
                await guard.onDiscard?.();
                await continueNavigation(intent === 'history' && guard.onHistoryLeave ? guard.onHistoryLeave : navigate);
            } catch {
                guard.isDirtyRef.current = wasDirty;
                if (guard.ignoreRef && wasIgnored !== undefined) guard.ignoreRef.current = wasIgnored;
                return false;
            }
            return true;
        }

        let didSave = false;
        const dirtyBeforeSave = guard.isDirtyRef.current;
        const ignoredBeforeSave = guard.ignoreRef?.current;
        try {
            didSave = await guard.onSave?.() ?? false;
        } catch {
            didSave = false;
        }
        if (!didSave) {
            // A refused or failed save leaves the editor mounted and protective.
            guard.isDirtyRef.current = dirtyBeforeSave;
            if (guard.ignoreRef && ignoredBeforeSave !== undefined) guard.ignoreRef.current = ignoredBeforeSave;
            return false;
        }

        const wasDirty = guard.isDirtyRef.current;
        guard.isDirtyRef.current = false;
        if (guard.continueOnSave === false) {
            return true;
        }
        try {
            await continueNavigation();
        } catch {
            guard.isDirtyRef.current = wasDirty;
            return false;
        }
        return true;
    };

    return run().finally(() => {
        guardsInFlight.delete(guard.isDirtyRef);
    });
}

/**
 * Asks about the active draft only when its page would go away. `keepsTab` answers for a move that can leave the
 * draft's tab open (a new tab, another tab): it then keeps that tab and nobody is asked.
 */
export function runGuardedNavigation(
    navigate: () => void | Promise<void>,
    intent?: NavigationDepartureIntent,
    keepsTab?: (tabId: string) => boolean,
): true | Promise<boolean> {
    const guard = activeUnsavedChangesGuard;
    const staysOpen = guard?.tabId && !guard.ignoreRef?.current && (guard.isDirtyRef.current || guard.prepareGuard)
        && keepsTab?.(guard.tabId);
    if (!guard || staysOpen) {
        const navigation = navigate();
        return navigation ? navigation.then(() => true) : true;
    }

    return runUnsavedChangesGuard(guard, navigate, intent);
}

/**
 * Settle every affected editor before the caller changes tab membership once.
 * A continuation that cannot perform the admitted close returns false.
 */
export function runGuardedTabNavigation(
    tabIds: readonly string[],
    navigate: () => void | boolean | Promise<void | boolean>,
    options: Readonly<{ includeActiveGuard?: boolean; isCurrent?: () => boolean }> = {},
): true | Promise<boolean> {
    const mountedEditors = tabIds.map(tabId => ({ tabId, guards: mountedGuardsForTab(tabId) }));
    const guards = [...new Set([
        ...mountedEditors.flatMap(editor => editor.guards),
        ...(options.includeActiveGuard ? [activeUnsavedChangesGuard] : []),
    ].filter((guard): guard is ActiveUnsavedChangesGuard => guard != null))];
    const pendingDiscards: ActiveUnsavedChangesGuard[] = [];
    const savedEditors: { guard: ActiveUnsavedChangesGuard; wasIgnored: boolean | undefined }[] = [];
    // A saved editor stays mounted if the batch is not admitted: re-arm its
    // guard (its content is saved, so it is clean) without a second prompt path.
    const settle = (result: true | Promise<boolean>): true | Promise<boolean> => {
        if (result === true) return true;
        return result.then(allowed => {
            if (!allowed) {
                for (const { guard, wasIgnored } of savedEditors) {
                    if (guard.ignoreRef && wasIgnored !== undefined) guard.ignoreRef.current = wasIgnored;
                }
            }
            return allowed;
        });
    };
    const discardAndNavigate = async (): Promise<boolean> => {
        const ignored = pendingDiscards.map(guard => guard.ignoreRef?.current);
        let departed = false;
        try {
            for (const guard of pendingDiscards) {
                guard.isDirtyRef.current = false;
                await guard.onDiscard?.();
            }
            departed = await navigate() !== false;
            return departed;
        } catch {
            return false;
        } finally {
            if (!departed) {
                for (const [index, guard] of pendingDiscards.entries()) {
                    guard.isDirtyRef.current = true;
                    const wasIgnored = ignored[index];
                    if (guard.ignoreRef && wasIgnored !== undefined) guard.ignoreRef.current = wasIgnored;
                }
            }
        }
    };
    const proceed = (index: number): true | Promise<boolean> => {
        if (options.isCurrent && !options.isCurrent()) return Promise.resolve(false);
        if (mountedEditors.some(editor => {
            const current = mountedGuardsForTab(editor.tabId);
            return current.length !== editor.guards.length
                || editor.guards.some(guard => !current.some(next => next.isDirtyRef === guard.isDirtyRef));
        })) {
            return Promise.resolve(false);
        }
        const guard = guards[index];
        if (!guard) {
            if (pendingDiscards.length) return discardAndNavigate();
            const continuation = navigate();
            if (continuation === false) return Promise.resolve(false);
            return continuation && typeof continuation !== 'boolean'
                ? continuation.then(allowed => allowed !== false)
                : true;
        }
        let continued = false;
        const result = runUnsavedChangesGuard({
            ...guard,
            onSave: guard.onSave && (async () => {
                const wasIgnored = guard.ignoreRef?.current;
                const saved = await guard.onSave!();
                if (saved) savedEditors.push({ guard, wasIgnored });
                return saved;
            }),
            onDiscard: () => {
                // A later refusal (or a save that owns departure) leaves this
                // editor mounted. Keep its draft protective until batch admission.
                guard.isDirtyRef.current = true;
                pendingDiscards.push(guard);
            },
        }, () => { continued = true; });
        if (result === true) return proceed(index + 1);
        // A successful save may own its own continuation. Never turn that
        // success into permission to execute the originally requested close.
        return result.then(allowed => allowed && continued ? proceed(index + 1) : allowed);
    };
    return settle(proceed(0));
}
