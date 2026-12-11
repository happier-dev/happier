import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => [],
}));

const virtualizedListState = vi.hoisted(() => ({
    current: null as null | { props: Record<string, any> },
}));
// The Account-scope lifetime owner is a storage boundary here: it answers with one current lifetime
// whenever a caller asks for it, so the draft observer's demand is what the list decides.
const draftLifetime = vi.hoisted(() => ({
    scope: { serverId: 'home-a', accountId: 'account-a' },
    current: null as null | { scope: { serverId: string; accountId: string }; isCurrent: () => boolean },
}));

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'android' }, {
        RefreshControl: (props: Record<string, unknown>) => React.createElement('RefreshControl', props),
    });
});

vi.mock('./sessionListVirtualizedContent', () => ({
    SessionListVirtualizedContent: (props: Record<string, any>) => {
        virtualizedListState.current = { props };
        return React.createElement('MockSessionListVirtualizedContent', props);
    },
}));

vi.mock('./useSessionListViewState', () => ({
    SessionListViewportDemandPublisher: () => null,
    useSessionListViewStateFromPaneState: () => ({
        actionCommands: null,
        dropOverlayActive: false,
        dropOverlayShared: {},
        entityDragDrop: { runtime: {} },
        filteredNoResultsMessage: undefined,
        keyboardZoneProps: {},
        measureNodeViewportOffset: () => null,
        nodeIds: [],
        nodes: [],
        onNativeListScrollInteractionEnd: () => {},
        onNativeListScrollInteractionStart: () => {},
        onRegisterTreeRowBounds: () => {},
        onRequestBulkMoveToFolder: () => {},
        onTreeContentSizeChange: () => {},
        onTreeScroll: () => {},
        onTreeViewportLayout: () => {},
        onUnregisterTreeRowBounds: () => {},
        onViewableItemsChanged: () => {},
        renderVirtualizedItem: () => null,
        rowDensity: 'default',
        rowFacts: {
            reachableSessionDisplayById: new Map(),
            reachableSessionDisplayByKey: new Map(),
            projectHeaderViewModelState: {
                projectHeaderViewModelByGroupKey: new Map(),
                scopeHintByLegacyWorkspaceKey: new Map(),
                projectDisplayByKey: new Map(),
                groupProjectByGroupKey: new Map(),
            },
            selection: { sessionId: null, serverId: null, unscopedSelectionIsUnique: true },
            agentSwitchingByServerId: {},
        },
        rowHeight: 56,
        scrollToIndex: () => {},
        scrollToOffset: () => {},
        searchChrome: {},
        sectionDraftController: {},
        sessionListBulkActionContext: {},
        sessionListSelectionStore: {},
        sessionListSelectionTargetsByKey: new Map(),
        stagedMove: { handleRowKey: () => {}, view: {} },
        tagsEnabled: false,
        treeViewportRef: { current: null },
        viewabilityConfig: {},
        viewportDemand: {},
        virtualizedListRef: { current: null },
        virtualizedRowExtraData: {},
        visibleEntityCount: 20,
    }),
}));

vi.mock('@/components/workflows/triggers/ScheduledWorkflowSection', () => ({
    ScheduledWorkflowGroup: () => null,
    useScheduledWorkflowRows: () => ({ available: false, status: 'ready', rows: [] }),
}));

vi.mock('./scroll/useSessionListScrollRetention', () => ({
    releaseSessionListScrollRetention: () => {},
    useSessionListScrollRetention: () => ({
        handleLayout: () => {},
        handleScroll: () => {},
        handleScrollInteractionStart: () => {},
        handleViewableItemsChanged: () => {},
        initialScrollOffset: 0,
    }),
}));

vi.mock('@/components/navigation/connectionStatus/HomeReachabilityGate', () => ({
    HomeReachabilityGate: () => null,
}));

vi.mock('@/components/ui/keyboardAvoidance/KeyboardAwareScreen', () => ({
    KeyboardAwareScreen: (props: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, props.children),
}));

