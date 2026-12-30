import * as React from 'react';
import { useHappierMaterialColorResolver } from '@happier-dev/plugin-ui/presentation';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useIsTablet } from '@/utils/platform/responsive';
import { useSetting } from '@/sync/domains/state/storage';
import { usePathname } from '@/components/appShell/workspace/destinationRoute';
import { useWorkspaceFocusedPathnameSelector } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { useLaunchCurtainState, useMarkLaunchDestinationBodyMounted } from '@/boot/launchCurtain';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { HomeHubLoading } from '@/components/hub/HomeHubLoading';
import { useArrivalOnAnotherPage } from '@/components/ui/motion/stepMotion/StepMotionStage';
import { useSessionListViewFilterController } from '@/components/sessions/shell/search/useSessionListViewFilterController';
import { SessionsListStorageChrome } from '@/components/sessions/shell/SessionsListStorageChrome';
import { SIDEBAR_SELECTION_BAR_INSET_PX, SidebarNewSessionSlotProvider } from '@/components/ui/navigation/sidebarNewSessionSlot';
import { InboxView } from '@/components/navigation/shell/InboxView';
import { SessionsListWrapper } from '@/components/sessions/shell/SessionsListWrapper';
import { RetainedPanelSurface } from '@/components/ui/panels/RetainedPanelSurface';
import { ExternalSessionsEmptyState } from '@/components/sessions/shell/ExternalSessionsEmptyState';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { useInboxAvailable } from '@/hooks/inbox/useInboxAvailable';
import { Text } from '@/components/ui/text/Text';
import { getFeatureBuildPolicyDecision } from '@/sync/domains/features/featureBuildPolicy';
import type { FeatureId } from '@happier-dev/protocol/features/catalog';
import { SessionsListPaneContent } from '@/components/sessions/shell/SessionsListPaneContent';
import {
    resolveSidebarSessionListSurfaceInteractive,
    resolveSessionListSurfaceOwnership,
    SESSION_LIST_SURFACE_OWNER_SIDEBAR,
} from '@/components/sessions/shell/surface/sessionListSurfaceOwnership';
import { useMainAppTabState } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { PhoneMainTabLine, PhoneMainTabShell } from '@/components/navigation/shell/PhoneMainTabLine';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { useScreenSafeAreaBackdrop } from '@/components/navigation/safeArea/HorizontalSafeArea';
import { useSettingRevealRequested } from '@/components/settings/shell/SettingRow';
import { collectionSpaceSettingRefs } from '@/components/settings/session/collectionSpaceSettings';

const LazyHomeHub = retryableLazy(async () => ({
    default: (await import('@/components/hub/HomeHub')).HomeHub,
}));
const LazyProjectsListView = retryableLazy(async () => ({
    default: (await import('@/components/projects/ProjectsListView')).ProjectsListView,
}));

/**
 * The Sessions column's own rows (pinned boards, its destinations). The list draws them under its title, so the
 * title leads the column on the shell's title row. One element, so the list's memo boundaries hold across renders.
 */
const SIDEBAR_COLUMN_ROWS = <SessionsListStorageChrome column="sessions" />;

/**
 * The phone's home-route tab bodies take no props from the tab host, so each is one element: a switch then leaves the
 * suspended tabs' memo boundaries untouched. Rebuilt elements re-suspended both frozen tabs while a third first
 * mounted, which cascaded ~500 empty commits (web phone viewport) and never drained under act.
 */
const PHONE_SESSIONS_TAB = <SessionsListWrapper pathname="/" />;
const PHONE_PROJECTS_TAB = (
    <React.Suspense fallback={null}>
        <LazyProjectsListView />
    </React.Suspense>
);
const PHONE_INBOX_TAB = <InboxView />;

interface MainViewProps {
    variant: 'phone' | 'sidebar';
}


const styles = StyleSheet.create((theme) => ({
    container: {
        flex: 1,
    },
    sidebarContainer: {
        flex: 1,
        flexBasis: 0,
        flexGrow: 1,
    },
    // The phone's main screen owns its plane; the session list lies transparent over it.
    phoneContainer: {
        flex: 1,
        backgroundColor: theme.colors.surface.base,
    },
    // The list fills the column; rows scroll under the floating "+" as they do under the phone's (owner 2026-12-02,
    // superseding SHELL-ACCEPT-1117). The list's own bottom content padding lets the last row clear it.
    sidebarContentContainer: {
        flex: 1,
        flexBasis: 0,
        flexGrow: 1,
    },
    primaryPaneFallback: {
        flex: 1,
        flexBasis: 0,
        flexGrow: 1,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: theme.space.s20,
        backgroundColor: theme.colors.surface.base,
    },
    primaryPaneFallbackText: {
        textAlign: 'center',
        maxWidth: 520,
        color: theme.colors.text.secondary,
        ...Typography.variant('reading'),
    },
}));

