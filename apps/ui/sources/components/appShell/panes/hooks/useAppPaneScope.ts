import type { DetailsOpenerRegion } from '@/components/ui/panels/paneBreakpoints';
import { usePaneRegion } from '../paneRegion';
import { usePanePresentation } from '../panePresentation';
import { areSelectedPaneDestinationsEqual, createBuiltinPaneDestination } from '../model/selectedPaneDestination';
import { selectedPaneDestinationTabKey } from '../model/selectedPaneDestination';
import { useOpenPaneDestinationWindow } from '../useOpenPaneDestinationWindow';
import { fireAndForget } from '@/utils/system/fireAndForget';
import * as React from 'react';
import { Platform } from 'react-native';
import { getDeviceType } from '@/utils/platform/responsive';
import { useAppPaneContext, useOptionalAppPaneContext } from '../AppPaneProvider';
import { AppPaneContext } from '../AppPaneContext';
import { usePaneOverlayFocusReturnRef } from './usePaneOverlayFocusReturnRef';
import type { AppPaneAction, AppPaneState, DetailsTab } from '../model/appPaneReducer';
import { readLocalSettingWithPreview } from '@/sync/store/settingsPreview';
import { resolveDetailsTabOpenAs, type LastPreviewOpen } from './resolveDetailsTabOpenAs';
import { buildDetailsWorkspaceStateView } from '../details/workspace/detailsWorkspaceSelectors';
import { getOwnDetailsWorkspaceRecordEntry } from '../details/workspace/detailsWorkspaceTypes';
import type {
    DetailsWorkspaceAxis,
    DetailsWorkspaceOverlayState,
    DetailsWorkspacePlacement,
} from '../details/workspace/detailsWorkspaceTypes';
import type { PaneScopeState, RightPaneSelection } from '../model/appPaneReducer';
import type { SelectedPaneDestinationV1 } from '../model/selectedPaneDestination';
import type {
    PluginUiDestinationReferenceV1,
    PluginUiInstanceKeyV1,
} from '@happier-dev/protocol/plugins/ui';
import type { FocusReturnMutableRef } from '@/keyboard/focusReturn';
import { useWorkspaceRouterFacts } from '../../workspace/WorkspaceNavigationContext';
import { closePaneDetailsWindowGroup } from '../paneTabWindowTransfer';
import { normalizeFileDetailsTab } from '../details/fileDetailsTab';
import { detailsTabNavigationKey } from '../details/workspace/detailsTabLifetime';
import { runGuardedTabNavigation } from '@/utils/navigation/runGuardedNavigation';

type AppPaneScopeDetailsStateView = {
    isOpen: boolean;
    tabState: Readonly<Record<string, unknown>>;
    tabs: ReturnType<typeof buildDetailsWorkspaceStateView>['tabs'];
    activeTabKey: string | null;
    groups?: ReturnType<typeof buildDetailsWorkspaceStateView>['groups'];
    root?: ReturnType<typeof buildDetailsWorkspaceStateView>['root'];
    focusedGroupId?: string | null;
    maximizedGroupId?: string | null;
    overlay?: DetailsWorkspaceOverlayState | null;
};

type AppPaneScopeStateView = {
    mainHidden: boolean;
    mainTabId?: string | null;
    right: PaneScopeState['right'];
    details: AppPaneScopeDetailsStateView;
    bottom: PaneScopeState['bottom'];
};

/** Native capture handlers accepted by the React Native host at the scope boundary. */
export type NativeOverlayFocusReturnCaptureProps = Readonly<{
    onFocusCapture: (event: unknown) => void;
    onTouchStartCapture: (event: unknown) => void;
}>;

type DetailsTabCommandResult =
    | Readonly<{ ok: true; result: { tabKey: string; activeTabKey: string | null; isPinned: boolean; isPreview: boolean } }>
    | Readonly<{ ok: false; code: 'stale_surface' }>;

