import { SessionWorkspaceStartScope } from '@/components/workspaces/reachability/ManagedWorkspaceStartScope';
import { DetailNavigationItemsContext, useDetailNavigationItems } from '@/components/appShell/rightSidebar/useDetailNavigationItems';
import { useSessionSourceControlAvailability } from '@/hooks/session/sourceControl/sessionSourceControlAvailability';
import { useSessionCollaborationDestinationEntryAdmitted } from '@/hooks/session/useSessionCollaborationAvailability';
import { useSessionBoardFeatureEnabled } from '@/components/sessions/board/useSessionBoardFeatureEnabled';
import * as React from 'react';
import { useSessionMachineControlTargetState, useSessionWorkspaceNotShared } from '@/components/sessions/model/useSessionMachineTarget';
import type { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { useIsFocused } from '@react-navigation/native';
import { resolveHappierTabPanelAccessibility } from '@happier-dev/plugin-ui/presentation';
import { t } from '@/text';
import { Platform, StyleSheet, View, type ViewProps } from 'react-native';

import {
    useActiveServerAccountScope,
    usePersistSessionLastMobileSurface,
} from '@/sync/domains/state/storage';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { selectPluginRightSidebarTabPlacements } from '@/sync/domains/plugins/ui/surfacePlacementSelectors';
import { PluginSurfacePaneLaunchScope } from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';
import { PluginDetailsDestinationLaunchScope } from '@/components/appShell/panes/details/surfaces/pluginDetailsDestination';
import { resolvePluginUiRuntimeFormFactor } from '@/components/appShell/panes/layout/resolveMultiPaneDeviceType';
import { useDeviceType } from '@/utils/platform/responsive';
import { useAppRightSidebarTabInputs } from '@/components/appShell/rightSidebar/appRightSidebarTabs';
import { useAutomationsSupport } from '@/hooks/server/useAutomationsSupport';
import { PanePresentationProvider, usePanePresentation, type PanePresentation } from '@/components/appShell/panes/panePresentation';
import { RightSidebarActionsContext, type RightSidebarActions } from '@/components/appShell/rightSidebar/rightSidebarActions';
import { buildActiveDetailsRouteParams, buildSessionDetailsTabHref } from '@/components/sessions/panes/url/sessionPaneUrlState';
import { useOptionalWorkspaceNavigation, type WorkspaceNavigationContextValue, type WorkspacePhoneControls } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { useDestinationParamsSelector, useDestinationPathname, useDestinationRouter } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useDestinationFocusSignal, useDestinationInstance, type DestinationInstanceContextValue } from '@/components/appShell/workspace/destinationInstanceContext';
import { useSessionViewerPresentingReader } from '@/components/sessions/viewer/SessionViewerDestinationScope';
import { useAppPaneContext } from '@/components/appShell/panes/AppPaneContext';
import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { readDetailsWorkspaceActiveTabKey } from '@/components/appShell/panes/details/workspace/detailsWorkspaceSelectors';
import { getOwnDetailsWorkspaceRecordEntry, readDetailsTabRehydrationFallbackState } from '@/components/appShell/panes/details/workspace/detailsWorkspaceTypes';
import { resolveFileViewerKind } from '@/scm/utils/filePresentation';
import { useSessionPaneUrlState } from '@/components/sessions/panes/url/useSessionPaneUrlState';

import {
    isSessionPluginMobileSurface,
    isSessionRootRoutePath,
    normalizeSessionMobileSurface,
    resolveSessionCockpitLandingSurface,
    resolveSessionCockpitRouteFromPathname,
    resolveSessionMobileSurfaceIntent,
    resolveSessionPaneIntentSurface,
    resolveSessionRoutePathForSurface,
    shouldRouteSessionCockpitSurfacePressThroughUrl,
    type SessionMobileSurface,
} from './sessionCockpitState';
import {
    resolveSessionCockpitMobileCatalog,
    resolveSessionCockpitMobileNavigatorSurfaces,
    type SessionCockpitMobileCatalogEntry,
} from './sessionCockpitMobileCatalog';
import { SessionCockpitSurfaceNavigationProvider } from './SessionCockpitSurfaceNavigation';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import {
    SessionCockpitSurfaceScreen,
    type SessionCockpitSurfaceScreenProps,
} from './SessionCockpitSurfaceScreen';
import { SessionBoardControllerProvider } from '@/components/sessions/board/SessionBoardControllerProvider';
import { useSessionPluginRuntime } from '@/components/sessions/plugins/useSessionPluginRuntime';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { PhoneAskSheetProvider, usePhoneAskSheet, usePhoneAskSheetState } from '@/components/sessions/composer/phoneAsk/phoneAskSheetState';
import { PhoneAskSheetFrame } from '@/components/sessions/composer/phoneAsk/PhoneAskSheetFrame';
import { usePhoneComposerDock, type PhoneComposerDock } from '@/components/sessions/composer/phoneAsk/phoneComposerDock';
import { useFilePlaceInMessage } from '@/components/sessions/composer/phoneAsk/useFilePlaceInMessage';
import { useSessionAsksPerson } from '@/sync/domains/session/pending/useSessionAsksPerson';
import { createSessionCockpitTabNavigator, SESSION_COCKPIT_TAB_SCREEN_OPTIONS } from './sessionCockpitTabs';
import { SessionCockpitNavigationTree } from './SessionCockpitNavigationTree';