vi.mock('./drag/SessionListDropOverlay', () => ({ SessionListDropOverlay: () => null }));
vi.mock('./keyboardMove/SessionListStagedMoveDock', () => ({
    SessionListStagedMoveDock: () => null,
    SessionListStagedMoveProvider: (props: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, props.children),
}));
vi.mock('./selection/SessionListSelectionContext', () => ({
    SessionListSelectionStoreProvider: (props: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, props.children),
}));
vi.mock('./organize/SessionListOrganizeMode', () => ({
    SessionListOrganizeModeProvider: (props: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, props.children),
    useSessionListOrganizeMode: () => ({ active: false, exit: () => {} }),
}));
vi.mock('./selection/SessionListSelectionActionBar', () => ({ SessionListSelectionActionBarHost: () => null }));
vi.mock('@/components/sessions/organization/useSessionSectionDraft', () => ({
    SessionSectionDraftContext: React.createContext(null),
    useSessionSectionDraftController: () => null,
}));
// The head draws the rows it heads (`children`); this cost contract reads only the rows.
vi.mock('./search/SessionListSearchChrome', () => ({ SessionListSearchChrome: (props: { children?: unknown }) => props.children ?? null }));
vi.mock('@/components/markdown/enriched/preloadEnrichedMarkdownRuntime', () => ({
    preloadEnrichedMarkdownRuntime: () => Promise.resolve(),
}));
vi.mock('@/sync/domains/state/storage', async importOriginal => ({
    ...(await importOriginal<typeof import('@/sync/domains/state/storage')>()),
    useActiveServerAccountScopeLifetime: (enabled: boolean) => {
        draftLifetime.current ??= { scope: draftLifetime.scope, isCurrent: () => true };
        return enabled ? draftLifetime.current : null;
    },
}));
vi.mock('@/hooks/session/sessionListLayoutIntent', () => ({
    useSessionListLayoutChoice: () => 'recent_activity',
}));
vi.mock('@/sync/sync', () => ({
    sync: {
        fetchMoreSessions: vi.fn(async () => undefined),
        refreshSessions: vi.fn(async () => undefined),
        markSessionListScrollActivity: vi.fn(),
        observeSessionDraftCollection: vi.fn(() => () => {}),
    },
}));

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { sync } from '@/sync/sync';
import { SessionsListViewWithFilterController } from './SessionsList';

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function makeFilterController(show: 'all' | 'sessions' | 'runs' = 'all') {
    const baseFilter = {
        show,
        source: 'persisted' as const,
        startedBy: ['you', 'triggers', 'agents'] as const,
        scope: 'mine' as const,
        agents: { include: [], exclude: [] },
        projects: { include: [], exclude: [] },
        tags: { include: [], exclude: [] },
        audiences: { include: [], exclude: [] },
    };
    return {
        sourceAvailable: false,
        corpusStorage: 'active' as const,
        displayFilters: baseFilter,
        filters: baseFilter,
        defaultFilters: { ...baseFilter, show: 'all' as const },
        retentionScopeKey: 'scope:home',
        viewContextKey: 'global',
        viewContext: { kind: 'global' as const },
        queryHomes: [{ serverId: 'home-a' }],
        pagingHomes: [{ serverId: 'home-a' }],
        emptyQuerySelectionComplete: false,
        filterControlsRequired: false,
        includeInactive: false,
        activeSpace: null,
        spaceMembership: undefined,
        resetFilters: () => {},
        updateFilters: () => {},
        setIncludeInactive: () => {},
    } as any;
}