const SESSION_GETTING_STARTED_GUIDANCE_FEATURE_ID = 'app.ui.sessionGettingStartedGuidance' as const satisfies FeatureId;

// The home route's tabs; Workflows is its own route (owner Q4).
type ActiveTabType = 'sessions' | 'projects' | 'inbox';


type SidebarRouteFlags = Readonly<{
    interactive: boolean;
    onRoot: boolean;
    onSession: boolean;
}>;
const NO_WORKSPACE_SIDEBAR_ROUTE: unique symbol = Symbol('no workspace sidebar route');

function selectSidebarRouteFlags(
    pathname: string,
    trackSessionLaunch: boolean,
    mode: Parameters<typeof resolveSidebarSessionListSurfaceInteractive>[1],
): SidebarRouteFlags {
    return {
        interactive: resolveSidebarSessionListSurfaceInteractive(pathname, mode),
        onRoot: Platform.OS === 'web' && pathname === '/',
        onSession: trackSessionLaunch && pathname.startsWith('/session/'),
    };
}

const SidebarMainView = React.memo(function SidebarMainView() {
    const launchCurtain = useLaunchCurtainState();
    const trackSessionLaunch = Platform.OS === 'web' && launchCurtain !== 'gone';
    const mode = useSetting('newSessionPresentationModeV1');
    const selectWorkspaceFlags = React.useCallback(
        (focusedPathname: string | null): SidebarRouteFlags | typeof NO_WORKSPACE_SIDEBAR_ROUTE => (
            focusedPathname === null ? NO_WORKSPACE_SIDEBAR_ROUTE : selectSidebarRouteFlags(focusedPathname, trackSessionLaunch, mode)
        ),
        [mode, trackSessionLaunch],
    );
    const workspaceFlags = useWorkspaceFocusedPathnameSelector(selectWorkspaceFlags);
    // eslint-disable-next-line react-hooks/rules-of-hooks -- workspace route ownership is stable for the mounted sidebar.
    const fallbackPathname = workspaceFlags === NO_WORKSPACE_SIDEBAR_ROUTE ? usePathname() : null;
    const routeFlags = workspaceFlags === NO_WORKSPACE_SIDEBAR_ROUTE
        ? selectSidebarRouteFlags(fallbackPathname!, trackSessionLaunch, mode)
        : workspaceFlags;
    const surfaceOwnership = React.useMemo(() => resolveSessionListSurfaceOwnership({
        ownerKey: SESSION_LIST_SURFACE_OWNER_SIDEBAR,
        interactiveOwnerKey: SESSION_LIST_SURFACE_OWNER_SIDEBAR,
        visible: true,
        interactive: routeFlags.interactive,
    }), [routeFlags.interactive]);
    return (
        <SidebarNewSessionSlotProvider bottomPx={SIDEBAR_SELECTION_BAR_INSET_PX}>
        <View style={styles.sidebarContainer}>
            <View style={styles.sidebarContentContainer}>
                <SessionsListPaneContent
                    fallbackGuidanceVariant="sidebar"
                    holdSpaceQuery={routeFlags.onRoot ? launchCurtain !== 'gone' : undefined}
                    waitForInitialSpaces={routeFlags.onSession}
                    surfaceOwnership={surfaceOwnership}
                    leading={SIDEBAR_COLUMN_ROWS}
                />
            </View>
            {/* No floating "+" here (owner 2026-12-10): New ends the column's title row. The slot still places the
                column's selection bar where the "+" sat. */}
        </View>
        </SidebarNewSessionSlotProvider>
    );
});

const PhoneMainViewHost = React.memo(function PhoneMainViewHost() {
    const { theme } = useUnistyles();
    const isTablet = useIsTablet();
    return (
        <PhoneMainView
            isTablet={isTablet}
            themeGroupedBackground={theme.colors.surface.base}
        />
    );
});