type SessionCockpitTabParamList = {
    [key: string]: undefined;
    chat: undefined;
    browse: undefined;
    git: undefined;
    navigation: undefined;
    tabs: undefined;
    browser: undefined;
    services: undefined;
    terminal: undefined;
};

const Tab = createSessionCockpitTabNavigator<SessionCockpitTabParamList>();

const WebInertView = View as React.ComponentType<ViewProps & Pick<React.HTMLAttributes<HTMLElement>, 'inert'>>;

type SessionCockpitTabNavigatorProps = Omit<SessionCockpitSurfaceScreenProps, 'catalog' | 'surface' | 'pluginRuntime' | 'openWorkStateRequestKey' | 'onRequestOpenWorkState'> & Readonly<{
    initialSurface: SessionMobileSurface;
    terminalDecisionPending?: boolean;
}>;

type RetainedPluginSurfaceSelection = Readonly<{
    sessionId: string;
    serverId: string | null;
    accountRealmKey: string | null;
    surface: SessionMobileSurface;
}>;

function retainedPluginSelectionMatchesRealm(
    selection: RetainedPluginSurfaceSelection | null,
    realm: Readonly<{
        sessionId: string;
        serverId: string | null;
        accountRealmKey: string | null;
    }>,
): selection is RetainedPluginSurfaceSelection {
    return selection?.sessionId === realm.sessionId
        && selection.serverId === realm.serverId
        && selection.accountRealmKey === realm.accountRealmKey;
}

function resolveInitialSurface(
    initialSurface: SessionMobileSurface,
    surfaces: readonly SessionMobileSurface[],
): SessionMobileSurface {
    if (!surfaces.includes(initialSurface)) {
        return 'chat';
    }
    return initialSurface;
}

function isNavigationStateRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return typeof value === 'object' && value !== null;
}

/**
 * `NavigationContainer` is the sole source of truth for a native/history tab
 * transition. Follow its selected child rather than inferring a surface from a
 * press callback, which does not run for Android/iOS Back.
 */
export function resolveSessionCockpitSurfaceFromNavigationState(state: unknown): SessionMobileSurface | null {
    let currentState: unknown = state;
    let resolvedSurface: SessionMobileSurface | null = null;
    while (isNavigationStateRecord(currentState)) {
        const routes = Array.isArray(currentState.routes) ? currentState.routes : [];
        const rawIndex = currentState.index;
        const index = typeof rawIndex === 'number' && Number.isInteger(rawIndex)
            ? rawIndex
            : 0;
        const route = routes[index];
        if (!isNavigationStateRecord(route)) break;

        const surface = normalizeSessionMobileSurface(
            typeof route.name === 'string' ? route.name : null,
        );
        if (surface) {
            resolvedSurface = surface;
        }
        currentState = route.state;
    }
    return resolvedSurface;
}