/** Project the reducer's settlement, including a draft that keeps its tab pinned. */
export function detailsTabCommandResult(state: AppPaneState, scopeId: string, tabKey: string): DetailsTabCommandResult {
    const details = state.scopes[scopeId]?.details;
    const tab = details && getOwnDetailsWorkspaceRecordEntry(details.tabsByKey, tabKey);
    if (!details || !tab) return { ok: false, code: 'stale_surface' };
    const activeTabKey = details.focusedGroupId
        ? details.groupsById[details.focusedGroupId]?.activeTabKey ?? null : null;
    return { ok: true, result: { tabKey, activeTabKey, isPinned: tab.isPinned, isPreview: tab.isPreview } };
}

export type AppPaneScopeApi = {
    scopeId: string;
    scopeState: AppPaneScopeStateView | null;
    setMainTab: (tabId: string | null) => void;
    /** The current pane state is retained in memory but its device write failed. */
    persistenceFailed?: boolean;
    /** Native input capture props for the scope root that contains a pane opener. */
    overlayFocusReturnCaptureProps?: NativeOverlayFocusReturnCaptureProps;
    /** Ephemeral command-time focus for a Right overlay presentation. */
    rightOverlayFocusReturnRef?: FocusReturnMutableRef;
    /** Ephemeral command-time focus for the retained Details overlay. */
    detailsOverlayFocusReturnRef?: FocusReturnMutableRef;
    /** Ephemeral command-time focus for a Bottom overlay presentation. */
    bottomOverlayFocusReturnRef?: FocusReturnMutableRef;
    /** Command-time focus for the Editor-first folded main drawer. */
    mainOverlayFocusReturnRef?: FocusReturnMutableRef;
    /** URL hydration updates retained state without requesting navigation. */
    openRight: (options?: Readonly<
        | { tabId?: string; present?: boolean; selection?: never }
        | { tabId?: never; present: false; selection: RightPaneSelection }
    >) => void;
    closeRight: (options?: Readonly<{ present?: boolean }>) => void;
    setRightTab: (tabId: string) => void;
    selectRightDestination: (destination: SelectedPaneDestinationV1) => void;
    setRightTabState: (tabId: string, nextState: unknown) => void;
    openBottom: (options?: Readonly<{ tabId?: string; present?: boolean }>) => void;
    closeBottom: AppPaneScopeApi['closeRight'];
    setBottomTab: (tabId: string) => void;
    selectBottomDestination: (destination: SelectedPaneDestinationV1) => void;
    setBottomTabState: (tabId: string, nextState: unknown) => void;
    /** `origin` names the pane column a lent opener came from; it defaults to this caller's own column. */
    openDetailsTab: (tab: DetailsTab, options?: Readonly<{ intent?: 'default' | 'pinned' | 'preview'; present?: boolean; origin?: DetailsOpenerRegion; start?: boolean;
        /** On a phone, where a Start would open the Start sheet, the opener's list shows it as its next step (`DetailsStartStep`). */
        presentStart?: (scopeId: string) => void }>) => void;
    replaceDetailsTab: (tabKey: string, tab: DetailsTab, options?: Readonly<{
        intent?: 'default' | 'pinned' | 'preview';
        restoreSourceOnRehydrate?: boolean;
        /** Register navigation from an unheld empty page without revealing another pane. */
        openIfMissing?: boolean;
    }>) => void;
    setDetailsTabState: (tabKey: string, nextState: unknown, options?: Readonly<{ persist?: boolean }>) => void;
    patchDetailsTabState: (tabKey: string, patch: Readonly<Record<string, unknown>>, options?: Readonly<{ persist?: boolean }>) => void;
    pinDetailsTab: (tabKey: string, options?: Readonly<{ persist?: boolean }>) => DetailsTabCommandResult;
    unpinDetailsTab: (tabKey: string) => DetailsTabCommandResult;
    closeDetails: () => void;
    /** Opens the host-owned overlay and acknowledges its accepted selection. */
    openDetailsOverlay?: (input: Readonly<{
        destination: PluginUiDestinationReferenceV1;
        instanceKey?: PluginUiInstanceKeyV1;
    }>) => boolean | Promise<boolean>;
    closeDetailsOverlay?: () => void;
    closeDetailsTab: (tabKey: string) => void;
    setActiveDetailsTab: (tabKey: string) => DetailsTabCommandResult;
    splitDetailsGroup?: (options: Readonly<{
        axis: DetailsWorkspaceAxis;
        groupId?: string;
        placement?: DetailsWorkspacePlacement;
    }>) => void;
    setDetailsSplitRatio?: (splitId: string, ratio: number) => void;
    moveDetailsTabToGroup?: (tabKey: string, targetGroupId: string) => void;
    focusDetailsGroup?: (groupId: string) => void;
    setMaximizedDetailsGroup?: (groupId: string | null) => void;
    closeDetailsGroup?: (groupId: string) => void | Promise<void>;
};

