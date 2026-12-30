import * as React from 'react';
import { LeavingFoot } from '@/components/sessions/keepOrLetGo/LeavingFoot';
import { LeavingSessionsProvider } from '@/components/sessions/keepOrLetGo/leavingSessionsView';
import type { SessionListStorageFilter } from '@/sync/domains/session/sessionStorageKind';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import {
    SessionGettingStartedGuidance,
    type SessionGettingStartedGuidanceVariant,
} from '@/components/sessions/guidance/SessionGettingStartedGuidance';
import { ExternalSessionsEmptyState } from '@/components/sessions/shell/ExternalSessionsEmptyState';
import { SessionsListViewWithFilterController } from '@/components/sessions/shell/SessionsList';
import {
    SessionListAttentionInteractionContext,
    useSessionListAttentionInteractionHeld,
    useSessionListAttentionInteractionOwner,
} from './useSessionListAttentionInteraction';
import { SessionsListEmptyState } from '@/components/sessions/shell/SessionsListEmptyState';
import { NewSessionDraftsSection } from './NewSessionDraftsSection';
import { SessionListFirstGroupContext } from './SessionListGroup';
import { SESSION_LIST_ROW_DENSITY } from './resolveSessionListDensityViewState';
import { useSessionDraftCollectionObservation } from '@/components/sessions/drafts/useSessionDraftCollectionObservation';
import { useSessionGettingStartedGuidanceBaseModel } from '@/components/sessions/guidance/useSessionGettingStartedGuidanceBaseModel';
import type { SessionGettingStartedViewModel } from '@/components/sessions/guidance/gettingStartedModel';
import type { VisibleSessionListPaneState } from '@/hooks/session/useVisibleSessionListPaneState';
import { useTeamsDirectory } from '@/hooks/teams/useTeamsDirectory';
import { useSessionListPaneProjection } from './useSessionListPaneProjection';
import { resolveSessionsListEmptyStateKind } from './resolveSessionsListEmptyStateKind';
import { SessionListSidebarSkeletonRows } from './SessionListSkeletonRows';
import { PhoneTabNavRowLine, usePhoneTabNavRow } from '@/components/navigation/shell/phoneTabNavRow';
import { HomeReachabilityGate, useActiveHomeUnavailable } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { useMarkLaunchDestinationBodyMounted } from '@/boot/launchCurtain';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { HomeHubLoading } from '@/components/hub/HomeHubLoading';
import { useArrivalOnAnotherPage } from '@/components/ui/motion/stepMotion/StepMotionStage';
import {
    normalizeSessionListSurfaceOwnership,
    isSessionListKindSwitchAvailable,
    type SessionListSurfaceOwnership,
} from '@/components/sessions/shell/surface/sessionListSurfaceOwnership';
import {
    readRetainedSessionListPaneState,
    retainSessionListPaneState,
    setRetainedSessionListPaneQueryMembershipActive,
    setRetainedSessionListPaneReferenceCorpusActive,
    type RetainedSessionListPaneState,
    updateRetainedSessionListPaneSurfaceRoutePathname,
} from './sessionListPaneRetention';
import {
    useSessionListViewFilterController,
    type SessionListViewFilterController,
} from './search/useSessionListViewFilterController';
import { supportsMyWorkSources, widenToAllAccessible } from './search/sessionListViewFilters';

const LazyHomeHub = retryableLazy(async () => ({
    default: (await import('@/components/hub/HomeHub')).HomeHub,
}));

type SessionsListPaneContentProps = Readonly<{
    fallbackGuidanceVariant: SessionGettingStartedGuidanceVariant;
    pathname?: string;
    surfaceRoutePathname?: string;
    sessionListSurfaceDataActive?: boolean;
    holdSpaceQuery?: boolean;
    waitForInitialSpaces?: boolean;
    surfaceOwnership?: Partial<SessionListSurfaceOwnership>;
    /**
     * The column's own rows (pinned boards, its destinations). The list draws them under its title, which leads the
     * column on the shell's title row; an empty list, with no title drawn, leads with them.
     */
    leading?: React.ReactNode;
}>;