export const SessionCockpitTabNavigator = React.memo((props: SessionCockpitTabNavigatorProps) => {
    const cockpit = props.experience !== 'classic';
    const terminalTabAvailable = props.terminalTabAvailable !== false;
    const deviceType = useDeviceType();
    const activeServerAccountScope = useActiveServerAccountScope();
    const persistenceAccountRealmKey = activeServerAccountScope
        ? serverAccountScopeKeySuffix(activeServerAccountScope)
        : null;
    // Navigation/catalog admission follows the exact routed Session address;
    // an ambient preferred Home is not evidence that this Session belongs there.
    const sessionServerId = props.routeServerId?.trim()
        || props.routeHydrationState?.serverId?.trim()
        || null;
    const sessionAddress = React.useMemo(
        () => normalizeSessionAddress(sessionServerId, props.sessionId),
        [props.sessionId, sessionServerId],
    );
    // Decided once, as the cockpit mounts: a presented viewer docks into Chat, so it must not open
    // behind a retained projection. Later presentation changes never re-route the person.
    const readViewerPresenting = useSessionViewerPresentingReader(props.sessionId, sessionServerId);
    const [viewerPresentingAtMount] = React.useState(readViewerPresenting);
    const requestedInitialSurface = resolveSessionCockpitLandingSurface(props.initialSurface, viewerPresentingAtMount);
    const collaborationAdmitted = useSessionCollaborationDestinationEntryAdmitted(sessionServerId ?? '');
    const sessionSharingAvailable = Boolean(sessionServerId) && collaborationAdmitted;
    const automations = useAutomationsSupport({ scopeKind: 'spawn', serverId: sessionServerId ?? undefined });
    const sessionAutomationsAvailable = sessionAddress !== null && automations.enabled;
    const resourcesTarget = useSessionMachineControlTargetState(props.sessionId, sessionServerId);
    const sessionResourcesAvailable = sessionAddress !== null && resourcesTarget.status === 'ready';
    const sessionWorkspaceNotShared = useSessionWorkspaceNotShared(props.sessionId, sessionServerId);
    const sourceControlTabAvailable = useSessionSourceControlAvailability(props.sessionId, sessionServerId);
    const boardFeatureEnabled = useSessionBoardFeatureEnabled(sessionServerId);
    const retentionRealm = React.useMemo(() => Object.freeze({
        sessionId: props.sessionId,
        serverId: sessionServerId ?? null,
        accountRealmKey: persistenceAccountRealmKey,
    }), [persistenceAccountRealmKey, props.sessionId, sessionServerId]);
    const boardPluginRuntime = useSessionPluginRuntime({ address: sessionAddress });
    const appTabInputs = useAppRightSidebarTabInputs(sessionServerId);
    const runtimeAdmission = React.useMemo(() => Object.freeze({
        platform: boardPluginRuntime.platform,
        formFactor: resolvePluginUiRuntimeFormFactor({ deviceType }),
    }), [boardPluginRuntime.platform, deviceType]);
    const pluginPlacements = React.useMemo(() => (
        boardPluginRuntime.pluginUiProjection
            ? selectPluginRightSidebarTabPlacements(boardPluginRuntime.pluginUiProjection, 'session')
            : []
    ), [boardPluginRuntime.pluginUiProjection]);
    const detailInput = React.useMemo(() => ({
        scope: 'session' as const, presentation: 'mobile' as const, ...appTabInputs,
        sessionSharingAvailable, sessionAutomationsAvailable, sessionResourcesAvailable, sessionWorkspaceNotShared, boardFeatureEnabled, sourceControlTabAvailable, terminalTabAvailable, pluginPlacements, runtimeAdmission,
    }), [appTabInputs, boardFeatureEnabled, pluginPlacements, runtimeAdmission, sessionAutomationsAvailable, sessionResourcesAvailable, sessionWorkspaceNotShared, sessionSharingAvailable, sourceControlTabAvailable, terminalTabAvailable]);
    const detailItems = useDetailNavigationItems(detailInput);
    const catalog = React.useMemo(() => resolveSessionCockpitMobileCatalog({
        tabs: detailItems, terminalTabAvailable,
    }), [detailItems, terminalTabAvailable]);
    const detailNavigation = React.useMemo(() => ({ scopeId: props.scopeId, items: detailItems, input: detailInput }), [detailInput, detailItems, props.scopeId]);
    const projectedSurfaces = React.useMemo(() => resolveSessionCockpitMobileNavigatorSurfaces({ catalog }), [catalog]);
    const [retainedPluginSelection, setRetainedPluginSelection] = React.useState<RetainedPluginSurfaceSelection | null>(() => (
        isSessionPluginMobileSurface(requestedInitialSurface) && projectedSurfaces.includes(requestedInitialSurface)
            ? Object.freeze({ ...retentionRealm, surface: requestedInitialSurface })
            : null
    ));
    const retainedPluginSurface = retainedPluginSelectionMatchesRealm(retainedPluginSelection, retentionRealm)
        ? retainedPluginSelection.surface
        : null;
    React.useEffect(() => {
        // A null projection is still establishing, so keep the incumbent bridge
        // behavior that waits for a current plugin screen. Once the projection
        // has settled, retain the exact restored identity even when it no longer
        // resolves: the existing screen owner will render its typed tombstone
        // instead of silently replacing the user's destination with Chat.
        if (!isSessionPluginMobileSurface(requestedInitialSurface) || !boardPluginRuntime.pluginUiProjection) {
            return;
        }
        setRetainedPluginSelection((current) => (
            retainedPluginSelectionMatchesRealm(current, retentionRealm)
                ? current
                : Object.freeze({ ...retentionRealm, surface: requestedInitialSurface })
        ));
    }, [boardPluginRuntime.pluginUiProjection, requestedInitialSurface, retentionRealm]);
    const surfaces = React.useMemo(() => {
        const projected = resolveSessionCockpitMobileNavigatorSurfaces({ catalog, retainedPluginSurface });
        // Discovery stays fail-closed through `catalog`; a requested Collaboration
        // route is screen-only state so its own three-state surface can present
        // loading or refusal without being normalized to Chat first.
        return requestedInitialSurface === 'collaboration' && !projected.includes('collaboration')
            ? [...projected, 'collaboration' as const]
            : projected;
    }, [catalog, requestedInitialSurface, retainedPluginSurface]);
    const initialSurface = resolveInitialSurface(cockpit ? requestedInitialSurface : 'chat', surfaces);
    const persistSessionLastMobileSurface = usePersistSessionLastMobileSurface();
    // Phone Ask (P5 §3.9, D-4): the cockpit is the common parent of the File page and the Chat scene that mounts
    // the one Session composer. It hosts the Chat scene itself, so Ask can raise that scene, composer and draft
    // intact, as a bottom sheet over the File scene (web and native alike).
    const phoneAsk = usePhoneAskSheetState(cockpit && deviceType === 'phone');
    const { scopeState: officeFilePath } = useAppPaneScope(props.scopeId, (scope) => {
        if (!scope || !cockpit || deviceType !== 'phone') return null;
        const key = readDetailsWorkspaceActiveTabKey(scope.details);
        if (!key) return null;
        const tab = readDetailsTabRehydrationFallbackState(getOwnDetailsWorkspaceRecordEntry(scope.details.tabState, key))
            ?? getOwnDetailsWorkspaceRecordEntry(scope.details.tabsByKey, key);
        const resource = tab?.resource;
        return tab?.kind === 'file' && resource !== null && typeof resource === 'object'
            && 'path' in resource && typeof resource.path === 'string'
            && resolveFileViewerKind({ path: resource.path }).labelKey === 'files.kind.office' ? resource.path : null;
    });
    const officePlaceInMessage = useFilePlaceInMessage({ sessionId: props.sessionId, serverId: sessionServerId, path: officeFilePath });
    const asksPerson = useSessionAsksPerson(props.sessionId, sessionServerId, officeFilePath);
    const officeDock: PhoneComposerDock = officePlaceInMessage ? 'composer' : asksPerson === 'here' ? 'question' : 'hidden';
    const raisedChatScene = React.useMemo(() => ({
        routeName: 'chat',
        raised: phoneAsk?.phase === 'open',
        // Mounted under the file from the start, so a place can go into its message; shown once one is there or the Session asks,
        // but not for a question about another file.
        ...(officeFilePath === null ? {} : { dockedUnder: 'tabs', dock: officeDock }),
        Frame: PhoneAskSheetFrame,
    }), [officeDock, officeFilePath, phoneAsk?.phase]);
    const lastCommittedNavigationSurfaceRef = React.useRef<Readonly<{
        sessionId: string;
        serverId: string | null;
        accountRealmKey: string | null;
        surface: SessionMobileSurface;
    }> | null>(null);
    const commitNavigatorSurface = React.useCallback((surface: SessionMobileSurface) => {
        if (!cockpit) return;
        const persistenceServerId = sessionServerId ?? null;
        const alreadyCommittedForCurrentRealm = lastCommittedNavigationSurfaceRef.current?.sessionId === props.sessionId
            && lastCommittedNavigationSurfaceRef.current?.serverId === persistenceServerId
            && lastCommittedNavigationSurfaceRef.current?.accountRealmKey === persistenceAccountRealmKey
            && lastCommittedNavigationSurfaceRef.current?.surface === surface;
        if (!surfaces.includes(surface) || alreadyCommittedForCurrentRealm) {
            return;
        }
        lastCommittedNavigationSurfaceRef.current = {
            sessionId: props.sessionId,
            serverId: persistenceServerId,
            accountRealmKey: persistenceAccountRealmKey,
            surface,
        };
        setRetainedPluginSelection(isSessionPluginMobileSurface(surface)
            ? Object.freeze({ ...retentionRealm, surface })
            : null);
        persistSessionLastMobileSurface(props.sessionId, surface, persistenceServerId);
    }, [cockpit, persistSessionLastMobileSurface, props.sessionId, retentionRealm, sessionServerId, surfaces]);
    const handleNavigatorStateChange = React.useCallback((state: unknown) => {
        const surface = resolveSessionCockpitSurfaceFromNavigationState(state);
        if (!surface) return;
        commitNavigatorSurface(surface);
    }, [cockpit, commitNavigatorSurface]);
    const [openWorkStateRequestKey, setOpenWorkStateRequestKey] = React.useState<number | null>(null);
    const requestOpenWorkState = React.useCallback(() => {
        setOpenWorkStateRequestKey((current) => (current ?? 0) + 1);
    }, []);
    React.useEffect(() => {
        // The request key is an ephemeral reveal intent for one exact Session
        // address. Retained tab scenes can survive route updates, so retire the
        // old intent when either the Session or its Home/account realm changes;
        // a new Companion reveal then starts from a fresh sequence.
        setOpenWorkStateRequestKey(null);
    }, [retentionRealm]);

    return (
        <SessionWorkspaceStartScope sessionId={props.sessionId} serverId={sessionServerId}>
        <DetailNavigationItemsContext.Provider value={detailNavigation}>
        <SessionBoardControllerProvider
            sessionId={props.sessionId}
            serverId={sessionServerId}
            pluginRuntime={boardPluginRuntime}
        >
            <PhoneAskSheetProvider value={phoneAsk}>
            <SessionCockpitNavigationTree onStateChange={handleNavigatorStateChange}>
                    <PluginSurfacePaneLaunchScope accountLifetime={boardPluginRuntime.accountLifetime}>
                    <PluginDetailsDestinationLaunchScope scopeId={props.scopeId} accountLifetime={boardPluginRuntime.accountLifetime}>
                        <Tab.Navigator
                            backBehavior="history"
                            initialRouteName={initialSurface}
                            screenOptions={SESSION_COCKPIT_TAB_SCREEN_OPTIONS}
                            raisedScene={raisedChatScene}
                            tabBar={(tabBarProps) => (
                                <SessionCockpitNavigatorInitialSurfaceBridge
                                    {...tabBarProps}
                                    cockpit={cockpit}
                                    scopeId={props.scopeId}
                                    sessionId={props.sessionId}
                                    readViewerPresenting={readViewerPresenting}
                                    fallbackInitialSurface={isSessionPluginMobileSurface(requestedInitialSurface) ? 'chat' : initialSurface}
                                    requestedInitialSurface={requestedInitialSurface}
                                    terminalTabAvailable={terminalTabAvailable}
                                    terminalDecisionPending={props.terminalDecisionPending}
                                />
                            )}
                        >
                            {surfaces.map((surface) => {
                                const tab = cockpit ? catalog.find(entry => entry.owner === 'rightSidebar' && entry.id === surface)?.tab : undefined;
                                const panelLabel = tab?.owner === 'plugin' ? tab.label : tab ? t(tab.labelKey) : undefined;
                                return <Tab.Screen key={surface} name={surface}>
                                    {({ navigation }) => (
                                        <SessionCockpitSceneActivityBoundary surface={surface} panelLabel={panelLabel}>
                                            <SessionCockpitSceneNavigationBoundary
                                                cockpit={cockpit}
                                                surface={surface}
                                                navigation={navigation}
                                                commitSurface={commitNavigatorSurface}
                                            >
                                                <SessionCockpitPanePresentationBoundary
                                                    scopeId={props.scopeId}
                                                    cockpit={cockpit}
                                                    sessionId={props.sessionId}
                                                    serverId={sessionServerId}
                                                    catalog={catalog}
                                                    navigate={navigation.navigate}
                                                    commitSurface={commitNavigatorSurface}
                                                >
                                                    <SessionCockpitSurfaceScreen
                                                        {...props}
                                                        catalog={catalog}
                                                        surface={surface}
                                                        pluginRuntime={boardPluginRuntime}
                                                        openWorkStateRequestKey={surface === 'chat' ? openWorkStateRequestKey : null}
                                                        onRequestOpenWorkState={requestOpenWorkState}
                                                    />
                                                </SessionCockpitPanePresentationBoundary>
                                            </SessionCockpitSceneNavigationBoundary>
                                        </SessionCockpitSceneActivityBoundary>
                                    )}
                                </Tab.Screen>;
                            })}
                        </Tab.Navigator>
                    </PluginDetailsDestinationLaunchScope>
                    </PluginSurfacePaneLaunchScope>
            </SessionCockpitNavigationTree>
            </PhoneAskSheetProvider>
        </SessionBoardControllerProvider>
        </DetailNavigationItemsContext.Provider>
        </SessionWorkspaceStartScope>
    );
});

