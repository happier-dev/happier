import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';
import { CollectionCellText, HostCollection as Collection, resolveHappierCollectionTreeShown, useHappierCollection, type HappierCollectionKey, type HostCollectionProps } from '@happier-dev/plugin-ui';
import { HAPPIER_COLLECTION_LIST_METRICS } from '@happier-dev/plugin-ui/presentation';
import { CollectionSessionsGroupingSchema } from '@happier-dev/protocol/account/settings/accountSettings';

import { useOpenUnscopedExternalSessionsBrowse } from '@/components/appShell/destinations/useCompactAppDestinations';
import { useDestinationPageTitle } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useIsFocused, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { normalizeCredentialScopeServerId } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { createWorkflowRunListRowRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { formatElapsedDuration } from '@/components/machines/durationWords';
import { MainScreenHeader } from '@/components/navigation/shell/MainScreenHeader';
import { useSessionListViewFilterController } from '@/components/sessions/shell/search/useSessionListViewFilterController';
import { useSessionListSpaceChrome } from '@/components/sessions/shell/search/useSessionListSpaceChrome';
import { useSessionListBranches } from '@/components/sessions/shell/useSessionListBranches';
import { describeSessionRowReportsAttention, SessionRowProgressChip } from '@/components/sessions/shell/row/SessionRowReportsChip';
import { useSessionListFoldCommands } from '@/components/sessions/shell/useSessionListFoldCommands';
import { buildSessionListProjectHeaderViewModels } from '@/components/sessions/shell/sessionListProjectHeaderViewModels';
import { filterSessionListItemsForHeaderControls } from '@/components/sessions/shell/sessionListFilters';
import { readSessionListEndedDurationMs, readSessionListScmFacts } from '@/components/sessions/shell/sessionListRowViewModels';
import { sessionTagKey } from '@/components/sessions/shell/sessionTagUtils';
import { resolveSessionListViewEmptyState } from '@/components/sessions/shell/sessionListViewEmptyStateModel';
import { useSessionListSearchTextByKey } from '@/components/sessions/shell/useSessionListSearchTextByKey';
import { SessionListSurfaceDataActiveProvider, useSessionListSurfaceDataActiveSignal } from '@/components/sessions/shell/surface/sessionListSurfaceDataActive';
import { ActionListSection } from '@/components/ui/lists/ActionListSection';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PageContentColumn } from '@/components/ui/lists/PageContentColumn';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { CollectionColumnsMenuButton, collectionColumnsMenuColumns, useCollectionColumnsFit } from '@/components/ui/lists/collection/CollectionColumnsMenu';
import { useSessionsCollectionDisplayOptions } from '@/components/ui/lists/collection/useCollectionDisplayOptions';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { useTabBarNewSessionPress } from '@/components/ui/navigation/TabBarNewSessionButton';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { useSessionListPaneCommands, useVisibleSessionListPaneState } from '@/hooks/session/useVisibleSessionListPaneState';
import { registerSessionListScopeActionOwner, type SessionListScopeActionController } from '@/sync/ops/actions/scopeActionFamily';
import { isSessionSectionGroupKey } from '@/sync/domains/session/organization/sections';
import { buildSessionListIndexNodeId, type SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { useProjectAccountOrganizations } from '@/sync/domains/workspaces/projectAccountRows';
import { useAccountInventoryDemand, useActiveServerAccountScopeLifetime, useWorkspaceRefs } from '@/sync/store/hooks';
import { useSessionProjectScmSummarySelection } from '@/sync/store/scmHooks';
import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t, usePreferredLanguage } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { WorkflowRunRowMark } from '@/components/workflows/presentation/WorkflowRunRowMark';
import { formatWorkflowRunDisplayName, resolveWorkflowRunDisplayName } from '@/components/workflows/presentation/workflowRunDisplayName';
import { readSessionListStartedByV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';

import { useSessionsLibraryRowItem, useSessionsLibraryRows, type SessionsLibraryRow } from './sessionsLibraryRows';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { toStoredSessionListFilter } from '../shell/search/storedSessionListFilter';
import { composeSessionsLibraryScene, readSessionsLibraryNarrowing, type SessionsLibraryTab } from './sessionsLibraryState';
import { SESSIONS_LIBRARY_VIEW, useSessionsLibraryCoverage } from './useSessionsLibraryCoverage';
import { formatSessionPath } from '@/utils/sessions/formatPathRelativeToHome';
import { SessionsLibraryUsage } from './SessionsLibraryUsage';
import { SessionsLibraryResource, SessionsLibraryResourceViewport, useSessionsLibraryResourceSort } from './SessionsLibraryResources';
import { SessionsLibraryAge, SessionsLibraryGlyph, SessionsLibraryLeadStatus, SessionsLibraryMachine, SessionsLibraryStarterName, SessionsLibraryStatus, readSessionsLibraryEngine, SessionsLibraryFolderGlyph } from './SessionsLibraryCells';

const COLLECTION_ID = 'happier.sessions';
const RESOURCE_FIELDS = ['cpu', 'memory'] as const;
const EMPTY = Object.freeze([]);
const NO_TAG_SELECTION = { include: EMPTY, exclude: EMPTY };
const NO_ORGANIZATION = Object.freeze({});
const passThroughPageScroller = (children: React.ReactNode) => children;
const rowKey = (row: SessionsLibraryRow) => row.key;
const parentKey = (row: SessionsLibraryRow) => row.parentKey;
const treeLevel = (row: SessionsLibraryRow) => row.treeLevel;
const groupKey = (row: SessionsLibraryRow) => row.groupKey;
const byUpdated = (left: SessionsLibraryRow, right: SessionsLibraryRow, direction: 'ascending' | 'descending' = 'descending') => {
    if (left.item.type === 'header') return right.item.type === 'header' ? 0 : -1;
    if (right.item.type === 'header') return 1;
    if (!left.sortActivityAt || !right.sortActivityAt) return Number(!left.sortActivityAt) - Number(!right.sortActivityAt);
    return direction === 'ascending' ? left.sortActivityAt - right.sortActivityAt : right.sortActivityAt - left.sortActivityAt;
};

function SessionsLibraryScm({ row, field }: Readonly<{ row: SessionsLibraryRow; field: 'pullRequest' | 'changes' }>) {
    const gate = useSessionListSurfaceDataActiveSignal();
    const snapshotValue = useSessionProjectScmSummarySelection(
        row.session?.id ?? null, row.item.serverId, snapshot => {
            const facts = readSessionListScmFacts(snapshot, row.session?.metadata?.branch, field === 'pullRequest', field === 'changes');
            if (field === 'pullRequest') return facts?.pullRequestNumber ? `#${facts.pullRequestNumber}` : null;
            return facts?.changedFiles ? t('detailsSurface.history.filesChanged', { count: facts.changedFiles }) : null;
        },
        gate,
    );
    return snapshotValue === null ? null : <CollectionCellText>{snapshotValue}</CollectionCellText>;
}

export function SessionsLibrary() {
    const title = t('tabs.sessions');
    useDestinationPageTitle(title);
    const language = usePreferredLanguage();
    const phone = useDeviceType() === 'phone';
    const [tab, setTab] = React.useState<SessionsLibraryTab>('active');
    const focused = useIsFocused();
    const presented = useLayoutPresentationActive();
    const interactive = focused && presented;
    const corpusStorage = tab === 'archived' ? 'archived' : 'active';
    const filters = useSessionListViewFilterController(corpusStorage, SESSIONS_LIBRARY_VIEW);
    const display = useSessionsCollectionDisplayOptions();
    const viewerHomeIds = React.useMemo(() => presented && filters.viewerAccountIdByServerId
        ? [...filters.viewerAccountIdByServerId.keys()] : EMPTY, [presented, filters.viewerAccountIdByServerId]);
    const homeLifetimes = useServerCredentialAccountScopeBindings(viewerHomeIds);
    const pane = useVisibleSessionListPaneState('all', {
        corpusStorage,
        layout: 'projects',
        workFilter: filters.displayFilters,
        queryHomes: filters.pagingHomes,
        organizationFilterHomes: filters.homeOptions,
        emptyQuerySelectionComplete: filters.emptyQuerySelectionComplete,
        sessionListSurfaceDataActive: presented,
        queryOnly: true,
    });
    const commands = useSessionListPaneCommands(pane, true);
    const items = pane.visibleSessionListIndex ?? EMPTY;
    const searchQuery = filters.filters.searchQuery;
    const searching = searchQuery.trim().length > 0;
    const searchText = useSessionListSearchTextByKey(items, presented && searching, undefined, pane);
    const searchedItems = React.useMemo(() => searching ? filterSessionListItemsForHeaderControls(items, {
        ...searchText, searchQuery, selectedTagIds: NO_TAG_SELECTION,
    }) : items, [items, searchQuery, searchText, searching]);
    useAccountInventoryDemand(['projectRows'], presented);
    const workspaceRefs = useWorkspaceRefs(presented);
    const projectOrganizations = useProjectAccountOrganizations(presented);
    const projectHeaders = React.useMemo(() => buildSessionListProjectHeaderViewModels({
        listItems: items,
        workspaceRefs,
        projectOrganizations,
    }), [items, workspaceRefs, projectOrganizations]);
    const grouped = display.groupBy !== 'none';
    const narrowed = filters.isSpaceModified || searching;
    const pruneForLibraryFilters = searching || (filters.isSpaceModified && !sameStrictJsonValue(
        toStoredSessionListFilter({ ...filters.filters, show: filters.defaultFilters.show }), toStoredSessionListFilter(filters.defaultFilters),
    ));
    const runWindow = pane.workflowRunWindow;
    const addressedRunWindows = pane.addressedWorkflowRunWindows;
    const runsByHome = React.useMemo(() => {
        const windows = new Map([...addressedRunWindows ?? []].map(([serverId, { lifetime, rows }]) =>
            [serverId, { scope: lifetime.scope, rows: new Map(rows.map(run => [run.id, run])) }] as const));
        if (runWindow?.accountLifetime) {
            windows.set(normalizeCredentialScopeServerId(runWindow.serverId), {
                scope: runWindow.accountLifetime.scope, rows: new Map(runWindow.rows.map(run => [run.id, run])),
            });
        }
        return windows;
    }, [addressedRunWindows, runWindow?.accountLifetime, runWindow?.rows, runWindow?.serverId]);
    const runOf = React.useCallback((item: SessionListIndexItem) => item.type === 'workflow_run'
        ? runsByHome.get(normalizeCredentialScopeServerId(item.serverId))?.rows.get(item.runId) : undefined, [runsByHome]);
    const readRunUpdatedAt = React.useCallback((item: Extract<SessionListIndexItem, { type: 'workflow_run' }>) =>
        runOf(item)?.updatedAt, [runOf]);
    const projection = useSessionsLibraryRows(
        searchedItems,
        presented ? filters.displayFilters.homeServerIds : undefined,
        tab === 'active',
        projectHeaders,
        pane.folderProjection, grouped, pruneForLibraryFilters, readRunUpdatedAt,
    );
    const branches = useSessionListBranches(presented ? items : null, filters.viewerAccountIdByServerId, presented ? projection.parentKeysByRow : undefined);
    const groups = React.useMemo(() => display.groupBy === 'none' ? undefined : {
        axis: projection.groups, groupOf: groupKey, retainEmpty: !pruneForLibraryFilters && tab !== 'active',
    }, [display.groupBy, projection.groups, pruneForLibraryFilters, tab]);
    // CPU and Memory sort on the readings delivered when the person sorts (lab r3b `t-sorthelp`); arrivals never reorder.
    const { readings: resourceReadings, order, sort } = useSessionsLibraryResourceSort(
        filters.viewerAccountIdByServerId, byUpdated, !phone,
    );
    const router = useRouter();
    const navigateToSession = useNavigateToSession();
    const runTitle = React.useCallback((item: SessionListIndexItem) => {
        const run = runOf(item);
        return formatWorkflowRunDisplayName(resolveWorkflowRunDisplayName(run?.metadata), run?.summary?.state);
    }, [runOf]);
    const open = React.useCallback((key: string | null) => {
        if (key === null) return;
        const row = projection.rowsByKey.get(key);
        if (!row || row.item.type === 'header') return;
        if (row.item.type === 'session') {
            void navigateToSession(row.item.sessionId, { serverId: row.item.serverId });
        } else {
            const window = runsByHome.get(normalizeCredentialScopeServerId(row.item.serverId));
            const run = window?.rows.get(row.item.runId);
            if (window && run) router.push(createWorkflowRunListRowRoute(run, row.item.serverId, window.scope.accountId));
        }
    }, [navigateToSession, projection.rowsByKey, router, runsByHome]);
    const model = useHappierCollection({
        items: projection.rows,
        keyOf: rowKey,
        parentKey,
        branches,
        groups,
        order,
        openKey: null,
        onOpenChange: open,
    });
    const anatomy = React.useMemo((): HostCollectionProps<SessionsLibraryRow>['anatomy'] => {
        const titleOf = (row: SessionsLibraryRow) => row.item.type === 'header' ? row.item.title : row.session ? getSessionName(row.session, row.item.serverId, { snapshotOnly: true })
            : row.item.type === 'workflow_run' ? runTitle(row.item)
            : t('sessionsList.sessionFallbackLabel');
        const reportsNeedYou = (row: SessionsLibraryRow) => row.item.type === 'workflow_run' && branches.collapsed[row.key]
            ? row.item.reportsNeedYou : undefined;
        const date = (timestamp: number | undefined) => timestamp ? formatWithCachedDateTimeFormatter(timestamp, undefined, { dateStyle: 'short' }) : null;
        return {
        title: titleOf,
        accessibilityLabel: row => {
            const title = titleOf(row);
            const attention = describeSessionRowReportsAttention(reportsNeedYou(row));
            return attention ? `${title}. ${attention}` : title;
        },
        // Only folder headings become rows here (Sections and Projects are groups), so a heading row is a folder.
        glyph: row => {
            if (row.session) return <SessionsLibraryGlyph session={row.session} serverId={row.item.serverId ?? null} />;
            if (row.item.type === 'header') return <SessionsLibraryFolderGlyph />;
            if (row.item.type !== 'workflow_run') return null;
            return <WorkflowRunRowMark serverId={row.item.serverId} scope={runsByHome.get(normalizeCredentialScopeServerId(row.item.serverId))?.scope ?? null}
                originSessionId={runOf(row.item)?.summary?.origin.originSessionId}
                dataActive={presented} size={HAPPIER_COLLECTION_LIST_METRICS.rowGlyph} />;
        },
        columnTitles: { title: t('sessionsList.library.session') },
        byline: row => row.session?.metadata?.path ? formatSessionPath(row.session.metadata.path, row.session.metadata.homeDir ?? undefined)
            : row.session ? <SessionsLibraryStatus session={row.session} labelOnly /> : null,
        titleSuffix: row => {
            if (row.session) return <SessionsLibraryLeadStatus session={row.session} occurrenceId={row.key} />;
            const needsYou = reportsNeedYou(row);
            return needsYou ? <SessionRowProgressChip sessionId={row.key} progress={null} reportsNeedYou={needsYou} /> : null;
        },
        testID: row => `sessions-library-row:${row.key}`,
        treeLevel,
        fields: [
            { key: 'status', title: t('sessionsList.filtersStatus'), minWidth: 96, priority: 5, render: row => row.session
                ? <SessionsLibraryStatus session={row.session} testID={`sessions-library-status-${row.key}`} /> : null },
            { key: 'project', title: t('sessionsList.library.project'), minWidth: 100, priority: 4, render: row => row.projectTitle },
            { key: 'machine', title: t('sessionsList.library.machine'), minWidth: 100, priority: 2, render: row => row.session && row.item.serverId
                ? <SessionsLibraryMachine serverId={row.item.serverId} machineId={row.session.metadata?.machineId ?? undefined}
                    host={row.session.metadata?.host ?? undefined} /> : null },
            { key: 'startedBy', title: t('sessionsList.library.startedBy'), minWidth: 100, priority: 2, render: row => {
                if (!row.session || !row.item.serverId) return null;
                const starter = readSessionListStartedByV1({ origin: row.session.origin ?? undefined, ownerAccountId: row.session.ownerAccountId ?? undefined,
                    viewerAccountId: filters.viewerAccountIdByServerId?.get(row.item.serverId) });
                if (starter === 'other_account' && row.session.ownerAccountId) {
                    return <SessionsLibraryStarterName lifetime={homeLifetimes.get(row.item.serverId) ?? null}
                        accountId={row.session.ownerAccountId} />;
                }
                return starter ? t(`sessionsList.library.starter.${starter}`) : null;
            } },
            { key: 'updated', title: t('sessionsList.library.updated'), minWidth: 72, priority: 3, align: 'end', sortable: true,
                render: row => row.sortActivityAt ? <SessionsLibraryAge at={row.sortActivityAt} /> : null },
            { key: 'engine', title: t('sessionsList.library.engineAndModel'), minWidth: 110, priority: 1, defaultHidden: true,
                render: row => row.session ? readSessionsLibraryEngine(row.session) : null },
            { key: 'branch', title: t('sessionsList.library.branch'), minWidth: 100, priority: 1, defaultHidden: true, render: row => row.session?.metadata?.branch },
            { key: 'pullRequest', title: t('sessionsList.library.pullRequest'), minWidth: 95, priority: 1, defaultHidden: true, visibleOnly: true,
                render: row => <SessionsLibraryScm row={row} field="pullRequest" /> },
            { key: 'changes', title: t('sessionsList.library.changes'), minWidth: 80, priority: 1, defaultHidden: true, visibleOnly: true,
                render: row => <SessionsLibraryScm row={row} field="changes" /> },
            { key: 'duration', title: t('sessionsList.library.duration'), minWidth: 80, priority: 1, defaultHidden: true, render: row => {
                if (row.session) {
                    const elapsed = readSessionListEndedDurationMs(row.session);
                    return elapsed === null ? null : formatElapsedDuration(elapsed);
                }
                const summary = runOf(row.item)?.summary;
                return summary?.finishedAt ? formatElapsedDuration(Date.parse(summary.finishedAt) - Date.parse(summary.createdAt)) : null;
            } },
            { key: 'tags', title: t('sessionsList.library.tags'), minWidth: 100, priority: 1, defaultHidden: true, render: row => {
                if (!row.session || !row.item.serverId) return null;
                const tags = pane.sessionTags?.[sessionTagKey(row.item.serverId, row.session.id)];
                return tags?.map(tag => tag.display.status === 'available' ? tag.display.value : t('common.unavailable')).join(', ');
            } },
            { key: 'created', title: t('sessionsList.library.created'), minWidth: 95, priority: 1, defaultHidden: true, render: row => date(row.session?.createdAt) },
            ...(!grouped ? [{ key: 'folder', title: t('sessionsList.library.folder'), minWidth: 140, priority: 1, defaultHidden: true,
                render: (row: SessionsLibraryRow) => {
                    const path = row.folder?.path.map(segment => segment.title).join(' / ');
                    return path ? <CollectionCellText ellipsizeMode="middle">
                        {row.folder?.withLead ? t('sessionsList.library.folderWithLead', { path }) : path}
                    </CollectionCellText> : null;
                } }] : []),
            { key: 'usage', title: t('sessionsList.library.usage'), subtitle: t('session.rightPanel.resources.columnSoFar'), minWidth: 155, align: 'end', priority: 1, defaultHidden: true, visibleOnly: true, render: row => {
                const { serverId } = row.item;
                const accountId = serverId ? filters.viewerAccountIdByServerId?.get(serverId) : undefined;
                return row.item.type === 'session' && serverId && accountId ? <SessionsLibraryUsage
                    key={row.key + ':' + accountId} serverId={serverId} accountId={accountId} sessionId={row.item.sessionId} /> : null;
            } },
            // Opt-in, like Usage: only fitted cells in view read the Machine (plan Session Resources F3).
            ...RESOURCE_FIELDS.map(metric => ({ key: metric, title: t(`machineProcesses.columns.${metric}`),
                subtitle: t('session.rightPanel.resources.columnNow'), minWidth: metric === 'cpu' ? 64 : 88,
                align: 'end' as const, priority: metric === 'cpu' ? 6 : 1, defaultHidden: true, visibleOnly: true, sortable: true,
                sortHelp: t('session.rightPanel.resources.sortHelp'), render: (row: SessionsLibraryRow) => row.item.type === 'session' && row.item.serverId
                    ? <SessionsLibraryResource rowKey={row.key} serverId={row.item.serverId} sessionId={row.item.sessionId} metric={metric}
                        readings={resourceReadings} /> : null })),
        ],
        };
    }, [branches.collapsed, presented, filters.viewerAccountIdByServerId, grouped, homeLifetimes, language, pane.sessionTags, resourceReadings, runOf, runsByHome, runTitle]);
    const foldBranches = React.useMemo(() => {
        const tree = model.tree;
        if (!tree) return undefined;
        const items = searchedItems.filter(item => {
            const key = buildSessionListIndexNodeId(item);
            return (tree.get(key)?.childCount ?? 0) > 0 && resolveHappierCollectionTreeShown(tree, model.openBranches, key);
        });
        return { ...branches, items, title: (item: SessionListIndexItem) =>
            item.type === 'session' ? branches.title(item) : runTitle(item) };
    }, [branches, model.openBranches, model.tree, runTitle, searchedItems]);
    useSessionListFoldCommands({ branches: foldBranches, collapseContextKey: filters.retentionScopeKey, active: interactive });
    const columnsFit = useCollectionColumnsFit();
    const resourceColumnsFitted = presented && !phone && RESOURCE_FIELDS.some(metric => columnsFit.fit?.fittedIds?.includes(metric));
    const rowsByKey = projection.rowsByKey;
    const rowsByKeyRef = React.useRef(rowsByKey);
    rowsByKeyRef.current = rowsByKey;
    const renderResourceViewport = React.useCallback((keys: readonly HappierCollectionKey[]) => {
        const currentRows = rowsByKeyRef.current;
        const sessions = keys.flatMap(rowKey => {
            const item = currentRows.get(rowKey)?.item;
            return item?.type === 'session' && item.serverId ? [{ rowKey, serverId: item.serverId, sessionId: item.sessionId }] : [];
        });
        return <SessionsLibraryResourceViewport sessions={sessions} />;
    }, []);
    const menuColumns = React.useMemo(() => collectionColumnsMenuColumns(
        { id: 'title', title: anatomy.columnTitles.title }, anatomy.fields ?? [],
    ), [anatomy]);
    const visibleWorkCount = React.useMemo(() => projection.rows.filter(row => row.item.type !== 'header').length,
        [projection.rows]);
    const { filterResult: paneFilterResult } = pane;
    const tabFilterResult = React.useMemo(() => {
        if (!paneFilterResult || paneFilterResult.matchedCount === visibleWorkCount) return paneFilterResult;
        return { ...paneFilterResult, matchedCount: visibleWorkCount };
    }, [paneFilterResult, visibleWorkCount]);
    const spaceDropRef = React.useRef(null);
    const chrome = useSessionListSpaceChrome({
        controller: filters,
        organizationProjectionsByServerId: pane.organizationProjectionsByServerId ?? NO_ORGANIZATION,
        spaceDropRef,
        filterResult: tabFilterResult,
        conditionValueCounts: pane.conditionValueCounts,
        onConditionValueCountRequest: pane.onConditionValueCountRequest,
    });
    const startSession = useTabBarNewSessionPress();
    const openBrowse = useOpenUnscopedExternalSessionsBrowse();
    // Where sessions started outside Happier live (lab row 33), when Browse is available: after the page's purpose
    // on a wide page. A phone's head carries no description: there the sentence closes the list, and all of it is the link.
    const externalLink = { accessibilityRole: 'link', onPress: openBrowse, testID: 'sessions-library:external-link' } as const;
    const external = openBrowse ? <>
        {t('sessionsList.library.externalBefore')}
        <Text variant={phone ? 'meta' : 'reading'} style={styles.link} {...(phone ? {} : externalLink)}>
            {t('externalSessions.browseHeaderTitle')}
        </Text>
        {t('sessionsList.library.externalAfter')}
    </> : null;
    const presentation = pane.queryPresentation;
    const hasNext = commands.canContinue;
    const pending = pane.showLoading || presentation?.kind === 'initial_loading' || presentation?.kind === 'refreshing';
    const recovery = presentation && (presentation.kind === 'error' || presentation.kind === 'partial'
        || presentation.kind === 'ready' && !presentation.complete)
        ? resolveSessionListViewEmptyState({
            presentation, visibleSessionCount: visibleWorkCount, libraryTab: tab,
            filters: filters.filters, defaults: filters.defaultFilters, viewContext: filters.viewContext,
            includeInactive: true, hasHiddenInactiveSessions: false,
        }) : null;
    const recoveryAction = recovery?.mode === 'none' ? null : recovery?.action;
    const retry = recoveryAction === 'retry' ? () => commands.refresh(true) : undefined;
    const continuePage = hasNext && !pending ? commands.loadNext : undefined;
    const continueAction = continuePage ? {
        label: t(visibleWorkCount > 0 ? 'common.loadMore' : 'sessionsList.querySearchOlder'),
        onPress: () => { void continuePage(); },
        testID: 'sessions-library:continue',
    } : undefined;
    const lifetime = useActiveServerAccountScopeLifetime(interactive);
    const mountedActionController: SessionListScopeActionController = {
        ...filters,
        coverage: pane.filterResult?.coverage ?? 'unavailable',
        library: {
            lifetime,
            tab,
            selectTab: setTab,
            filtersForTab: next => filters.filtersForCorpus(next === 'archived' ? 'archived' : 'active'),
            continue: continuePage,
            retry,
        },
    };
    const actionController = React.useRef(mountedActionController);
    React.useLayoutEffect(() => { actionController.current = mountedActionController; });
    React.useLayoutEffect(() => {
        if (!interactive) return;
        return registerSessionListScopeActionOwner(() => actionController.current);
    }, [interactive, filters.corpusStorage, filters.retentionScopeKey]);
    const showEmptyFolders = grouped && !pruneForLibraryFilters && tab !== 'active'
        && (projection.hasFolderRows || projection.groups.some(group => isSessionSectionGroupKey(group.key)));
    const base = useSessionsLibraryCoverage(presented);
    const phoneContinuation = phone && presentation?.kind === 'ready' && !presentation.historicalSharesWithheld
        && recovery?.mode === 'empty' && recovery.action === 'load_more' && continueAction
        ? { title: t(recovery.titleKey), action: { ...continueAction, invitation: false } }
        : undefined;
    const { scene, showCreate } = composeSessionsLibraryScene({ tab, rows: visibleWorkCount, pending, hasNext, narrowed, base,
        incomplete: presentation?.kind !== 'ready' || !presentation.complete, phoneContinuation: phoneContinuation !== undefined });
    const narrowing = scene === 'noMatch'
        ? readSessionsLibraryNarrowing({ conditions: chrome.conditionWords, searchQuery: filters.filters.searchQuery }) : [];
    const state = scene === 'noMatch' ? <SurfaceStateCard kind="empty" scene={scene} title={t('sessionsList.library.noMatch')}
        reason={narrowing.length ? t('sessionsList.library.noMatchReason', { narrowing: narrowing.join(' · ') }) : undefined}
        action={{ label: t('usage.board.page.clearFiltersLabel'), onPress: filters.resetFilters, testID: 'sessions-library:clear-filters' }} testID="sessions-library:no-match" />
        : scene === 'archiveEmpty' ? <SurfaceStateCard kind="empty" scene={scene} title={t('sessionsList.library.archiveEmpty')} testID="sessions-library:archive-empty" />
        : scene === 'agentFinished' ? <SurfaceStateCard kind="empty" scene={scene}
            title={phoneContinuation?.title ?? t('sessionsList.library.noActiveSessions')} testID="sessions-library:active-empty"
            action={phoneContinuation?.action ?? {
                label: t('sessionsList.library.showAll'), invitation: false, onPress: () => setTab('all'), testID: 'sessions-library:show-all',
            }} />
        : scene === 'firstRun' ? <SurfaceStateCard kind="empty" scene={scene} title={t('sessionsList.emptyState.title')} testID="sessions-library:first-run"
            reason={t('sessionsList.emptyState.firstRunLine')}
            action={{ label: t('commandPalette.commands.newSessionTitle'), onPress: startSession }}
            secondaryAction={openBrowse ? { label: t('externalSessions.browseOpenExisting'), onPress: openBrowse } : undefined} />
        : scene === 'loading' ? <SurfaceStateCard kind="loading" title={t('common.loading')} /> : null;
    return (
        <ItemList pageColumn="wide" testID="sessions-library">
            <MainScreenHeader title={title} alwaysShowTitle description={phone ? undefined : <Text variant="reading" style={styles.description}>
                {t('sessionsList.library.pageDescription')}{external ? <>{' '}{external}</> : null}
            </Text>}
                create={showCreate ? { label: t('commandPalette.commands.newSessionTitle'), onPress: startSession, testID: 'sessions-library:new' } : null}
                search={{ value: filters.filters.searchQuery, onChangeText: filters.setSearchQuery, placeholder: t('sessionsList.searchSessionsPlaceholder'), testID: 'sessions-library:search' }}
                actions={<>{chrome.filterMenu}<CollectionColumnsMenuButton testID="sessions-library:view" trigger="labelled" phoneSheet
                    label={t('workflows.destination.columns.view')} collectionId={COLLECTION_ID} columns={menuColumns} fittedIds={columnsFit.fit?.fittedIds ?? null}
                    emptyIds={columnsFit.fit?.emptyIds}
                    beforeColumns={<ActionListSection title={t('workflows.destination.display.groupBy')} actions={CollectionSessionsGroupingSchema.options.map(groupBy => ({
                        id: groupBy, testID: `sessions-library:group:${groupBy}`, selected: groupBy === display.groupBy, singleChoice: true,
                        label: groupBy === 'none' ? t('sessionsList.library.groupNone') : t('sessionsList.library.sectionsAndFolders'),
                        onPress: () => { void display.setGroupBy(groupBy); },
                    }))} />}
                    afterColumns={grouped ? <ActionListSection actions={[{
                        id: 'folder', testID: 'sessions-library:view.column:folder',
                        label: t('sessionsList.library.folder'), subtitle: t('sessionsList.library.folderShownInTree'), disabled: true,
                    }]} /> : undefined} /></>}
                band={<SegmentedTabBar<SessionsLibraryTab> testIDPrefix="sessions-library:tab" tabs={[
                    { id: 'active', label: t('common.active') }, { id: 'all', label: t('common.all') },
                    { id: 'archived', label: t('sessionsList.library.archived') },
                ]} activeTabId={tab} onSelectTab={setTab} accessibilityLabel={title} segmentSizing="content" />}
                conditions={chrome.filterTokens}
            />
            {chrome.overlays}
            <PageContentColumn>
                <CoreCollectionScope renderPageScroller={passThroughPageScroller}>
                    <SessionListSurfaceDataActiveProvider dataActive={presented}>
                    {state}
                    {(!state || showEmptyFolders) && <Collection testID="sessions-library:collection" model={model} anatomy={anatomy} useRowItem={useSessionsLibraryRowItem} accessibilityLabel={title} presentation={phone ? 'list' : 'table'} responsiveBranches
                        detail="none" scroll="page-virtualized" columns={{ collectionId: COLLECTION_ID }} sort={sort}
                        {...(resourceColumnsFitted ? { renderVisibleRows: renderResourceViewport } : {})}
                        onColumnsFit={columnsFit.onColumnsFit} minListWidth={320} minDetailWidth={320} preferredListRatio={1} />}
                    </SessionListSurfaceDataActiveProvider>
                    {!(scene === 'agentFinished' && phoneContinuation) && recovery && recovery.mode !== 'none' && recovery.titleKey !== 'sessionsList.querySpaceEmptyTitle'
                        ? <SurfaceStateCard size="line" kind={presentation?.kind === 'ready' ? 'empty' : 'warning'} title={t(recovery.titleKey)}
                            reason={recovery.descriptionKey ? t(recovery.descriptionKey) : undefined}
                            action={retry
                                ? { label: t('common.retry'), onPress: () => { void retry(); }, testID: 'sessions-library:retry' }
                                : recoveryAction === 'clear_filters'
                                    ? { label: t('sessionsList.filtersClear'), onPress: filters.resetFilters, testID: 'sessions-library:clear-filters' }
                                    : continueAction}
                            secondaryAction={retry || recoveryAction === 'clear_filters' ? continueAction : undefined} /> : null}
                    {/* The first-run scene offers them itself. */}
                    {phone && external && scene !== 'firstRun' && scene !== 'loading'
                        ? <Text variant="meta" style={[styles.description, styles.phoneExternal]} {...externalLink}>{external}</Text> : null}
                </CoreCollectionScope>
            </PageContentColumn>
        </ItemList>
    );
}

const styles = StyleSheet.create(theme => ({
    description: { color: theme.colors.text.secondary },
    link: { color: theme.colors.text.primary, textDecorationLine: 'underline' },
    phoneExternal: { paddingHorizontal: PAGE_LIST_METRICS.pageTextInsetPx, paddingVertical: theme.space.s16 },
}));