function getScopeState(scopeState: PaneScopeState | null): AppPaneScopeStateView | null {
    if (!scopeState) return null;
    return {
        mainHidden: scopeState.mainHidden,
        mainTabId: scopeState.mainTabId,
        right: scopeState.right,
        details: buildDetailsWorkspaceStateView(scopeState.details),
        bottom: scopeState.bottom,
    };
}

type DetailsTabOpenOptions = Parameters<AppPaneScopeApi['openDetailsTab']>[1];

type DetailsTabOpenInScope = (scopeId: string, tab: DetailsTab, options?: DetailsTabOpenOptions, admission?: 'heldScopeOnly') => boolean;

/**
 * The Details admission for an opener that learns its pane scope only when pressed: a file opener names
 * its Session in the target. With `heldScopeOnly` ordinary opens need a retained scope; Start can
 * create its scope and present the same Details workspace in the host-owned sheet.
 */
export function useOptionalDetailsRegionTabOpener(): DetailsTabOpenInScope | null {
    const subscription = React.useContext(AppPaneContext);
    const context = useOptionalAppPaneContext(value => ({ dispatch: value.dispatch }));
    const dispatch = context?.dispatch;
    const presentPane = usePanePresentation();
    const paneRegion = usePaneRegion();
    const lastPreviewOpenRef = React.useRef<Readonly<{ scopeId: string; open: LastPreviewOpen | null }> | null>(null);
    const openDetailsTab = React.useCallback<DetailsTabOpenInScope>((scopeId, tab, options, admission) => {
        if (!dispatch) return false;
        tab = normalizeFileDetailsTab(tab, scopeId);
        const snapshot = subscription!.getSnapshot();
        const scope = snapshot.state.scopes[scopeId];
        if (admission === 'heldScopeOnly' && !scope && options?.start !== true) return false;
        const intent = options?.intent ?? 'default';
        const behavior = readLocalSettingWithPreview('detailsPaneTabsBehavior') === 'persistent' ? 'persistent' : 'preview';
        const existingTab = scope ? getOwnDetailsWorkspaceRecordEntry(scope.details.tabsByKey, tab.key) ?? null : null;
        const decision = resolveDetailsTabOpenAs({
            detailsPaneTabsBehavior: behavior, intent,
            platform: Platform.OS === 'web' ? 'web' : 'native', nowMs: Date.now(), tabKey: tab.key,
            existingTab: existingTab ? { isPreview: existingTab.isPreview, isPinned: existingTab.isPinned } : null,
            lastPreviewOpen: lastPreviewOpenRef.current?.scopeId === scopeId ? lastPreviewOpenRef.current.open : null,
        });
        lastPreviewOpenRef.current = { scopeId, open: decision.nextLastPreviewOpen };
        dispatchDetailsTabOpen(dispatch, presentPane, snapshot.presentDetailsStart, { scopeId, tab, openAs: decision.openAs, origin: options?.origin ?? paneRegion,
            present: options?.present !== false, held: existingTab !== null, start: options?.start === true,
            hasDetailsRenderer: Boolean(snapshot.getDriver(scopeId)?.detailsPaneBuiltinAdapter),
            ...(options?.presentStart ? { presentStart: options.presentStart } : {}) });
        return true;
    }, [dispatch, paneRegion, presentPane, subscription]);
    return dispatch ? openDetailsTab : null;
}