const selectRetainedSessionDetailsBack = (instance: DestinationInstanceContextValue | null) =>
    instance?.ref.kind === 'sessionDetails' || (instance?.ref.kind === 'session' && instance.ref.params.details === 'file')
        ? instance.navigation?.returnToRetained
        : undefined;

export function SessionCockpitSceneNavigationBoundary({ cockpit, surface = 'chat', navigation, commitSurface, children }: React.PropsWithChildren<Readonly<{
    cockpit: boolean;
    surface?: SessionMobileSurface;
    navigation: Pick<BottomTabBarProps['navigation'], 'navigate' | 'canGoBack' | 'goBack'>;
    commitSurface: (surface: SessionMobileSurface) => void;
}>>) {
    // Every tab press re-renders each scene with fresh navigator helpers. They are read when a surface switches, so
    // the switch every scene reader holds keeps its identity and a press does not render those readers.
    const returnToRetained = useDestinationInstance(selectRetainedSessionDetailsBack);
    const latest = React.useRef({ navigation, commitSurface, surface });
    latest.current = { navigation, commitSurface, surface };
    const value = React.useMemo(() => cockpit ? {
        switchSurface: (surface: SessionMobileSurface) => {
            latest.current.navigation.navigate(surface);
            latest.current.commitSurface(surface);
        },
        returnToPreviousSurface: () => {
            if (latest.current.surface === 'chat') return false;
            if (latest.current.surface === 'tabs' && returnToRetained?.()) return true;
            const current = latest.current.navigation;
            if (current.canGoBack()) {
                current.goBack();
                return true;
            }
            // Files can be the first surface of a newly opened Session. Its Back belongs to the opening route.
            if (latest.current.surface === 'browse') return false;
            current.navigate('chat');
            latest.current.commitSurface('chat');
            return true;
        },
    } : null, [cockpit, returnToRetained]);
    return <SessionCockpitSurfaceNavigationProvider value={value}>{children}</SessionCockpitSurfaceNavigationProvider>;
}