const stylesheet = StyleSheet.create(() => ({
    loadingContainerWrapper: {
        flex: 1,
        flexBasis: 0,
        flexGrow: 1,
    },
    emptyStateContainer: {
        flexDirection: 'column',
    },
    emptyStateContentContainer: {
        flexShrink: 0,
    },
    // Inside the column's list the state is list content: it takes its own height, since a share of the list's
    // remaining height is nothing there.
    emptyStateInList: {
        flexShrink: 0,
    },
}));

const EMPTY_SESSIONS_LIST_PANE_STATE: VisibleSessionListPaneState = {
    summary: {
        sessionsReady: false,
        sessionCount: 0,
    },
    visibleSessionListIndex: null,
    hasHiddenInactiveSessions: false,

    folderFeatureEnabledServerIds: [],
    showLoading: true,
    showEmptyState: false,
};

type SessionsListPaneContentViewProps = SessionsListPaneContentProps & Readonly<{
    storageKind: SessionListStorageFilter;
    sessionListPaneState: VisibleSessionListPaneState;
    surfaceOwnership: SessionListSurfaceOwnership;
    filterController: SessionListViewFilterController;
    waitingForSpaces: boolean;
}>;

function getRetainablePaneStateSnapshot(
    retainedPaneState: RetainedSessionListPaneState | null,
    props: Pick<RetainedSessionListPaneState, 'storageKind' | 'pathname' | 'sourceScopeKey'>,
): RetainedSessionListPaneState | null {
    if (!retainedPaneState) return null;
    if (retainedPaneState.storageKind !== props.storageKind) return null;
    if ((retainedPaneState.pathname ?? '') !== (props.pathname ?? '')) return null;
    if (retainedPaneState.sourceScopeKey !== props.sourceScopeKey) return null;
    return retainedPaneState;
}

/**
 * While the list is loading or empty its header is not drawn, but the phone tab shell's line it carries
 * (the Home line and the shell glyphs) stays where that header puts it.
 */
function PhoneTabNavRowWithoutList() {
    return <PhoneTabNavRowLine testID="session-list-phone-nav-row" />;
}

/**
 * The phone's Sessions tab before a first Session: the list (and so its Drafts) is not drawn, but a person's saved
 * or failed launch still belongs here. The Drafts section and its observer are the Sessions list's own owners.
 */
function PhoneEmptyDrafts(props: Readonly<{ dataActive: boolean; emptyBody?: React.ReactNode }>) {
    useSessionDraftCollectionObservation(props.dataActive);
    return (
        <SessionListFirstGroupContext.Provider value>
            <NewSessionDraftsSection density={SESSION_LIST_ROW_DENSITY} emptyBody={props.emptyBody} />
        </SessionListFirstGroupContext.Provider>
    );
}

type SessionsListPaneEmptyStateProps = Pick<SessionsListPaneContentViewProps, 'fallbackGuidanceVariant' | 'storageKind' | 'filterController'> & Readonly<{
    /** The phone's standalone Drafts section observes while this surface is active. */
    draftsDataActive?: boolean;
    inList?: boolean;
}>;

function SessionsListPaneEmptyStateWithGuidance(props: SessionsListPaneEmptyStateProps) {
    const gettingStarted = useSessionGettingStartedGuidanceBaseModel();
    return <SessionsListPaneEmptyState {...props} gettingStarted={gettingStarted} />;
}