/** The registered driver and scope API share one Details admission/presentation owner. */
export function useOptionalDetailsTabOpener(scopeId: string): AppPaneScopeApi['openDetailsTab'] | null {
    const openInScope = useOptionalDetailsRegionTabOpener();
    const openDetailsTab = React.useCallback<AppPaneScopeApi['openDetailsTab']>((tab, options) => {
        openInScope?.(scopeId, tab, options);
    }, [openInScope, scopeId]);
    return openInScope ? openDetailsTab : null;
}

function usePaneSelection(scopeId: string) {
    const subscription = React.useContext(AppPaneContext);
    const openPaneWindow = useOpenPaneDestinationWindow();
    return React.useCallback((slot: 'right' | 'bottom', destination: SelectedPaneDestinationV1 | null, commit: () => void, present = true): void => {
        const current = subscription?.getSnapshot().getReadState().scopes[scopeId]?.[slot];
        if (current?.presentation && !present) return;
        if (current?.presentation && destination) {
            fireAndForget(openPaneWindow(scopeId, selectedPaneDestinationTabKey(slot), commit), { tag: 'Pane.selectPlacedDestination' });
        } else if (destination && areSelectedPaneDestinationsEqual(current?.selectedDestination ?? null, destination)) {
            commit();
        } else {
            void runGuardedTabNavigation([detailsTabNavigationKey(scopeId, selectedPaneDestinationTabKey(slot))], commit);
        }
    }, [openPaneWindow, scopeId, subscription]);
}

function useRightPaneOpener(scopeId: string, selectPane: ReturnType<typeof usePaneSelection>): AppPaneScopeApi['openRight'] | null {
    const subscription = React.useContext(AppPaneContext);
    const presentPane = usePanePresentation();
    const openRight = React.useCallback<AppPaneScopeApi['openRight']>((options) => {
        const context = subscription?.getSnapshot();
        if (!context) return;
        const selection = options?.selection;
        const destination = selection ? selection.selectedDestination
            : options?.tabId ? createBuiltinPaneDestination(options.tabId)
            : context.getReadState().scopes[scopeId]?.right.selectedDestination ?? null;
        const commit = () => {
            context.dispatch({ type: 'openRight', scopeId, tabId: options?.tabId, selection });
            if (options?.present !== false) presentPane?.({ scopeId, pane: 'right', destination });
        };
        if ((options?.tabId && destination) || options?.present === false) selectPane('right', destination, commit, options?.present);
        else commit();
    }, [presentPane, scopeId, selectPane, subscription]);
    return subscription ? openRight : null;
}

/** Cold Session drivers use the same Right admission and presentation as the pane API. */
export function useOptionalRightPaneOpener(scopeId: string): AppPaneScopeApi['openRight'] | null {
    const selectPane = usePaneSelection(scopeId);
    return useRightPaneOpener(scopeId, selectPane);
}

function dispatchDetailsTabOpen(
    dispatch: (action: AppPaneAction) => void,
    presentPane: ReturnType<typeof usePanePresentation>,
    presentDetailsStart: (scopeId: string) => void,
    input: Readonly<{
        scopeId: string; tab: DetailsTab; openAs: 'preview' | 'pinned'; origin: DetailsOpenerRegion | 'details' | null; present: boolean;
        /** The pane already holds this tab: re-addressing the page on screen stays in place. */
        held: boolean;
        start: boolean;
        hasDetailsRenderer: boolean;
        presentStart?: (scopeId: string) => void;
    }>,
): boolean {
    // The layout admits an own-tab page before the pane takes it, including opens from the Session.
    // Otherwise pane-to-URL sync would also attach that page to the Session's retained route.
    // Re-addressing a page already held by its Details pane stays there; dispatch selects/updates that tab.
    const presentation = input.present && !(input.origin === 'details' && input.held)
        ? presentPane?.({ scopeId: input.scopeId, pane: 'details', tab: input.tab,
            ...(input.start ? { start: true } : {}),
            ...(input.origin === 'details' ? { fromDetails: true } : {}),
        }) : undefined;
    if (presentation === 'ownTab') return true;
    dispatch({ type: 'openDetailsTab', scopeId: input.scopeId, tab: input.tab, openAs: input.openAs, origin: input.origin,
        ...(input.present && input.start ? { start: true } : {}) });
    const phone = getDeviceType() === 'phone';
    if (input.present && input.start && (presentation === 'startSheet' || !input.hasDetailsRenderer || phone)) {
        // On a phone, a Start chosen from a list stays in that list's popover as its next step, never a second surface.
        if (phone && input.presentStart) input.presentStart(input.scopeId);
        else presentDetailsStart(input.scopeId);
    }
    return true;
}