/** Only the phone controls are read here, so a workspace tab change that leaves them alone renders nothing. */
const selectWorkspacePhone = (workspace: WorkspaceNavigationContextValue | null): WorkspacePhoneControls | null => workspace?.phone ?? null;

export function SessionCockpitPanePresentationBoundary(props: React.PropsWithChildren<Readonly<{
    cockpit: boolean;
    scopeId: string;
    sessionId: string;
    serverId: string | null;
    catalog: readonly SessionCockpitMobileCatalogEntry[];
    navigate: (surface: SessionMobileSurface) => void;
    commitSurface: (surface: SessionMobileSurface) => void;
}>>) {
    const enclosingPresentation = usePanePresentation();
    const router = useDestinationRouter();
    // Read when a page opens, so workspace edits never re-create this presenter for every pane opener.
    const workspacePhone = React.useRef<WorkspacePhoneControls | null>(null);
    workspacePhone.current = useOptionalWorkspaceNavigation(selectWorkspacePhone);
    // A tab press re-renders each scene with fresh navigator helpers and catalog; they are read when a pane opens,
    // so the presentation every pane-scope reader holds (transcript rows included) keeps its identity.
    const latestProps = React.useRef({ props, router });
    latestProps.current = { props, router };
    const presentPane = React.useCallback<PanePresentation>((intent) => {
        const { props, router } = latestProps.current;
        if (intent.scopeId !== props.scopeId) return;
        if (intent.pane === 'details' && intent.start) return;
        if (intent.pane === 'details') {
            // Every linkable Details page opened on a phone uses the same rail owner, whether opened from
            // the Session, another Details page, or the Tabs button. It owns reuse and close-to-source.
            const href = buildSessionDetailsTabHref({
                sessionId: props.sessionId, serverId: props.serverId, tab: intent.tab, sourcePaneScopeId: intent.scopeId,
            });
            const phone = workspacePhone.current;
            if (href && phone) return phone.openHref(href, 'preview') ? 'ownTab' : undefined;
            if (intent.fromDetails) return;
            const query = buildActiveDetailsRouteParams([intent.tab], intent.tab.key, undefined, intent.scopeId);
            if (query.details) {
                // Publish the accepted target before switching scenes. Waiting
                // for pane hydration lets the outer chrome emit an empty URL.
                router.replace({ pathname: '/session/[id]/details', params: {
                    id: props.sessionId,
                    ...(props.serverId ? { serverId: props.serverId } : {}),
                    ...query,
                } });
            }
        }
        const entry = intent.pane === 'right' ? props.catalog.find((candidate) => candidate.owner === 'rightSidebar' && (
            intent.destination?.kind === 'plugin'
                ? candidate.tab.owner === 'plugin'
                    && candidate.tab.placement.binding.destination.pluginId === intent.destination.destination.pluginId
                    && candidate.tab.placement.binding.destination.localId === intent.destination.destination.localId
                : intent.destination?.kind === 'builtin' && candidate.tab.id === intent.destination.id
        )) : null;
        const target = intent.pane === 'details' ? 'tabs' : entry?.id;
        if (!target) return;
        props.navigate(target);
        props.commitSurface(target);
    }, []);
    // The phone has no side rail: its scenes are the rail's tabs. A scene that asks the scope's chooser for a
    // tab (an ended preview's Go to Services) gets this catalog and the same scene switch as presentPane.
    // The ref is stable and its reads are live, so a consumer sees the tabs on its first render.
    const enclosingSideActions = React.useContext(RightSidebarActionsContext);
    const sideTabs = React.useMemo(() => props.catalog.flatMap((entry) => (
        entry.owner === 'rightSidebar' && entry.tab.owner !== 'plugin' ? [entry.tab.id] : [])), [props.catalog]);
    const latestSideActions = React.useRef<RightSidebarActions | null>(null);
    latestSideActions.current = {
        tabs: sideTabs,
        selectTab: (tab) => presentPane({ scopeId: props.scopeId, pane: 'right', destination: { kind: 'builtin', id: tab } }),
    };
    const cockpitSideActions = React.useMemo<React.MutableRefObject<RightSidebarActions | null>>(() => ({
        current: {
            get tabs() { return latestSideActions.current?.tabs ?? []; },
            selectTab: (tab: string) => latestSideActions.current?.selectTab(tab),
        },
    }), []);
    return <PanePresentationProvider value={props.cockpit ? presentPane : enclosingPresentation}>
        <RightSidebarActionsContext.Provider value={props.cockpit ? cockpitSideActions : enclosingSideActions}>{props.children}</RightSidebarActionsContext.Provider>
    </PanePresentationProvider>;
}

