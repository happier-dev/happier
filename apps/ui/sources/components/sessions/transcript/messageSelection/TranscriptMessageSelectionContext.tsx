import * as React from 'react';

export type TranscriptMessageSelectionSnapshot = Readonly<{
    isSelectionMode: boolean;
    selectedIds: ReadonlySet<string>;
    selectionVersion: number;
    count: number;
}>;

type RowMessageIds = string | readonly string[];

export type TranscriptMessageSelectionActions = Readonly<{
    enter: (preselectMessageId?: RowMessageIds | null) => void;
    exit: () => void;
    toggle: (messageId: RowMessageIds) => void;
    selectAll: (allEligibleIds: ReadonlyArray<string>) => void;
    deselectAll: () => void;
    isSelected: (messageId: string) => boolean;
    setComposerCollapsed: (collapsed: boolean) => void;
}>;

type TranscriptMessageSelectionStore = TranscriptMessageSelectionActions & Readonly<{
    getSnapshot: () => TranscriptMessageSelectionSnapshot;
    /**
     * A phone's "Hide composer": the composer and tab bar fold away and the bar takes the tab bar's slot. Ends with
     * selection. Read on its own, so folding re-renders only what draws the fold, never the selection's readers.
     */
    getComposerCollapsed: () => boolean;
    getRowSnapshot: (messageId: RowMessageIds) => string;
    subscribe: (listener: () => void) => () => void;
    updateEligibleIds: (eligibleMessageIdsInOrder: ReadonlyArray<string>) => void;
    syncConfig: (config: Readonly<{
        enabled: boolean;
        resolveEligibleMessageIds: (() => ReadonlyArray<string>) | null;
    }>) => void;
    resetSessionIfChanged: (sessionId: string) => void;
    resetForSession: (sessionId: string, eligibleMessageIdsInOrder: ReadonlyArray<string>) => void;
}>;

type MutableSelectionState = {
    sessionId: string;
    enabled: boolean;
    resolveEligibleMessageIds: (() => ReadonlyArray<string>) | null;
    lastEligibleIdsRef: ReadonlyArray<string> | null;
    eligibleIds: ReadonlySet<string>;
    isSelectionMode: boolean;
    selectedIds: ReadonlySet<string>;
    selectionVersion: number;
    composerCollapsed: boolean;
    snapshot: TranscriptMessageSelectionSnapshot;
};

const EMPTY_ELIGIBLE_IDS: readonly string[] = Object.freeze([]);

const TRANSCRIPT_MESSAGE_SELECTION_CONTEXT_GLOBAL_KEY = '__HAPPIER_TRANSCRIPT_MESSAGE_SELECTION_CONTEXT__';

type TranscriptMessageSelectionContextGlobal = typeof globalThis & {
    [TRANSCRIPT_MESSAGE_SELECTION_CONTEXT_GLOBAL_KEY]?: React.Context<TranscriptMessageSelectionStore | null>;
};

function resolveTranscriptMessageSelectionContext(): React.Context<TranscriptMessageSelectionStore | null> {
    const globalWithContext = globalThis as TranscriptMessageSelectionContextGlobal;
    const existingContext = globalWithContext[TRANSCRIPT_MESSAGE_SELECTION_CONTEXT_GLOBAL_KEY];
    if (existingContext) return existingContext;
    const context = React.createContext<TranscriptMessageSelectionStore | null>(null);
    globalWithContext[TRANSCRIPT_MESSAGE_SELECTION_CONTEXT_GLOBAL_KEY] = context;
    return context;
}

const TranscriptMessageSelectionContext = resolveTranscriptMessageSelectionContext();

const INERT_SELECTION_SNAPSHOT: TranscriptMessageSelectionSnapshot = Object.freeze({
    isSelectionMode: false,
    selectedIds: new Set<string>(),
    selectionVersion: 0,
    count: 0,
});

function subscribeInertSelection(): () => void {
    return () => undefined;
}

function getInertSelectionSnapshot(): TranscriptMessageSelectionSnapshot {
    return INERT_SELECTION_SNAPSHOT;
}

function getInertRowSnapshot(): string {
    return '0:0';
}

function noopSelectionAction(): void {
    // Intentionally empty: optional selection hooks are inert outside a provider.
}

const INERT_SELECTION_ACTIONS: TranscriptMessageSelectionActions = Object.freeze({
    enter: noopSelectionAction,
    exit: noopSelectionAction,
    toggle: noopSelectionAction,
    selectAll: noopSelectionAction,
    deselectAll: noopSelectionAction,
    isSelected: () => false,
    setComposerCollapsed: noopSelectionAction,
});

function asMessageIds(ids: RowMessageIds): readonly string[] {
    return typeof ids === 'string' ? [ids] : ids;
}