function SessionsListPaneEmptyState(props: SessionsListPaneEmptyStateProps & Readonly<{
    gettingStarted: SessionGettingStartedViewModel;
}>) {
    const { gettingStarted } = props;
    const styles = stylesheet;

    const inList = props.inList === true;
    const emptyStateKind = resolveSessionsListEmptyStateKind(gettingStarted.kind, props.storageKind);
    // The default list holds the person's own work. In a Team that is no answer about what the Team shares with them.
    const { updateFilters } = props.filterController;
    const showsOwnWork = props.filterController.filters.scope === 'my_work' && props.storageKind !== 'direct';
    const teams = useTeamsDirectory({ enabled: showsOwnWork }).rows;
    const showAll = React.useCallback(() => updateFilters(widenToAllAccessible), [updateFilters]);
    const content = emptyStateKind === 'external'
        ? <ExternalSessionsEmptyState surface={props.fallbackGuidanceVariant === 'sidebar' ? 'sidebar' : 'default'} />
        : emptyStateKind
            ? (
                <SessionsListEmptyState
                    kind={emptyStateKind}
                    targetLabel={gettingStarted.targetLabel}
                    surface={props.fallbackGuidanceVariant === 'sidebar' ? 'sidebar' : 'default'}
                    onShowAll={showsOwnWork && teams.length > 0 ? showAll : undefined}
                />
            )
            // Only guidance that cannot tell yet is left: the phone tab waits in its list's own shape.
            : props.fallbackGuidanceVariant === 'phone'
                ? <SessionListSidebarSkeletonRows />
                : <SessionGettingStartedGuidance variant={props.fallbackGuidanceVariant} />;

    const body = (
        <View style={inList ? styles.emptyStateInList : styles.emptyStateContainer}>
            <View style={inList ? styles.emptyStateInList : styles.emptyStateContentContainer}>
                {/* A Home that does not answer cannot say it has no Sessions, nor start one. */}
                <HomeReachabilityGate variant="line">{content}</HomeReachabilityGate>
            </View>
        </View>
    );
    const draftsOwnEmptyBody = props.draftsDataActive !== undefined && props.storageKind !== 'direct';
    return (
        <>
            {inList ? null : <PhoneTabNavRowWithoutList />}
            {props.draftsDataActive !== undefined && (
                <PhoneEmptyDrafts dataActive={props.draftsDataActive} emptyBody={draftsOwnEmptyBody ? body : undefined} />
            )}
            {draftsOwnEmptyBody ? null : body}
        </>
    );
}

/**
 * The rendered list, below the subscriber that follows session rows for placement. That subscriber
 * re-renders on every row write (it must, to re-place rows); when placement did not change its pane
 * state keeps its identity, so this boundary skips re-rendering the whole list. Each row renders its
 * content from its own subscription.
 */
const SessionsListPaneContentView = React.memo(function SessionsListPaneContentView(props: SessionsListPaneContentViewProps) {
    const phoneTabShell = usePhoneTabNavRow() !== null;
    if (phoneTabShell && props.storageKind !== 'direct') {
        return <PhoneSessionsFirstRun {...props} />;
    }
    return <SessionsListPaneBody {...props} />;
});

function PhoneSessionsFirstRun(props: SessionsListPaneContentViewProps) {
    const presented = useLayoutPresentationActive();
    // A narrowed view needs its own controls even when it has no rows. On an unnarrowed
    // list, first-run guidance uses the unfiltered Session and Machine inventories.
    const canShowHome = !props.filterController.filterControlsRequired
        && props.sessionListPaneState.summary.sessionCount === 0
        && !props.sessionListPaneState.hasHiddenInactiveSessions;
    const gettingStarted = useSessionGettingStartedGuidanceBaseModel(presented && canShowHome);
    const firstRunBody = canShowHome && (gettingStarted.kind === 'connect_machine' || gettingStarted.kind === 'start_daemon')
        ? (
            <View style={stylesheet.loadingContainerWrapper}>
                <React.Suspense fallback={<HomeHubLoading testID="home-hub.loading" />}>
                    <LazyHomeHub />
                </React.Suspense>
            </View>
        )
        : undefined;
    return <SessionsListPaneBody {...props} gettingStarted={gettingStarted} firstRunBody={firstRunBody} />;
}