const SessionCockpitSceneActivityBoundary = React.memo((props: Readonly<{
    children: React.ReactNode;
    surface: SessionMobileSurface;
    panelLabel?: string;
}>) => {
    const askRaised = usePhoneAskSheet()?.phase === 'open' && props.surface === 'chat';
    const composerDocked = usePhoneComposerDock();
    const isFocused = useIsFocused() || askRaised;
    const isPresented = isFocused || composerDocked;
    const isWeb = Platform.OS === 'web';

    return (
        <WebInertView
            testID={`session-cockpit-scene:${props.surface}`}
            {...(isWeb && !askRaised && !composerDocked ? resolveHappierTabPanelAccessibility({ accessibilityLabel: props.panelLabel }) : undefined)}
            style={styles.scene}
            collapsable={false}
            inert={isWeb && !isPresented ? true : undefined}
            aria-hidden={isWeb && !isPresented ? true : undefined}
            accessibilityElementsHidden={isWeb ? undefined : !isPresented}
            importantForAccessibility={isWeb ? undefined : (isPresented ? 'auto' : 'no-hide-descendants')}
            pointerEvents={isPresented ? 'auto' : 'none'}
        >
            <PluginSurfaceFocusEligibilityProvider active={isFocused} presentationActive={isPresented}>
                {props.children}
            </PluginSurfaceFocusEligibilityProvider>
        </WebInertView>
    );
});

const readMessageAddress = (params: Readonly<Record<string, string | string[] | undefined>>) => {
    const message = params.jumpSeq ?? params.jumpChildId;
    return (Array.isArray(message) ? message[0] : message) || null;
};

