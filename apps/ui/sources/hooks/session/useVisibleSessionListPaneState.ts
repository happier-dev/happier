import * as React from 'react';
import type { SessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import type { EntityListFilterResultV1 } from '@happier-dev/protocol/collections/filter/entityListFilterV1';
import type { CollectionConditionValueCountRequest, CollectionConditionValueCounts } from '@happier-dev/plugin-ui/components';

import { useSettlingHomeServerId } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { useVisibleSessionListSummaryState } from './useVisibleSessionListSummaryState';
import { useVisibleSessionListViewState, type VisibleSessionListViewState, type VisibleSessionListViewStateOptions } from './useVisibleSessionListViewState';
import type { SessionListStorageFilter } from '@/sync/domains/session/sessionStorageKind';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { sync } from '@/sync/sync';
import type { VisibleSessionListSourceStateOptions } from './useVisibleSessionListSourceState';
import {
    resolveSessionListQueryPresentation,
    type SessionListQueryPresentation,
} from '@/sync/domains/session/listing/sessionListIndexPresentation';

export type VisibleSessionListPaneState = Readonly<{
    summary: Readonly<{
        sessionsReady: boolean;
        sessionCount: number;
    }>;
    visibleSessionListIndex: ReadonlyArray<SessionListIndexItem> | null;
    sessionTags?: VisibleSessionListViewState['sessionTags'];
    filterResult?: EntityListFilterResultV1;
    conditionValueCounts?: CollectionConditionValueCounts;
    conditionValueCountRequest?: CollectionConditionValueCountRequest;
    availableKinds?: VisibleSessionListViewState['availableKinds'];
    onConditionValueCountRequest?: (request: CollectionConditionValueCountRequest | null) => void;
    filterMatchedEntityIds?: ReadonlySet<string>;
    filterAttentionSupplementEntityIds?: ReadonlySet<string>;
    hasHiddenInactiveSessions: boolean;
    folderProjection?: VisibleSessionListViewState['folderProjection'];
    organizationListViewState?: VisibleSessionListViewState['organizationListViewState'];
    workspaceRefs?: VisibleSessionListViewState['workspaceRefs'];
    organizationProjectionsByServerId?: VisibleSessionListViewState['organizationProjectionsByServerId'];
    folderFeatureEnabledServerIds: VisibleSessionListViewState['folderFeatureEnabledServerIds'];
    showLoading: boolean;
    showEmptyState: boolean;
    query?: VisibleSessionListViewState['query'];
    queryPresentation?: SessionListQueryPresentation;
    workflowRunWindow?: VisibleSessionListViewState['workflowRunWindow'];
    addressedWorkflowRunWindows?: VisibleSessionListViewState['addressedWorkflowRunWindows'];
    loadMoreWorkflowRunHomes?: VisibleSessionListViewState['loadMoreWorkflowRunHomes'];
    retryWorkflowRunHomes?: VisibleSessionListViewState['retryWorkflowRunHomes'];
}>;

export type VisibleSessionListPaneStateOptions = Readonly<{
    layout?: VisibleSessionListViewStateOptions['layout'];
    collapseContextKey?: string;
    pathname?: string;
    retainedPathname?: string | null;
    retainedVisibleSessionListIndex?: ReadonlyArray<SessionListIndexItem> | null;
    /** The empty-library decision this pane last settled on, retained while it was covered. */
    retainedEmptyState?: boolean;
    sessionListSurfaceDataActive?: boolean;
    attentionInteractionHeld?: boolean;
    supplementalNeedsYouSessionKeys?: ReadonlySet<string>;
    includeNeedsYouEverywhere?: boolean;
    fixedTeam?: VisibleSessionListViewStateOptions['fixedTeam'];
    queryHomes?: VisibleSessionListSourceStateOptions['queryHomes'];
    organizationFilterHomes?: VisibleSessionListViewStateOptions['organizationFilterHomes'];
    emptyQuerySelectionComplete?: boolean;
    corpusStorage?: 'active' | 'archived';
    workFilter?: SessionListFilterV1;
    discoverAvailableKinds?: boolean;
    workKindOptions?: VisibleSessionListViewStateOptions['workKindOptions'];
    spaceMembership?: VisibleSessionListViewStateOptions['spaceMembership'];
    /** The filter controller keeps search and narrowing recovery on the mounted list. */
    filterControlsRequired?: boolean;
    /** The opened Bots leaf uses ordinary rows/query paging with Bot-only, inactive-inclusive presentation. */
    botsRoster?: true;
    /** A query-owned pane needs only its admitted query corpus. */
    queryOnly?: true;
}>;

/** Both Sessions presenters advance and recover their admitted sources here. */
export function useSessionListPaneCommands(
    pane: Pick<VisibleSessionListPaneState, 'query' | 'workflowRunWindow' | 'loadMoreWorkflowRunHomes' | 'retryWorkflowRunHomes'>,
    sessionsEnabled: boolean,
) {
    const { query, workflowRunWindow: runs, loadMoreWorkflowRunHomes, retryWorkflowRunHomes } = pane;
    const canContinueRuns = runs?.hasMore === true && !runs.loadingMore && !runs.loadMoreFailed;
    const loadNext = React.useCallback(async () => {
        const runsRead = Promise.all([
            canContinueRuns ? runs.loadMore() : undefined,
            loadMoreWorkflowRunHomes?.(),
        ]).then(results => results.find(result => result !== undefined));
        if (!sessionsEnabled) return await runsRead;
        if (query?.active) return await query.loadNext() ?? await runsRead;
        await sync.fetchMoreSessions();
        return await runsRead;
    }, [canContinueRuns, loadMoreWorkflowRunHomes, query, runs, sessionsEnabled]);
    const refresh = React.useCallback(async (failedOnly: boolean) => {
        const runsRead = Promise.all([
            retryWorkflowRunHomes?.(),
            runs?.loadMoreFailed ? runs.loadMore()
                : runs && (runs.status === 'failed' || !sessionsEnabled && !failedOnly) ? runs.retry() : undefined,
        ]).then(results => results.find(result => result !== undefined));
        if (!sessionsEnabled) return await runsRead;
        if (query?.active) return await (failedOnly ? query.retry() : query.refresh()) ?? await runsRead;
        await sync.refreshSessions();
        return await runsRead;
    }, [query, retryWorkflowRunHomes, runs, sessionsEnabled]);
    return { loadNext, refresh, canContinue: canContinueRuns || loadMoreWorkflowRunHomes !== undefined || (sessionsEnabled && query?.hasContinuation === true) };
}

function countVisibleSessions(index: ReadonlyArray<SessionListIndexItem> | null): number {
    if (!index) return 0;
    let count = 0;
    for (const item of index) {
        if (item.type === 'session' || item.type === 'workflow_run') {
            count += 1;
        }
    }
    return count;
}

export function useVisibleSessionListPaneState(
    storageFilter: SessionListStorageFilter = 'all',
    options: VisibleSessionListPaneStateOptions = {},
): VisibleSessionListPaneState {
    // This pane already owns the retained projection/subscription. The editor supplies
    // demand, never rows; a closed/hidden value list adds no fact work or reads.
    const [conditionValueCountRequest, setConditionValueCountRequest] = React.useState<CollectionConditionValueCountRequest | null>(null);
    const activeCountRequest = options.sessionListSurfaceDataActive === false ? undefined : conditionValueCountRequest ?? undefined;
    const { summary: ordinarySummary } = useVisibleSessionListSummaryState(
        storageFilter, options.sessionListSurfaceDataActive !== false && !options.queryOnly,
    );
    const { visibleSessionListIndex, folderProjection, organizationListViewState, workspaceRefs, organizationProjectionsByServerId, sessionTags, filterResult: localFilterResult, conditionValueCounts, availableKinds, filterMatchedEntityIds, filterAttentionSupplementEntityIds, hasHiddenInactiveSessions, folderFeatureEnabledServerIds, query, workflowRunWindow, workflowRunCoverage, addressedWorkflowRunWindows, loadMoreWorkflowRunHomes, retryWorkflowRunHomes } = useVisibleSessionListViewState(storageFilter, {
        layout: options.layout,
        conditionValueCountRequest: activeCountRequest,
        collapseContextKey: options.collapseContextKey,
        pathname: options.pathname,
        retainedPathname: options.retainedPathname,
        retainedVisibleSessionListIndex: options.retainedVisibleSessionListIndex,
        sessionListSurfaceDataActive: options.sessionListSurfaceDataActive,
        attentionInteractionHeld: options.attentionInteractionHeld,
        supplementalNeedsYouSessionKeys: options.supplementalNeedsYouSessionKeys,
        includeNeedsYouEverywhere: options.includeNeedsYouEverywhere,
        fixedTeam: options.fixedTeam,
        queryHomes: options.queryHomes,
        organizationFilterHomes: options.organizationFilterHomes,
        emptyQuerySelectionComplete: options.emptyQuerySelectionComplete,
        corpusStorage: options.corpusStorage,
        workFilter: options.workFilter,
        discoverAvailableKinds: options.discoverAvailableKinds,
        workKindOptions: options.workKindOptions,
        spaceMembership: options.spaceMembership,
        botsRoster: options.botsRoster,
    });
    const visibleSessionCount = React.useMemo(
        () => countVisibleSessions(visibleSessionListIndex),
        [visibleSessionListIndex],
    );
    const settlingHomeServerId = useSettlingHomeServerId();
    const queryPresentation = React.useMemo<SessionListQueryPresentation | undefined>(() => {
        if (query?.active === true || workflowRunWindow !== undefined || workflowRunCoverage !== undefined) {
            return resolveSessionListQueryPresentation({
                selectedServerIds: (options.queryHomes ?? []).map((home) => home.serverId),
                statesByServerId: query?.statesByServerId ?? {},
                coverageComplete: query?.active === true ? query.coverageComplete : ordinarySummary.sessionsReady,
                retainedRowCount: visibleSessionCount,
                sessionsEnabled: options.botsRoster === true || (options.workFilter?.show.includes('sessions') ?? true),
                workflowRunWindow,
                workflowRunCoverage,
                settlingHomeServerId,
            });
        }
        return hasHiddenInactiveSessions && ordinarySummary.sessionsReady
            ? { kind: 'ready', complete: true }
            : undefined;
    }, [hasHiddenInactiveSessions, settlingHomeServerId, options.botsRoster, options.queryHomes, options.workFilter?.show, ordinarySummary.sessionsReady, query, visibleSessionCount, workflowRunWindow, workflowRunCoverage]);
    const summary = React.useMemo(() => queryPresentation
        ? {
            sessionsReady: queryPresentation.kind !== 'initial_loading',
            sessionCount: visibleSessionCount,
        }
        : ordinarySummary, [ordinarySummary, queryPresentation, visibleSessionCount]);
    const queryActive = queryPresentation !== undefined;
    const filterResult = React.useMemo<EntityListFilterResultV1>(() => {
        if (!queryPresentation || queryPresentation.kind === 'ready' && queryPresentation.complete) return localFilterResult;
        if (localFilterResult.coverage === 'unavailable') return localFilterResult;
        const coverage = queryPresentation.kind === 'initial_loading'
            || queryPresentation.kind === 'error' && !queryPresentation.retainedRows ? 'unavailable' : 'partial';
        return localFilterResult.coverage === coverage ? localFilterResult : { ...localFilterResult, coverage };
    }, [localFilterResult, queryPresentation]);

    // An empty library is decided when the result settles: no query, or a ready, complete one. While the same
    // unnarrowed query re-resolves or retries and still has no rows, the pane keeps that settled decision instead
    // of trading Home for an empty list on every revalidation (QA-NATIVE F9: on an empty Account the phone tab
    // flipped Home → list → Home, and Back from Settings crashed Android mid-flip). Rows or narrowing decide at once.
    const filterControlsRequired = options.filterControlsRequired !== false || hasHiddenInactiveSessions;
    const emptyDecided = summary.sessionsReady && visibleSessionCount === 0 && (!queryActive
        || !filterControlsRequired && queryPresentation?.kind === 'ready' && queryPresentation.complete);
    const emptySettles = !queryActive || queryPresentation?.kind === 'ready' && queryPresentation.complete
        || visibleSessionCount > 0 || filterControlsRequired;
    const [settledEmpty, setSettledEmpty] = React.useState(() => emptySettles ? emptyDecided : options.retainedEmptyState ?? emptyDecided);
    if (emptySettles && settledEmpty !== emptyDecided) setSettledEmpty(emptyDecided);
    const showEmptyState = emptySettles ? emptyDecided : settledEmpty;

    return React.useMemo(() => ({
        summary,
        visibleSessionListIndex,
        sessionTags,
        filterResult,
        conditionValueCounts,
        conditionValueCountRequest: activeCountRequest,
        availableKinds,
        onConditionValueCountRequest: setConditionValueCountRequest,
        filterMatchedEntityIds,
        filterAttentionSupplementEntityIds,
        hasHiddenInactiveSessions,
        folderProjection,
        organizationListViewState,
        workspaceRefs,
        organizationProjectionsByServerId,
        folderFeatureEnabledServerIds,
        // Query loading stays inside the mounted canonical list so search focus,
        // filters, and virtualizer identity survive query changes.
        showLoading: !queryActive && !summary.sessionsReady,
        // A complete, unnarrowed query zero is also an empty library. Pending,
        // incomplete and narrowed results keep the list and its recovery controls,
        // unless this pane already settled as an empty library (above).
        showEmptyState,
        query,
        queryPresentation,
        workflowRunWindow,
        addressedWorkflowRunWindows,
        loadMoreWorkflowRunHomes,
        retryWorkflowRunHomes,
    }), [activeCountRequest, addressedWorkflowRunWindows, availableKinds, conditionValueCounts, filterResult, filterMatchedEntityIds, filterAttentionSupplementEntityIds, folderFeatureEnabledServerIds, folderProjection, hasHiddenInactiveSessions, loadMoreWorkflowRunHomes, organizationListViewState, organizationProjectionsByServerId, query, queryActive, queryPresentation, retryWorkflowRunHomes, sessionTags, showEmptyState, summary, visibleSessionListIndex, workflowRunWindow, workspaceRefs]);
}
