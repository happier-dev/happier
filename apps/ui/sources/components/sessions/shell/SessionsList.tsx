import { getDefaultCollectionSpaceIdV1 } from '@happier-dev/protocol/collections/spaces/collectionSpacesV1';
import { canSessionListFilterIncludeKindV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import React from 'react';
import { View, Platform, RefreshControl } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { useNavigation } from '@/components/appShell/workspace/destinationRoute';
import { PluginSurfaceProjectionDemand } from '@/components/plugins/surfaces/PluginSurfaceProjectionDemand';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { useLayoutMaxWidthStyle } from '@/components/ui/layout/layout';
import type { SessionListStorageFilter } from '@/sync/domains/session/sessionStorageKind';
import { LIST_EXTENSION_PROJECTION_SECTIONS } from '@/sync/domains/plugins/ui/projectionSections';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { sessionListStyles } from './sessionListStyles';
import { SessionListDropOverlay } from './drag/SessionListDropOverlay';
import { SessionListVirtualizedContent } from './sessionListVirtualizedContent';
import { isMyWorkFirstAnswerPending, projectMyWorkReviewLinks, projectMyWorkSourceEntries, projectMyWorkSourceStatuses, useMyWorkSourceProjection } from './myWorkSourceRows';
import { useMyWorkSources } from './useMyWorkSources';
import { SessionListSearchChrome } from './search/SessionListSearchChrome';
import { buildSessionListActiveFilterChips, isSessionListWorkFilterDefault, readSessionListWorkFilterSummary } from './search/SessionListFilterControl';
import { Icon } from '@/components/ui/icons/Icon';
import {
    SessionListAttentionInteractionContext,
    useSessionListAttentionInteractionHeld,
    useSessionListAttentionInteractionOwner,
} from './useSessionListAttentionInteraction';
import { HomeReachabilityGate } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import {
    useSessionListViewFilterController,
    type SessionListCorpusStorage,
    type SessionListViewFilterController,
} from './search/useSessionListViewFilterController';
import { isLaunchUsable, useMarkLaunchDestinationBodyMounted, whenLaunchUsable } from '@/boot/launchCurtain';
import { useArrivalOnAnotherPage } from '@/components/ui/motion/stepMotion/StepMotionStage';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { preloadEnrichedMarkdownRuntime } from '@/components/markdown/enriched/preloadEnrichedMarkdownRuntime';
import { SessionListViewportDemandPublisher, useSessionListViewStateFromPaneState } from './useSessionListViewState';
import {
    releaseSessionListScrollRetention,
    useSessionListScrollRetention,
} from './scroll/useSessionListScrollRetention';
import { buildSessionListRetentionKey } from './scroll/sessionListRetentionKey';
import { useSessionListPaneCommands, useVisibleSessionListPaneState, type VisibleSessionListPaneState } from '@/hooks/session/useVisibleSessionListPaneState';
import { useSessionListLayoutChoice } from '@/hooks/session/sessionListLayoutIntent';
import { buildSessionListCollapseContextKey } from '@/sync/domains/session/listing/sessionListCollapseState';
import { sync } from '@/sync/sync';
import { useSessionDraftCollectionObservation } from '@/components/sessions/drafts/useSessionDraftCollectionObservation';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { runRefreshDiagnosticAction } from '@/utils/system/userInteractionDiagnostics';
import { SyncPerformanceReactProfiler } from '@/components/ui/performance/SyncPerformanceReactProfiler';
import {
    normalizeSessionListSurfaceOwnership,
    isSessionListKindSwitchAvailable,
    SESSION_LIST_SURFACE_OWNER_SIDEBAR,
    type SessionListSurfaceOwnership,
} from './surface/sessionListSurfaceOwnership';
import { SessionListSelectionStoreProvider } from './selection/SessionListSelectionContext';
import { SessionListOrganizeModeProvider, useSessionListOrganizeMode } from './organize/SessionListOrganizeMode';
import { SessionListOrganizeBar } from './organize/SessionListOrganizeBar';
import { SessionListStagedMoveDock, SessionListStagedMoveProvider } from './keyboardMove/SessionListStagedMoveDock';
import { SessionListSelectionActionBarHost } from './selection/SessionListSelectionActionBar';
import { KeyboardAwareScreen } from '@/components/ui/keyboardAvoidance/KeyboardAwareScreen';
import { SessionSectionDraftContext, useSessionSectionDraftController } from '@/components/sessions/organization/useSessionSectionDraft';
import {
    readRetainedSessionListPaneState,
    releaseRetainedSessionListPaneState,
    retainSessionListPaneState,
    setRetainedSessionListPaneQueryMembershipActive,
    setRetainedSessionListPaneReferenceCorpusActive,
} from './sessionListPaneRetention';
import { SessionListRowFactsProvider } from './sessionListRowFacts';
import { BoardsInboxBoundary } from '@/components/boards/BoardsInboxBoundary';
import { SessionListSurfaceDataActiveProvider } from './surface/sessionListSurfaceDataActive';
import { getMyWorkKindOptions, supportsMyWorkSources, widenToAllAccessible, type SessionListViewContext } from './search/sessionListViewFilters';
import type { SessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { hasSessionListHomeSelectionGap } from './sessionListViewEmptyStateModel';
import {
    registerSessionListRouteRemovalRelease,
    type SessionListRouteRemovalNavigation,
} from './sessionListRouteRetention';

const SESSION_LIST_END_REACHED_THRESHOLD_RATIO = 0.4;

type SessionListScrollNearEndEvent = Readonly<{
    nativeEvent?: Readonly<{
        contentOffset?: Readonly<{ y?: number }>;
        contentSize?: Readonly<{ height?: number }>;
        layoutMeasurement?: Readonly<{ height?: number }>;
    }>;
}>;

function isSessionListScrollNearEnd(event: SessionListScrollNearEndEvent): boolean {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent ?? {};
    const offsetY = typeof contentOffset?.y === 'number' ? contentOffset.y : 0;
    const contentHeight = typeof contentSize?.height === 'number' ? contentSize.height : 0;
    const viewportHeight = typeof layoutMeasurement?.height === 'number' ? layoutMeasurement.height : 0;
    if (contentHeight <= 0 || viewportHeight <= 0) return false;

    const thresholdPx = Math.max(1, viewportHeight * SESSION_LIST_END_REACHED_THRESHOLD_RATIO);
    return offsetY + viewportHeight >= contentHeight - thresholdPx;
}

function buildSessionListViewRetentionKey(params: Readonly<{
    storageKind: SessionListStorageFilter;
    sourceScopeKey: string;
    viewContextKey: string;
    corpusStorage: SessionListCorpusStorage;
}>): string {
    return buildSessionListRetentionKey(
        params.storageKind,
        JSON.stringify([
            params.sourceScopeKey,
            'context',
            params.viewContextKey,
            'corpus',
            params.corpusStorage,
        ]),
    );
}

export function SessionsList(props: Readonly<{
    fixedShow?: SessionListFilterV1['show'][number];
    storageKind?: SessionListStorageFilter;
    corpusStorage?: SessionListCorpusStorage;
    pathname?: string;
    surfaceOwnership?: Partial<SessionListSurfaceOwnership>;
    viewContext?: SessionListViewContext;
    releaseRetentionOnRouteRemoval?: boolean;
}>) {
    return <SessionsListView {...props} />;
}

export function SessionsListView(props: Readonly<{
    fixedShow?: SessionListFilterV1['show'][number];
    storageKind?: SessionListStorageFilter;
    corpusStorage?: SessionListCorpusStorage;
    paneState?: VisibleSessionListPaneState;
    pathname?: string;
    surfaceOwnership?: Partial<SessionListSurfaceOwnership>;
    viewContext?: SessionListViewContext;
    releaseRetentionOnRouteRemoval?: boolean;
}>) {
    const corpusStorage = props.corpusStorage ?? 'active';
    const filterController = useSessionListViewFilterController(corpusStorage, props.viewContext, props.fixedShow);

    return (
        <SessionsListViewWithFilterController
            {...props}
            corpusStorage={corpusStorage}
            filterController={filterController}
        />
    );
}

export function SessionsListViewWithFilterController(props: Readonly<{
    storageKind?: SessionListStorageFilter;
    corpusStorage: SessionListCorpusStorage;
    filterController: SessionListViewFilterController;
    paneState?: VisibleSessionListPaneState;
    pathname?: string;
    surfaceOwnership?: Partial<SessionListSurfaceOwnership>;
    releaseRetentionOnRouteRemoval?: boolean;
    /** The column's destinations and Bots: under the list's title, above its grouped work. */
    leading?: React.ReactNode;
    /**
     * A first-run body that stands in for the rows (owner 1208 #08): the list keeps its title row and the column's
     * own rows above it, so an empty column still reads as My work.
     */
    emptyBody?: React.ReactNode;
    /** The phone's first-run body draws its own frame when the list is empty. */
    firstRunBody?: React.ReactNode;
}>) {
    const attentionInteraction = useSessionListAttentionInteractionOwner();
    React.useEffect(() => {
        if (isLaunchUsable()) {
            fireAndForget(preloadEnrichedMarkdownRuntime(), { tag: 'SessionsList.preloadEnrichedMarkdownRuntime' });
            return;
        }
        let cancelled = false;
        fireAndForget(
            whenLaunchUsable().then(() => {
                if (cancelled) return;
                return preloadEnrichedMarkdownRuntime();
            }),
            { tag: 'SessionsList.preloadEnrichedMarkdownRuntime' },
        );
        return () => {
            cancelled = true;
        };
    }, []);

    const filterController = props.filterController;
    const corpusStorage = props.corpusStorage;
    const storageKind = filterController.sourceAvailable ? filterController.displayFilters.source : 'persisted';
    if (props.paneState) {
        return (
            <SessionListAttentionInteractionContext.Provider value={attentionInteraction}>
            <SessionsListViewContent
                storageKind={storageKind}
                corpusStorage={corpusStorage}
                filterController={filterController}
                paneState={props.paneState}
                pathname={props.pathname}
                surfaceOwnership={props.surfaceOwnership}
                leading={props.leading}
                emptyBody={props.emptyBody}
                firstRunBody={props.firstRunBody}
            />
            </SessionListAttentionInteractionContext.Provider>
        );
    }

    return (
        <SessionListAttentionInteractionContext.Provider value={attentionInteraction}>
        <SessionsListViewWithResolvedPaneState
            storageKind={storageKind}
            corpusStorage={corpusStorage}
            filterController={filterController}
            pathname={props.pathname}
            surfaceOwnership={props.surfaceOwnership}
            releaseRetentionOnRouteRemoval={props.releaseRetentionOnRouteRemoval}
            leading={props.leading}
            emptyBody={props.emptyBody}
        />
        </SessionListAttentionInteractionContext.Provider>
    );
}

function SessionsListViewWithResolvedPaneState(props: Readonly<{
    storageKind: SessionListStorageFilter;
    corpusStorage: SessionListCorpusStorage;
    filterController: SessionListViewFilterController;
    pathname?: string;
    surfaceOwnership?: Partial<SessionListSurfaceOwnership>;
    releaseRetentionOnRouteRemoval?: boolean;
    leading?: React.ReactNode;
    emptyBody?: React.ReactNode;
}>) {
    const attentionInteraction = React.useContext(SessionListAttentionInteractionContext);
    const attentionInteractionHeld = useSessionListAttentionInteractionHeld(attentionInteraction);
    const surfaceOwnership = normalizeSessionListSurfaceOwnership(props.surfaceOwnership);
    const sourceScopeKey = props.filterController.retentionScopeKey;
    const layout = useSessionListLayoutChoice();
    const collapseContextKey = buildSessionListCollapseContextKey(props.filterController, layout);
    const retentionIdentity = React.useMemo(() => ({
        storageKind: props.storageKind,
        pathname: props.pathname,
        sourceScopeKey,
    }), [props.pathname, props.storageKind, sourceScopeKey]);
    const paneState = useVisibleSessionListPaneState(props.storageKind, {
        collapseContextKey,
        pathname: props.pathname,
        sessionListSurfaceDataActive: surfaceOwnership.dataActive,
        attentionInteractionHeld: surfaceOwnership.interactive && attentionInteractionHeld,
        queryHomes: props.filterController.pagingHomes,
        organizationFilterHomes: props.filterController.homeOptions,
        emptyQuerySelectionComplete: props.filterController.emptyQuerySelectionComplete,
        corpusStorage: props.corpusStorage,
        workFilter: props.filterController.displayFilters,
        workKindOptions: getMyWorkKindOptions(props.filterController),
        discoverAvailableKinds: isSessionListKindSwitchAvailable(surfaceOwnership, props.filterController.fixedShow),
        spaceMembership: props.filterController.spaceMembership,
        filterControlsRequired: props.filterController.filterControlsRequired,
    });
    React.useEffect(() => {
        if (!surfaceOwnership.dataActive) return;
        retainSessionListPaneState({
            storageKind: props.storageKind,
            pathname: props.pathname,
            sourceScopeKey,
            paneState,
            queryMembershipActive: true,
            referenceCorpusActive: surfaceOwnership.interactive,
            surfaceOwnership,
            selectedServerIds: props.filterController.queryHomes.map((home) => home.serverId),
        });
    }, [paneState, props.filterController.queryHomes, props.pathname, props.storageKind, sourceScopeKey, surfaceOwnership]);
    React.useEffect(() => {
        setRetainedSessionListPaneQueryMembershipActive(retentionIdentity, surfaceOwnership.dataActive);
        return () => setRetainedSessionListPaneQueryMembershipActive(retentionIdentity, false);
    }, [retentionIdentity, surfaceOwnership.dataActive]);
    React.useEffect(() => {
        setRetainedSessionListPaneReferenceCorpusActive(retentionIdentity, surfaceOwnership.interactive);
        return () => setRetainedSessionListPaneReferenceCorpusActive(retentionIdentity, false);
    }, [retentionIdentity, surfaceOwnership.interactive]);
    const renderedPaneState = surfaceOwnership.dataActive
        ? paneState
        : readRetainedSessionListPaneState(retentionIdentity)?.paneState ?? paneState;
    return (
        <>
            {props.releaseRetentionOnRouteRemoval ? (
                <SessionListRouteRetentionRelease
                    corpusStorage={props.corpusStorage}
                    retentionIdentity={retentionIdentity}
                    viewContextKey={props.filterController.viewContextKey}
                />
            ) : null}
            <SessionsListViewContent
                storageKind={props.storageKind}
                corpusStorage={props.corpusStorage}
                filterController={props.filterController}
                paneState={renderedPaneState}
                pathname={props.pathname}
                surfaceOwnership={surfaceOwnership}
                leading={props.leading}
                emptyBody={props.emptyBody}
            />
        </>
    );
}

function SessionListRouteRetentionRelease(props: Readonly<{
    corpusStorage: SessionListCorpusStorage;
    retentionIdentity: Readonly<{
        storageKind: SessionListStorageFilter;
        pathname?: string;
        sourceScopeKey: string;
    }>;
    viewContextKey: string;
}>) {
    const navigation = useNavigation() as SessionListRouteRemovalNavigation;
    const scrollRetentionKey = React.useMemo(
        () => buildSessionListViewRetentionKey({
            storageKind: props.retentionIdentity.storageKind,
            sourceScopeKey: props.retentionIdentity.sourceScopeKey,
            viewContextKey: props.viewContextKey,
            corpusStorage: props.corpusStorage,
        }),
        [props.corpusStorage, props.retentionIdentity, props.viewContextKey],
    );
    const [routeEntriesRef] = React.useState(() => ({
        current: new Map<string, Readonly<{
            paneIdentity: typeof props.retentionIdentity;
            scrollRetentionKey: string;
        }>>(),
    }));
    const routeEntryKey = JSON.stringify([
        props.retentionIdentity.storageKind,
        props.retentionIdentity.pathname ?? '/',
        props.retentionIdentity.sourceScopeKey,
        scrollRetentionKey,
    ]);
    routeEntriesRef.current.set(routeEntryKey, {
        paneIdentity: props.retentionIdentity,
        scrollRetentionKey,
    });

    React.useEffect(() => registerSessionListRouteRemovalRelease(navigation, () => {
        for (const entry of routeEntriesRef.current.values()) {
            releaseRetainedSessionListPaneState(entry.paneIdentity);
            releaseSessionListScrollRetention(entry.scrollRetentionKey);
        }
        routeEntriesRef.current.clear();
    }), [navigation]);

    return null;
}

type SessionsListViewContentProps = Readonly<{
    storageKind: SessionListStorageFilter;
    corpusStorage: SessionListCorpusStorage;
    filterController: SessionListViewFilterController;
    paneState: VisibleSessionListPaneState;
    pathname?: string;
    surfaceOwnership?: Partial<SessionListSurfaceOwnership>;
    leading?: React.ReactNode;
    emptyBody?: React.ReactNode;
    firstRunBody?: React.ReactNode;
}>;

function SessionsListViewContent(props: SessionsListViewContentProps) {
    const surfaceOwnership = normalizeSessionListSurfaceOwnership(props.surfaceOwnership);
    // A covered surface (a page pushed over it) stays mounted with its data demand withdrawn, so Back finds
    // the rows it left instead of mounting every one again.
    return (
        <VisibleSessionsListViewContent
            {...props}
            surfaceOwnership={surfaceOwnership}
        />
    );
}

const NO_MY_WORK_HOMES: readonly string[] = Object.freeze([]);
const MIXED_FIRST_ANSWER_PENDING = Object.freeze({ kind: 'initial_loading' } as const);

function SessionListExtensionDemand() {
    const scope = useActiveServerAccountScopeLifetime()?.scope ?? null;
    return <PluginSurfaceProjectionDemand accountScope={scope} sections={LIST_EXTENSION_PROJECTION_SECTIONS} />;
}

function VisibleSessionsListViewContent(
    props: Omit<SessionsListViewContentProps, 'surfaceOwnership'> & Readonly<{
        surfaceOwnership: SessionListSurfaceOwnership;
    }>,
) {
    const styles = sessionListStyles;
    const maxWidthStyle = useLayoutMaxWidthStyle();
    const show = props.filterController.displayFilters.show;
    const runsPresentation = props.filterController.fixedShow === 'runs';
    const contentContainerStyle = React.useMemo(
        () => [styles.contentContainer, runsPresentation ? null : maxWidthStyle],
        [maxWidthStyle, runsPresentation, styles.contentContainer],
    );
    const safeArea = useChromeSafeAreaInsets();
    const sourceScopeKey = props.filterController.retentionScopeKey;
    const surfaceOwnership = props.surfaceOwnership;
    // Drafts are the Account's own, so a first failed or pending launch shows here even before a first Session exists.
    const showDrafts = props.corpusStorage === 'active'
        && show.includes('sessions') && !props.filterController.filterControlsRequired;
    useSessionDraftCollectionObservation(surfaceOwnership.dataActive && showDrafts);
    const layout = useSessionListLayoutChoice();
    const surfaceDataActiveRef = React.useRef(surfaceOwnership.dataActive);
    const pageScrollDemandRef = React.useRef(false);
    const lastScrollOffsetYRef = React.useRef<number | null>(null);
    const scrollDragStartOffsetYRef = React.useRef<number | null>(null);
    surfaceDataActiveRef.current = surfaceOwnership.dataActive;
    React.useEffect(() => {
        if (!surfaceOwnership.dataActive) {
            pageScrollDemandRef.current = false;
            scrollDragStartOffsetYRef.current = null;
        }
    }, [surfaceOwnership.dataActive]);
    React.useEffect(() => () => {
        surfaceDataActiveRef.current = false;
    }, []);
    // Expo Router (Vaul/Radix) modals on web often install document-level scroll-lock listeners
    // that `preventDefault()` wheel/touch scroll, which breaks scrolling inside nested scroll views.
    // Stopping propagation here keeps the event within the sessions list subtree so native scrolling works.
    // It reads refs only, so the memoized list content keeps one handler for its lifetime.
    const handleStopScrollEventPropagationOnWeb = React.useCallback((event: { stopPropagation?: () => void } | null | undefined) => {
        if (Platform.OS !== 'web') return;
        if (surfaceDataActiveRef.current) pageScrollDemandRef.current = true;
        if (typeof event?.stopPropagation === 'function') event.stopPropagation();
    }, []);
    const [refreshingSessions, setRefreshingSessions] = React.useState(false);
    const refreshingSessionsRef = React.useRef(false);
    const mixedWork = supportsMyWorkSources(props.filterController);
    const { displayFilters, spaceMembership } = props.filterController;
    const savedFilter = spaceMembership?.filter;
    // A Space that only shows added Sessions has no Discussions or Reviews, as it has no Runs.
    const sourcesShown = mixedWork && spaceMembership?.membership.mode !== 'manual_only';
    const discussions = sourcesShown && canSessionListFilterIncludeKindV1(displayFilters, 'discussions')
        && (!savedFilter || canSessionListFilterIncludeKindV1(savedFilter, 'discussions'));
    const includeReviews = sourcesShown && canSessionListFilterIncludeKindV1(displayFilters, 'reviews')
        && (!savedFilter || canSessionListFilterIncludeKindV1(savedFilter, 'reviews'));
    const mixedDemand = discussions || includeReviews;
    const queryHomes = React.useMemo(() => mixedDemand ? props.filterController.queryHomes.map(home => home.serverId) : NO_MY_WORK_HOMES,
        [mixedDemand, props.filterController.queryHomes]);
    const { snapshots: sources, reviewRows, unboundHomes } = useMyWorkSources(queryHomes, {
        active: surfaceOwnership.dataActive, discussions, reviews: includeReviews,
    });
    const { discussions: discussionRows, reviews, conditionValueCounts } = useMyWorkSourceProjection({
        sources, reviews: reviewRows, unboundHomes, filters: displayFilters, savedFilter,
        counts: props.paneState.conditionValueCounts,
        countRequest: surfaceOwnership.dataActive ? props.paneState.conditionValueCountRequest : undefined,
    });
    const { visibleSessionListIndex: baseIndex, workflowRunWindow, addressedWorkflowRunWindows } = props.paneState;
    const joinedReviews = React.useMemo(() => projectMyWorkReviewLinks(baseIndex, reviews, workflowRunWindow, addressedWorkflowRunWindows),
        [baseIndex, reviews, workflowRunWindow, addressedWorkflowRunWindows]);
    const renderedPaneState = React.useMemo(() =>
        conditionValueCounts === props.paneState.conditionValueCounts
            ? props.paneState : { ...props.paneState, conditionValueCounts },
    [conditionValueCounts, props.paneState]);
    const showKindMarks = displayFilters.show.length > 1;
    const entries = React.useMemo(() => projectMyWorkSourceEntries({
        discussions: discussionRows, reviews: joinedReviews, showKindMarks,
    }), [discussionRows, joinedReviews, showKindMarks]);
    const { filters, defaultFilters, viewContext, includeInactive, resetFilters, setIncludeInactive } = props.filterController;
    const isDataActive = React.useCallback(() => surfaceDataActiveRef.current, []);
    const statuses = React.useMemo(() => projectMyWorkSourceStatuses({
        sources, unboundHomes,
        controller: { filters, defaultFilters, viewContext, includeInactive, resetFilters, setIncludeInactive },
        isDataActive,
    }), [sources, unboundHomes, filters, defaultFilters, viewContext, includeInactive, resetFilters, setIncludeInactive, isDataActive]);
    const mixedRows = React.useMemo(() => ({ entries, statuses }), [entries, statuses]);
    const hasMixedRows = mixedRows.entries.length > 0 || mixedRows.statuses.length > 0;
    // A mixed source's first answer, still pending over an empty list, is the list's own loading scene.
    const mixedFirstAnswerPending = !hasMixedRows && isMyWorkFirstAnswerPending(sources);
    const viewState = useSessionListViewStateFromPaneState(props.storageKind, renderedPaneState, props.filterController, {
        pathname: props.pathname,
        surfaceOwnership,
        projectOlderRows: props.filterController.corpusStorage === 'active',
        mixedWork: hasMixedRows ? mixedRows : undefined,
    });
    const nodes = viewState.nodes;
    const {
        measureNodeViewportOffset,
        nodeIds,
        onTreeScroll,
        onTreeViewportLayout,
        scrollToIndex,
        scrollToOffset,
    } = viewState;
    const retentionKey = React.useMemo(
        () => buildSessionListViewRetentionKey({
            storageKind: props.storageKind,
            sourceScopeKey,
            viewContextKey: props.filterController.viewContextKey,
            corpusStorage: props.corpusStorage,
        }),
        [props.corpusStorage, props.filterController.viewContextKey, props.storageKind, sourceScopeKey],
    );
    const scrollRetention = useSessionListScrollRetention({
        retentionKey,
        measureNodeViewportOffset,
        nodeIds,
        scrollToIndex,
        scrollToOffset,
        surfaceActive: surfaceOwnership.dataActive,
    });
    const paneCommands = useSessionListPaneCommands(props.paneState, props.filterController.displayFilters.show.includes('sessions'));
    const handleLoadMoreSessions = React.useCallback(() => {
        if (!surfaceDataActiveRef.current) return;
        fireAndForget(paneCommands.loadNext(), { tag: 'SessionsList.loadNext' });
    }, [paneCommands.loadNext]);
    const handleLoadMoreSessionsForViewport = React.useCallback(() => {
        // End callbacks also fire on mount, restoration and content changes.
        // One real scroll interaction can demand one page; programmatic scroll
        // events cannot drain unseen candidates. Explicit Load more stays direct.
        if (!pageScrollDemandRef.current) return;
        pageScrollDemandRef.current = false;
        handleLoadMoreSessions();
    }, [handleLoadMoreSessions]);
    const handleRefreshSessions = React.useCallback(async (retryFailedOperation = false) => {
        if (!surfaceDataActiveRef.current) return;
        if (refreshingSessionsRef.current) return;
        refreshingSessionsRef.current = true;
        setRefreshingSessions(true);
        try {
            await runRefreshDiagnosticAction(
                { action: 'pull_to_refresh', screen: 'session_list' },
                () => paneCommands.refresh(retryFailedOperation),
            );
        } finally {
            refreshingSessionsRef.current = false;
            setRefreshingSessions(false);
        }
    }, [paneCommands.refresh]);
    const handlePullToRefresh = React.useCallback(() => handleRefreshSessions(false), [handleRefreshSessions]);
    const handleRetrySessions = React.useCallback(() => handleRefreshSessions(true), [handleRefreshSessions]);
    const handleClearFilters = React.useCallback(() => {
        props.filterController.resetFilters();
    }, [props.filterController]);
    const handleBrowseAllAccessible = React.useCallback(() => {
        props.filterController.updateFilters(widenToAllAccessible);
    }, [props.filterController]);
    const handleShowInactive = React.useCallback(() => {
        props.filterController.setIncludeInactive(true);
    }, [props.filterController]);
    const handleTreeViewportLayout = React.useCallback((event: { nativeEvent?: { layout?: { height?: number } } }) => {
        onTreeViewportLayout(event);
        scrollRetention.handleLayout(event);
    }, [onTreeViewportLayout, scrollRetention]);
    const handleTreeScroll = React.useCallback((event: {
        nativeEvent?: {
            contentOffset?: { y?: number };
            contentSize?: { height?: number };
            layoutMeasurement?: { height?: number };
        };
    }) => {
        if (surfaceDataActiveRef.current) {
            sync.markSessionListScrollActivity();
        }
        scrollRetention.handleScroll(event);
        onTreeScroll(event);
        const offsetY = event.nativeEvent?.contentOffset?.y;
        const contentHeight = event.nativeEvent?.contentSize?.height ?? 0;
        const viewportHeight = event.nativeEvent?.layoutMeasurement?.height ?? 0;
        const dragStartOffsetY = scrollDragStartOffsetYRef.current;
        const isMovingAwayFromEnd = typeof offsetY === 'number'
            && ((dragStartOffsetY !== null && offsetY < dragStartOffsetY)
                || (offsetY <= 0 && contentHeight > viewportHeight));
        if (typeof offsetY === 'number') {
            lastScrollOffsetYRef.current = offsetY;
        }
        if (Platform.OS !== 'web' && !isMovingAwayFromEnd && isSessionListScrollNearEnd(event)) {
            handleLoadMoreSessionsForViewport();
        }
    }, [handleLoadMoreSessionsForViewport, onTreeScroll, scrollRetention]);
    const handleViewableItemsChanged = React.useCallback((info: Parameters<typeof viewState.onViewableItemsChanged>[0]) => {
        scrollRetention.handleViewableItemsChanged(info);
        viewState.onViewableItemsChanged(info);
    }, [scrollRetention, viewState.onViewableItemsChanged]);
    const handleNativeListScrollInteractionStart = React.useCallback(() => {
        if (Platform.OS !== 'web' && surfaceDataActiveRef.current) sync.markSessionListScrollActivity();
        scrollRetention.handleScrollInteractionStart();
        viewState.onNativeListScrollInteractionStart();
    }, [scrollRetention, viewState.onNativeListScrollInteractionStart]);
    const handleNativeListUserScrollStart = React.useCallback((event?: SessionListScrollNearEndEvent) => {
        if (surfaceDataActiveRef.current) {
            pageScrollDemandRef.current = true;
            const eventOffsetY = event?.nativeEvent?.contentOffset?.y;
            scrollDragStartOffsetYRef.current = typeof eventOffsetY === 'number'
                ? eventOffsetY
                : lastScrollOffsetYRef.current;
        }
        handleNativeListScrollInteractionStart();
    }, [handleNativeListScrollInteractionStart]);
    const nativeRefreshControl = React.useMemo(() => {
        if (Platform.OS === 'web') return undefined;
        return (
            <RefreshControl
                enabled={surfaceOwnership.dataActive}
                refreshing={surfaceOwnership.dataActive && refreshingSessions}
                onRefresh={surfaceOwnership.dataActive ? handlePullToRefresh : undefined}
            />
        );
    }, [handlePullToRefresh, refreshingSessions, surfaceOwnership.dataActive]);
    const queryVisibleSessionCount = viewState.visibleEntityCount;
    const activeSpace = props.filterController.activeSpace;
    const emptySpaceName = activeSpace && activeSpace.id !== getDefaultCollectionSpaceIdV1('sessionWork') ? activeSpace.name : null;
    const selectedHomeServerIds = React.useMemo(
        () => props.filterController.queryHomes.map((home) => home.serverId),
        [props.filterController.queryHomes],
    );
    const queryPresentationState = React.useMemo(() => {
        const sessionsPresentation = show.includes('sessions') || show.includes('runs') ? props.paneState.queryPresentation : undefined;
        // Sessions' own refusal or partial line keeps its words; otherwise a pending mixed source holds the loading scene.
        const presentation = mixedFirstAnswerPending && queryVisibleSessionCount === 0
            && sessionsPresentation?.kind !== 'error' && sessionsPresentation?.kind !== 'partial'
            ? MIXED_FIRST_ANSWER_PENDING : sessionsPresentation;
        if (!presentation) return undefined;
        return {
            presentation,
            visibleSessionCount: queryVisibleSessionCount,
            selectedHomeServerIds,
            filters: props.filterController.filters,
            defaults: props.filterController.defaultFilters,
            viewContext: props.filterController.viewContext,
            includeInactive: props.filterController.includeInactive,
            hasHiddenInactiveSessions: props.paneState.hasHiddenInactiveSessions,
            emptySpaceName: emptySpaceName,
            onRetry: handleRetrySessions,
            onLoadMore: handleLoadMoreSessions,
            onClearFilters: handleClearFilters,
            onBrowseAllAccessible: handleBrowseAllAccessible,
            onShowInactive: handleShowInactive,
        };
    }, [
        emptySpaceName,
        handleBrowseAllAccessible,
        handleClearFilters,
        handleLoadMoreSessions,
        handleRetrySessions,
        handleShowInactive,
        mixedFirstAnswerPending,
        props.filterController.defaultFilters,
        props.filterController.filters,
        props.filterController.includeInactive,
        selectedHomeServerIds,
        props.filterController.viewContext,
        props.paneState.queryPresentation,
        props.paneState.query?.active,
        props.paneState.hasHiddenInactiveSessions,
        queryVisibleSessionCount,
        show,
    ]);
    const { theme } = useUnistyles();
    const coordinatorFilterActive = props.filterController.filters.coordinator === 'coordinator';
    const filterChips = React.useMemo(
        () => buildSessionListActiveFilterChips(
            props.filterController,
            coordinatorFilterActive ? <Icon name="tree-structure" size={14} color={theme.colors.text.secondary} /> : null,
        ),
        [coordinatorFilterActive, props.filterController, theme.colors.text.secondary],
    );
    const filterSummaryLabel = isSessionListWorkFilterDefault(props.filterController) ? null : readSessionListWorkFilterSummary(props.filterController);
    const filterSummary = React.useMemo(
        () => filterSummaryLabel
            ? { label: filterSummaryLabel, onReset: props.filterController.resetFilters }
            : undefined,
        [filterSummaryLabel, props.filterController.resetFilters],
    );

    const showReachabilityLine = props.emptyBody == null && queryVisibleSessionCount > 0
        && !hasSessionListHomeSelectionGap(queryPresentationState?.presentation);
    const reachabilityLine = React.useMemo(() => (
        showReachabilityLine ? (
            <HomeReachabilityGate variant="line" relevantServerIds={queryPresentationState?.selectedHomeServerIds}>
                {null}
            </HomeReachabilityGate>
        ) : null
    ), [queryPresentationState?.selectedHomeServerIds, showReachabilityLine]);
    const scrollsLeading = surfaceOwnership.ownerKey === SESSION_LIST_SURFACE_OWNER_SIDEBAR;
    const listLeading = React.useMemo(() => !scrollsLeading ? undefined : (
        <>{props.leading}{reachabilityLine}</>
    ), [props.leading, reachabilityLine, scrollsLeading]);

    const presented = useLayoutPresentationActive();
    // Only work itself takes the place of the first run. A source that failed to answer does not hide it.
    const hasWork = queryVisibleSessionCount > 0 || mixedRows.entries.length > 0;
    const firstRunTabDecided = presented && Boolean(props.firstRunBody) && hasWork;
    useArrivalOnAnotherPage(firstRunTabDecided);
    useMarkLaunchDestinationBodyMounted(firstRunTabDecided);
    const firstRunPending = isMyWorkFirstAnswerPending(sources)
        || [...unboundHomes.values()].some(home => home.kind === 'resolving');
    if (props.firstRunBody && !hasWork && !firstRunPending) {
        return <>{props.firstRunBody}</>;
    }

    return (
        <SessionSectionDraftContext.Provider value={viewState.sectionDraftController}>
        <SessionListSelectionStoreProvider store={viewState.sessionListSelectionStore}>
        <SessionListOrganizeModeProvider>
        <SessionListStagedMoveProvider handleRowKey={viewState.stagedMove.handleRowKey}>
            {surfaceOwnership.dataActive && show.includes('sessions') ? <SessionListExtensionDemand /> : null}
            <SessionListViewportDemandPublisher {...viewState.viewportDemand} />
            {viewState.actionCommands}
        <KeyboardAwareScreen
            testID="sessions-list-keyboard-frame"
            mode="form"
            style={styles.container}
            {...(viewState.keyboardZoneProps as Record<string, unknown>)}
        >
            <SessionListTitleChrome
                searchChrome={viewState.searchChrome}
                filterSummary={filterSummary}
                filterChips={filterChips}
                presentation={runsPresentation ? 'runs' : 'sessions'}
            >
            <View
                ref={viewState.treeViewportRef as React.Ref<View>}
                testID="session-list-content"
                onLayout={handleTreeViewportLayout}
                style={contentContainerStyle}
            >
                {scrollsLeading ? null : <>{props.leading}{reachabilityLine}</>}
                <SessionListSurfaceDataActiveProvider dataActive={surfaceOwnership.dataActive}>
                <SessionListRowFactsProvider value={viewState.rowFacts}>
                <BoardsInboxBoundary boards={viewState.pinnedBoards}>
                <SyncPerformanceReactProfiler id="sessions.list.virtualized">
                    <SessionListVirtualizedContent
                        listRef={viewState.virtualizedListRef}
                        leading={listLeading}
                        emptyBody={hasMixedRows || mixedFirstAnswerPending ? undefined : props.emptyBody}
                        nodes={nodes}
                        rowDensity={viewState.rowDensity}
                        rowHeight={viewState.rowHeight}
                        safeAreaBottom={safeArea.bottom}
                        renderItem={viewState.renderVirtualizedItem}
                        rowExtraData={viewState.virtualizedRowExtraData}
                        filteredNoResultsMessage={hasMixedRows ? undefined : viewState.filteredNoResultsMessage}
                        queryPresentationState={queryPresentationState}
                        viewContext={props.filterController.viewContext}
                        onScroll={handleTreeScroll}
                        onScrollBeginDrag={handleNativeListUserScrollStart}
                        onScrollEndDrag={viewState.onNativeListScrollInteractionEnd}
                        onMomentumScrollBegin={handleNativeListScrollInteractionStart}
                        onMomentumScrollEnd={viewState.onNativeListScrollInteractionEnd}
                        onEndReached={surfaceOwnership.dataActive && props.emptyBody == null ? handleLoadMoreSessionsForViewport : undefined}
                        nativeRefreshControl={nativeRefreshControl}
                        onViewableItemsChanged={handleViewableItemsChanged}
                        viewabilityConfig={viewState.viewabilityConfig}
                        onLayout={handleTreeViewportLayout}
                        initialScrollOffset={scrollRetention.initialScrollOffset}
                        onContentSizeChange={viewState.onTreeContentSizeChange}
                        onRegisterTreeRowBounds={viewState.onRegisterTreeRowBounds}
                        onUnregisterTreeRowBounds={viewState.onUnregisterTreeRowBounds}
                        onStopScrollEventPropagationOnWeb={handleStopScrollEventPropagationOnWeb}
                        showDrafts={showDrafts}
                        showReminders={props.emptyBody == null && props.filterController.displayFilters.show.includes('sessions')}
                        layout={layout}
                    />
                </SyncPerformanceReactProfiler>
                </BoardsInboxBoundary>
                </SessionListRowFactsProvider>
                </SessionListSurfaceDataActiveProvider>
                <SessionListDropOverlay
                    active={viewState.dropOverlayActive}
                    shared={viewState.dropOverlayShared}
                    testID="session-list-drop-overlay"
                />
                <SessionListStagedMoveDock runtime={viewState.entityDragDrop.runtime} view={viewState.stagedMove.view} />
                <SessionListSelectionActionBarHost
                    targetsByKey={viewState.sessionListSelectionTargetsByKey}
                    bulkActionContext={viewState.sessionListBulkActionContext}
                    tagsEnabled={viewState.tagsEnabled}
                    onRequestMoveToFolder={viewState.onRequestBulkMoveToFolder}
                />
            </View>
            </SessionListTitleChrome>
        </KeyboardAwareScreen>
        </SessionListStagedMoveProvider>
        </SessionListOrganizeModeProvider>
        </SessionListSelectionStoreProvider>
        </SessionSectionDraftContext.Provider>
    );
}

/**
 * The list's head over its rows (`children`): the search chrome normally (on a column, the shared column header the
 * rows scroll under), the Organize bar while a phone list is organizing.
 */
function SessionListTitleChrome(props: Readonly<{
    searchChrome: React.ComponentProps<typeof SessionListSearchChrome>;
    filterSummary: React.ComponentProps<typeof SessionListSearchChrome>['filterSummary'];
    filterChips: React.ComponentProps<typeof SessionListSearchChrome>['filterChips'];
    presentation: React.ComponentProps<typeof SessionListSearchChrome>['presentation'];
    children: React.ReactNode;
}>) {
    const organize = useSessionListOrganizeMode();
    const sectionDraft = useSessionSectionDraftController();
    // One element type either way: entering or leaving Organize never remounts the rows under the head.
    const organizeBar = organize.active ? <SessionListOrganizeBar onDone={organize.exit} onNewSection={sectionDraft?.openNew} /> : null;
    return <SessionListSearchChrome {...props.searchChrome} filterSummary={props.filterSummary} filterChips={props.filterChips}
        presentation={props.presentation} organizeBar={organizeBar}>{props.children}</SessionListSearchChrome>;
}