/** The page an address asks for. A message stands in the chat, whatever side panes the address still carries. */
const readExplicitSurfaceHint = (params: Readonly<Record<string, string | string[] | undefined>>) =>
    normalizeSessionMobileSurface(typeof params.mobileSurface === 'string' ? params.mobileSurface : null)
        ?? (readMessageAddress(params) === null ? null : 'chat' as const);

const readRouteServerId = (params: Readonly<Record<string, string | string[] | undefined>>) =>
    (Array.isArray(params.serverId) ? params.serverId[0] : params.serverId)?.trim() || null;

/** Publish navigator transitions at the retained Session before another page can open from it. */
export function useSessionCockpitRouteProjection(
    cockpit: boolean, sessionId: string, activeSurface: SessionMobileSurface, terminalTabAvailable: boolean,
): void {
    const pathname = useDestinationPathname();
    const router = useDestinationRouter();
    const focus = useDestinationFocusSignal();
    const routeServerId = useDestinationParamsSelector(readRouteServerId);
    const explicitSurfaceHint = useDestinationParamsSelector(readExplicitSurfaceHint);
    const paneUrlState = useSessionPaneUrlState();
    const previousSurface = React.useRef(activeSurface);
    React.useLayoutEffect(() => {
        const previous = previousSurface.current;
        previousSurface.current = activeSurface;
        if (!cockpit || previous === activeSurface || !focus.get() || activeSurface === 'tabs') return;
        const route = resolveSessionCockpitRouteFromPathname(pathname);
        if (route?.sessionId !== sessionId) return;

        // A file link can open as soon as its scene is shown. Replace the source entry
        // here, before a file open can retain it and before any shell chrome is ready.
        // On fold, a desktop pane address selecting its phone surface stays a Session URL.
        const root = isSessionRootRoutePath(pathname, sessionId);
        if (root && resolveSessionPaneIntentSurface(paneUrlState, terminalTabAvailable, explicitSurfaceHint) === activeSurface) return;
        if (!shouldRouteSessionCockpitSurfacePressThroughUrl({
            pathname,
            sessionId,
            surface: activeSurface,
            terminalTabAvailable,
            explicitRootSurfaceHint: explicitSurfaceHint,
            paneUrlState,
        })) return;

        // Updating the native root's query preserves the existing stack scene.
        if (Platform.OS !== 'web' && root) router.setParams({ mobileSurface: activeSurface });
        else router.replace(resolveSessionRoutePathForSurface(sessionId, activeSurface, { serverId: routeServerId }));
    }, [activeSurface, explicitSurfaceHint, focus, paneUrlState, pathname, cockpit, sessionId,
        terminalTabAvailable, routeServerId, router]);
}