function SessionsListPaneBody(props: SessionsListPaneContentViewProps & Readonly<{
    gettingStarted?: SessionGettingStartedViewModel;
    firstRunBody?: React.ReactNode;
}>) {
    const styles = stylesheet;
    const phoneTabShell = usePhoneTabNavRow() !== null;
    const presented = useLayoutPresentationActive();
    const loading = props.sessionListPaneState.showLoading || props.waitingForSpaces;
    // Guidance that cannot tell yet may still decide for Home.
    const homeMayStandHere = props.gettingStarted?.kind === 'loading' && props.sessionListPaneState.summary.sessionCount === 0;
    // This tab stands instead of Home, and its launch may end, once it says what it holds or that its Home cannot be reached.
    const homeUnavailable = useActiveHomeUnavailable();
    const tabDecided = phoneTabShell && presented && !props.firstRunBody && (homeUnavailable
        || (!loading && !homeMayStandHere && props.sessionListPaneState.queryPresentation?.kind !== 'initial_loading'));
    useArrivalOnAnotherPage(tabDecided);
    useMarkLaunchDestinationBodyMounted(tabDecided);
    const renderEmptyState = (empty: SessionsListPaneEmptyStateProps) => props.gettingStarted
        ? <SessionsListPaneEmptyState {...empty} gettingStarted={props.gettingStarted} />
        : <SessionsListPaneEmptyStateWithGuidance {...empty} />;

    if (loading) {
        // The column's own rows arrive with the list, under its title, rather than standing here and then moving.
        return (
            <>
            <PhoneTabNavRowWithoutList />
            <View style={styles.loadingContainerWrapper}>
                <HomeReachabilityGate variant="line">
                    <SessionListSidebarSkeletonRows />
                </HomeReachabilityGate>
            </View>
            </>
        );
    }

    const show = props.filterController.displayFilters.show;
    const mixedSourceSelected = supportsMyWorkSources(props.filterController)
        && (show.includes('discussions') || show.includes('reviews'));
    if (props.firstRunBody || (props.sessionListPaneState.showEmptyState && (props.fallbackGuidanceVariant === 'sidebar' || mixedSourceSelected))) {
        // A desktop column keeps its title row (My work, its controls) and its own rows when it has no sessions yet:
        // the first-run state is the list's body, under them (owner 1208 #08).
        return (
            <SessionsListViewWithFilterController
                storageKind={props.storageKind}
                corpusStorage="active"
                filterController={props.filterController}
                paneState={props.sessionListPaneState}
                pathname={props.pathname}
                surfaceOwnership={props.surfaceOwnership}
                leading={props.leading}
                firstRunBody={props.firstRunBody}
                emptyBody={props.firstRunBody ? undefined : renderEmptyState({
                    inList: true,
                    fallbackGuidanceVariant: props.fallbackGuidanceVariant,
                    filterController: props.filterController,
                    storageKind: props.storageKind,
                })}
            />
        );
    }

    if (props.sessionListPaneState.showEmptyState) {
        return (
            <>
                {props.leading ?? null}
                {renderEmptyState({
                    fallbackGuidanceVariant: props.fallbackGuidanceVariant,
                    filterController: props.filterController,
                    storageKind: props.storageKind,
                    draftsDataActive: props.surfaceOwnership.dataActive,
                })}
            </>
        );
    }

    return (
        <SessionsListViewWithFilterController
            storageKind={props.storageKind}
            corpusStorage="active"
            filterController={props.filterController}
            paneState={props.sessionListPaneState}
            pathname={props.pathname}
            surfaceOwnership={props.surfaceOwnership}
            leading={props.leading}
        />
    );
}