/**
 * The same pinned Details open for a per-row command (a transcript message's action): it reads the pane
 * provider only when pressed, so a mounted row holds no pane-state or setting subscription. Returns
 * whether a pane host took the tab. A pinned open needs no preview-replacement bookkeeping.
 */
export function useOptionalPinnedDetailsTabCommand(scopeId: string): (tab: DetailsTab, options?: Readonly<{ start?: boolean }>) => boolean {
    const subscription = React.useContext(AppPaneContext);
    const presentPane = usePanePresentation();
    const paneRegion = usePaneRegion();
    return React.useCallback((tab: DetailsTab, options?: Readonly<{ start?: boolean }>) => {
        const snapshot = subscription?.getSnapshot();
        const dispatch = snapshot?.dispatch;
        if (!dispatch) return false;
        tab = normalizeFileDetailsTab(tab, scopeId);
        const details = snapshot.state.scopes[scopeId]?.details;
        const held = Boolean(details && getOwnDetailsWorkspaceRecordEntry(details.tabsByKey, tab.key));
        return dispatchDetailsTabOpen(dispatch, presentPane, snapshot.presentDetailsStart, { scopeId, tab, openAs: 'pinned', origin: paneRegion,
            present: true, held, start: options?.start === true,
            hasDetailsRenderer: Boolean(snapshot.getDriver(scopeId)?.detailsPaneBuiltinAdapter) });
    }, [paneRegion, presentPane, scopeId, subscription]);
}