const SessionCockpitNavigatorInitialSurfaceBridge = React.memo((props: BottomTabBarProps & Readonly<{
    cockpit: boolean;
    scopeId: string;
    sessionId: string;
    readViewerPresenting: () => boolean;
    fallbackInitialSurface: SessionMobileSurface;
    requestedInitialSurface: SessionMobileSurface;
    terminalTabAvailable: boolean;
    terminalDecisionPending?: boolean;
}>) => {
    const readPaneState = useAppPaneContext(value => value.getReadState);
    // This bridge renders nothing; it is the navigator's one reader of the pane URL.
    const paneUrlState = useSessionPaneUrlState();
    const activeSurface = normalizeSessionMobileSurface(props.state.routes[props.state.index]?.name) ?? 'chat';
    const routeSurface = resolveSessionCockpitRouteFromPathname(useDestinationPathname())?.surface;
    const presentsDetails = routeSurface === 'tabs';
    const explicitSurfaceHint = useDestinationParamsSelector(readExplicitSurfaceHint);
    const messageAddress = useDestinationParamsSelector(readMessageAddress);
    useSessionCockpitRouteProjection(props.cockpit, props.sessionId, activeSurface, props.terminalTabAvailable);

    // Another page chosen from a Details page opens at the Session, and this one stays behind in its own tab.
    // Coming back to it asks for its page again, not for the scene it was left from.
    const focus = useDestinationFocusSignal();
    const showDetails = React.useRef<(() => void) | null>(null);
    showDetails.current = props.cockpit && presentsDetails && activeSurface !== 'tabs' ? () => props.navigation.navigate('tabs') : null;
    React.useEffect(() => {
        let focused = focus.get();
        return focus.subscribe(() => {
            const returned = !focused && focus.get();
            focused = focus.get();
            if (returned) showDetails.current?.();
        });
    }, [focus]);

    // The navigator is also Chat's stable parent on wide screens. Save its
    // actual phone state (including Back history), temporarily present Chat,
    // and restore that state when the surrounding cockpit returns.
    const previousCockpit = React.useRef(props.cockpit);
    const phoneState = React.useRef<BottomTabBarProps['state'] | null>(null);
    React.useLayoutEffect(() => {
        const wasCockpit = previousCockpit.current;
        previousCockpit.current = props.cockpit;
        if (!props.cockpit) {
            if (wasCockpit) phoneState.current = props.state;
            if (activeSurface !== 'chat') props.navigation.navigate('chat');
        } else if (!wasCockpit) {
            // Details opened while wide is still the presented destination. Do not hide it
            // behind an earlier phone selection when the side panes fold into scenes.
            if (readPaneState().scopes[props.scopeId]?.details.isOpen) props.navigation.navigate('tabs');
            else if (props.readViewerPresenting()) props.navigation.navigate('chat');
            else if (phoneState.current) {
                // Catalog admission can change while wide. Keep the current navigator's
                // inventory and identity, restoring saved routes only where still admitted.
                const saved = phoneState.current;
                const selectedName = saved.routes[saved.index]?.name;
                const savedRoutes = new Map(saved.routes.map(route => [route.name, route]));
                const routes = props.state.routes.map(route => savedRoutes.get(route.name) ?? route);
                const selectedIndex = routes.findIndex(route => route.name === selectedName);
                const routeKeys = new Set(routes.map(route => route.key));
                props.navigation.reset({ ...props.state, routes,
                    index: selectedIndex >= 0 ? selectedIndex : routes.findIndex(route => route.name === 'chat'),
                    history: saved.history.filter(entry => routeKeys.has(entry.key)),
                });
            }
            else props.navigation.navigate(props.requestedInitialSurface);
        }
    }, [activeSurface, props.cockpit, props.navigation, props.readViewerPresenting, props.requestedInitialSurface, props.scopeId, props.state, readPaneState]);

    const restoredInitialPluginSurfaceRef = React.useRef<SessionMobileSurface | null>(null);
    // An explicit address is a new intent even when it names the retained mount hint.
    const terminalRouteIntent = !presentsDetails && (routeSurface === 'terminal' || explicitSurfaceHint === 'terminal'
        || (explicitSurfaceHint === null && paneUrlState?.rightTabId === 'terminal'));
    const requestedPaneIntent = terminalRouteIntent ? null
        : presentsDetails ? paneUrlState?.details ?? null : paneUrlState ?? null;
    const requestedRouteIntent = JSON.stringify([explicitSurfaceHint, messageAddress, terminalRouteIntent,
        explicitSurfaceHint === null ? props.requestedInitialSurface : null, requestedPaneIntent, presentsDetails]);
    const consumedRouteIntentRef = React.useRef<string | null>(null);
    React.useEffect(() => {
        if (!props.cockpit || (terminalRouteIntent && props.terminalDecisionPending)) return;
        const paneIntentSurface = resolveSessionPaneIntentSurface(paneUrlState, props.terminalTabAvailable, explicitSurfaceHint);
        const hasRouteIntent = presentsDetails || terminalRouteIntent || paneIntentSurface !== null || explicitSurfaceHint !== null;
        // A Details route presents retained/contributed tabs even when its URL still carries a sidebar.
        // The first selection already accounts for mount-only presentation, such as a docked viewer.
        const explicitRouteSurface = consumedRouteIntentRef.current === null ? null : explicitSurfaceHint;
        const requestedSurface = presentsDetails
            ? 'tabs'
            : terminalRouteIntent
                ? resolveSessionMobileSurfaceIntent({ routeKind: 'terminal', terminalTabAvailable: props.terminalTabAvailable })
                : paneIntentSurface ?? explicitRouteSurface ?? props.requestedInitialSurface;
        if (consumedRouteIntentRef.current === requestedRouteIntent) return;
        // Consume external route intent once. Native/history Back owns the
        // next transition; an unchanged retained URL must not trap the user.
        const route = props.state.routes.find((candidate) => candidate.name === requestedSurface);
        if (hasRouteIntent) {
            if (!route) return;
            consumedRouteIntentRef.current = requestedRouteIntent;
            restoredInitialPluginSurfaceRef.current = null;
            if (activeSurface !== requestedSurface) props.navigation.navigate(route.name);
            return;
        }
        // The non-plugin initial surface can also be derived from retained
        // pane state. It is a mount hint, not a live navigation command.
        if (!isSessionPluginMobileSurface(requestedSurface)) {
            consumedRouteIntentRef.current = requestedRouteIntent;
            return;
        }
        if (route && activeSurface === requestedSurface) {
            consumedRouteIntentRef.current = requestedRouteIntent;
            return;
        }
        if (activeSurface !== props.fallbackInitialSurface || activeSurface === requestedSurface) {
            return;
        }

        if (!route || restoredInitialPluginSurfaceRef.current === requestedSurface) {
            return;
        }

        const event = props.navigation.emit({
            type: 'tabPress',
            target: route.key,
            canPreventDefault: true,
        });
        if (event.defaultPrevented) return;

        restoredInitialPluginSurfaceRef.current = requestedSurface;
        consumedRouteIntentRef.current = requestedRouteIntent;
        props.navigation.navigate(route.name);
    }, [
        activeSurface,
        props.cockpit,
        props.fallbackInitialSurface,
        props.navigation,
        props.requestedInitialSurface,
        paneUrlState,
        props.terminalTabAvailable,
        props.terminalDecisionPending,
        terminalRouteIntent,
        explicitSurfaceHint,
        requestedRouteIntent,
        props.state.routes,
        presentsDetails,
    ]);

    return null;
});

const styles = StyleSheet.create({
    scene: {
        flex: 1,
        minHeight: 0,
    },
});
