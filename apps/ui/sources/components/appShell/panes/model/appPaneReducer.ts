import type { DetailsOpenerRegion } from '@/components/ui/panels/paneBreakpoints';
import { readResourcePaneScopeId } from '../paneScopeIdentity';
import type {
    DetailsTab,
    DetailsTabOpenMode,
    DetailsTabState,
    DetailsWorkspaceAxis,
    DetailsWorkspacePlacement,
    PaneDetailsState,
} from '@/components/appShell/panes/details/workspace/detailsWorkspaceTypes';
import {
    applyCloseDetails,
    applyDetailsTabPresentation,
    applyCloseDetailsOverlay,
    applyCloseDetailsGroup,
    applyCloseDetailsTab,
    applyFocusDetailsGroup,
    applyMoveDetailsTabToGroup,
    applyOpenDetailsTab,
    applyOpenDetailsOverlay,
    applyPinDetailsTab,
    applyReplaceDetailsTab,
    applySetActiveDetailsTab,
    applySetDetailsTabState,
    applySetDetailsSplitRatio,
    applySetMaximizedDetailsGroup,
    applySplitDetailsGroup,
    applyUnpinDetailsTab,
    arePaneDetailsStatesEqual,
    createEmptyPaneDetailsState,
} from '@/components/appShell/panes/details/workspace/detailsWorkspaceReducer';
import type {
    PluginUiDestinationReferenceV1,
    PluginUiInstanceKeyV1,
} from '@happier-dev/protocol/plugins/ui';
import { arePaneStateJsonValuesEqual } from './paneStateStructuralEquality';
import { reconcilePersistedTerminalWorkspace } from './paneScopePersistence';
import { placeDetailsInSideColumn } from './detailsPanePlacement';
import { buildDetailsWorkspaceStateView } from '../details/workspace/detailsWorkspaceSelectors';
import { getVisibleSessionTerminalWorkspacePane, selectSessionTerminalWorkspaceHost, isSessionTerminalWorkspacePane, readSessionTerminalWorkspace, reduceSessionTerminalWorkspace, type SessionTerminalWorkspaceCommand } from '@/components/sessions/terminal/sessionTerminalWorkspace';
import { resolveTerminalDetailsInstanceId } from '@/components/terminal/terminalDetailsTabModel';
import { closeTerminalDetailsTabs, moveTerminalMemberToDetails, moveTerminalWorkspaceToPage, moveTerminalWorkspaceToPane } from './terminalPaneDocking';
import { SESSION_BOARD_DESTINATION } from '@/components/sessions/board/sessionBoardDestination';
import { fileChangesScopeOfComparison } from '@/components/workspaces/files/file/changes/fileChangesScope';
import { readWorkspaceFileLinkView } from '@/utils/url/sessionFileDeepLink';
import { buildWorkspaceFileViewPatch } from '@/components/workspaces/files/details/workspaceFileDetails/workspaceFileView';
import {
    areSelectedPaneDestinationsEqual,
    findSelectedPaneSlot,
    createBuiltinPaneDestination,
    type SelectedPaneDestinationV1,
} from './selectedPaneDestination';

export type { DetailsTab, DetailsTabOpenMode, DetailsTabState, PaneDetailsState };
export type { SelectedPaneDestinationV1 } from './selectedPaneDestination';

export type PaneId = 'right' | 'details' | 'bottom';

export type PaneScopeState = Readonly<{
    /** Device-local choice survives closing the Simulator tab; capture work does not. */
    simulatorPreviewSelectedId?: string;
    mainHidden: boolean;
    /** A detail page selected in the main column; absent/null keeps the route's primary page. */
    mainTabId?: string | null;
    right: {
        isOpen: boolean;
        activeTabId: string | null;
        selectedDestination: SelectedPaneDestinationV1 | null;
        presentation?: Readonly<{ windowId: string }>;
        tabState: Readonly<Record<string, unknown>>;
    };
    details: PaneDetailsState;
    bottom: {
        isOpen: boolean;
        activeTabId: string | null;
        selectedDestination: SelectedPaneDestinationV1 | null;
        presentation?: Readonly<{ windowId: string }>;
        tabState: Readonly<Record<string, unknown>>;
    };
}>;

export type RightPaneSelection = Readonly<Pick<PaneScopeState['right'], 'activeTabId' | 'selectedDestination'>>;

/** Used only when activation creates a scope; retained state always wins. */
export type InitialRightPaneState = Readonly<Pick<PaneScopeState['right'], 'isOpen' | 'activeTabId'>
    & Partial<Pick<PaneScopeState['right'], 'selectedDestination'>>>;