export function useAppPaneScope<T>(scopeId: string, selector: (scope: PaneScopeState | null) => T): Omit<AppPaneScopeApi, 'scopeState'> & { scopeState: T };
export function useAppPaneScope(scopeId: string): AppPaneScopeApi;
export function useAppPaneScope<T>(scopeId: string, selector?: (scope: PaneScopeState | null) => T) {
    const workspaceFacts = useWorkspaceRouterFacts();
    const { dispatch, getReadState, overlayFocusReturnOwner, persistenceFailed } = useAppPaneContext(value => ({
        dispatch: value.dispatch,
        getReadState: value.getReadState,
        overlayFocusReturnOwner: value.overlayFocusReturnOwner,
        persistenceFailed: value.persistenceFailed,
    }));
    const selected = useAppPaneContext(value => {
        const scope = value.state.scopes[scopeId] ?? null;
        return selector ? selector(scope) : scope;
    });
    const scopeState = React.useMemo(() => selector ? selected : getScopeState(selected as PaneScopeState | null), [selected, selector]);
    const presentPane = usePanePresentation();
    const openDetailsTab = useOptionalDetailsTabOpener(scopeId)!;
    const rightOverlayFocusReturnRef = usePaneOverlayFocusReturnRef(scopeId, 'right');
    const detailsOverlayFocusReturnRef = usePaneOverlayFocusReturnRef(scopeId, 'details');
    const bottomOverlayFocusReturnRef = usePaneOverlayFocusReturnRef(scopeId, 'bottom');
    const mainOverlayFocusReturnRef = usePaneOverlayFocusReturnRef(scopeId, 'main');
    const recordNativeFocusTarget = React.useCallback((event: unknown) => {
        const target = (event as Readonly<{
            nativeEvent?: Readonly<{ target?: unknown }>;
        }>).nativeEvent?.target;
        overlayFocusReturnOwner.recordNativeFocusTarget(scopeId, target);
    }, [overlayFocusReturnOwner, scopeId]);
    const overlayFocusReturnCaptureProps = React.useMemo<NativeOverlayFocusReturnCaptureProps | undefined>(() => {
        if (Platform.OS === 'web' || typeof document !== 'undefined') return undefined;
        return {
            onFocusCapture: recordNativeFocusTarget,
            onTouchStartCapture: recordNativeFocusTarget,
        };
    }, [recordNativeFocusTarget]);

    const selectPane = usePaneSelection(scopeId);
    const openRight = useRightPaneOpener(scopeId, selectPane)!;

    const closeRight = React.useCallback<AppPaneScopeApi['closeRight']>((options) => {
        selectPane('right', null, () => dispatch({ type: 'closeRight', scopeId }), options?.present);
    }, [dispatch, scopeId, selectPane]);

    const setMainTab = React.useCallback((tabId: string | null) => {
        dispatch({ type: 'setMainTab', scopeId, tabId });
    }, [dispatch, scopeId]);

    const setRightTab = React.useCallback((tabId: string) => {
        const destination = createBuiltinPaneDestination(tabId);
        selectPane('right', destination, () => {
            dispatch({ type: 'setRightTab', scopeId, tabId });
            presentPane?.({ scopeId, pane: 'right', destination });
        });
    }, [dispatch, presentPane, scopeId, selectPane]);

    const selectRightDestination = React.useCallback((destination: SelectedPaneDestinationV1) => {
        selectPane('right', destination, () => {
            dispatch({ type: 'selectRightDestination', scopeId, destination });
            presentPane?.({ scopeId, pane: 'right', destination });
        });
    }, [dispatch, presentPane, scopeId, selectPane]);

    const setRightTabState = React.useCallback((tabId: string, nextState: unknown) => {
        dispatch({ type: 'setRightTabState', scopeId, tabId, nextState });
    }, [dispatch, scopeId]);

    const openBottom = React.useCallback<AppPaneScopeApi['openBottom']>((options) => {
        const commit = () => dispatch({ type: 'openBottom', scopeId, tabId: options?.tabId });
        const destination = options?.tabId ? createBuiltinPaneDestination(options.tabId) : null;
        if (destination || options?.present === false) selectPane('bottom', destination, commit, options?.present);
        else commit();
    }, [dispatch, scopeId, selectPane]);

    const closeBottom = React.useCallback<AppPaneScopeApi['closeBottom']>((options) => {
        selectPane('bottom', null, () => dispatch({ type: 'closeBottom', scopeId }), options?.present);
    }, [dispatch, scopeId, selectPane]);

    const setBottomTab = React.useCallback((tabId: string) => {
        selectPane('bottom', createBuiltinPaneDestination(tabId), () => dispatch({ type: 'setBottomTab', scopeId, tabId }));
    }, [dispatch, scopeId, selectPane]);

    const selectBottomDestination = React.useCallback((destination: SelectedPaneDestinationV1) => {
        selectPane('bottom', destination, () => dispatch({ type: 'selectBottomDestination', scopeId, destination }));
    }, [dispatch, scopeId, selectPane]);

    const setBottomTabState = React.useCallback((tabId: string, nextState: unknown) => {
        dispatch({ type: 'setBottomTabState', scopeId, tabId, nextState });
    }, [dispatch, scopeId]);

    const setDetailsTabState = React.useCallback<AppPaneScopeApi['setDetailsTabState']>((tabKey, nextState, options) => {
        dispatch({ type: 'setDetailsTabState', scopeId, tabKey, nextState, ...options });
    }, [dispatch, scopeId]);
    const patchDetailsTabState = React.useCallback<AppPaneScopeApi['patchDetailsTabState']>((tabKey, patch, options) => {
        dispatch({ type: 'patchDetailsTabState', scopeId, tabKey, patch, ...options });
    }, [dispatch, scopeId]);

    const replaceDetailsTab = React.useCallback((tabKey: string, tab: DetailsTab, options?: Readonly<{
        intent?: 'default' | 'pinned' | 'preview';
        restoreSourceOnRehydrate?: boolean;
        openIfMissing?: boolean;
    }>) => {
        tab = normalizeFileDetailsTab(tab, scopeId);
        const intent = options?.intent ?? 'default';
        const openAs = intent === 'pinned' || intent === 'preview' ? intent : undefined;
        dispatch({
            type: 'replaceDetailsTab',
            scopeId,
            tabKey,
            tab,
            openAs,
            ...(options?.restoreSourceOnRehydrate ? { restoreSourceOnRehydrate: true } : {}),
            ...(options?.openIfMissing ? { openIfMissing: true } : {}),
        });
    }, [dispatch, scopeId]);

    const pinDetailsTab = React.useCallback<AppPaneScopeApi['pinDetailsTab']>((tabKey, options) => {
        return detailsTabCommandResult(dispatch({ type: 'pinDetailsTab', scopeId, tabKey, ...options }, 'state'), scopeId, tabKey);
    }, [dispatch, scopeId]);

    const unpinDetailsTab = React.useCallback((tabKey: string) => {
        return detailsTabCommandResult(dispatch({ type: 'unpinDetailsTab', scopeId, tabKey }, 'state'), scopeId, tabKey);
    }, [dispatch, scopeId]);

    const closeDetails = React.useCallback(() => {
        const details = getReadState().scopes[scopeId]?.details;
        const keys = [...Object.keys(details?.tabsByKey ?? {}), ...(details?.overlay ? [selectedPaneDestinationTabKey('detailsOverlay')] : [])];
        void runGuardedTabNavigation(keys.map(key => detailsTabNavigationKey(scopeId, key)), () => dispatch({ type: 'closeDetails', scopeId }));
    }, [dispatch, getReadState, scopeId]);

    const openDetailsOverlay = React.useCallback((input: Readonly<{
        destination: PluginUiDestinationReferenceV1;
        instanceKey?: PluginUiInstanceKeyV1;
    }>) => {
        const commit = () => {
            dispatch({ type: 'openDetailsOverlay', scopeId, destination: input.destination,
                ...(input.instanceKey === undefined ? {} : { instanceKey: input.instanceKey }) });
        };
        const previous = getReadState().scopes[scopeId]?.details.overlay;
        const next = { kind: 'plugin' as const, ...input };
        const accepted = () => {
            const details = getReadState().scopes[scopeId]?.details;
            return details?.isOpen === true && details.overlay?.destination.pluginId === input.destination.pluginId
                && details.overlay.destination.localId === input.destination.localId && details.overlay.instanceKey === input.instanceKey;
        };
        if (previous && !areSelectedPaneDestinationsEqual({ kind: 'plugin', destination: previous.destination, instanceKey: previous.instanceKey }, next)) {
            const admission = runGuardedTabNavigation([detailsTabNavigationKey(scopeId, selectedPaneDestinationTabKey('detailsOverlay'))], commit);
            return admission === true ? accepted() : admission.then(allowed => allowed && accepted());
        }
        commit();
        return accepted();
    }, [dispatch, getReadState, scopeId]);

    const closeDetailsOverlay = React.useCallback(() => {
        void runGuardedTabNavigation([detailsTabNavigationKey(scopeId, selectedPaneDestinationTabKey('detailsOverlay'))], () => dispatch({ type: 'closeDetailsOverlay', scopeId }));
    }, [dispatch, scopeId]);

    const closeDetailsTab = React.useCallback((tabKey: string) => {
        dispatch({ type: 'closeDetailsTab', scopeId, tabKey });
    }, [dispatch, scopeId]);

    const setActiveDetailsTab = React.useCallback((tabKey: string) => {
        return detailsTabCommandResult(dispatch({ type: 'setActiveDetailsTab', scopeId, tabKey }, 'state'), scopeId, tabKey);
    }, [dispatch, scopeId]);

    const splitDetailsGroup = React.useCallback((options: Readonly<{
        axis: DetailsWorkspaceAxis;
        groupId?: string;
        placement?: DetailsWorkspacePlacement;
    }>) => {
        dispatch({
            type: 'splitDetailsGroup',
            scopeId,
            axis: options.axis,
            groupId: options.groupId,
            placement: options.placement,
        });
    }, [dispatch, scopeId]);

    const setDetailsSplitRatio = React.useCallback((splitId: string, ratio: number) => {
        dispatch({ type: 'setDetailsSplitRatio', scopeId, splitId, ratio });
    }, [dispatch, scopeId]);

    const moveDetailsTabToGroup = React.useCallback((tabKey: string, targetGroupId: string) => {
        dispatch({ type: 'moveDetailsTabToGroup', scopeId, tabKey, targetGroupId });
    }, [dispatch, scopeId]);

    const focusDetailsGroup = React.useCallback((groupId: string) => {
        dispatch({ type: 'focusDetailsGroup', scopeId, groupId });
    }, [dispatch, scopeId]);

    const setMaximizedDetailsGroup = React.useCallback((groupId: string | null) => {
        dispatch({ type: 'setMaximizedDetailsGroup', scopeId, groupId });
    }, [dispatch, scopeId]);

    const closeDetailsGroup = React.useCallback((groupId: string): void | Promise<void> => {
        const details = getReadState().scopes[scopeId]?.details;
        if (details?.groupsById[groupId]?.tabKeys.some(tabKey => details.tabsByKey[tabKey]?.presentation)) {
            const owner = workspaceFacts?.read().desktopPresentation;
            if (!owner?.layoutId) return;
            return closePaneDetailsWindowGroup({ getReadState, dispatch }, { ...owner, layoutId: owner.layoutId, scopeId }, groupId).then(() => {});
        }
        dispatch({ type: 'closeDetailsGroup', scopeId, groupId });
    }, [dispatch, getReadState, scopeId, workspaceFacts]);

    // The api object lands in `useCallback`/`useMemo` dependency lists across its callsites
    // (`useOpenAttachedSessionTerminal`, `SessionHeaderTranscriptNavigationButton`, ...), whose
    // results are then compared by identity further up — notably by `SessionHeaderActionMenu`'s
    // `onSelectExtraItem` guard. Returning a fresh literal per render invalidated all of them on
    // every host render, so the comparator never held.
    return React.useMemo(() => ({
        scopeId,
        scopeState,
        persistenceFailed,
        overlayFocusReturnCaptureProps,
        rightOverlayFocusReturnRef,
        detailsOverlayFocusReturnRef,
        bottomOverlayFocusReturnRef,
        mainOverlayFocusReturnRef,
        setMainTab,
        openRight,
        closeRight,
        setRightTab,
        selectRightDestination,
        setRightTabState,
        openBottom,
        closeBottom,
        setBottomTab,
        selectBottomDestination,
        setBottomTabState,
        openDetailsTab,
        replaceDetailsTab,
        setDetailsTabState,
        patchDetailsTabState,
        pinDetailsTab,
        unpinDetailsTab,
        closeDetails,
        openDetailsOverlay,
        closeDetailsOverlay,
        closeDetailsTab,
        setActiveDetailsTab,
        splitDetailsGroup,
        setDetailsSplitRatio,
        moveDetailsTabToGroup,
        focusDetailsGroup,
        setMaximizedDetailsGroup,
        closeDetailsGroup,
    }), [
        scopeId,
        scopeState,
        persistenceFailed,
        overlayFocusReturnCaptureProps,
        rightOverlayFocusReturnRef,
        detailsOverlayFocusReturnRef,
        bottomOverlayFocusReturnRef,
        mainOverlayFocusReturnRef,
        setMainTab,
        openRight,
        closeRight,
        setRightTab,
        selectRightDestination,
        setRightTabState,
        openBottom,
        closeBottom,
        setBottomTab,
        selectBottomDestination,
        setBottomTabState,
        openDetailsTab,
        replaceDetailsTab,
        setDetailsTabState,
        patchDetailsTabState,
        pinDetailsTab,
        unpinDetailsTab,
        closeDetails,
        openDetailsOverlay,
        closeDetailsOverlay,
        closeDetailsTab,
        setActiveDetailsTab,
        splitDetailsGroup,
        setDetailsSplitRatio,
        moveDetailsTabToGroup,
        focusDetailsGroup,
        setMaximizedDetailsGroup,
        closeDetailsGroup,
    ]);
}