function normalizeIds(ids: ReadonlyArray<string>): string[] {
    return ids.map((id) => id.trim()).filter((id) => id.length > 0);
}

function createSnapshot(state: Pick<MutableSelectionState, 'isSelectionMode' | 'selectedIds' | 'selectionVersion'>): TranscriptMessageSelectionSnapshot {
    return {
        isSelectionMode: state.isSelectionMode,
        selectedIds: state.selectedIds,
        selectionVersion: state.selectionVersion,
        count: state.selectedIds.size,
    };
}

type UnavailableSelectionPolicy = 'drop' | 'retain';

function createSelectionStore(
    sessionId: string,
    eligibleMessageIdsInOrder: ReadonlyArray<string>,
    unavailableSelection: UnavailableSelectionPolicy,
    initialConfig: Readonly<{
        enabled: boolean;
        resolveEligibleMessageIds: (() => ReadonlyArray<string>) | null;
    }>,
): TranscriptMessageSelectionStore {
    const listeners = new Set<() => void>();
    const state: MutableSelectionState = {
        sessionId,
        enabled: initialConfig.enabled,
        resolveEligibleMessageIds: initialConfig.resolveEligibleMessageIds,
        lastEligibleIdsRef: eligibleMessageIdsInOrder.length > 0 ? eligibleMessageIdsInOrder : null,
        eligibleIds: new Set(normalizeIds(eligibleMessageIdsInOrder)),
        isSelectionMode: false,
        selectedIds: new Set(),
        selectionVersion: 0,
        composerCollapsed: false,
        snapshot: createSnapshot({ isSelectionMode: false, selectedIds: new Set(), selectionVersion: 0 }),
    };

    const notify = () => {
        for (const listener of listeners) listener();
    };

    const emit = () => {
        state.snapshot = createSnapshot(state);
        notify();
    };

    const commit = (next: Pick<MutableSelectionState, 'isSelectionMode' | 'selectedIds'>, rowEligibilityChanged = false) => {
        const nextIsSelectionMode = next.isSelectionMode === true && next.selectedIds.size > 0;
        const sameMode = nextIsSelectionMode === state.isSelectionMode;
        const sameSelection = next.selectedIds.size === state.selectedIds.size
            && Array.from(next.selectedIds).every((id) => state.selectedIds.has(id));
        if (sameMode && sameSelection) {
            if (rowEligibilityChanged) notify();
            return;
        }
        state.isSelectionMode = nextIsSelectionMode;
        state.selectedIds = next.selectedIds;
        state.selectionVersion += 1;
        // Leaving selection gives the composer back and releases idle lazy-resolved eligible sets.
        if (!nextIsSelectionMode) {
            state.composerCollapsed = false;
            if (state.resolveEligibleMessageIds !== null) {
                state.eligibleIds = new Set();
                state.lastEligibleIdsRef = null;
            }
        }
        emit();
    };

    const hydrateEligibleIdsForEntry = () => {
        if (state.isSelectionMode || !state.enabled || !state.resolveEligibleMessageIds) return;
        const resolved = state.resolveEligibleMessageIds();
        state.eligibleIds = new Set(normalizeIds(resolved));
        state.lastEligibleIdsRef = resolved;
    };

    const filterEligible = (ids: Iterable<string>) => {
        const selected = new Set<string>();
        for (const id of ids) {
            if (state.eligibleIds.has(id)) selected.add(id);
        }
        return selected;
    };

    const store: TranscriptMessageSelectionStore = {
        getSnapshot: () => state.snapshot,
        getComposerCollapsed: () => state.composerCollapsed,
        getRowSnapshot: (messageIds: RowMessageIds) => {
            if (!state.isSelectionMode) return '0:0';
            if (typeof messageIds === 'string') return state.selectedIds.has(messageIds) ? '1:1' : '1:0';

            let eligibleCount = 0;
            let selectedCount = 0;
            for (const id of messageIds) {
                if (!state.eligibleIds.has(id)) continue;
                eligibleCount += 1;
                if (state.selectedIds.has(id)) selectedCount += 1;
            }
            if (selectedCount === 0) return '1:0';
            return selectedCount === eligibleCount ? '1:1' : '1:2';
        },
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        updateEligibleIds: (eligibleMessageIdsInOrder: ReadonlyArray<string>) => {
            if (state.lastEligibleIdsRef === eligibleMessageIdsInOrder) return;
            state.lastEligibleIdsRef = eligibleMessageIdsInOrder;
            const eligibleIds = new Set(normalizeIds(eligibleMessageIdsInOrder));
            if (!state.isSelectionMode) {
                state.eligibleIds = eligibleIds;
                return;
            }

            const previousEligibleIds = state.eligibleIds;
            state.eligibleIds = eligibleIds;
            const selectedIds = unavailableSelection === 'retain' ? state.selectedIds : filterEligible(state.selectedIds);
            const rowEligibilityChanged = eligibleIds.size !== previousEligibleIds.size
                || eligibleMessageIdsInOrder.some((id) => {
                    const normalizedId = id.trim();
                    return normalizedId.length > 0 && !previousEligibleIds.has(normalizedId);
                });
            commit({ isSelectionMode: true, selectedIds }, rowEligibilityChanged);
        },
        syncConfig: (config) => {
            state.enabled = config.enabled;
            state.resolveEligibleMessageIds = config.resolveEligibleMessageIds;
            if (!config.enabled) {
                state.eligibleIds = new Set();
                state.lastEligibleIdsRef = null;
            }
        },
        resetSessionIfChanged: (nextSessionId: string) => {
            if (nextSessionId === state.sessionId) return;
            state.sessionId = nextSessionId;
            state.eligibleIds = new Set();
            state.lastEligibleIdsRef = null;
            commit({ isSelectionMode: false, selectedIds: new Set() });
        },
        resetForSession: (nextSessionId: string, eligibleMessageIdsInOrder: ReadonlyArray<string>) => {
            if (nextSessionId === state.sessionId) {
                store.updateEligibleIds(eligibleMessageIdsInOrder);
                return;
            }
            state.sessionId = nextSessionId;
            state.eligibleIds = new Set(normalizeIds(eligibleMessageIdsInOrder));
            state.lastEligibleIdsRef = eligibleMessageIdsInOrder;
            commit({ isSelectionMode: false, selectedIds: new Set() });
        },
        enter: (preselectMessageId?: RowMessageIds | null) => {
            hydrateEligibleIdsForEntry();
            const selectedIds = preselectMessageId ? filterEligible(asMessageIds(preselectMessageId)) : new Set<string>();
            commit({ isSelectionMode: true, selectedIds });
        },
        exit: () => {
            commit({ isSelectionMode: false, selectedIds: new Set() });
        },
        toggle: (messageId: RowMessageIds) => {
            hydrateEligibleIdsForEntry();
            const eligibleIds = asMessageIds(messageId).filter((id) => state.eligibleIds.has(id));
            if (eligibleIds.length === 0) return;
            const selectedIds = new Set(state.selectedIds);
            const remove = eligibleIds.every((id) => selectedIds.has(id));
            for (const id of eligibleIds) {
                if (remove) selectedIds.delete(id);
                else selectedIds.add(id);
            }
            commit({ isSelectionMode: true, selectedIds });
        },
        selectAll: (allEligibleIds: ReadonlyArray<string>) => {
            hydrateEligibleIdsForEntry();
            commit({ isSelectionMode: true, selectedIds: filterEligible(allEligibleIds) });
        },
        deselectAll: () => {
            commit({ isSelectionMode: false, selectedIds: new Set() });
        },
        isSelected: (messageId: string) => state.selectedIds.has(messageId),
        setComposerCollapsed: (collapsed: boolean) => {
            const next = collapsed && state.isSelectionMode;
            if (next === state.composerCollapsed) return;
            state.composerCollapsed = next;
            // The selection itself is unchanged: its snapshot keeps its identity, so its readers skip this.
            for (const listener of listeners) listener();
        },
    };

    return store;
}

