import * as React from 'react';
import { forgetClosedTabScroll } from '@/components/ui/lists/pageScrollMemory';
import { readKnownApprovalInstanceSubject } from '../destinations/compactAppDestinationCatalog';
import { useActiveServerAccountScope, useIsDataReady } from '@/sync/domains/state/storage';
import type { WorkspaceAction, WorkspaceTab, WorkspaceState } from './workspaceState';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createWorkspaceState, reduceWorkspaceState } from './workspaceState';
import { randomUUID } from '@/platform/randomUUID';
import { workspaceLayoutsState } from '@/sync/domains/state/filePaneUiState';
import { UiStatePersistenceError, usePersistentUiStateValue } from '@/sync/domains/state/persistentUiState';
import { reconcileWorkspaceSyncedTabs, type SharedWorkspaceTabs } from './workspaceSyncedTabs';
import {
    parseWorkspaceLayout, serializeWorkspaceLayout, workspaceLayoutScopeKey,
} from './workspacePersistence';

/** Capture identity at creation, before the first layout publication; never persist live status. */
function retainApprovalSubject(state: WorkspaceState, tabId: string): WorkspaceState {
    const tab = state.tabs[tabId];
    const subject = tab ? readKnownApprovalInstanceSubject(tab.target) : null;
    return subject ? reduceWorkspaceState(state, { type: 'setFallbackTitle', tabId, title: subject }) : state;
}

function createInitialState(tab: WorkspaceTab): WorkspaceState {
    return retainApprovalSubject(createWorkspaceState(tab), tab.id);
}

export function useWorkspaceState(input: Readonly<{
    initialTab: WorkspaceTab;
    restoreRetainedHome?: boolean;
    inputPending?: boolean;
    windowId?: string;
    /** Native records need a discoverable local layout even before the first explicit intent. */
    persistInitial?: boolean;
    /** Browser pop-ups keep their own transient layout. */
    persistLayout?: boolean;
    admitState?: (state: WorkspaceState, retainedState?: WorkspaceState) => WorkspaceState;
}>): Readonly<{
    state: WorkspaceState;
    dispatch: (action: WorkspaceAction) => void;
    getState: () => WorkspaceState;
    restoreAction: (action: WorkspaceAction) => void;
    persistDraftPreview: (tabId: string) => void;
    isRestored: boolean;
    isReady: boolean;
    windowId: string | null;
    applySharedRecord: (record: SharedWorkspaceTabs) => void;
}> {
    const scope = useActiveServerAccountScope();
    const isDataReady = useIsDataReady();
    const windowId = input.windowId ?? 'main';
    const scopeKey = scope && windowId
        ? workspaceLayoutScopeKey({ serverId: scope.serverId, accountId: scope.accountId, windowId })
        : null;
    const persistedLayout = usePersistentUiStateValue(workspaceLayoutsState, input.persistLayout === false ? null : scopeKey);
    const canRestore = !input.inputPending && (isDataReady || input.restoreRetainedHome === true) && scopeKey !== null;
    const currentScopeRef = React.useRef(scopeKey);
    currentScopeRef.current = input.inputPending ? null : scopeKey;
    const fallbackState = React.useMemo(() => createInitialState(input.initialTab), [input.initialTab]);
    const [restoredScope, setRestoredScope] = React.useState<string | null>(canRestore ? scopeKey : null);
    const [storedState, setState] = React.useState<WorkspaceState>(() => {
        const restored = canRestore ? parseWorkspaceLayout(persistedLayout) ?? fallbackState : fallbackState;
        return input.admitState?.(restored) ?? restored;
    });
    const state = React.useMemo(() => input.admitState?.(storedState) ?? storedState, [input.admitState, storedState]);
    // The verified layout replaces the display in the same commit, so the canvas
    // does not withdraw its measured pane while waiting for a passive effect.
    if (canRestore && restoredScope !== scopeKey) {
        const restored = parseWorkspaceLayout(persistedLayout) ?? fallbackState;
        setRestoredScope(scopeKey);
        setState(input.admitState?.(restored) ?? restored);
    } else if (state !== storedState) {
        setState(state);
    }
    const stateRef = React.useRef(state);
    stateRef.current = state;
    // Once restored, pending sync publications keep retained editors mounted.
    const isRestored = scopeKey !== null && restoredScope === scopeKey;
    const isReady = canRestore && isRestored;

    const update = React.useCallback((next: WorkspaceState, retainedState?: WorkspaceState) => {
        if (!isReady || !scopeKey || currentScopeRef.current !== scopeKey) return null;
        next = input.admitState?.(next, retainedState) ?? next;
        if (next === stateRef.current) return null;
        stateRef.current = next;
        setState(next);
        return next;
    }, [input.admitState, isReady, scopeKey]);

    const persist = React.useCallback((next: WorkspaceState) => {
        if (!scopeKey || input.persistLayout === false) return;
        try {
            workspaceLayoutsState.set(scopeKey, serializeWorkspaceLayout(next));
        } catch (error) {
            if (!(error instanceof UiStatePersistenceError)) throw error;
            console.warn('[workspace] Layout persistence failed; keeping the current workspace in memory.');
        }
    }, [input.persistLayout, scopeKey]);

    React.useEffect(() => {
        if (input.persistInitial && isReady && persistedLayout === undefined) persist(stateRef.current);
    }, [input.persistInitial, isReady, persistedLayout, persist]);

    const dispatch = React.useCallback((action: WorkspaceAction) => {
        if (!isReady || currentScopeRef.current !== scopeKey) return;
        const retained = stateRef.current;
        let reduced = reduceWorkspaceState(retained, action);
        // Every opener reaches this owner, including previews, split tabs and workspace Actions.
        const tabId = action.type === 'openTab' || action.type === 'openSplitTab' ? action.tab.id
            : action.type === 'setTarget' ? action.tabId : null;
        if (tabId && reduced.tabs[tabId]?.target !== retained.tabs[tabId]?.target) {
            reduced = retainApprovalSubject(reduced, tabId);
        }
        const next = update(reduced);
        if (!next || !scopeKey) return;
        persist(next);
    }, [isReady, update, scopeKey, persist]);
    const persistDraftPreview = React.useCallback((tabId: string) => {
        const current = stateRef.current;
        if (current.tabs[tabId]?.preview) persist(current);
    }, [persist]);
    const restoreAction = React.useCallback((action: WorkspaceAction) => {
        update(reduceWorkspaceState(stateRef.current, action));
    }, [update]);
    const applySharedRecord = React.useCallback((record: SharedWorkspaceTabs) => {
        if (!isReady || currentScopeRef.current !== scopeKey) return;
        const retainedState = stateRef.current;
        const next = update(reconcileWorkspaceSyncedTabs(retainedState, record), retainedState);
        if (next) forgetClosedTabScroll(retainedState, next);
    }, [isReady, update, scopeKey]);

    const getState = React.useCallback(() => isRestored ? stateRef.current : fallbackState, [fallbackState, isRestored]);
    return { state: isRestored ? state : fallbackState, dispatch, restoreAction, persistDraftPreview, getState, isRestored, isReady, windowId, applySharedRecord };
}

/** Read display geometry without admitting it to workspace actions or tab sync. */
export function useWorkspaceDisplayLayout(scope: ServerAccountScope | null | undefined): WorkspaceState | null {
    const key = scope ? workspaceLayoutScopeKey({ ...scope, windowId: 'main' }) : null;
    const layout = usePersistentUiStateValue(workspaceLayoutsState, key);
    return React.useMemo(() => parseWorkspaceLayout(layout), [layout]);
}
