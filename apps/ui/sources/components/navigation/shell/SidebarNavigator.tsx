import { usePaneGeometry, writePaneGeometry } from '@/sync/domains/state/paneGeometryUiState';
import { useShellColumnVisibility, writeShellColumnVisibility } from '@/sync/domains/state/shellColumnUiState';
import * as React from 'react';
import { Stack, usePathname } from 'expo-router';
import { View, Platform } from 'react-native';
import { hapticsLight } from '@/components/ui/theme/haptics';
import { useActiveServerAccountScope, useLocalSetting, useStorage, useAccountInventoryDemand } from '@/sync/domains/state/storage';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import type { StorageState } from '@/sync/store/types';
import { useSidebarColumnVisible } from './sidebarColumnVisibility';
import { bindSidebarNavigationScrollHead } from './sidebarNavigationScrollHead';
import { ResizableDockedPane, type ResizableDockedPaneCommitMeta } from '@/components/ui/panels/ResizableDockedPane';
import { resolveFoldAlignedSidebarWidthPx, resolveSidebarDockMaxWidthPx, SIDEBAR_DEFAULT_WIDTH_PX, SIDEBAR_DOCK_MIN_WIDTH_PX } from './sidebarSizing';
import { AppRail } from './appRail/AppRail';
import { HappierColumnLeadContext, HAPPIER_PAGE_METRICS, useHappierColumnOfferClaims, type HappierColumnOffer } from '@happier-dev/plugin-ui/presentation';
import { AppSidebarNavigation, AppSidebarNavigationFoot, AppSidebarNavigationTop, createAppSidebarNavigationModelStore } from './appRail/AppSidebarNavigation';
import { AppShellColumn } from './appRail/AppShellColumn';
import { AppShellTitleStrip } from './appRail/AppShellTitleStrip';
import { AppShellTitleMoreSlot } from './appShellTail';
import { AppShellPeekCovered, AppShellPeekLayer, AppShellPeekProvider } from './appRail/AppShellPeek';
import { APP_RAIL_WIDTH_PX } from './appRail/appRailMetrics';
import {
    builtinAppShellColumn,
    resolveAppRailEntryColumn,
    type AppShellColumn as AppShellColumnModel,
    type AppShellShownColumn,
} from './appRail/appRailModel';
import { useAppShellLocation } from './appRail/useAppShellLocation';
import { AppShellColumnContext, type AppShellColumnState } from './appRail/appShellColumnContext';
import { ProjectsColumnModelProvider } from '@/components/projects/projectsColumnModelContext';
import { WorkflowEventsFilterProvider } from '@/components/workflows/events/workflowEventsFilter';
import { resolveDesktopWindowContext } from '@/desktop/window/isDesktopAuxiliaryWindowContext';
import { usePaneRegionFocusBoundary } from '@/components/appShell/panes/paneRegion';
import { useKeyboardShortcutHandlers } from '@/keyboard/KeyboardShortcutProvider';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { AppShellMaterialFrame, resolveColumnDrawnWidthPx } from './AppShellMaterialFrame';
import { InboxSummaryProvider } from '@/hooks/inbox/useInboxSummary';
import { AccountNoticeInvestigationBoundary } from '@/hooks/inbox/AccountNoticeInvestigationProvider';
import { useShallow } from 'zustand/react/shallow';
import { useOptionalWorkspaceNavigation, useWorkspaceFocusedPathnameSelector, useWorkspaceNavigationActive, type WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { matchWorkspaceDestinationRoute } from '@/components/appShell/workspace/workspaceRoutes';
import { DEFAULT_SESSION_WIDTH_PX } from '@/components/ui/panels/paneBreakpoints';
import { APP_SHELL_SHEET_INSET_PX } from './appShellMaterialPlane';
import { useWorkspaceShellEnabled } from '@/components/appShell/workspace/useWorkspaceShellEnabled';
import { WorkspaceShell } from '@/components/appShell/workspace/WorkspaceShell';
import type { CompactAppDestination } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { createWorkspaceBarGeometry, WorkspaceBarGeometryContext } from '@/components/appShell/workspace/titleBar/workspaceBarGeometry';
import { registerShellColumnActionOwner } from '@/sync/ops/actions/scopeActionFamily';
import { VoiceTopBarPresenceMount } from '@/components/voice/presence/VoiceTopBarPresence';
import { SideChatTitleStripLauncherSlot } from '@/components/sessions/sideChat/sideChatLauncherReserve';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { presentActionTurnedOffNoticeIfOff } from '@/sync/ops/actions/actionTurnedOffNotice';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { Modal } from '@/modal';
import { t } from '@/text';
import { useWindowFoldMetrics } from '@/utils/platform/useWindowFoldMetrics';
import { useWindowWidth } from '@/utils/platform/useWindowWidth';
import { NavigatorSafeAreaBleed, useHorizontalSafeArea } from '@/components/navigation/safeArea/HorizontalSafeArea';
import { renderAppStackScreen } from '@/components/navigation/appStackScreenLayout';
import { DeferredMobileBottomChromeShellPortal } from '@/components/navigation/mobile/chrome/DeferredMobileBottomChromeShellPortal';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { RetainedActivity } from '@/components/ui/presentation/RetainedActivity';

/** The title strip's trailing Voice node (Top bar mode); one element, so the strip's memo holds. */
const VOICE_TOP_BAR_TRAILING = <VoiceTopBarPresenceMount />;
const EMPTY_SIDEBAR_HAS_SESSION_SCOPE: StorageSubscriptionScope = Object.freeze({});

// Like the docked column, a peeked one keeps its wheel and touch scrolling from document scroll locks.
const stopPeekScrollPropagation = (event: { stopPropagation?: () => void }) => event.stopPropagation?.();
const PEEK_SCROLL_PROPS = Platform.OS === 'web'
    ? { onWheel: stopPeekScrollPropagation, onTouchMove: stopPeekScrollPropagation }
    : {};
const renderPeekColumn = (column: AppShellColumnModel) => (
    <View style={{ flex: 1, minHeight: 0 }} {...PEEK_SCROLL_PROPS}>
        <AppShellColumn column={column} peeked />
    </View>
);

/** The strip's history controls: its tabs subscribe in the title bar, so a tab's own write (a Session side tab) does not reach it. */
const selectTitleStripNavigation = (workspace: WorkspaceNavigationContextValue | null) => workspace?.active === true ? {
    canGoBack: workspace.canGoBack, canGoForward: workspace.canGoForward,
    back: workspace.back, forward: workspace.forward, openHref: workspace.openHref,
} : null;

/** The strip's workspace tabs and history controls subscribe here, beside the route tree rather than above it. */
function ShellTitleStrip(props: Readonly<{
    columnVisible: boolean;
    railShown: boolean;
    columnToggleAvailable: boolean;
    onToggleColumn: () => void;
    /** Where the open rail and column end: back and forward stand against it. */
    columnEndPx: number | null;
    catalog: readonly CompactAppDestination[];
}>) {
    const navigation = useOptionalWorkspaceNavigation(useShallow(selectTitleStripNavigation));
    return <AppShellTitleStrip columnVisible={props.columnVisible} railShown={props.railShown}
        columnToggleAvailable={props.columnToggleAvailable} onToggleColumn={props.onToggleColumn}
        columnEndPx={props.columnEndPx}
        navigation={navigation ?? undefined}
        workspaceCatalog={navigation ? props.catalog : undefined}
        trailing={TITLE_STRIP_TRAILING} />;
}

// The demo build's quiet Demo control ends the strip; the literal flag keeps demo bytes out of every other build.
let DEMO_TITLE_STRIP_TRAILING: React.ReactNode = null;
if (process.env.EXPO_PUBLIC_HAPPIER_DEMO_BUILD === '1') {
    const { DemoChromeButton } = require('../../../demoMode/ui/DemoChromeButton') as typeof import('../../../demoMode/ui/DemoChromeButton');
    DEMO_TITLE_STRIP_TRAILING = <DemoChromeButton placement="titleStrip" />;
}

const TITLE_STRIP_TRAILING_ROW = { flexDirection: 'row', alignItems: 'center' } as const;
// The Side Chat launcher stands in the strip's own row, immediately before Voice.
const TITLE_STRIP_TRAILING = <View style={TITLE_STRIP_TRAILING_ROW}><AppShellTitleMoreSlot /><SideChatTitleStripLauncherSlot />{VOICE_TOP_BAR_TRAILING}{DEMO_TITLE_STRIP_TRAILING}</View>;

/** Sessions is the column people return to most: once shown it stays mounted, hidden while another destination is open. */
const SESSIONS_COLUMN: AppShellColumnModel = { kind: 'builtin', id: 'sessions' };

function selectWorkflowEditor(pathname: string | null): boolean | null {
    if (pathname === null) return null;
    const route = matchWorkspaceDestinationRoute(pathname)?.routeKey;
    return route === 'workflows/new' || route === 'workflows/[id]' || route === 'workflows/edit';
}
const selectFocusedPage = (pathname: string | null) => pathname;
const SELECT_IGNORED_PAGE = (): string | null => '';

/** The column head moves between list owners; its shared navigation offset belongs to the shell. */
function SidebarNavigationLead(props: Readonly<{
    store: ReturnType<typeof createAppSidebarNavigationModelStore>;
    position: React.MutableRefObject<number | null>;
}>) {
    const ref = React.useRef<View>(null);
    const cleanup = React.useRef<(() => void) | null>(null);
    const onLayout = React.useCallback(() => {
        if (Platform.OS !== 'web' || typeof HTMLElement === 'undefined' || !(ref.current instanceof HTMLElement)) return;
        if (ref.current.getBoundingClientRect().height === 0) return;
        cleanup.current?.();
        cleanup.current = bindSidebarNavigationScrollHead(ref.current, props.position);
    }, [props.position]);
    React.useLayoutEffect(() => {
        onLayout();
        return () => cleanup.current?.();
    }, [onLayout]);
    return <View ref={ref} onLayout={onLayout} style={{ flexShrink: 0 }}><AppSidebarNavigationTop store={props.store} /></View>;
}

const ignoreColumnVisibility = () => {};

const ROUTE_STACK_OPTIONS = { lazy: false, headerShown: false } as const;
const DESTINATION_STACK_OPTIONS = { ...ROUTE_STACK_OPTIONS, contentStyle: { backgroundColor: 'transparent' } } as const;

export const SidebarNavigator = React.memo(function SidebarNavigator() {
    // Dedicated destinations/presenters own their surface. Do not mount the full rail's
    // subscriptions or let the workspace shell replace their app-owned route.
    return <WorkflowEventsFilterProvider>
        {resolveDesktopWindowContext().chrome === 'destination' ? <AccountNoticeInvestigationBoundary>
            <NavigatorSafeAreaBleed><Stack screenOptions={DESTINATION_STACK_OPTIONS} screenLayout={renderAppStackScreen} /></NavigatorSafeAreaBleed>
        </AccountNoticeInvestigationBoundary> : <FullSidebarNavigator />}
    </WorkflowEventsFilterProvider>;
});

type SidebarColumnActionState = Readonly<{
    present: boolean;
    visible: boolean;
    available: boolean;
    setVisible: (visible: boolean) => void;
}>;

type SidebarColumnResizeState = Readonly<{
    collapseArmed: boolean;
    overshootPx: number;
    dragging: boolean;
}>;

type SidebarChromeSnapshot = Readonly<{
    appShellState: AppShellColumnState;
    projectsColumnActive: boolean;
    peekEnabled: boolean;
    peekCurrentId: string | null;
    columnShown: boolean;
    leftOffsetPx: number;
    sidebarWidth: number;
    columnResizeState: SidebarColumnResizeState;
    rightPanelPlacement: ReturnType<typeof useLocalSetting<'rightPanelPlacement'>> | undefined;
    titleStrip: React.ReactNode;
    rail: React.ReactNode;
    column: React.ReactNode;
    peek: React.ReactNode;
    catalog: readonly CompactAppDestination[];
}>;

const EMPTY_DESTINATIONS: readonly CompactAppDestination[] = Object.freeze([]);
const PHONE_APP_SHELL_STATE: AppShellColumnState = Object.freeze({ present: false, columnVisible: false });
const IDLE_COLUMN_RESIZE_STATE: SidebarColumnResizeState = Object.freeze({
    collapseArmed: false,
    overshootPx: 0,
    dragging: false,
});
const PHONE_CHROME_SNAPSHOT: SidebarChromeSnapshot = Object.freeze({
    appShellState: PHONE_APP_SHELL_STATE,
    projectsColumnActive: false,
    peekEnabled: false,
    peekCurrentId: null,
    columnShown: false,
    leftOffsetPx: 0,
    sidebarWidth: 0,
    columnResizeState: IDLE_COLUMN_RESIZE_STATE,
    rightPanelPlacement: undefined,
    titleStrip: null,
    rail: null,
    column: null,
    peek: null,
    catalog: EMPTY_DESTINATIONS,
});

type SidebarChromeStore = Readonly<{
    getSnapshot: () => SidebarChromeSnapshot;
    setSnapshot: (next: SidebarChromeSnapshot) => void;
    subscribe: (listener: () => void) => () => void;
}>;

function createSidebarChromeStore(): SidebarChromeStore {
    let snapshot: SidebarChromeSnapshot = PHONE_CHROME_SNAPSHOT;
    const listeners = new Set<() => void>();
    return {
        getSnapshot: () => snapshot,
        setSnapshot: (next) => {
            if (Object.is(snapshot, next)) return;
            snapshot = next;
            for (const listener of listeners) listener();
        },
        subscribe: (listener) => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
    };
}

/**
 * Desktop/tablet chrome controller mounted ONLY while `showSidebar || workspaceActive` is true.
 * On phones (`!showSidebar && !workspaceActive`), none of these desktop/tablet subscriptions mount,
 * eliminating per-navigation and per-resize rerenders above the retained phone route `<Stack>`.
 */
const DesktopSidebarChromeBridge = React.memo(function DesktopSidebarChromeBridge(props: Readonly<{
    showSidebar: boolean;
    workspaceActive: boolean;
    chromeStore: SidebarChromeStore;
    columnActionRef: React.MutableRefObject<SidebarColumnActionState>;
}>) {
    const { showSidebar, workspaceActive, chromeStore, columnActionRef } = props;
    const accountScope = useActiveServerAccountScope();
    const { execute, isCurrent } = useMountedActionExecution(accountScope);
    const { catalog, location } = useAppShellLocation();
    const workspaceWorkflowEditor = useWorkspaceFocusedPathnameSelector(selectWorkflowEditor);
    // eslint-disable-next-line react-hooks/rules-of-hooks -- workspace route ownership is stable for mounted shell chrome.
    const expoPathname = workspaceWorkflowEditor === null ? usePathname() : null;
    const workflowEditor = (workspaceWorkflowEditor ?? selectWorkflowEditor(expoPathname)) === true
        && catalog.some((destination) => destination.id === 'workflows');
    const resolvePeekColumn = React.useCallback((destinationId: string): AppShellShownColumn | null => {
        const destination = catalog.find((candidate) => candidate.id === destinationId);
        return destination ? resolveAppRailEntryColumn(destination) : null;
    }, [catalog]);
    const windowWidth = useWindowWidth();
    const foldMetrics = useWindowFoldMetrics();
    const horizontalSafeArea = useHorizontalSafeArea();
    const sidebarVisible = useShellColumnVisibility('navigation');
    const sidebarCollapsed = sidebarVisible === undefined ? null : !sidebarVisible;
    const sidebarWidthPx = usePaneGeometry('sidebarWidthPx');
    const rightPanelPlacement = useLocalSetting('rightPanelPlacement');
    // Where the destinations stand (owner 2026-12-10): on the rail, or in the column, which then always stands while
    // shown, a full-page destination keeping the Sessions column under them.
    const presentation = useLocalSetting('navigationPresentation');
    const railShown = presentation === 'rail';
    const automaticRail = railShown && sidebarCollapsed === null;
    const accountServerId = accountScope?.serverId ?? null;
    const hasSessionScope = React.useMemo<StorageSubscriptionScope>(
        () => (automaticRail && accountServerId !== null
            ? {
                ordinarySessionListMembershipByServerId: [accountServerId],
                archivedSessionListMembershipByServerId: [accountServerId],
            }
            : EMPTY_SIDEBAR_HAS_SESSION_SCOPE),
        [accountServerId, automaticRail],
    );
    // The Account inventory owns membership. Select just existence, so ordinary row updates never redraw chrome.
    const hasSession = useStorage(React.useCallback((state: StorageState) => automaticRail && accountServerId !== null && (
        (state.ordinarySessionListMembershipByServerId[accountServerId]?.length ?? 0) > 0
        || (state.archivedSessionListMembershipByServerId[accountServerId]?.length ?? 0) > 0
    ), [accountServerId, automaticRail]), hasSessionScope);
    useAccountInventoryDemand(['sessions'], automaticRail);
    const accountKey = accountScope ? `${accountScope.serverId}:${accountScope.accountId}` : '';
    const [trackedAutomaticAccount, setTrackedAutomaticAccount] = React.useState<{ account: string; opened: boolean }>(
        () => ({ account: accountKey, opened: hasSession }),
    );
    let automaticOpened = trackedAutomaticAccount.opened;
    if (trackedAutomaticAccount.account !== accountKey) {
        automaticOpened = hasSession;
        setTrackedAutomaticAccount({ account: accountKey, opened: hasSession });
    }
    const trackPageForAutomaticColumn = automaticRail && !automaticOpened;
    const workspacePageForColumn = useWorkspaceFocusedPathnameSelector(
        trackPageForAutomaticColumn ? selectFocusedPage : SELECT_IGNORED_PAGE,
    );
    const ordinaryColumnVisible = useSidebarColumnVisible(
        sidebarCollapsed,
        railShown,
        hasSession,
        workspacePageForColumn ?? expoPathname ?? '',
        accountKey,
    );
    if (automaticRail && !automaticOpened && ordinaryColumnVisible) {
        setTrackedAutomaticAccount({ account: accountKey, opened: true });
    }
    const [navigationModelStore] = React.useState(createAppSidebarNavigationModelStore);
    // One scroll per column (owner 2026-12-10): the destination rows (`sidebarTop`) are offered to the open column, which
    // draws them above its title so they scroll away; a column that cannot leaves them here, above it.
    const [navigationRowsClaimed, claimNavigationRows] = useHappierColumnOfferClaims();
    const navigationScrollPosition = React.useRef<number | null>(null);
    const navigationRowsOffer = React.useMemo<HappierColumnOffer<React.ReactNode> | null>(() => presentation === 'sidebarTop'
        ? { value: <SidebarNavigationLead store={navigationModelStore} position={navigationScrollPosition} />, claim: claimNavigationRows } : null,
    [claimNavigationRows, navigationModelStore, presentation]);
    const settingsNavSidebarEnabled = useLocalSetting('settingsNavSidebarEnabled');
    const destinationColumn = workflowEditor ? builtinAppShellColumn('workflows') : location.column;
    const column: AppShellColumnModel = destinationColumn.kind === 'builtin'
        && destinationColumn.id === 'settings' && settingsNavSidebarEnabled === false
        ? { kind: 'none' }
        : destinationColumn;
    const navigationColumn = !railShown && column.kind === 'none' ? SESSIONS_COLUMN : column;
    const [dragSidebarWidthPx, setDragSidebarWidthPx] = React.useState<number | null>(null);
    const [sidebarCollapseArmed, setSidebarCollapseArmed] = React.useState(false);
    const onSidebarCollapseArmedChange = React.useCallback((armed: boolean) => {
        setSidebarCollapseArmed(armed);
        if (armed && Platform.OS === 'ios' && Platform.isPad) void hapticsLight();
    }, []);
    const [sidebarOvershootPx, setSidebarOvershootPx] = React.useState(0);

    const stopScrollEventPropagationOnWeb = React.useCallback((event: { stopPropagation?: () => void }) => {
        // Expo Router (Vaul/Radix) modals on web often install document-level scroll-lock listeners
        // that `preventDefault()` wheel/touch scroll, which breaks scrolling inside nested scroll views
        // (including the permanent sidebar). Stopping propagation here keeps scroll events
        // within the sidebar subtree so native scrolling works.
        if (Platform.OS !== 'web') return;
        if (typeof event?.stopPropagation === 'function') event.stopPropagation();
    }, []);

    const sidebarMaxWidthPx = React.useMemo(() => resolveSidebarDockMaxWidthPx(windowWidth), [windowWidth]);

    const effectiveSidebarWidthPx = Math.min(sidebarMaxWidthPx, Math.max(SIDEBAR_DOCK_MIN_WIDTH_PX, sidebarWidthPx));

    const railWidthPx = railShown ? APP_RAIL_WIDTH_PX : 0;
    const foldWidthPx = resolveFoldAlignedSidebarWidthPx({
        foldMetrics,
        horizontalSafeArea,
        railWidthPx: showSidebar ? railWidthPx : 0,
    });
    const editorWidthWithList = windowWidth - horizontalSafeArea.left - horizontalSafeArea.right
        - railWidthPx - (foldWidthPx ?? effectiveSidebarWidthPx) - 2 * APP_SHELL_SHEET_INSET_PX;
    // Keep room for the editor toolbar and its companion pane at their existing widths.
    const editorFitsWithList = editorWidthWithList >= HAPPIER_PAGE_METRICS.toolbarFoldBelowWidthPx + DEFAULT_SESSION_WIDTH_PX;
    const workflowListVisibilityKey = editorFitsWithList ? 'workflow-list:fits' : 'workflow-list:compact';
    const workflowListVisible = useShellColumnVisibility(workflowListVisibilityKey);
    const columnVisible = workflowEditor
        ? (workflowListVisible ?? editorFitsWithList)
        : ordinaryColumnVisible;
    const columnShown = showSidebar && columnVisible && navigationColumn.kind !== 'none';
    const sessionsShown = columnShown && navigationColumn.kind === 'builtin' && navigationColumn.id === 'sessions';
    // Retained from its first presentation until the shell itself goes (a phone layout has no column).
    const [sessionsRetained, setSessionsRetained] = React.useState(sessionsShown);
    if (sessionsShown && !sessionsRetained) setSessionsRetained(true);
    if (!showSidebar && sessionsRetained) setSessionsRetained(false);
    const sessionsMounted = sessionsShown || (sessionsRetained && showSidebar);
    const foldAlignedSidebarWidthPx = columnShown ? foldWidthPx : null;
    const columnFocus = usePaneRegionFocusBoundary('navigation', columnShown);
    const sidebarWidth = React.useMemo(() => {
        if (!columnShown) return 0;
        return foldAlignedSidebarWidthPx ?? dragSidebarWidthPx ?? effectiveSidebarWidthPx;
    }, [columnShown, dragSidebarWidthPx, effectiveSidebarWidthPx, foldAlignedSidebarWidthPx]);
    const shellLeftPx = showSidebar ? (railShown ? APP_RAIL_WIDTH_PX : 0) + sidebarWidth : 0;
    const appShellState = React.useMemo<AppShellColumnState>(
        () => ({ present: showSidebar, columnVisible: columnShown }),
        [columnShown, showSidebar],
    );

    const requestSetColumnVisible = React.useCallback(async (visible: boolean) => {
        try {
            const result = await execute('shell.column.set', { visible }, { retainInvocation: true });
            if (!isCurrent() || result.ok || isActionApprovalDeclinedErrorCode(result.errorCode)
                || result.errorCode === 'action_cancelled') return;
            if (!presentActionTurnedOffNoticeIfOff(result, 'shell.column.set')) Modal.alert(t('common.error'), t('common.unavailable'));
        } catch {
            if (isCurrent()) Modal.alert(t('common.error'), t('common.unavailable'));
        }
    }, [execute, isCurrent]);

    const handleSidebarWidthDrag = React.useCallback((nextWidthPx: number | null, dragMeta?: ResizableDockedPaneCommitMeta | null) => {
        setDragSidebarWidthPx(foldAlignedSidebarWidthPx === null ? nextWidthPx : null);
        setSidebarOvershootPx(foldAlignedSidebarWidthPx === null ? dragMeta?.overshootPx ?? 0 : 0);
    }, [foldAlignedSidebarWidthPx]);

    const handleSidebarCollapse = React.useCallback(() => {
        if (foldAlignedSidebarWidthPx !== null) return;
        fireAndForget(requestSetColumnVisible(false), { tag: 'SidebarNavigator.collapse' });
    }, [foldAlignedSidebarWidthPx, requestSetColumnVisible]);

    const handleSidebarWidthCommit = React.useCallback((nextWidthPx: number) => {
        setDragSidebarWidthPx(null);
        // A resize already in progress can finish after native geometry fixes the pane to the crease.
        if (foldAlignedSidebarWidthPx !== null) return;
        writePaneGeometry('sidebarWidthPx', nextWidthPx);
    }, [foldAlignedSidebarWidthPx]);
    const handleSidebarWidthReset = React.useCallback(() => {
        handleSidebarWidthCommit(SIDEBAR_DEFAULT_WIDTH_PX);
    }, [handleSidebarWidthCommit]);

    const handleToggleColumn = React.useCallback(() => {
        fireAndForget(requestSetColumnVisible(!columnShown), { tag: 'SidebarNavigator.toggleColumn' });
    }, [columnShown, requestSetColumnVisible]);
    useKeyboardShortcutHandlers(React.useMemo(() => showSidebar && navigationColumn.kind !== 'none'
        ? { 'shell.column.toggle': handleToggleColumn }
        : {}, [navigationColumn.kind, handleToggleColumn, showSidebar]));

    const columnLandmark = React.useMemo(() => ({ role: 'navigation' as const, label: t('settingsKeyboard.paneRegions.navigation') }), []);
    const columnContent = columnShown || sessionsMounted ? (
        <ResizableDockedPane
            widthPx={sidebarWidth}
            // The rows and the handle follow the column's rubber-banded edge, never paint past it.
            drawnWidthPx={foldAlignedSidebarWidthPx ?? (sidebarOvershootPx !== 0 ? resolveColumnDrawnWidthPx(sidebarWidth, sidebarOvershootPx) : undefined)}
            minWidthPx={foldAlignedSidebarWidthPx ?? SIDEBAR_DOCK_MIN_WIDTH_PX}
            maxWidthPx={foldAlignedSidebarWidthPx ?? sidebarMaxWidthPx}
            resizeEdge="right"
            onDragWidthPx={handleSidebarWidthDrag}
            onCommitWidthPx={handleSidebarWidthCommit}
            collapse
            onCollapseArmedChange={onSidebarCollapseArmedChange}
            onCollapse={handleSidebarCollapse}
            onResetRequest={handleSidebarWidthReset}
            // The column is the navigation landmark, its resize handle included.
            landmark={columnLandmark}
        >
            <View
                ref={columnFocus.ref}
                onFocus={columnFocus.onFocus}
                accessibilityLabel={Platform.OS === 'web' ? undefined : columnLandmark.label}
                focusable
                style={{ flex: 1, flexShrink: 0, minHeight: 0 }}
                {...(Platform.OS === 'web'
                    ? { tabIndex: -1, onFocusCapture: columnFocus.onFocusCapture, onWheel: stopScrollEventPropagationOnWeb, onTouchMove: stopScrollEventPropagationOnWeb }
                    : {})}
            >
                {/* Fixed slots in every presentation: the destinations above and below the open column come and go
                    around it without remounting it. */}
                {railShown ? null : <AppSidebarNavigation presentation={presentation} store={navigationModelStore}
                    drawsTop={!navigationRowsClaimed} />}
                <AppShellPeekCovered>
                    {/* Fixed slots: the retained Sessions column keeps its place while the other column comes and goes. */}
                    {sessionsMounted ? <RetainedActivity visible={sessionsShown}>
                        <HappierColumnLeadContext.Provider value={sessionsShown ? navigationRowsOffer : null}>
                            <AppShellColumn column={SESSIONS_COLUMN} />
                        </HappierColumnLeadContext.Provider>
                    </RetainedActivity> : null}
                    {columnShown && !sessionsShown ? <HappierColumnLeadContext.Provider value={navigationRowsOffer}>
                        <AppShellColumn column={navigationColumn} />
                    </HappierColumnLeadContext.Provider> : null}
                </AppShellPeekCovered>
                {railShown ? null : <AppSidebarNavigationFoot presentation={presentation} store={navigationModelStore} />}
            </View>
        </ResizableDockedPane>
    ) : null;

    const columnToggleAvailable = navigationColumn.kind !== 'none';
    const titleStrip = React.useMemo(() => (showSidebar || workspaceActive ? (
        <ShellTitleStrip key="title-strip" columnVisible={columnShown} railShown={railShown}
            columnToggleAvailable={columnToggleAvailable} onToggleColumn={handleToggleColumn}
            columnEndPx={columnShown ? railWidthPx + sidebarWidth : null}
            catalog={catalog} />
    ) : null), [catalog, columnShown, columnToggleAvailable, handleToggleColumn, railShown, railWidthPx, showSidebar, sidebarWidth, workspaceActive]);

    const columnResizeState = React.useMemo<SidebarColumnResizeState>(() => (
        foldAlignedSidebarWidthPx === null
            ? { collapseArmed: sidebarCollapseArmed, overshootPx: sidebarOvershootPx, dragging: dragSidebarWidthPx !== null }
            : IDLE_COLUMN_RESIZE_STATE
    ), [dragSidebarWidthPx, foldAlignedSidebarWidthPx, sidebarCollapseArmed, sidebarOvershootPx]);

    const rail = React.useMemo(() => (showSidebar && railShown ? <AppRail key="rail" /> : null), [railShown, showSidebar]);
    const peekWidthPx = columnShown ? sidebarWidth : effectiveSidebarWidthPx;
    // Peeks open from the rail's icons; in the column the destinations swap the column itself.
    const peekEnabled = showSidebar && railShown;
    const peek = React.useMemo(() => (peekEnabled ? (
        <AppShellPeekLayer
            key="column-peek"
            widthPx={peekWidthPx}
            resolveColumn={resolvePeekColumn}
            renderColumn={renderPeekColumn}
        />
    ) : null), [peekEnabled, peekWidthPx, resolvePeekColumn]);

    const projectsColumnActive = columnShown && navigationColumn.kind === 'builtin' && navigationColumn.id === 'projects';
    const peekCurrentId = column.kind === 'none' ? null : location.railEntryId;
    const nextSnapshot = React.useMemo<SidebarChromeSnapshot>(() => ({
        appShellState,
        projectsColumnActive,
        peekEnabled,
        peekCurrentId,
        columnShown,
        leftOffsetPx: shellLeftPx,
        sidebarWidth,
        columnResizeState,
        rightPanelPlacement,
        titleStrip,
        rail,
        column: columnContent,
        peek,
        catalog,
    }), [
        appShellState,
        catalog,
        columnContent,
        columnResizeState,
        columnShown,
        peek,
        peekCurrentId,
        peekEnabled,
        projectsColumnActive,
        rail,
        rightPanelPlacement,
        shellLeftPx,
        showSidebar,
        sidebarWidth,
        titleStrip,
    ]);

    const setColumnVisible = React.useCallback((visible: boolean) => {
        if (workflowEditor) writeShellColumnVisibility(workflowListVisibilityKey, visible);
        else writeShellColumnVisibility('navigation', visible);
    }, [workflowEditor, workflowListVisibilityKey]);

    React.useLayoutEffect(() => {
        columnActionRef.current = {
            present: showSidebar,
            visible: columnShown,
            available: navigationColumn.kind !== 'none',
            setVisible: setColumnVisible,
        };
        chromeStore.setSnapshot(nextSnapshot);
    }, [chromeStore, navigationColumn.kind, columnActionRef, columnShown, nextSnapshot, setColumnVisible, showSidebar]);

    React.useLayoutEffect(() => () => {
        columnActionRef.current = {
            present: false,
            visible: false,
            available: false,
            setVisible: ignoreColumnVisibility,
        };
        chromeStore.setSnapshot(PHONE_CHROME_SNAPSHOT);
    }, [chromeStore, columnActionRef]);

    return null;
});

const SidebarNavigatorShellFrame = React.memo(function SidebarNavigatorShellFrame(props: Readonly<{
    showSidebar: boolean;
    workspaceActive: boolean;
    workspaceBarGeometry: ReturnType<typeof createWorkspaceBarGeometry>;
    chromeStore: SidebarChromeStore;
}>) {
    const { showSidebar, workspaceActive, workspaceBarGeometry, chromeStore } = props;
    const chrome = React.useSyncExternalStore(
        chromeStore.subscribe,
        chromeStore.getSnapshot,
        chromeStore.getSnapshot,
    );

    // A sidebar resize re-renders this navigator on every pointer move; the route tree keeps its
    // element identity so React stops here and the pages only reflow.
    const routeStackPresented = !workspaceActive;
    const routeStack = React.useMemo(() => (
        <View style={[{ flex: 1, minWidth: 0, minHeight: 0 }, !routeStackPresented && { display: 'none' }]}>
            {/* Expo keeps this stack mounted to own route state while the workspace presents its body. */}
            <PluginSurfaceFocusEligibilityProvider active={routeStackPresented} currentUiContextActive={routeStackPresented}
                preserveParentForPortalSibling={Platform.OS === 'web'}>
                <Stack screenOptions={ROUTE_STACK_OPTIONS} screenLayout={renderAppStackScreen} />
            </PluginSurfaceFocusEligibilityProvider>
        </View>
    ), [routeStackPresented]);

    // Dedicated presenter webviews own their paint; the app's sheet would fill their clear backing.
    // Responsive chrome changes geometry, never the ordinary route navigator or its ancestry.
    return (
        <AppShellColumnContext.Provider value={chrome.appShellState}>
        <ProjectsColumnModelProvider columnActive={chrome.projectsColumnActive}>
        <WorkspaceBarGeometryContext.Provider value={workspaceBarGeometry}>
        <AppShellPeekProvider enabled={chrome.peekEnabled} currentId={chrome.peekCurrentId} columnShown={chrome.columnShown}>
        <InboxSummaryProvider>
        <NavigatorSafeAreaBleed>
        <AppShellMaterialFrame
            showChrome={showSidebar}
            dragEnabled={showSidebar && Platform.OS === 'web' && isDesktopHost()}
            leftOffsetPx={chrome.leftOffsetPx}
            sidebarWidth={chrome.sidebarWidth}
            columnResizeState={chrome.columnResizeState}
            rightPanelPlacement={chrome.rightPanelPlacement}
            titleStrip={chrome.titleStrip}
            rail={chrome.rail}
            column={chrome.column}
            columnShown={chrome.columnShown}
            peek={chrome.peek}
        >
            {routeStack}
            {routeStackPresented ? null : <WorkspaceShell catalog={chrome.catalog} />}
            {/* The phone bar's one host mounts with whatever paints the page (the site rule is the portal's own). */}
            <DeferredMobileBottomChromeShellPortal showSidebar={showSidebar} />
        </AppShellMaterialFrame>
        </NavigatorSafeAreaBleed>
        </InboxSummaryProvider>
        </AppShellPeekProvider>
        </WorkspaceBarGeometryContext.Provider>
        </ProjectsColumnModelProvider>
        </AppShellColumnContext.Provider>
    );
});

const FullSidebarNavigator = React.memo(() => {
    // The route tree reads only whether the workspace hosts it; tab, title and sync
    // changes reach the title strip and workspace shell leaves that read them.
    const workspaceActive = useWorkspaceNavigationActive();
    // The onboarding journey host owns the whole viewport until its session ends
    // (visual spec v3 §5): the post-auth setup beats must never render beside the
    // live app sidebar. Reuse the route-based sidebar-bypass seam rather than
    // adding a parallel gate — this covers every authed path (in-session hinge,
    // reload re-latch, replay) on every platform.
    // The app shell (title strip, rail, the destination's column) stands around the routes on tablets
    // and desktops once someone is signed in (lab `xrail-R1`).
    const showSidebar = useWorkspaceShellEnabled();
    // The title strip carries the top-row panes' tabs; the panes report where they sit under it.
    const [workspaceBarGeometry] = React.useState(createWorkspaceBarGeometry);
    const [chromeStore] = React.useState(createSidebarChromeStore);
    const columnActionRef = React.useRef<SidebarColumnActionState>({
        present: false,
        visible: false,
        available: false,
        setVisible: ignoreColumnVisibility,
    });
    React.useEffect(() => registerShellColumnActionOwner('navigation', () => columnActionRef.current), []);

    return (
        <>
            {showSidebar || workspaceActive ? (
                <DesktopSidebarChromeBridge
                    showSidebar={showSidebar}
                    workspaceActive={workspaceActive}
                    chromeStore={chromeStore}
                    columnActionRef={columnActionRef}
                />
            ) : null}
            <SidebarNavigatorShellFrame
                showSidebar={showSidebar}
                workspaceActive={workspaceActive}
                workspaceBarGeometry={workspaceBarGeometry}
                chromeStore={chromeStore}
            />
        </>
    );
});