export type TranscriptMessageSelectionProviderProps = React.PropsWithChildren<{
    sessionId: string;
    eligibleMessageIdsInOrder?: ReadonlyArray<string>;
    /**
     * Optional synchronous resolver invoked when entering selection from idle so closed
     * transcripts keep zero live eligibility subscriptions.
     */
    resolveEligibleMessageIds?: () => ReadonlyArray<string>;
    enabled?: boolean;
    /** Fixed for this provider's lifetime. Retained choices can become available again. */
    unavailableSelection?: UnavailableSelectionPolicy;
}>;

export function TranscriptMessageSelectionProvider(props: TranscriptMessageSelectionProviderProps): React.ReactElement {
    const storeRef = React.useRef<TranscriptMessageSelectionStore | null>(null);
    if (!storeRef.current) {
        const initialEligibleIds = props.enabled === false
            ? EMPTY_ELIGIBLE_IDS
            : (props.eligibleMessageIdsInOrder ?? EMPTY_ELIGIBLE_IDS);
        storeRef.current = createSelectionStore(
            props.sessionId,
            initialEligibleIds,
            props.unavailableSelection ?? 'drop',
            {
                enabled: props.enabled !== false,
                resolveEligibleMessageIds: props.resolveEligibleMessageIds ?? null,
            },
        );
    }

    React.useEffect(() => {
        const store = storeRef.current;
        if (!store) return;
        store.syncConfig({
            enabled: props.enabled !== false,
            resolveEligibleMessageIds: props.resolveEligibleMessageIds ?? null,
        });
        if (props.eligibleMessageIdsInOrder !== undefined) {
            const eligibleIds = props.enabled === false ? EMPTY_ELIGIBLE_IDS : props.eligibleMessageIdsInOrder;
            store.resetForSession(props.sessionId, eligibleIds);
        } else {
            store.resetSessionIfChanged(props.sessionId);
        }
        if (props.enabled === false) {
            store.exit();
        }
    }, [props.enabled, props.sessionId, props.eligibleMessageIdsInOrder, props.resolveEligibleMessageIds]);

    return (
        <TranscriptMessageSelectionContext.Provider value={storeRef.current}>
            {props.children}
        </TranscriptMessageSelectionContext.Provider>
    );
}