export const SessionsListPaneContent = React.memo((props: SessionsListPaneContentProps) => {
    const attentionInteraction = useSessionListAttentionInteractionOwner();
    const filterController = useSessionListViewFilterController('active', undefined, undefined, { holdSpaceQuery: props.holdSpaceQuery });
    const storageKind = filterController.sourceAvailable ? filterController.displayFilters.source : 'persisted';
    const surfaceOwnership = normalizeSessionListSurfaceOwnership(props.surfaceOwnership);
    const sessionListSurfaceDataActive = props.sessionListSurfaceDataActive ?? surfaceOwnership.dataActive;
    const sourceScopeKey = filterController.retentionScopeKey;
    const retentionIdentity = React.useMemo(() => ({
        storageKind,
        pathname: props.pathname,
        sourceScopeKey,
    }), [props.pathname, sourceScopeKey, storageKind]);
    const retainedPaneStateRef = React.useRef<RetainedSessionListPaneState | null>(
        readRetainedSessionListPaneState(retentionIdentity),
    );
    const handlePaneState = React.useCallback((paneState: VisibleSessionListPaneState) => {
        retainedPaneStateRef.current = retainSessionListPaneState({
            storageKind,
            pathname: props.pathname,
            sourceScopeKey,
            surfaceRoutePathname: props.surfaceRoutePathname,
            paneState,
            queryMembershipActive: true,
            referenceCorpusActive: surfaceOwnership.interactive && sessionListSurfaceDataActive,
            surfaceOwnership,
            selectedServerIds: filterController.queryHomes.map((home) => home.serverId),
        }) ?? retainedPaneStateRef.current;
    }, [filterController.queryHomes, props.pathname, props.surfaceRoutePathname, sessionListSurfaceDataActive, sourceScopeKey, storageKind, surfaceOwnership]);

    React.useEffect(() => {
        setRetainedSessionListPaneQueryMembershipActive(retentionIdentity, sessionListSurfaceDataActive);
        return () => setRetainedSessionListPaneQueryMembershipActive(retentionIdentity, false);
    }, [retentionIdentity, sessionListSurfaceDataActive]);

    React.useEffect(() => {
        const active = surfaceOwnership.interactive && sessionListSurfaceDataActive;
        setRetainedSessionListPaneReferenceCorpusActive(retentionIdentity, active);
        return () => setRetainedSessionListPaneReferenceCorpusActive(retentionIdentity, false);
    }, [retentionIdentity, sessionListSurfaceDataActive, surfaceOwnership.interactive]);

    React.useEffect(() => {
        if (sessionListSurfaceDataActive) return;
        const retained = getRetainablePaneStateSnapshot(
            readRetainedSessionListPaneState(retentionIdentity) ?? retainedPaneStateRef.current,
            retentionIdentity,
        );
        if (!retained) return;
        if ((retained.surfaceRoutePathname ?? '') === (props.surfaceRoutePathname ?? '')) return;
        retainedPaneStateRef.current = updateRetainedSessionListPaneSurfaceRoutePathname(
            retentionIdentity,
            props.surfaceRoutePathname,
        ) ?? retained;
    }, [props.surfaceRoutePathname, retentionIdentity, sessionListSurfaceDataActive]);

    const retainedPaneState = getRetainablePaneStateSnapshot(
        readRetainedSessionListPaneState(retentionIdentity) ?? retainedPaneStateRef.current,
        retentionIdentity,
    );
    const attentionInteractionHeld = useSessionListAttentionInteractionHeld(attentionInteraction);
    // Keep the query mounted while the pane is covered, with its demand off and its visible rows retained.
    const sessionListPaneState = useSessionListPaneProjection(storageKind, filterController, {
        discoverAvailableKinds: isSessionListKindSwitchAvailable(surfaceOwnership, filterController.fixedShow),
        pathname: props.pathname,
        retainedPathname: retainedPaneState?.surfaceRoutePathname ?? null,
        retainedVisibleSessionListIndex: retainedPaneState?.paneState.visibleSessionListIndex ?? null,
        retainedEmptyState: retainedPaneState?.paneState.showEmptyState,
        sessionListSurfaceDataActive,
        attentionInteractionHeld: surfaceOwnership.interactive && attentionInteractionHeld,
    });
    React.useLayoutEffect(() => {
        if (sessionListSurfaceDataActive) handlePaneState(sessionListPaneState);
    }, [handlePaneState, sessionListPaneState, sessionListSurfaceDataActive]);

    // Keep the column in its loading layout until the saved Spaces header can be composed.
    const waitingForSpaces = props.waitForInitialSpaces === true && !filterController.spacesReady;

    // Sessions leave Happier Cloud, so every source that lists cloud sessions has them: "all" (the default) and
    // "persisted", not "direct". The read runs while the pane is data-active.
    return (
        <LeavingSessionsProvider enabled={storageKind !== 'direct' && sessionListSurfaceDataActive}>
        <SessionListAttentionInteractionContext.Provider value={attentionInteraction}>
            <SessionsListPaneContentView
                fallbackGuidanceVariant={props.fallbackGuidanceVariant}
                pathname={props.pathname}
                leading={props.leading}
                storageKind={storageKind}
                sessionListPaneState={sessionListSurfaceDataActive
                    ? sessionListPaneState : retainedPaneState?.paneState ?? EMPTY_SESSIONS_LIST_PANE_STATE}
                surfaceOwnership={surfaceOwnership}
                filterController={filterController}
                waitingForSpaces={waitingForSpaces}
            />
        </SessionListAttentionInteractionContext.Provider>
        {sessionListSurfaceDataActive && !sessionListPaneState.showLoading && !waitingForSpaces
            && <LeavingFoot />}
        </LeavingSessionsProvider>
    );
});
