import { usePaneGeometry, writePaneGeometry } from '@/sync/domains/state/paneGeometryUiState';
import * as React from 'react';
import { Stack } from 'expo-router';
import { View, useWindowDimensions, Platform } from 'react-native';
import { getStorage, useActiveServerAccountScope, useLocalSetting } from '@/sync/domains/state/storage';
import { ResizableDockedPane, type ResizableDockedPaneCommitMeta } from '@/components/ui/panels/ResizableDockedPane';
import { resolveFoldAlignedSidebarWidthPx, resolveSidebarDockMaxWidthPx, SIDEBAR_DEFAULT_WIDTH_PX, SIDEBAR_DOCK_MIN_WIDTH_PX } from './sidebarSizing';
import { AppRail } from './appRail/AppRail';
import { AppShellColumn } from './appRail/AppShellColumn';
import { AppShellTitleStrip } from './appRail/AppShellTitleStrip';
import { AppShellTitleMoreSlot } from './appShellTail';
import { AppShellPeekCovered, AppShellPeekLayer, AppShellPeekProvider } from './appRail/AppShellPeek';
import { APP_RAIL_WIDTH_PX } from './appRail/appRailMetrics';
import {
    resolveAppRailEntryColumn,
    type AppShellColumn as AppShellColumnModel,
    type AppShellShownColumn,
} from './appRail/appRailModel';
import { useAppShellLocation } from './appRail/useAppShellLocation';
import { AppShellColumnContext, type AppShellColumnState } from './appRail/appShellColumnContext';
import { ProjectsColumnModelProvider } from '@/components/projects/projectsColumnModelContext';
import { resolveDesktopWindowContext } from '@/desktop/window/isDesktopAuxiliaryWindowContext';
import { usePaneRegionFocusBoundary } from '@/components/appShell/panes/paneRegion';
import { useKeyboardShortcutHandlers } from '@/keyboard/KeyboardShortcutProvider';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { AppShellMaterialFrame, resolveColumnDrawnWidthPx } from './AppShellMaterialFrame';
import { InboxSummaryProvider } from '@/hooks/inbox/useInboxSummary';
import { AccountNoticeInvestigationBoundary } from '@/hooks/inbox/AccountNoticeInvestigationProvider';
import { useShallow } from 'zustand/react/shallow';
import { useOptionalWorkspaceNavigation, useWorkspaceNavigationActive, type WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { useWorkspaceShellEnabled } from '@/components/appShell/workspace/useWorkspaceShellEnabled';
import { WorkspaceShell } from '@/components/appShell/workspace/WorkspaceShell';
import type { CompactAppDestination } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { createWorkspaceBarGeometry, WorkspaceBarGeometryContext } from '@/components/appShell/workspace/titleBar/workspaceBarGeometry';
import { registerShellColumnActionOwner } from '@/sync/ops/actions/scopeActionFamily';
import { VoiceTopBarPresenceMount } from '@/components/voice/presence/VoiceTopBarPresence';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { presentActionTurnedOffNoticeIfOff } from '@/sync/ops/actions/actionTurnedOffNotice';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { Modal } from '@/modal';
import { t } from '@/text';
import { useWindowFoldMetrics } from '@/utils/platform/useWindowFoldMetrics';
import { NavigatorSafeAreaBleed, useHorizontalSafeArea } from '@/components/navigation/safeArea/HorizontalSafeArea';
import { renderAppStackScreen } from '@/components/navigation/appStackScreenLayout';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';

const LazyMobileBottomChromePortal = retryableLazy(async () => ({
    default: (await import('@/components/navigation/mobile/chrome/MobileBottomChromePortal')).MobileBottomChromePortal,
}));
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { RetainedActivity } from '@/components/ui/presentation/RetainedActivity';

/** The title strip's trailing Voice node (Top bar mode); one element, so the strip's memo holds. */
const VOICE_TOP_BAR_TRAILING = <VoiceTopBarPresenceMount />;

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
    columnToggleAvailable: boolean;
    onToggleColumn: () => void;
    catalog: readonly CompactAppDestination[];
}>) {
    const navigation = useOptionalWorkspaceNavigation(useShallow(selectTitleStripNavigation));
    return <AppShellTitleStrip columnVisible={props.columnVisible}
        columnToggleAvailable={props.columnToggleAvailable} onToggleColumn={props.onToggleColumn}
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
const TITLE_STRIP_TRAILING = <View style={TITLE_STRIP_TRAILING_ROW}><AppShellTitleMoreSlot />{VOICE_TOP_BAR_TRAILING}{DEMO_TITLE_STRIP_TRAILING}</View>;

/** Sessions is the column people return to most: once shown it stays mounted, hidden while another destination is open. */
const SESSIONS_COLUMN: AppShellColumnModel = { kind: 'builtin', id: 'sessions' };

const ROUTE_STACK_OPTIONS = { lazy: false, headerShown: false } as const;
const DESTINATION_STACK_OPTIONS = { ...ROUTE_STACK_OPTIONS, contentStyle: { backgroundColor: 'transparent' } } as const;

export const SidebarNavigator = React.memo(function SidebarNavigator() {
    // Dedicated destinations/presenters own their surface. Do not mount the full rail's
    // subscriptions or let the workspace shell replace their app-owned route.
    if (resolveDesktopWindowContext().chrome === 'destination') {
        return <AccountNoticeInvestigationBoundary>
            <NavigatorSafeAreaBleed><Stack screenOptions={DESTINATION_STACK_OPTIONS} screenLayout={renderAppStackScreen} /></NavigatorSafeAreaBleed>
        </AccountNoticeInvestigationBoundary>;
    }
    return <FullSidebarNavigator />;
});

const FullSidebarNavigator = React.memo(() => {
    const accountScope = useActiveServerAccountScope();
    const { execute, isCurrent } = useMountedActionExecution(accountScope);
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
    const { catalog, location } = useAppShellLocation();
    const column = location.column;
    const resolvePeekColumn = React.useCallback((destinationId: string): AppShellShownColumn | null => {
        const destination = catalog.find((candidate) => candidate.id === destinationId);
        return destination ? resolveAppRailEntryColumn(destination) : null;
    }, [catalog]);
    const { width: windowWidth } = useWindowDimensions();
    const foldMetrics = useWindowFoldMetrics();
    const horizontalSafeArea = useHorizontalSafeArea();
    const sidebarCollapsed = useLocalSetting('sidebarCollapsed');
    const sidebarWidthPx = usePaneGeometry('sidebarWidthPx');
    const rightPanelPlacement = useLocalSetting('rightPanelPlacement');
    const [dragSidebarWidthPx, setDragSidebarWidthPx] = React.useState<number | null>(null);
    const [sidebarCollapseArmed, setSidebarCollapseArmed] = React.useState(false);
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

    // The column shows when the open destination has one and the person has not hidden it; the rail
    // stays either way. Hidden chrome reserves no horizontal space.
    const columnShown = showSidebar && !sidebarCollapsed && column.kind !== 'none';
    const sessionsShown = columnShown && column.kind === 'builtin' && column.id === 'sessions';
    // Retained from its first presentation until the shell itself goes (a phone layout has no column).
    const [sessionsRetained, setSessionsRetained] = React.useState(sessionsShown);
    if (sessionsShown && !sessionsRetained) setSessionsRetained(true);
    if (!showSidebar && sessionsRetained) setSessionsRetained(false);
    const sessionsMounted = sessionsShown || (sessionsRetained && showSidebar);
    const foldAlignedSidebarWidthPx = columnShown ? resolveFoldAlignedSidebarWidthPx({
        foldMetrics,
        sidebarStartPx: horizontalSafeArea.left + APP_RAIL_WIDTH_PX,
    }) : null;
    const columnFocus = usePaneRegionFocusBoundary('navigation', columnShown);
    const sidebarWidth = React.useMemo(() => {
        if (!columnShown) return 0;
        return foldAlignedSidebarWidthPx ?? dragSidebarWidthPx ?? effectiveSidebarWidthPx;
    }, [columnShown, dragSidebarWidthPx, effectiveSidebarWidthPx, foldAlignedSidebarWidthPx]);
    const shellLeftPx = showSidebar ? APP_RAIL_WIDTH_PX + sidebarWidth : 0;
    const appShellState = React.useMemo<AppShellColumnState>(
        () => ({ present: showSidebar, columnVisible: columnShown }),
        [columnShown, showSidebar],
    );

    const handleSetColumnVisible = React.useCallback((visible: boolean) => {
        getStorage().getState().applyLocalSettings({ sidebarCollapsed: !visible }, { source: 'ui' });
    }, []);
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
        fireAndForget(requestSetColumnVisible(sidebarCollapsed), { tag: 'SidebarNavigator.toggleColumn' });
    }, [sidebarCollapsed, requestSetColumnVisible]);
    useKeyboardShortcutHandlers(React.useMemo(() => showSidebar && column.kind !== 'none'
        ? { 'shell.column.toggle': handleToggleColumn }
        : {}, [column.kind, handleToggleColumn, showSidebar]));
    const columnActionRef = React.useRef({ present: showSidebar, visible: columnShown,
        available: column.kind !== 'none', setVisible: handleSetColumnVisible });
    React.useLayoutEffect(() => {
        columnActionRef.current = { present: showSidebar, visible: columnShown,
            available: column.kind !== 'none', setVisible: handleSetColumnVisible };
    });
    React.useEffect(() => registerShellColumnActionOwner('navigation', () => columnActionRef.current), []);

    const columnLandmark = React.useMemo(() => ({ role: 'navigation' as const, label: t('settingsKeyboard.paneRegions.navigation') }), []);
    const columnContent = (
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
            onCollapseArmedChange={setSidebarCollapseArmed}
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
                <AppShellPeekCovered>
                    {/* Fixed slots: the retained Sessions column keeps its place while the other column comes and goes. */}
                    {sessionsMounted ? <RetainedActivity visible={sessionsShown}>
                        <AppShellColumn column={SESSIONS_COLUMN} />
                    </RetainedActivity> : null}
                    {columnShown && !sessionsShown ? <AppShellColumn column={column} /> : null}
                </AppShellPeekCovered>
            </View>
        </ResizableDockedPane>
    );

    // A sidebar resize re-renders this navigator on every pointer move; the route tree and the
    // title strip keep their element identity so React stops here and the pages only reflow.
    const routeStackPresented = !workspaceActive;
    const routes = React.useMemo(() => <>
        <View style={[{ flex: 1, minWidth: 0, minHeight: 0 }, !routeStackPresented && { display: 'none' }]}>
            {/* Expo keeps this stack mounted to own route state while the workspace presents its body. */}
            <PluginSurfaceFocusEligibilityProvider active={routeStackPresented} currentUiContextActive={routeStackPresented}>
                <Stack screenOptions={ROUTE_STACK_OPTIONS} screenLayout={renderAppStackScreen} />
            </PluginSurfaceFocusEligibilityProvider>
        </View>
        {routeStackPresented ? null : <WorkspaceShell catalog={catalog} />}
        {/* The phone bar's one host mounts with whatever paints the page (the site rule is the portal's own). */}
        <React.Suspense fallback={null}><LazyMobileBottomChromePortal site="shell" /></React.Suspense>
    </>, [catalog, routeStackPresented]);
    const columnToggleAvailable = column.kind !== 'none';
    const titleStrip = React.useMemo(() => (showSidebar || workspaceActive ? (
        <ShellTitleStrip key="title-strip" columnVisible={columnShown}
            columnToggleAvailable={columnToggleAvailable} onToggleColumn={handleToggleColumn}
            catalog={catalog} />
    ) : null), [catalog, columnShown, columnToggleAvailable, handleToggleColumn, showSidebar, workspaceActive]);

    // Dedicated presenter webviews own their paint; the app's sheet would fill their clear backing.
    // Responsive chrome changes geometry, never the ordinary route navigator or its ancestry.
    return (
        <AppShellColumnContext.Provider value={appShellState}>
        <ProjectsColumnModelProvider columnActive={columnShown && column.kind === 'builtin' && column.id === 'projects'}>
        <WorkspaceBarGeometryContext.Provider value={workspaceBarGeometry}>
        <AppShellPeekProvider enabled={showSidebar} currentId={column.kind === 'none' ? null : location.railEntryId} columnShown={columnShown}>
        <InboxSummaryProvider>
        <NavigatorSafeAreaBleed>
        <AppShellMaterialFrame
            showChrome={showSidebar}
            dragEnabled={showSidebar && Platform.OS === 'web' && isDesktopHost()}
            leftOffsetPx={shellLeftPx}
            sidebarWidth={sidebarWidth}
            columnResizeState={foldAlignedSidebarWidthPx === null
                ? { collapseArmed: sidebarCollapseArmed, overshootPx: sidebarOvershootPx, dragging: dragSidebarWidthPx !== null }
                : { collapseArmed: false, overshootPx: 0, dragging: false }}
            rightPanelPlacement={rightPanelPlacement}
            titleStrip={titleStrip}
            rail={showSidebar ? <AppRail key="rail" /> : null}
            column={columnShown || sessionsMounted ? columnContent : null}
            columnShown={columnShown}
            peek={showSidebar ? <AppShellPeekLayer key="column-peek"
                widthPx={columnShown ? sidebarWidth : effectiveSidebarWidthPx}
                resolveColumn={resolvePeekColumn} renderColumn={renderPeekColumn} /> : null}
        >
            {routes}
        </AppShellMaterialFrame>
        </NavigatorSafeAreaBleed>
        </InboxSummaryProvider>
        </AppShellPeekProvider>
        </WorkspaceBarGeometryContext.Provider>
        </ProjectsColumnModelProvider>
        </AppShellColumnContext.Provider>
    );
});