/**
 * Push live eligible ID updates from an active-only eligibility subscriber into the enclosing store.
 */
export function useSyncTranscriptSelectionEligibleIds(eligibleMessageIdsInOrder: ReadonlyArray<string>): void {
    const store = useTranscriptSelectionStore();
    React.useEffect(() => {
        store.updateEligibleIds(eligibleMessageIdsInOrder);
    }, [store, eligibleMessageIdsInOrder]);
}

export function TranscriptMessageSelectionBoundary(props: TranscriptMessageSelectionProviderProps): React.ReactElement {
    const parentStore = React.useContext(TranscriptMessageSelectionContext);
    if (parentStore) {
        return <>{props.children}</>;
    }
    return <TranscriptMessageSelectionProvider {...props} />;
}

function useTranscriptSelectionStore(): TranscriptMessageSelectionStore {
    const store = React.useContext(TranscriptMessageSelectionContext);
    if (!store) throw new Error('Transcript message selection hooks must be used inside TranscriptMessageSelectionProvider');
    return store;
}

export function useTranscriptSelectionState(): TranscriptMessageSelectionSnapshot {
    const store = useTranscriptSelectionStore();
    return React.useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}

function getNotCollapsed(): boolean {
    return false;
}

/** Whether a phone's composer is folded away for this selection (`setComposerCollapsed`). */
export function useTranscriptSelectionComposerCollapsed(): boolean {
    const store = React.useContext(TranscriptMessageSelectionContext);
    return React.useSyncExternalStore(
        store?.subscribe ?? subscribeInertSelection,
        store?.getComposerCollapsed ?? getNotCollapsed,
        store?.getComposerCollapsed ?? getNotCollapsed,
    );
}

export function useOptionalTranscriptSelectionState(): TranscriptMessageSelectionSnapshot {
    const store = React.useContext(TranscriptMessageSelectionContext);
    return React.useSyncExternalStore(
        store?.subscribe ?? subscribeInertSelection,
        store?.getSnapshot ?? getInertSelectionSnapshot,
        store?.getSnapshot ?? getInertSelectionSnapshot,
    );
}

export function useTranscriptSelectionActions(): TranscriptMessageSelectionActions {
    return useTranscriptSelectionStore();
}

export function useOptionalTranscriptSelectionActions(): TranscriptMessageSelectionActions | null {
    return React.useContext(TranscriptMessageSelectionContext) ?? null;
}

export function useInertTranscriptSelectionActions(): TranscriptMessageSelectionActions {
    return INERT_SELECTION_ACTIONS;
}

type TranscriptSelectionRow = Readonly<{
    isSelectionMode: boolean;
    isSelected: boolean;
    isPartiallySelected: boolean;
    toggle: () => void;
}>;

function useTranscriptSelectionRowFromStore(
    messageId: RowMessageIds,
    store: TranscriptMessageSelectionStore | null,
): TranscriptSelectionRow {
    const rowSnapshot = React.useSyncExternalStore(
        store?.subscribe ?? subscribeInertSelection,
        () => store?.getRowSnapshot(messageId) ?? getInertRowSnapshot(),
        () => store?.getRowSnapshot(messageId) ?? getInertRowSnapshot(),
    );
    const [modeFlag, selectedFlag] = rowSnapshot.split(':');
    return React.useMemo(() => ({
        isSelectionMode: modeFlag === '1',
        isSelected: selectedFlag === '1',
        isPartiallySelected: selectedFlag === '2',
        toggle: store ? () => store.toggle(messageId) : noopSelectionAction,
    }), [messageId, modeFlag, selectedFlag, store]);
}

export function useTranscriptSelectionRow(messageId: string): TranscriptSelectionRow {
    return useTranscriptSelectionRowFromStore(messageId, useTranscriptSelectionStore());
}

export function useOptionalTranscriptSelectionRow(messageId: RowMessageIds): TranscriptSelectionRow {
    return useTranscriptSelectionRowFromStore(messageId, React.useContext(TranscriptMessageSelectionContext));
}