export type AppPaneState = Readonly<{
    activeScopeId: string | null;
    /** The focused route's Terminal page, never a persisted pane preference. */
    activeTerminalPageScopeId?: string | null;
    scopes: Readonly<Record<string, PaneScopeState>>;
    scopeLru: ReadonlyArray<string>;
    limits: {
        maxScopesInMemory: number;
    };
}>;

export type AppPaneAction =
    | { type: 'setSimulatorPreviewSelection'; scopeId: string; simulatorId: string }
    | { type: 'setSelectedPanePresentation'; scopeId: string; tabKey: string; presentation: Readonly<{ windowId: string }> | null }
    | { type: 'mergePersistedScopes'; scopes: Readonly<Record<string, PaneScopeState>> }
    | { type: 'restoreScope'; scopeId: string; scope: PaneScopeState; selectedPaneTabKey?: string }
    | { type: 'activateScope'; scopeId: string; initialRight?: InitialRightPaneState }
    | { type: 'setTerminalPageActive'; scopeId: string; active: boolean }
    /** The page that owned the active scope left the screen: no page's panes are active until one is. */
    | { type: 'releaseScope'; scopeId: string }
    | { type: 'setMainHidden'; scopeId: string; hidden: boolean }
    | { type: 'setMainTab'; scopeId: string; tabId: string | null }
    /** An open that reaches Details through the route (the shared file opener) names its region first. */
    | { type: 'recordDetailsOpener'; scopeId: string; origin: DetailsOpenerRegion }
    | { type: 'openRight'; scopeId: string; tabId?: string; selection?: RightPaneSelection }
    | { type: 'closeRight'; scopeId: string }
    | { type: 'setRightTab'; scopeId: string; tabId: string }
    | { type: 'selectRightDestination'; scopeId: string; destination: SelectedPaneDestinationV1 }
    | { type: 'setRightTabState'; scopeId: string; tabId: string; nextState: unknown }
    | { type: 'openBottom'; scopeId: string; tabId?: string }
    | { type: 'closeBottom'; scopeId: string }
    | { type: 'setBottomTab'; scopeId: string; tabId: string }
    | { type: 'selectBottomDestination'; scopeId: string; destination: SelectedPaneDestinationV1 }
    | { type: 'setBottomTabState'; scopeId: string; tabId: string; nextState: unknown }
    | { type: 'hideTerminalWorkspace'; scopeId: string }
    | { type: 'terminalWorkspace'; scopeId: string; command: SessionTerminalWorkspaceCommand }
    | {
        type: 'openDetailsTab';
        scopeId: string;
        tab: DetailsTab;
        openAs: DetailsTabOpenMode;
        start?: boolean;
        /** The region the open came from; Details opening its own tabs keeps the recorded opener. */
        origin?: DetailsOpenerRegion | 'details' | null;
    }
    | Readonly<{
        type: 'replaceDetailsTab';
        scopeId: string;
        tabKey: string;
        tab: DetailsTab;
        openAs?: DetailsTabOpenMode;
        restoreSourceOnRehydrate?: boolean;
        openIfMissing?: boolean;
    }>
    | { type: 'setDetailsTabState'; scopeId: string; tabKey: string; nextState: unknown; persist?: boolean }
    | { type: 'setDetailsTabPresentation'; scopeId: string; tabKey: string; presentation: DetailsTabState['presentation'] | null }
    | { type: 'patchDetailsTabState'; scopeId: string; tabKey: string; patch: Readonly<Record<string, unknown>>; persist?: boolean }
    | { type: 'pinDetailsTab'; scopeId: string; tabKey: string; persist?: boolean }
    | { type: 'unpinDetailsTab'; scopeId: string; tabKey: string }
    | { type: 'revealDetailsWorkspace'; scopeId: string; defaultTab: DetailsTab }
    | { type: 'closeDetails'; scopeId: string }
    | Readonly<{
        type: 'openDetailsOverlay';
        scopeId: string;
        destination: PluginUiDestinationReferenceV1;
        instanceKey?: PluginUiInstanceKeyV1;
    }>
    | { type: 'closeDetailsOverlay'; scopeId: string }
    | { type: 'closeDetailsTab'; scopeId: string; tabKey: string }
    | { type: 'setActiveDetailsTab'; scopeId: string; tabKey: string }
    | {
        type: 'splitDetailsGroup';
        scopeId: string;
        axis: DetailsWorkspaceAxis;
        groupId?: string;
        placement?: DetailsWorkspacePlacement;
    }
    | { type: 'setDetailsSplitRatio'; scopeId: string; splitId: string; ratio: number }
    | { type: 'moveDetailsTabToGroup'; scopeId: string; tabKey: string; targetGroupId: string; beforeTabKey?: string | null }
    | { type: 'focusDetailsGroup'; scopeId: string; groupId: string }
    | { type: 'setMaximizedDetailsGroup'; scopeId: string; groupId: string | null }
    | { type: 'closeDetailsGroup'; scopeId: string; groupId: string };