export const MainView = React.memo(({ variant }: MainViewProps) => {
    if (variant === 'sidebar') {
        return <SidebarMainView />;
    }

    return <PhoneMainViewHost />;
});

function TabletSessionHome(props: Readonly<{ backgroundColor: string }>) {
    const filters = useSessionListViewFilterController();
    const presented = useLayoutPresentationActive();
    const direct = filters.sourceAvailable && filters.displayFilters.source === 'direct';
    const showsHome = !direct && getFeatureBuildPolicyDecision(SESSION_GETTING_STARTED_GUIDANCE_FEATURE_ID) !== 'deny';
    useMarkLaunchDestinationBodyMounted(presented && !showsHome);
    useArrivalOnAnotherPage(presented && !showsHome);
    if (direct) {
        return <View style={[styles.container, { backgroundColor: props.backgroundColor }]}><ExternalSessionsEmptyState /></View>;
    }
    if (showsHome) {
        return (
            <React.Suspense fallback={<HomeHubLoading testID="home-hub.loading" />}>
                <LazyHomeHub />
            </React.Suspense>
        );
    }
    return (
        <View testID="mainview-tablet-primary-pane-fallback" style={[styles.primaryPaneFallback, { backgroundColor: props.backgroundColor }]}>
            <Text style={styles.primaryPaneFallbackText}>{t('components.emptyMainScreen.readyToCode')}</Text>
        </View>
    );
}

const PhoneMainView = React.memo((props: Readonly<{
    isTablet: boolean;
    themeGroupedBackground: string;
}>) => {
    const materialColor = useHappierMaterialColorResolver();
    const backgroundColor = materialColor(props.themeGroupedBackground, 'transparent');
    const insets = useChromeSafeAreaInsets();
    useScreenSafeAreaBackdrop(backgroundColor);
    const inboxEnabled = useInboxAvailable();
    const { activeTab, setActiveTab } = useMainAppTabState();
    const filtersRequested = useSettingRevealRequested([collectionSpaceSettingRefs('sessionWork').filters]);

    React.useEffect(() => {
        if (filtersRequested) setActiveTab('sessions');
    }, [filtersRequested, setActiveTab]);

    React.useEffect(() => {
        if (!inboxEnabled && activeTab === 'inbox') void setActiveTab('sessions');
    }, [activeTab, inboxEnabled, setActiveTab]);

    // Workflows is its own route, so the home route shows Sessions for it.
    const headerTab: ActiveTabType = activeTab === 'projects' ? 'projects' : activeTab === 'inbox' && inboxEnabled ? 'inbox' : 'sessions';

    const presented = useLayoutPresentationActive();
    // The Sessions tab may still become Home; its pane decides.
    const opensOtherTab = presented && !props.isTablet && headerTab !== 'sessions';
    useMarkLaunchDestinationBodyMounted(opensOtherTab);
    useArrivalOnAnotherPage(opensOtherTab);

    if (props.isTablet) {
        return <TabletSessionHome backgroundColor={backgroundColor} />;
    }

    return (
        <View style={[styles.phoneContainer, { backgroundColor, paddingTop: insets.top }]}>
            <PhoneMainTabShell>
                {/* My work and Projects open on the line through their main-screen head; the Inbox draws it here. */}
                {headerTab === 'inbox' ? <PhoneMainTabLine /> : null}
                {/* A visited tab stays mounted while another is shown: returning to it (Sessions, and the Home it holds
                    on an empty Account) re-presents it instead of rebuilding it from nothing. Hidden, it is an Activity
                    (state kept, effects withdrawn, renders only at Offscreen priority), not a thrown-thenable freeze: a
                    frozen tab re-attempted its body on every store update and React spawned a retry render each time,
                    which became a self-sustaining commit storm on Android deep links (P03-ANDROID-FIX). */}
                <RetainedPanelSurface isActive={headerTab === 'sessions'} hiddenMode="activity">{PHONE_SESSIONS_TAB}</RetainedPanelSurface>
                <RetainedPanelSurface isActive={headerTab === 'projects'} hiddenMode="activity">{PHONE_PROJECTS_TAB}</RetainedPanelSurface>
                {inboxEnabled ? (
                    <RetainedPanelSurface isActive={headerTab === 'inbox'} hiddenMode="activity">{PHONE_INBOX_TAB}</RetainedPanelSurface>
                ) : null}
            </PhoneMainTabShell>
        </View>
    );
});