describe('SessionsList Home scroll & refresh request cost contracts', () => {
    afterEach(() => {
        virtualizedListState.current = null;
        standardCleanup();
        vi.clearAllMocks();
    });

    it('10 pull-to-refresh swipes on an already-loaded Home Sessions list fire 0 redundant workflow-storage reads', async () => {
        const queryRefresh = vi.fn(async () => undefined);
        const queryRetry = vi.fn(async () => undefined);
        const queryLoadNext = vi.fn(async () => undefined);
        const workflowRetry = vi.fn();
        const workflowLoadMore = vi.fn();

        const paneState = {
            summary: { sessionsReady: true, sessionCount: 20 },
            visibleSessionListIndex: [],
            hasHiddenInactiveSessions: false,
            folderFeatureEnabledServerIds: [],
            showLoading: false,
            showEmptyState: false,
            query: {
                active: true,
                statesByServerId: {},
                byServerId: {},
                source: [],
                coverageComplete: true,
                loadNext: queryLoadNext,
                refresh: queryRefresh,
                retry: queryRetry,
            },
            workflowRunWindow: {
                accountLifetime: null,
                serverId: 'home-a',
                status: 'loaded' as const,
                failure: null,
                rows: [],
                runIds: [],
                knownAt: 1,
                hasMore: false,
                loadingMore: false,
                loadMoreFailed: false,
                retry: workflowRetry,
                loadMore: workflowLoadMore,
            },
        } as any;

        const screen = await renderScreen(
            <SessionsListViewWithFilterController
                storageKind="persisted"
                corpusStorage="active"
                filterController={makeFilterController('all')}
                paneState={paneState}
                surfaceOwnership={{ visible: true, interactive: true, dataActive: true }}
            />,
        );
        try {
            const refreshControl = virtualizedListState.current?.props?.nativeRefreshControl;
            expect(refreshControl?.props?.onRefresh).toBeTypeOf('function');

            // Simulate 10 native RefreshControl callbacks (including RN passing an event argument).
            for (let i = 0; i < 10; i++) {
                await act(async () => {
                    await refreshControl.props.onRefresh({ nativeEvent: {} });
                });
            }

            // Passing a synthetic event object must invoke query.refresh(), NOT query.retry().
            expect(queryRetry).toHaveBeenCalledTimes(0);
            expect(queryRefresh).toHaveBeenCalledTimes(10);
            // Push-maintained, already-loaded workflowRunWindow must NOT fire 10 redundant workflow-storage calls.
            expect(workflowRetry).toHaveBeenCalledTimes(0);
            expect(workflowLoadMore).toHaveBeenCalledTimes(0);
        } finally {
            await screen.unmount();
        }
    });

    it('still retries workflowRunWindow on pull-to-refresh when workflow runs failed or show === runs', async () => {
        const workflowRetry = vi.fn();
        const queryRefresh = vi.fn(async () => undefined);
        const makePane = (status: 'loaded' | 'failed') => ({
            summary: { sessionsReady: true, sessionCount: 20 },
            visibleSessionListIndex: [],
            hasHiddenInactiveSessions: false,
            folderFeatureEnabledServerIds: [],
            showLoading: false,
            showEmptyState: false,
            query: {
                active: true,
                statesByServerId: {},
                byServerId: {},
                source: [],
                coverageComplete: true,
                loadNext: vi.fn(async () => undefined),
                refresh: queryRefresh,
                retry: vi.fn(async () => undefined),
            },
            workflowRunWindow: {
                accountLifetime: null,
                serverId: 'home-a',
                status,
                failure: status === 'failed' ? { title: 'err' } : null,
                rows: [],
                runIds: [],
                knownAt: null,
                hasMore: false,
                loadingMore: false,
                loadMoreFailed: false,
                retry: workflowRetry,
                loadMore: vi.fn(),
            },
        }) as any;

        const screen = await renderScreen(
            <SessionsListViewWithFilterController
                storageKind="persisted"
                corpusStorage="active"
                filterController={makeFilterController('all')}
                paneState={makePane('failed')}
                surfaceOwnership={{ visible: true, interactive: true, dataActive: true }}
            />,
        );
        try {
            await act(async () => {
                await virtualizedListState.current?.props?.nativeRefreshControl?.props?.onRefresh?.();
            });
            expect(workflowRetry).toHaveBeenCalledTimes(1);
        } finally {
            await screen.unmount();
        }

        workflowRetry.mockClear();
        const runsScreen = await renderScreen(
            <SessionsListViewWithFilterController
                storageKind="persisted"
                corpusStorage="active"
                filterController={makeFilterController('runs')}
                paneState={makePane('loaded')}
                surfaceOwnership={{ visible: true, interactive: true, dataActive: true }}
            />,
        );
        try {
            await act(async () => {
                await virtualizedListState.current?.props?.nativeRefreshControl?.props?.onRefresh?.();
            });
            expect(workflowRetry).toHaveBeenCalledTimes(1);
        } finally {
            await runsScreen.unmount();
        }
    });

    it('10 upward scroll drags near the bottom or at top-of-list fire 0 pagination sessions/query or workflow-storage calls', async () => {
        const queryLoadNext = vi.fn(async () => undefined);
        const workflowLoadMore = vi.fn();
        const paneState = {
            summary: { sessionsReady: true, sessionCount: 20 },
            visibleSessionListIndex: [],
            hasHiddenInactiveSessions: false,
            folderFeatureEnabledServerIds: [],
            showLoading: false,
            showEmptyState: false,
            query: {
                active: true,
                statesByServerId: {},
                byServerId: {},
                source: [],
                coverageComplete: false,
                loadNext: queryLoadNext,
                refresh: vi.fn(async () => undefined),
                retry: vi.fn(async () => undefined),
            },
            workflowRunWindow: {
                accountLifetime: null,
                serverId: 'home-a',
                status: 'loaded' as const,
                failure: null,
                rows: [],
                runIds: [],
                knownAt: 1,
                hasMore: true,
                loadingMore: false,
                loadMoreFailed: false,
                retry: vi.fn(),
                loadMore: workflowLoadMore,
            },
        } as any;

        const screen = await renderScreen(
            <SessionsListViewWithFilterController
                storageKind="persisted"
                corpusStorage="active"
                filterController={makeFilterController('all')}
                paneState={paneState}
                surfaceOwnership={{ visible: true, interactive: true, dataActive: true }}
            />,
        );
        try {
            const listProps = () => virtualizedListState.current?.props;
            // Establish current offset near bottom (y = 780, contentHeight = 1000, viewportHeight = 240).
            await act(async () => {
                listProps()?.onScroll?.({
                    nativeEvent: {
                        contentOffset: { y: 780 },
                        contentSize: { height: 1000 },
                        layoutMeasurement: { height: 240 },
                    },
                });
            });
            expect(queryLoadNext).toHaveBeenCalledTimes(0);

            // 10 upward drags moving AWAY from the bottom (y decreasing from 780 -> 720 -> ...): must fire 0 load-more calls.
            for (let i = 0; i < 10; i++) {
                await act(async () => {
                    listProps()?.onScrollBeginDrag?.();
                    listProps()?.onScroll?.({
                        nativeEvent: {
                            contentOffset: { y: 780 - (i + 1) * 5 },
                            contentSize: { height: 1000 },
                            layoutMeasurement: { height: 240 },
                        },
                    });
                });
            }
            expect(queryLoadNext).toHaveBeenCalledTimes(0);
            expect(workflowLoadMore).toHaveBeenCalledTimes(0);

            // An advancing downward drag near the bottom DOES demand exactly 1 page.
            await act(async () => {
                listProps()?.onScrollBeginDrag?.();
                listProps()?.onScroll?.({
                    nativeEvent: {
                        contentOffset: { y: 775 },
                        contentSize: { height: 1000 },
                        layoutMeasurement: { height: 240 },
                    },
                });
            });
            expect(queryLoadNext).toHaveBeenCalledTimes(1);
            expect(workflowLoadMore).toHaveBeenCalledTimes(1);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps the Drafts section and its observer for an Account with no Sessions yet, under the empty body', async () => {
        const emptyPane = {
            summary: { sessionsReady: true, sessionCount: 0 },
            visibleSessionListIndex: [],
            hasHiddenInactiveSessions: false,
            folderFeatureEnabledServerIds: [],
            showLoading: false,
            showEmptyState: true,
            query: undefined,
            workflowRunWindow: undefined,
        } as any;
        const emptyBody = React.createElement('EmptyBody');
        const screen = await renderScreen(
            <SessionsListViewWithFilterController
                storageKind="persisted"
                corpusStorage="active"
                filterController={makeFilterController('all')}
                paneState={emptyPane}
                emptyBody={emptyBody}
                surfaceOwnership={{ visible: true, interactive: true, dataActive: true }}
            />,
        );
        try {
            const listProps = virtualizedListState.current?.props;
            expect(listProps?.emptyBody).toBe(emptyBody);
            expect(listProps?.showDrafts).toBe(true);
            expect(sync.observeSessionDraftCollection).toHaveBeenCalledWith(draftLifetime.scope);
            // Upcoming work and the Sessions-only affordances still wait for a first Session.
            expect(listProps?.showReminders).toBe(false);
            expect(listProps?.scheduledSection).toBeUndefined();
            expect(listProps?.onEndReached).toBeUndefined();
        } finally {
            await screen.unmount();
        }
    });
});