export function createAppPaneState(options: Readonly<{
    maxScopesInMemory: number;
    persistedScopes?: Readonly<Record<string, PaneScopeState>> | null;
}>): AppPaneState {
    const persistedScopes = options.persistedScopes ?? {};
    return evictScopesIfNeeded({
        activeScopeId: null,
        activeTerminalPageScopeId: null,
        scopes: persistedScopes,
        scopeLru: Object.keys(persistedScopes),
        limits: { maxScopesInMemory: options.maxScopesInMemory },
    });
}

function createEmptyScopeState(initialRight?: InitialRightPaneState): PaneScopeState {
    const activeTabId = initialRight?.activeTabId ?? null;
    return {
        mainHidden: false,
        right: {
            isOpen: initialRight?.isOpen ?? false,
            activeTabId,
            selectedDestination: initialRight?.selectedDestination
                ?? (activeTabId === null ? null : createBuiltinPaneDestination(activeTabId)),
            tabState: {},
        },
        details: createEmptyPaneDetailsState(),
        bottom: { isOpen: false, activeTabId: null, selectedDestination: null, tabState: {} },
    };
}

function isEmptyScopeState(scope: PaneScopeState): boolean {
    return (
        scope.mainHidden === false
        && scope.simulatorPreviewSelectedId === undefined
        && scope.mainTabId == null
        && scope.right.isOpen === false
        && scope.right.activeTabId == null
        && scope.right.selectedDestination == null
        && Object.keys(scope.right.tabState).length === 0
        && scope.details.isOpen === false
        && Object.keys(scope.details.tabsByKey).length === 0
        && Object.keys(scope.details.tabState).length === 0
        && scope.bottom.isOpen === false
        && scope.bottom.activeTabId == null
        && scope.bottom.selectedDestination == null
        && Object.keys(scope.bottom.tabState).length === 0
    );
}

function areTabStateRecordsEqual(
    left: Readonly<Record<string, unknown>>,
    right: Readonly<Record<string, unknown>>,
): boolean {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    for (const key of leftKeys) {
        if (!Object.prototype.hasOwnProperty.call(right, key)) return false;
        if (!arePaneStateJsonValuesEqual(left[key], right[key])) return false;
    }
    return true;
}

function getOwnPaneTabStateEntry(
    record: Readonly<Record<string, unknown>>,
    tabId: string,
): unknown {
    return Object.prototype.hasOwnProperty.call(record, tabId) ? record[tabId] : undefined;
}

function arePaneScopeStatesEqual(left: PaneScopeState, right: PaneScopeState): boolean {
    return (
        left.mainHidden === right.mainHidden
        && left.simulatorPreviewSelectedId === right.simulatorPreviewSelectedId
        && (left.mainTabId ?? null) === (right.mainTabId ?? null)
        && left.right.isOpen === right.right.isOpen
        && left.right.activeTabId === right.right.activeTabId
        && areSelectedPaneDestinationsEqual(left.right.selectedDestination, right.right.selectedDestination)
        && left.right.presentation?.windowId === right.right.presentation?.windowId
        && areTabStateRecordsEqual(left.right.tabState, right.right.tabState)
        && arePaneDetailsStatesEqual(left.details, right.details)
        && left.bottom.isOpen === right.bottom.isOpen
        && left.bottom.activeTabId === right.bottom.activeTabId
        && areSelectedPaneDestinationsEqual(left.bottom.selectedDestination, right.bottom.selectedDestination)
        && left.bottom.presentation?.windowId === right.bottom.presentation?.windowId
        && areTabStateRecordsEqual(left.bottom.tabState, right.bottom.tabState)
    );
}

function touchScopeLru(scopeLru: ReadonlyArray<string>, scopeId: string): ReadonlyArray<string> {
    const next = scopeLru.filter((id) => id !== scopeId);
    return [scopeId, ...next];
}

function evictScopesIfNeeded(state: AppPaneState): AppPaneState {
    const max = state.limits.maxScopesInMemory;
    if (Object.keys(state.scopes).length <= max) return state;

    // Retained terminals are the user's Shell inventory, not disposable pane preferences.
    const keep = new Set(Object.entries(state.scopes).filter(([, scope]) => {
        const terminal = scope.bottom.tabState.terminal;
        return terminal !== undefined && readSessionTerminalWorkspace(terminal).tabs.some(tab => tab.terminals.length > 0);
    }).map(([scopeId]) => scopeId));
    const ordinaryScopes = state.scopeLru.filter(scopeId => !keep.has(scopeId));
    for (const scopeId of ordinaryScopes.slice(0, max)) keep.add(scopeId);
    if (keep.size === Object.keys(state.scopes).length) return state;
    const nextScopes: Record<string, PaneScopeState> = {};
    for (const [scopeId, scopeState] of Object.entries(state.scopes)) {
        if (keep.has(scopeId)) nextScopes[scopeId] = scopeState;
    }
    const nextLru = state.scopeLru.filter((id) => keep.has(id));
    const nextActive = state.activeScopeId && keep.has(state.activeScopeId) ? state.activeScopeId : nextLru[0] ?? null;
    return { ...state, scopes: nextScopes, scopeLru: nextLru, activeScopeId: nextActive };
}

function upsertScope(state: AppPaneState, scopeId: string, mutate: (prev: PaneScopeState) => PaneScopeState): AppPaneState {
    const prev = state.scopes[scopeId] ?? createEmptyScopeState();
    const nextScope = mutate(prev);
    if (nextScope === prev) return state;
    const nextScopes = { ...state.scopes, [scopeId]: nextScope };
    return { ...state, scopes: nextScopes };
}

function updateScopeDetails(
    state: AppPaneState,
    scopeId: string,
    mutate: (prev: PaneDetailsState) => PaneDetailsState,
): AppPaneState {
    return upsertScope(state, scopeId, (prev) => {
        const nextDetails = mutate(prev.details);
        if (nextDetails === prev.details) return prev;
        return {
            ...prev,
            details: nextDetails,
        };
    });
}

/**
 * Details opened from main folds a side column that cannot fit to its rail (`resolvePaneLayout`). Asking
 * for the side column again (its rail, Find references) is the newer intent: it unfolds, and Details
 * becomes the drawer beside it.
 */
function unfoldSideColumn(details: PaneDetailsState): PaneDetailsState {
    if (details.openedFrom !== 'main') return details;
    const { openedFrom: _folded, ...rest } = details;
    return rest;
}

export function applyDetailsTabStatePatch(
    details: PaneScopeState['details'],
    tabKey: string,
    patch: Readonly<Record<string, unknown>>,
): PaneScopeState['details'] {
    const current = getOwnPaneTabStateEntry(details.tabState, tabKey);
    const record = current && typeof current === 'object' && !Array.isArray(current) ? current : {};
    return applySetDetailsTabState(details, tabKey, { ...record, ...patch });
}

export function appPaneReduce(state: AppPaneState, action: AppPaneAction): AppPaneState {
    switch (action.type) {
        case 'setSelectedPanePresentation': {
            const prev = state.scopes[action.scopeId];
            if (!prev) return state;
            const slot = findSelectedPaneSlot(prev, action.tabKey);
            if (!slot || slot.presentation?.windowId === action.presentation?.windowId) return state;
            return upsertScope(state, action.scopeId, () => {
                if (slot.slot === 'detailsOverlay') {
                    const overlay = prev.details.overlay;
                    if (!overlay) return prev;
                    const { presentation: _old, ...retained } = overlay;
                    return { ...prev, details: { ...prev.details, overlay: action.presentation
                        ? { ...retained, presentation: action.presentation } : retained } };
                }
                const { presentation: _old, ...retained } = prev[slot.slot];
                return { ...prev, [slot.slot]: action.presentation ? { ...retained, presentation: action.presentation } : retained };
            });
        }
        case 'mergePersistedScopes': {
            const incomingScopes = action.scopes;
            if (Object.keys(incomingScopes).length === 0) return state;

            let changed = false;
            const nextScopes: Record<string, PaneScopeState> = { ...state.scopes };
            const nextLru = [...state.scopeLru];

            for (const [scopeId, persistedScope] of Object.entries(incomingScopes)) {
                const existingScope = state.scopes[scopeId];
                if (existingScope && !isEmptyScopeState(existingScope)) {
                    const reconciled = reconcilePersistedTerminalWorkspace(existingScope, persistedScope.bottom.tabState.terminal);
                    if (reconciled !== existingScope) {
                        nextScopes[scopeId] = reconciled;
                        changed = true;
                    }
                    continue;
                }
                const restored = state.activeTerminalPageScopeId === scopeId ? moveTerminalWorkspaceToPage(persistedScope) : persistedScope;
                if (existingScope && arePaneScopeStatesEqual(existingScope, restored)) continue;
                nextScopes[scopeId] = restored;
                if (!nextLru.includes(scopeId)) {
                    nextLru.push(scopeId);
                }
                changed = true;
            }

            if (!changed) return state;
            return evictScopesIfNeeded({
                ...state,
                scopes: nextScopes,
                scopeLru: nextLru,
            });
        }
        case 'restoreScope':
            return upsertScope(state, action.scopeId, () => placeDetailsInSideColumn(reconcilePersistedTerminalWorkspace(action.scope,
                state.scopes[action.scopeId]?.bottom.tabState.terminal)));
        case 'activateScope': {
            const adoptApp = action.scopeId !== 'app' && readResourcePaneScopeId(action.scopeId) === 'app'
                && !state.scopes[action.scopeId] && state.scopes.app;
            let scopes = state.scopes;
            if (adoptApp) {
                const adoptedScopes = { ...state.scopes, [action.scopeId]: adoptApp };
                delete adoptedScopes.app;
                scopes = adoptedScopes;
            }
            const next = {
                ...state,
                activeScopeId: action.scopeId,
                scopeLru: touchScopeLru(adoptApp ? state.scopeLru.filter(id => id !== 'app') : state.scopeLru, action.scopeId),
                scopes: scopes[action.scopeId] ? scopes : { ...scopes, [action.scopeId]: createEmptyScopeState(action.initialRight) },
            };
            return evictScopesIfNeeded(next);
        }
        case 'setTerminalPageActive': {
            if (!action.active) return state.activeTerminalPageScopeId === action.scopeId
                ? { ...state, activeTerminalPageScopeId: null } : state;
            if (state.activeTerminalPageScopeId === action.scopeId) return state;
            const updated = upsertScope(state, action.scopeId, moveTerminalWorkspaceToPage);
            return { ...updated, activeTerminalPageScopeId: action.scopeId };
        }
        case 'releaseScope': {
            if (state.activeScopeId !== action.scopeId) return state;
            return {
                ...state,
                activeScopeId: null,
            };
        }
        case 'setMainHidden':
            return upsertScope(state, action.scopeId, (scope) => scope.mainHidden === action.hidden
                ? scope : { ...scope, mainHidden: action.hidden });
        case 'setMainTab':
            return upsertScope(state, action.scopeId, scope => (scope.mainTabId ?? null) === action.tabId
                ? scope : { ...scope, mainTabId: action.tabId });
        case 'recordDetailsOpener': {
            const prev = state.scopes[action.scopeId];
            if (!prev || prev.details.openedFrom === action.origin) return state;
            return upsertScope(state, action.scopeId, () => ({ ...prev, details: { ...prev.details, openedFrom: action.origin } }));
        }
        case 'openRight': {
            const prev = state.scopes[action.scopeId] ?? createEmptyScopeState();
            const selection = action.selection;
            const nextTabId = selection ? selection.activeTabId : action.tabId ?? prev.right.activeTabId;
            const nextDestination = selection ? selection.selectedDestination
                : action.tabId === undefined ? prev.right.selectedDestination
                : createBuiltinPaneDestination(action.tabId);
            const docked = moveTerminalWorkspaceToPane(prev, nextDestination, 'right');
            if (
                docked === prev
                && prev.right.isOpen === true
                && prev.right.activeTabId === nextTabId
                && areSelectedPaneDestinationsEqual(prev.right.selectedDestination, nextDestination)
                && prev.details.openedFrom !== 'main'
            ) {
                return state;
            }
            return upsertScope(state, action.scopeId, () => ({
                ...docked,
                details: unfoldSideColumn(docked.details),
                right: {
                    ...prev.right,
                    isOpen: true,
                    activeTabId: nextTabId,
                    selectedDestination: nextDestination,
                },
            }));
        }
        case 'closeRight': {
            const prev = state.scopes[action.scopeId] ?? createEmptyScopeState();
            if (prev.right.isOpen === false) {
                return state;
            }
            return upsertScope(state, action.scopeId, () => ({
                ...prev,
                right: { ...prev.right, isOpen: false },
            }));
        }
        case 'setRightTab': {
            const prev = state.scopes[action.scopeId] ?? createEmptyScopeState();
            const nextDestination = createBuiltinPaneDestination(action.tabId);
            const docked = prev.right.isOpen ? moveTerminalWorkspaceToPane(prev, nextDestination, 'right') : prev;
            if (
                docked === prev
                && prev.right.activeTabId === action.tabId
                && areSelectedPaneDestinationsEqual(prev.right.selectedDestination, nextDestination)
            ) {
                return state;
            }
            return upsertScope(state, action.scopeId, () => ({
                ...docked,
                right: {
                    ...prev.right,
                    activeTabId: action.tabId,
                    selectedDestination: nextDestination,
                },
            }));
        }
        case 'selectRightDestination': {
            const prev = state.scopes[action.scopeId] ?? createEmptyScopeState();
            const nextActiveTabId = action.destination.kind === 'builtin'
                ? action.destination.id
                : prev.right.activeTabId;
            const docked = moveTerminalWorkspaceToPane(prev, action.destination, 'right');
            if (
                docked === prev
                && prev.right.isOpen === true
                && prev.right.activeTabId === nextActiveTabId
                && areSelectedPaneDestinationsEqual(prev.right.selectedDestination, action.destination)
                && prev.details.openedFrom !== 'main'
            ) {
                return state;
            }
            return upsertScope(state, action.scopeId, () => ({
                ...docked,
                details: unfoldSideColumn(docked.details),
                right: {
                    ...prev.right,
                    isOpen: true,
                    activeTabId: nextActiveTabId,
                    selectedDestination: action.destination,
                },
            }));
        }
        case 'setRightTabState': {
            const prev = state.scopes[action.scopeId] ?? createEmptyScopeState();
            if (arePaneStateJsonValuesEqual(getOwnPaneTabStateEntry(prev.right.tabState, action.tabId), action.nextState)) {
                return state;
            }
            return upsertScope(state, action.scopeId, (prev) => ({
                ...prev,
                right: {
                    ...prev.right,
                    tabState: {
                        ...prev.right.tabState,
                        [action.tabId]: action.nextState,
                    },
                },
            }));
        }
        case 'openBottom': {
            const prev = state.scopes[action.scopeId] ?? createEmptyScopeState();
            const nextTabId = action.tabId ?? prev.bottom.activeTabId;
            const nextDestination = action.tabId === undefined
                ? prev.bottom.selectedDestination
                : createBuiltinPaneDestination(action.tabId);
            const docked = moveTerminalWorkspaceToPane(prev, nextDestination, 'bottom');
            if (
                docked === prev
                && prev.bottom.isOpen === true
                && prev.bottom.activeTabId === nextTabId
                && areSelectedPaneDestinationsEqual(prev.bottom.selectedDestination, nextDestination)
            ) {
                return state;
            }
            return upsertScope(state, action.scopeId, () => ({
                ...docked,
                bottom: {
                    ...prev.bottom,
                    isOpen: true,
                    activeTabId: nextTabId,
                    selectedDestination: nextDestination,
                },
            }));
        }
        case 'closeBottom': {
            const prev = state.scopes[action.scopeId] ?? createEmptyScopeState();
            if (prev.bottom.isOpen === false) {
                return state;
            }
            return upsertScope(state, action.scopeId, () => ({
                ...prev,
                bottom: { ...prev.bottom, isOpen: false },
            }));
        }
        case 'setBottomTab': {
            const prev = state.scopes[action.scopeId] ?? createEmptyScopeState();
            const nextDestination = createBuiltinPaneDestination(action.tabId);
            const docked = prev.bottom.isOpen ? moveTerminalWorkspaceToPane(prev, nextDestination, 'bottom') : prev;
            if (
                docked === prev
                && prev.bottom.activeTabId === action.tabId
                && areSelectedPaneDestinationsEqual(prev.bottom.selectedDestination, nextDestination)
            ) {
                return state;
            }
            return upsertScope(state, action.scopeId, () => ({
                ...docked,
                bottom: {
                    ...prev.bottom,
                    activeTabId: action.tabId,
                    selectedDestination: nextDestination,
                },
            }));
        }
        case 'selectBottomDestination': {
            const prev = state.scopes[action.scopeId] ?? createEmptyScopeState();
            const nextActiveTabId = action.destination.kind === 'builtin'
                ? action.destination.id
                : prev.bottom.activeTabId;
            const docked = moveTerminalWorkspaceToPane(prev, action.destination, 'bottom');
            if (
                docked === prev
                && prev.bottom.isOpen === true
                && prev.bottom.activeTabId === nextActiveTabId
                && areSelectedPaneDestinationsEqual(prev.bottom.selectedDestination, action.destination)
            ) {
                return state;
            }
            return upsertScope(state, action.scopeId, () => ({
                ...docked,
                bottom: {
                    ...prev.bottom,
                    isOpen: true,
                    activeTabId: nextActiveTabId,
                    selectedDestination: action.destination,
                },
            }));
        }
        case 'hideTerminalWorkspace': {
            const scope = state.scopes[action.scopeId];
            const pane = scope ? getVisibleSessionTerminalWorkspacePane(scope) : null;
            return pane ? appPaneReduce(state, { type: pane === 'right' ? 'closeRight' : 'closeBottom', scopeId: action.scopeId }) : state;
        }
        case 'terminalWorkspace': {
            const prev = state.scopes[action.scopeId] ?? createEmptyScopeState();
            const workspace = readSessionTerminalWorkspace(getOwnPaneTabStateEntry(prev.bottom.tabState, 'terminal'));
            const next = reduceSessionTerminalWorkspace(workspace, action.command);
            const command = action.command;
            const reveal = command.type === 'focus'
                ? workspace.tabs.some((tab) => tab.terminals.some((terminal) => terminal.id === command.terminalId))
                : next !== workspace && (command.type === 'open' || command.type === 'split' || command.type === 'detach');
            const terminalDestination = createBuiltinPaneDestination('terminal');
            const visibleHost = selectSessionTerminalWorkspaceHost(state, action.scopeId);
            if (next === workspace && (!reveal || visibleHost === 'page' || visibleHost === 'right' || visibleHost === 'bottom'
                || visibleHost === 'details' && state.activeTerminalPageScopeId === action.scopeId)) return state;
            const retainedIds = new Set(next.tabs.flatMap((tab) => tab.terminals.map((terminal) => terminal.id)));
            const removedIds = new Set(workspace.tabs.flatMap((tab) => tab.terminals.map((terminal) => terminal.id)).filter((id) => !retainedIds.has(id)));
            const details = removedIds.size ? closeTerminalDetailsTabs(prev.details, removedIds) : prev.details;
            const updated: PaneScopeState = {
                ...prev,
                details,
                bottom: {
                    ...prev.bottom,
                    isOpen: next.tabs.length === 0 && isSessionTerminalWorkspacePane(prev.bottom) ? false : prev.bottom.isOpen,
                    tabState: { ...prev.bottom.tabState, terminal: next },
                },
            };
            if (!reveal) return upsertScope(state, action.scopeId, () => updated);
            const host = selectSessionTerminalWorkspaceHost({ ...state, scopes: { ...state.scopes, [action.scopeId]: updated } }, action.scopeId);
            if (host === 'page' || host === 'details' && state.activeTerminalPageScopeId === action.scopeId) {
                return upsertScope(state, action.scopeId, () => command.type === 'focus' ? updated : moveTerminalWorkspaceToPage(updated));
            }
            const pane = host === 'right' ? 'right' : 'bottom';
            const docked = moveTerminalWorkspaceToPane(updated, terminalDestination, pane);
            return upsertScope(state, action.scopeId, () => ({ ...docked,
                [pane]: { ...docked[pane], isOpen: true, activeTabId: 'terminal', selectedDestination: terminalDestination },
            }));
        }
        case 'setBottomTabState': {
            const prev = state.scopes[action.scopeId] ?? createEmptyScopeState();
            if (arePaneStateJsonValuesEqual(getOwnPaneTabStateEntry(prev.bottom.tabState, action.tabId), action.nextState)) {
                return state;
            }
            return upsertScope(state, action.scopeId, (prev) => ({
                ...prev,
                bottom: {
                    ...prev.bottom,
                    tabState: {
                        ...prev.bottom.tabState,
                        [action.tabId]: action.nextState,
                    },
                },
            }));
        }
        case 'openDetailsTab':
            return upsertScope(state, action.scopeId, (prev) => {
                let opened = applyOpenDetailsTab(prev.details, { tab: action.tab, openAs: action.openAs });
                const resource = action.tab.kind === 'file' && action.tab.resource && typeof action.tab.resource === 'object'
                    ? action.tab.resource as Readonly<{ changes?: unknown }> : null;
                const changesScope = fileChangesScopeOfComparison(resource?.changes);
                const viewer = readWorkspaceFileLinkView(resource).viewer;
                if (changesScope || viewer) {
                    // An explicit opener is a new selection, including when this file already has retained view state.
                    const current = getOwnPaneTabStateEntry(opened.tabState, action.tab.key);
                    const record = current && typeof current === 'object' && !Array.isArray(current) ? current : {};
                    opened = applySetDetailsTabState(opened, action.tab.key, { ...record,
                        ...buildWorkspaceFileViewPatch(current, { ...(changesScope ? { changesScope } : {}),
                            ...(viewer ? { viewer, mode: 'file' } : {}) }) });
                }
                const origin = action.origin === 'main' || action.origin === 'side' ? action.origin : null;
                const details = !origin || opened.openedFrom === origin ? opened : { ...opened, openedFrom: origin };
                // All Board openers share this semantic handoff. Keep retained
                // sidebar state, but release its visible copy once Details opens.
                const right = action.tab.kind === 'board' && prev.right.isOpen
                    && prev.right.selectedDestination?.kind === 'builtin'
                    && prev.right.selectedDestination.id === SESSION_BOARD_DESTINATION.id
                    ? { ...prev.right, isOpen: false } : prev.right;
                const next = placeDetailsInSideColumn(details === prev.details && right === prev.right ? prev : { ...prev, details, right }, action.start);
                const terminalId = resolveTerminalDetailsInstanceId({ resource: action.tab.resource, tabKey: action.tab.key });
                return terminalId ? moveTerminalMemberToDetails(next, terminalId) : next;
            });
        case 'replaceDetailsTab':
            return updateScopeDetails(state, action.scopeId, (details) => (
                applyReplaceDetailsTab(details, {
                    tabKey: action.tabKey,
                    tab: action.tab,
                    openAs: action.openAs,
                    restoreSourceOnRehydrate: action.restoreSourceOnRehydrate,
                    openIfMissing: action.openIfMissing,
                })
            ));
        case 'setSimulatorPreviewSelection':
            return upsertScope(state, action.scopeId, scope => scope.simulatorPreviewSelectedId === action.simulatorId
                ? scope : { ...scope, simulatorPreviewSelectedId: action.simulatorId });
        case 'setDetailsTabState':
            return updateScopeDetails(state, action.scopeId, (details) => (
                applySetDetailsTabState(details, action.tabKey, action.nextState)
            ));
        case 'setDetailsTabPresentation':
            return updateScopeDetails(state, action.scopeId, details => applyDetailsTabPresentation(details, action.tabKey, action.presentation));
        case 'patchDetailsTabState':
            return updateScopeDetails(state, action.scopeId, details =>
                applyDetailsTabStatePatch(details, action.tabKey, action.patch));
        case 'pinDetailsTab':
            return updateScopeDetails(state, action.scopeId, (details) => (
                applyPinDetailsTab(details, action.tabKey)
            ));
        case 'unpinDetailsTab':
            return updateScopeDetails(state, action.scopeId, (details) => (
                applyUnpinDetailsTab(details, action.tabKey)
            ));
        case 'revealDetailsWorkspace':
            return upsertScope(state, action.scopeId, scope => {
                const workspace = buildDetailsWorkspaceStateView(scope.details);
                if (workspace.activeTabKey && scope.details.isOpen) return scope;
                const retainedKey = workspace.activeTabKey ?? workspace.groups.find(group => group.activeTabKey)?.activeTabKey;
                const details = retainedKey
                    ? { ...(workspace.activeTabKey ? scope.details : applySetActiveDetailsTab(scope.details, retainedKey)), isOpen: true }
                    : applyOpenDetailsTab(scope.details, { tab: action.defaultTab, openAs: 'pinned' });
                return placeDetailsInSideColumn({ ...scope, details });
            });
        case 'closeDetails':
            return updateScopeDetails(state, action.scopeId, applyCloseDetails);
        case 'openDetailsOverlay':
            return updateScopeDetails(state, action.scopeId, (details) => (
                applyOpenDetailsOverlay(details, {
                    destination: action.destination,
                    ...(action.instanceKey === undefined ? {} : { instanceKey: action.instanceKey }),
                })
            ));
        case 'closeDetailsOverlay':
            return updateScopeDetails(
                state,
                action.scopeId,
                applyCloseDetailsOverlay,
            );
        case 'closeDetailsTab':
            return updateScopeDetails(state, action.scopeId, (details) => (
                applyCloseDetailsTab(details, action.tabKey)
            ));
        case 'setActiveDetailsTab':
            return upsertScope(state, action.scopeId, scope => {
                const details = applySetActiveDetailsTab(scope.details, action.tabKey);
                return placeDetailsInSideColumn(details === scope.details ? scope : { ...scope, details });
            });
        case 'splitDetailsGroup':
            return updateScopeDetails(state, action.scopeId, (details) => (
                applySplitDetailsGroup(details, {
                    axis: action.axis,
                    groupId: action.groupId,
                    placement: action.placement,
                })
            ));
        case 'setDetailsSplitRatio':
            return updateScopeDetails(state, action.scopeId, (details) => (
                applySetDetailsSplitRatio(details, action.splitId, action.ratio)
            ));
        case 'moveDetailsTabToGroup':
            return updateScopeDetails(state, action.scopeId, (details) => (
                applyMoveDetailsTabToGroup(details, { tabKey: action.tabKey, targetGroupId: action.targetGroupId, beforeTabKey: action.beforeTabKey })
            ));
        case 'focusDetailsGroup':
            return updateScopeDetails(state, action.scopeId, (details) => (
                applyFocusDetailsGroup(details, action.groupId)
            ));
        case 'setMaximizedDetailsGroup':
            return updateScopeDetails(state, action.scopeId, (details) => (
                applySetMaximizedDetailsGroup(details, action.groupId)
            ));
        case 'closeDetailsGroup':
            return updateScopeDetails(state, action.scopeId, (details) => (
                applyCloseDetailsGroup(details, action.groupId)
            ));
        default:
            return state;
    }
}
