import * as React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useListMultiSelectionController, useListMultiSelectionStoreSnapshot } from '@happier-dev/plugin-ui/components';
import { HappierPressable, happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { areSameAgentRoutingIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';
import { LOCAL_HISTORY_NOTICE_DAYS, type LocalHistorySessionRowV1, type LocalHistorySessionsListResultV1 } from '@happier-dev/protocol/storage/localHistoryV1';
import { resolveWorkspacePathBasenameV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';

import { AgentGlyphSlotMark } from '@/agents/registry/AgentIcon';
import { useMachineTabCompactLayout } from '@/components/machines/page/useMachineTabCompactLayout';
import { PolicyValueSelect } from '@/components/machines/policy/PolicyValueSelect';
import { formatMachineBytes } from '@/components/machines/vitals/machineVitalsPresentation';
import { StorageSayLine } from '@/components/storage/StorageSayLine';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { InlineStatus } from '@/components/ui/status/InlineStatus';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { readForeignMachineRole } from '@/sync/domains/machines/canManageMachine';
import type { MachineStorageSummaryHookResult } from '@/sync/domains/machines/storage/useMachineStorageSummary';
import { useMachineStorageCleanup } from '@/sync/domains/machines/storage/useMachineStorageCleanup';
import { useLocalHistoryPage, type LocalHistoryQuery } from '@/sync/domains/machines/storage/useMachineLocalHistory';
import { useServerScopedMachine } from '@/sync/store/hooks';
import { t } from '@/text';

import { AgentRetentionRow, type AgentCleanupResult } from './AgentRetentionRow';
import { StorageDueReadNotice, StorageKeptReviewDate, type MachineStorageHistory } from './StorageAgentSessionsBlock';
import { localHistoryRowKey, showLocalHistoryKeepSheet } from './LocalHistoryKeepSheet';
import { describeLocalHistoryBulkKeep, describeLocalHistoryStay, formatLocalHistoryCount, isLocalHistoryInUse, isLocalHistoryKeptOpenEnded, localHistorySourceKey, presentLocalHistorySources, readLocalHistoryLeavesAt, readLocalHistoryRowChoices, readLocalHistorySourceKey, type LocalHistorySourceStatus } from './localHistoryPresentation';
import { StorageCollectToggle, useStorageCollect, type StorageCollectController } from './StorageCollectToggle';
import { StoragePileDock } from './StoragePileDock';
import { StoragePageHead } from './StoragePageHead';
import { formatStorageDay } from './storageCategoryText';
import { describeStorageFailure, formatStorageSize } from './storageViewModel';

type Sort = NonNullable<LocalHistoryQuery['sort']>;
type Filter = 'all' | 'leavingSoon' | 'kept' | 'linked';
type ProjectFacets = NonNullable<LocalHistorySessionsListResultV1['projectFacets']>;
/** A log that leaves within a week asks for a look (lab `lhTable`: its date in the attention ink). */
const LEAVES_SOON_MS = LOCAL_HISTORY_NOTICE_DAYS * 86_400_000;
const NO_ROWS: readonly LocalHistorySessionRowV1[] = [];
const NO_SOURCES: readonly LocalHistorySourceStatus[] = [];

/** Projects by folder name; two of one name also say where they are. */
function presentProjectChoices(paths: readonly string[]) {
    const names = paths.map(path => resolveWorkspacePathBasenameV1(path) ?? path);
    const uses = new Map<string, number>();
    for (const name of names) uses.set(name, (uses.get(name) ?? 0) + 1);
    return paths.map((path, index) => ({ id: path, title: names[index]!, ...(uses.get(names[index]!)! > 1 ? { subtitle: path } : {}) }));
}

export function StorageAgentSessionsPage(props: Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    storage: MachineStorageSummaryHookResult;
    history: MachineStorageHistory;
    dueAt: number | null;
    /** The Agent store the page opens on (a Storage row was pressed). */
    sourceKey?: string;
    onBack: () => void;
}>) {
    const { storage, dueAt } = props;
    const { target, totals, due } = props.history;
    const unsupported = storage.agentSessionsAvailable === false;
    // The computer reads which Sessions Happier knows with its own Account, so it answers "Linked" to that Account only.
    const viewerAccountId = target.key.expectedAccountId ?? undefined;
    const foreign = useServerScopedMachine(props.serverId, props.machineId, machine => readForeignMachineRole(machine, viewerAccountId) !== undefined);
    const layout = useMachineTabCompactLayout();
    const dueRows = due.value?.rows;
    const [searchDraft, setSearchDraft] = React.useState('');
    const [projectDraft, setProjectDraft] = React.useState('');
    const [query, setQuery] = React.useState<LocalHistoryQuery>(() => {
        const source = readLocalHistorySourceKey(props.sourceKey);
        return { sort: 'newest', ...(source ? { source } : {}) };
    });
    const [cursorHistory, setCursorHistory] = React.useState<readonly Readonly<{ cursor: string | undefined; rows: number }>[]>([]);
    const list = useLocalHistoryPage(target, query);
    // What the shown rows belong to: a read in flight has moved the query on while its last answer still stands. The
    // Projects are those of the answer without one chosen, so choosing one never empties the choice.
    const [answered, setAnswered] = React.useState<Readonly<{ value: typeof list.value; start: number; projects: ProjectFacets | undefined }>>(
        { value: null, start: 0, projects: undefined });
    if (list.value && list.value !== answered.value) setAnswered({ value: list.value,
        start: cursorHistory.reduce((sum, page) => sum + page.rows, 0),
        projects: query.projectPath && answered.projects ? answered.projects : list.value.projectFacets });
    // A computer that lists its Projects also filters by Kept, Linked and one exact Project; an older one refuses them.
    const { projects } = answered;
    const projectChoices = React.useMemo(() => presentProjectChoices(projects?.paths ?? []), [projects]);
    const rows = list.value?.rows ?? NO_ROWS;
    const unavailable = list.value?.unavailableSources;
    const statuses = totals.value?.sources ?? NO_SOURCES;
    const sources = React.useMemo(() => presentLocalHistorySources(statuses), [statuses]);
    const sourcesByKey = React.useMemo(() => new Map(sources.map(row => [localHistorySourceKey(row.source), row])), [sources]);
    const refreshInventory = () => {
        totals.retry();
        list.retry();
    };
    const refresh = () => { refreshInventory(); due.retry(); };
    const onRetentionChanged = (source: LocalHistorySourceStatus['source'], change: Readonly<{ currentDays: number | null; never: boolean }>) => {
        const key = localHistorySourceKey(source);
        // Another period leaves another number of Sessions, so the count is read again.
        totals.update(value => ({ ...value, leavingSoonCount: undefined, sources: value.sources.map(row =>
            row.retention && localHistorySourceKey(row.source) === key
                ? { ...row, leavingSoonCount: undefined, retention: { ...row.retention, ...change } }
                : row) }));
        refresh();
    };
    const cleanup = useMachineStorageCleanup({ serverId: props.serverId, machineId: props.machineId });
    const onCleanupChanged = (agentId: string, { olderThanDays, applied }: AgentCleanupResult) => {
        totals.update(value => ({ ...value, sources: value.sources.map(row =>
            row.cleanup?.allowed && areSameAgentRoutingIdentityV1(row.source.agentId, agentId) ? { ...row, olderThanDays } : row) }));
        // The dock presents this batch, with Undo, like any other move to Trash.
        if (applied?.outcomes.length) cleanup.acceptTrashMove(applied);
        else refreshInventory();
    };
    // The machine's items revision covers worktrees and suggestions only: a move to Trash or its Undo reads these lists again.
    const { receipt } = cleanup;
    const readReceipt = React.useRef(receipt);
    const onReceiptChanged = useEventCallback(refreshInventory);
    React.useEffect(() => {
        if (readReceipt.current === receipt) return;
        readReceipt.current = receipt;
        onReceiptChanged();
    }, [onReceiptChanged, receipt]);
    const collect = useStorageCollect({ serverId: props.serverId, machineId: props.machineId, readOnly: storage.offline });
    const dockSummary = storage.status !== 'policy_unavailable' ? storage.summary : null;
    const canTick = Boolean(dockSummary) && !storage.offline && target.enabled;
    const sessionRows = React.useMemo(() => rows.map(row => {
        const source = sourcesByKey.get(localHistorySourceKey(row.source));
        return { row, source, key: localHistoryRowKey(row), ...readLocalHistoryRowChoices(row, source, canTick) };
    }), [canTick, rows, sourcesByKey]);
    const collectable = React.useMemo(() => sessionRows.flatMap(entry => entry.item ? [entry.item] : []), [sessionRows]);
    // The existing checkbox selection holds retention-only ticks in the App. It never gives them a removal ref.
    const keepOnlyKeys = React.useMemo(() => sessionRows.flatMap(entry => entry.keepOnly ? [entry.key] : []), [sessionRows]);
    const keepSelection = useListMultiSelectionController({
        scopeKey: JSON.stringify([props.serverId, viewerAccountId, props.machineId]),
        visibleOrderedKeys: keepOnlyKeys, enabled: canTick,
    });
    const { selectedKeys } = useListMultiSelectionStoreSnapshot(keepSelection);
    const keepOnlyCount = keepOnlyKeys.filter(key => selectedKeys.has(key)).length;
    const ticks = canTick && (keepOnlyKeys.length > 0 || collectable.length > 0);
    // The head's box over both kinds of ticks: the first press ticks what is left, the next one unticks them all.
    const removals = ticks ? collect.groupOf(collectable, 'everyRow') : null;
    const untickedCount = (removals?.availableCount ?? 0) + keepOnlyKeys.length - keepOnlyCount;
    const anyTicked = keepOnlyCount > 0 || (removals !== null && removals.state !== 'unchecked');
    const tickAll = () => {
        const tick = untickedCount > 0;
        if (removals && (!tick || removals.availableCount > 0)) collect.collectAll(collectable, 'everyRow');
        for (const key of keepOnlyKeys) if (selectedKeys.has(key) !== tick) keepSelection.toggle(key);
    };
    const headTick: SessionHeadTick | undefined = !ticks ? undefined
        : { state: untickedCount > 0 ? anyTicked ? 'group-mixed' : 'group-unchecked' : anyTicked ? 'group-checked' : null, onToggle: tickAll };
    const collected = new Set(collect.items.map(entry => entry.itemId));
    const bulkKeep = describeLocalHistoryBulkKeep(sessionRows.filter(entry =>
        entry.keepOnly ? selectedKeys.has(entry.key) : entry.item && collected.has(entry.item.itemId)));
    const removes = sources.some(row => row.bulkRemove?.allowed);
    const reviewKeep = (selected: readonly LocalHistorySessionRowV1[]) =>
        showLocalHistoryKeepSheet({ rows: selected, sources, target, beginDueReview: due.beginReview, onChanged: refreshInventory });
    const editQuery = (change: LocalHistoryQuery) => {
        setCursorHistory([]);
        setQuery(current => {
            const next = { ...current, ...change, cursor: undefined };
            if (current.cursor === undefined
                && current.search?.toLowerCase() === next.search?.toLowerCase()
                && current.project?.toLowerCase() === next.project?.toLowerCase()
                && current.sort === next.sort
                && current.leavingSoon === next.leavingSoon && current.kept === next.kept && current.linked === next.linked
                && current.projectPath === next.projectPath
                && (current.source && localHistorySourceKey(current.source)) === (next.source && localHistorySourceKey(next.source))) return current;
            return next;
        });
    };
    const sort = query.sort ?? 'newest';
    const sourceValue = query.source ? localHistorySourceKey(query.source) : '';
    const filter: Filter = query.leavingSoon ? 'leavingSoon' : query.kept ? 'kept' : query.linked ? 'linked' : 'all';
    const showFilter = (id: Filter) => editQuery({ leavingSoon: undefined, kept: undefined, linked: undefined, ...(id === 'all' ? {} : { [id]: true }),
        // What leaves first is the oldest; the order returns with the rest of the list.
        sort: id === 'leavingSoon' ? 'oldest' : filter === 'leavingSoon' && query.sort === 'oldest' ? 'newest' : query.sort });
    // Only the open filter's own answer counts it: the computer totals neither Kept nor Linked. A store it could not read,
    // or links it could not check, leave no exact number.
    const openCount = !list.pending && !unavailable?.length && !(query.linked && list.value?.annotationsIncomplete) && !query.search && !query.source && !query.projectPath ? list.value?.totalCount.toString() : undefined;
    const count = sources.reduce((total, row) => total + (row.count ?? 0), 0);
    const allCounts = sources.length > 0 && sources.every(row => row.count !== null);
    const bytes = sources.reduce((total, row) => total + (row.sizeBytes ?? 0), 0);
    const anyBytes = sources.some(row => row.sizeBytes !== null);
    const headline = [allCounts ? formatLocalHistoryCount(count) : null,
        anyBytes ? formatStorageSize(bytes, sources.some(row => row.sizeBytes === null)) : null].filter(Boolean).join(', ');
    const pending = list.value === null && (list.pending || storage.agentSessionsAvailable === null);
    const refreshing = list.pending && list.value !== null;
    const retry = () => { if (storage.agentSessionsAvailable === null) storage.retry(); refresh(); };
    const failure = totals.failure ?? list.failure
        ?? (storage.agentSessionsAvailable === null ? storage.failure : undefined);
    const pageEntryCount = list.value?.totalCount ?? rows.length;
    const pageEnd = answered.start + rows.length;
    const filtered = Boolean(query.search || query.project || query.projectPath || query.source || filter !== 'all');

    return (
        <View testID="machine-storage-agent-sessions" onLayout={layout.onLayout}>
            <StoragePageHead title={t('machineStorage.localHistory.title')} onBack={props.onBack}>
                {headline ? <StorageSayLine lead={`${headline}.`} text={[
                    totals.value?.leavingSoonCount ? `${t('machineStorage.localHistory.leaveWithin', { count: totals.value.leavingSoonCount, days: LOCAL_HISTORY_NOTICE_DAYS })}.` : null,
                    // True only while no Agent here has Happier's cleanup on; a phone keeps the figures alone.
                    layout.compact || sources.some(row => row.olderThanDays !== null) ? null : t('machineStorage.localHistory.onlyByChoice'),
                ].filter(Boolean).join(' ')} /> : null}
            </StoragePageHead>
            {target.offline ? (
                <>
                    <ItemGroup>
                        <SurfaceStateCard kind="unavailable" title={t('machineStorage.states.offlineTitle', { machine: props.machineName })}
                            reason={t('machineStorage.localHistory.offline', { machine: props.machineName })} />
                    </ItemGroup>
                    <StorageKeptReviewDate dueAt={dueAt} />
                </>
            ) : unsupported ? (
                <ItemGroup>
                    <SurfaceStateCard kind="unavailable" title={t('machineStorage.localHistory.failed')}
                        reason={t('machineStorage.localHistory.updateRequired')} />
                </ItemGroup>
            ) : (
                <>
                    {failure ? <ItemGroup>
                        <SurfaceStateCard kind="error" title={t('machineStorage.localHistory.failed')}
                            {...describeStorageFailure(failure, { closedCopyOnly: true })}
                            action={{ label: t('machineStorage.tryAgain'), onPress: retry }} />
                    </ItemGroup> : null}
                    <StorageDueReadNotice due={due} />
                    {dueRows?.length ? (
                        <ItemGroup header="none">
                            <Item testID="local-history-due-review" title={t('machineStorage.localHistory.dueCount', { count: dueRows.length })}
                                onPress={() => showLocalHistoryKeepSheet({ rows: dueRows, sources, target, beginDueReview: due.beginReview, onChanged: refreshInventory, dueOnMachine: props.machineName })} />
                        </ItemGroup>
                    ) : null}
                    {sources.length ? (
                        <ItemGroup title={t('machineStorage.localHistory.retentionTitle')}>
                            {sources.map(row => <AgentRetentionRow key={localHistorySourceKey(row.source)} row={row} compact={layout.compact} target={target} onRetentionChanged={onRetentionChanged} onCleanupChanged={onCleanupChanged} onRetentionStale={refresh} />)}
                        </ItemGroup>
                    ) : null}
                    <ItemGroup title={t('machineStorage.localHistory.sessionsTitle')} surface="none"
                        titleAccessory={refreshing ? <ActivitySpinner size="small" testID="local-history-refreshing" /> : undefined}>
                        <View style={layout.compact ? styles.toolbarStacked : styles.toolbar}>
                            <CompactSearchField testID="local-history-search" value={searchDraft} placeholder={t('machineStorage.localHistory.search')}
                                onChangeText={text => { setSearchDraft(text); if (!text) editQuery({ search: undefined }); }}
                                onSubmitEditing={() => editQuery({ search: searchDraft.trim() || undefined })}
                                style={layout.compact ? undefined : styles.search} />
                            {/* A phone finds and filters; the project, Agent and order stay with the table (lab `lhTable` phone). */}
                            {projects || (layout.compact && !query.project) ? null : <CompactSearchField testID="local-history-project" value={projectDraft} placeholder={t('machineStorage.localHistory.project')}
                                onChangeText={text => { setProjectDraft(text); if (!text) editQuery({ project: undefined }); }}
                                onSubmitEditing={() => editQuery({ project: projectDraft.trim() || undefined })}
                                style={layout.compact ? undefined : styles.search} />}
                            <SegmentedTabBar<Filter> segmentSizing={layout.compact ? 'equal' : 'content'} role="radiogroup"
                                accessibilityLabel={t('machineStorage.localHistory.sessionsTitle')} testIDPrefix="local-history-filter"
                                tabs={[
                                    { id: 'all', label: t('machineStorage.localHistory.all'), count: allCounts ? String(count) : undefined },
                                    { id: 'leavingSoon', label: t(layout.compact && projects ? 'machineStorage.localHistory.soon' : 'machineStorage.localHistory.leavingSoon'),
                                        count: totals.value?.leavingSoonCount?.toString() },
                                    ...(!projects ? [] : [
                                        { id: 'kept' as const, label: t('machineStorage.localHistory.keptFilter'), count: filter === 'kept' ? openCount : undefined },
                                        ...(foreign ? [] : [{ id: 'linked' as const, label: t('machineStorage.localHistory.linked'), count: filter === 'linked' ? openCount : undefined }]),
                                    ]),
                                ]} activeTabId={filter} onSelectTab={showFilter} />
                            {sources.length > 1 && (!layout.compact || query.source) ? <PolicyValueSelect testID="local-history-source"
                                label={t('machineStorage.localHistory.allAgents')} value={sourcesByKey.get(sourceValue)?.label ?? t('machineStorage.localHistory.allAgents')}
                                selectedId={sourceValue} choices={[
                                    { id: '', title: t('machineStorage.localHistory.allAgents') },
                                    ...sources.map(row => ({ id: localHistorySourceKey(row.source), title: row.label })),
                                ]} onSelect={id => editQuery({ source: sourcesByKey.get(id)?.source })} /> : null}
                            {projects && (projects.paths.length > 1 || query.projectPath) && (!layout.compact || query.projectPath) ? <PolicyValueSelect testID="local-history-project"
                                label={t('capabilities.store.allProjects')} value={query.projectPath ? resolveWorkspacePathBasenameV1(query.projectPath) ?? query.projectPath : t('capabilities.store.allProjects')}
                                selectedId={query.projectPath ?? ''} choices={[
                                    { id: '', title: t('capabilities.store.allProjects'), ...(projects.complete ? {} : { subtitle: t('machineStorage.localHistory.projectsPartial') }) },
                                    ...projectChoices,
                                ]} onSelect={id => editQuery({ projectPath: id || undefined })} /> : null}
                        </View>
                    </ItemGroup>
                    {unavailable?.length ? (
                        <ItemGroup header="none">
                            {unavailable.map(row => <SurfaceStateCard key={localHistorySourceKey(row.source)}
                                testID={`local-history-unavailable-${row.source.agentId}-${row.source.sourceKey}`}
                                kind="warning" size="line" lineLayout="notice"
                                title={sourcesByKey.get(localHistorySourceKey(row.source))?.label ?? row.label} reason={t('machineStorage.localHistory.sourceUnavailable')} diagnosticCode={row.code} />)}
                        </ItemGroup>
                    ) : null}
                    {list.value?.annotationsIncomplete ? (
                        <ItemGroup header="none">
                            <SurfaceStateCard testID="local-history-links-partial" kind="warning" size="line" lineLayout="notice" title={t('machineStorage.localHistory.linksPartial')} />
                        </ItemGroup>
                    ) : null}
                    {rows.length || cursorHistory.length || list.value?.nextCursor ? (
                        <ItemGroup header="none">
                            {rows.length > 0 && !layout.compact ? <SessionTableHead tick={headTick} sort={sort} onSort={next => editQuery({ sort: next })} /> : null}
                            {sessionRows.map(({ row, source, key, item, removable, canKeep, keepOnly }, index) => (
                                <AgentSessionRow key={key} row={row} removable={removable}
                                    collect={!ticks ? undefined : keepOnly
                                        ? { state: selectedKeys.has(key) ? 'collected' : 'available', onToggle: () => keepSelection.toggle(key) }
                                        : item ? collect.rowProps(item, collectable) : null}
                                    namesAgent={sources.some(other => other !== source && other.source.agentId === row.source.agentId)}
                                    source={source} serverId={props.serverId} compact={layout.compact}
                                    disabled={!target.enabled} showDivider={index < rows.length - 1 || Boolean(list.value?.nextCursor || cursorHistory.length)}
                                    onKeep={canKeep && !(ticks && (item || keepOnly)) ? () => reviewKeep([row]) : undefined} />
                            ))}
                            {cursorHistory.length || list.value?.nextCursor ? (
                                <View style={styles.pageControls}>
                                    <Text style={styles.meta}>{t('machineStorage.localHistory.range', { from: answered.start + 1, to: pageEnd, total: pageEntryCount })}</Text>
                                    <View style={styles.toolbar}>
                                        {cursorHistory.length ? <TextLinkButton label={t('common.back')} testID="local-history-previous" disabled={list.pending} onPress={() => {
                                            const previous = cursorHistory.at(-1);
                                            setCursorHistory(history => history.slice(0, -1));
                                            setQuery(current => ({ ...current, cursor: previous?.cursor }));
                                        }} /> : null}
                                        {list.value?.nextCursor ? <TextLinkButton label={t('machineStorage.localHistory.showMore', { count: Math.min(rows.length, pageEntryCount - pageEnd) })}
                                            testID="local-history-next" disabled={list.pending} onPress={() => {
                                                setCursorHistory(history => [...history, { cursor: query.cursor, rows: rows.length }]);
                                                setQuery(current => ({ ...current, cursor: list.value?.nextCursor ?? undefined }));
                                            }} /> : null}
                                    </View>
                                </View>
                            ) : null}
                        </ItemGroup>
                    ) : !failure && !unavailable?.length ? <ItemGroup>
                        <SurfaceStateCard kind={pending ? 'loading' : 'empty'}
                            title={t(pending ? 'machineStorage.localHistory.loading' : filtered ? 'machineStorage.localHistory.noMatches' : 'machineStorage.localHistory.empty')} />
                    </ItemGroup> : null}
                    {dockSummary && (removes || receipt || keepOnlyCount > 0) ? (
                        <StoragePileDock capacityKey={storage.key} serverId={props.serverId} machineId={props.machineId}
                            machineName={props.machineName} summary={dockSummary} compact={layout.compact} readOnly={storage.offline}
                            keepOnlySelection={keepOnlyCount > 0 ? { count: keepOnlyCount, clear: keepSelection.clear } : undefined}
                            readyNote={bulkKeep?.note}
                            keepAction={bulkKeep ? { label: bulkKeep.label, onPress: () => reviewKeep(bulkKeep.rows) } : undefined} />
                    ) : null}
                </>
            )}
        </View>
    );
}

/** The head's box: what its rows' boxes say together. Null keeps its place where no row can be ticked now. */
export type SessionHeadTick = Readonly<{ state: 'group-checked' | 'group-mixed' | 'group-unchecked' | null; onToggle: () => void }>;

/**
 * The columns' names, and the order: a column that can order the list says so (lab `lhTable`). A phone row carries its
 * facts beneath the title, so it has none to name.
 */
export function SessionTableHead(props: Readonly<{
    tick?: SessionHeadTick;
    sort: Sort;
    onSort: (sort: Sort) => void;
}>) {
    const { sort, onSort } = props;
    return (
        <View style={styles.tableHead}>
            <View style={[styles.lead, styles.headLead]}>
                {props.tick ? <StorageCollectToggle state={props.tick.state} label={t('transcript.selection.selectAll')} onPress={props.tick.onToggle} testID="local-history-collect-all" /> : null}
                <View style={styles.markSpace} />
            </View>
            <Text style={[styles.meta, styles.title]}>{t('machineStorage.localHistory.columns.session')}</Text>
            <SortHead id="activity" active={sort === 'newest' || sort === 'oldest'} ascending={sort === 'oldest'}
                style={styles.activity} onPress={() => onSort(sort === 'newest' ? 'oldest' : 'newest')} />
            <SortHead id="size" active={sort === 'largest'} style={styles.size} end onPress={() => onSort('largest')} />
            <Text style={[styles.meta, styles.subagents]}>{t('machineStorage.localHistory.columns.subagents')}</Text>
            <Text style={[styles.meta, styles.link]}>{t('machineStorage.localHistory.columns.linked')}</Text>
            <SortHead id="leaves" active={sort === 'leaving'} ascending style={styles.leaves} end onPress={() => onSort('leaving')} />
        </View>
    );
}

function SortHead(props: Readonly<{
    id: 'activity' | 'size' | 'leaves'; active: boolean; ascending?: boolean; end?: boolean; style: StyleProp<ViewStyle>; onPress: () => void;
}>) {
    const { theme } = useUnistyles();
    const label = t(`machineStorage.localHistory.columns.${props.id}`);
    return (
        <View style={props.style} aria-sort={!props.active ? 'none' : props.ascending ? 'ascending' : 'descending'}>
            <HappierPressable testID={`local-history-sort-${props.id}`} accessibilityRole="button" accessibilityLabel={label}
                accessibilityHint={t('machineStorage.localHistory.sortLabel')} onPress={props.onPress}
                style={[styles.sortHead, props.end ? styles.sortHeadEnd : null]}>
                <Text style={[styles.meta, props.active ? styles.sortActive : null]} numberOfLines={1}>{label}</Text>
                {props.active ? <Icon name={props.ascending ? 'caret-up' : 'caret-down'} size={12} color={theme.colors.text.primary} /> : null}
            </HappierPressable>
        </View>
    );
}

/** A log's id as people compare it: its two ends (lab `lhTable` "2f8a…c41e"). */
function shortSessionId(id: string): string {
    return id.length > 12 ? `${id.slice(0, 4)}…${id.slice(-4)}` : id;
}

export function AgentSessionRow(props: Readonly<{
    row: LocalHistorySessionRowV1;
    source: LocalHistorySourceStatus | undefined;
    /** Two stores of one Agent carry the same mark, so their rows also say which. */
    namesAgent: boolean;
    /** Happier can move this Agent's logs to Trash; a row that stays says why. */
    removable: boolean;
    /** The row's box. Null keeps its place where only other rows on the page have one. */
    collect?: Pick<ReturnType<StorageCollectController['rowProps']>, 'state' | 'onToggle'>
        & Partial<Pick<ReturnType<StorageCollectController['rowProps']>, 'onKeyDown'>> | null;
    serverId: string;
    compact: boolean;
    disabled: boolean;
    showDivider: boolean;
    /** Opens Keep or let go; a log kept without a date has only Let go left to choose. */
    onKeep?: () => void;
}>) {
    const router = useRouter();
    const { row, source } = props;
    const title = row.title || row.remoteSessionId;
    const activity = formatStorageDay(row.updatedAtMs);
    const size = row.sizeBytes === null ? '–' : formatMachineBytes(row.sizeBytes, 'storage');
    const leaves = describeLocalHistoryStay(row, source, props.removable, props.compact);
    const inUse = isLocalHistoryInUse(row);
    const onOpenLinked = row.linkedSessionId ? () => {
        router.push(buildScopedSessionRouteHref({ sessionId: row.linkedSessionId!, serverId: props.serverId }));
    } : undefined;
    const leavesAtMs = readLocalHistoryLeavesAt(row, source);
    const leavesInk = row.kept ? styles.kept
        : leavesAtMs === null ? styles.stays
            : leavesAtMs - Date.now() < LEAVES_SOON_MS ? styles.leavesSoon : null;
    const links = leaves || props.onKeep ? (
        <View style={props.compact ? styles.compactLine : [styles.links, styles.leaves]}>
            {leaves && inUse ? <InlineStatus tone="success" label={leaves} />
                : leaves ? <Text style={[styles.meta, props.compact ? null : styles.stay, leavesInk]}>{leaves}</Text> : null}
            {props.onKeep ? <View><TextLinkButton testID={`local-history-session-${row.remoteSessionId}-keep`} size="meta" label={t(isLocalHistoryKeptOpenEnded(row) ? 'keepOrLetGo.letGo' : 'machineStorage.localHistory.keep')} onPress={props.onKeep} disabled={props.disabled} /></View> : null}
        </View>
    ) : null;
    const linked = onOpenLinked && !props.compact ? (
        <IconButton iconName="link" variant="plain" size={24} iconSize={14} tooltip={t('machineStorage.localHistory.linked')}
            accessibilityLabel={t('machineStorage.localHistory.linked')} onPress={onOpenLinked} />
    ) : onOpenLinked ? <TextLinkButton presentation="inline" label={t(leaves === null ? 'machineStorage.localHistory.staysLinked' : 'machineStorage.localHistory.linked')} onPress={onOpenLinked} size="meta" /> : null;
    const project = row.project ? resolveWorkspacePathBasenameV1(row.project) : null;
    // An untitled log already carries its whole id as its name.
    const id = row.title && row.title !== row.remoteSessionId ? shortSessionId(row.remoteSessionId) : null;
    const place = [props.namesAgent ? source?.label : null, project, id].filter(Boolean).join(' · ');
    const activityFacts = [props.namesAgent ? source?.label : null, activity,
        row.subagentTranscripts ? t('machineStorage.localHistory.subagents', { count: row.subagentTranscripts }) : null].filter(Boolean).join(' · ');
    return (
        <Item testID={`local-history-session-${row.remoteSessionId}`} title={title} titleLines={1} subtitleLines={1} contentAlign={props.compact ? 'start' : undefined}
            // A phone has no columns: when, and what becomes of the log, stand beneath its title (lab `lhTable` phone).
            subtitle={props.compact ? (
                <View style={styles.compactDetails}>
                    <View style={styles.compactLine}>
                        <Text style={styles.meta}>{linked ? `${activityFacts} ·` : activityFacts}</Text>
                        {linked}
                    </View>
                    {links}
                </View>
            ) : place}
            mode="info" showDivider={props.showDivider} accessoryMaxWidth="row"
            style={!props.compact && props.collect?.state === 'collected' ? styles.ticked : undefined}
            leftElement={<View style={styles.lead}>
                {props.collect === undefined ? null : <StorageCollectToggle state={props.collect?.state ?? null} onPress={props.collect?.onToggle} onKeyDown={props.collect?.onKeyDown}
                    testID={`local-history-session-${row.remoteSessionId}-collect`} label={t('machineStorage.pile.collectLabel', { title })} />}
                <View accessible accessibilityRole="image" accessibilityLabel={source?.label ?? row.source.agentId}>
                    <AgentGlyphSlotMark agentId={row.source.agentId} slotPx={AGENT_MARK_PX} />
                </View>
            </View>}
            rightElement={props.compact ? <Text style={styles.number}>{size}</Text> : (
                <View style={styles.figures}>
                    <Text style={[styles.meta, styles.activity]}>{activity}</Text>
                    <Text style={[styles.number, styles.size]}>{size}</Text>
                    <Text style={[styles.meta, styles.subagents]} accessibilityLabel={row.subagentTranscripts == null ? undefined : t('machineStorage.localHistory.subagents', { count: row.subagentTranscripts })}>
                        {row.subagentTranscripts ?? '–'}
                    </Text>
                    <View style={styles.link}>{linked}</View>
                    {links}
                </View>
            )} />
    );
}

const AGENT_MARK_PX = 18;
const MARK_OVERHANG_PX = (HAPPIER_PAGE_METRICS.rowIdentityMarkPx - HAPPIER_PAGE_METRICS.rowLeadingColumnPx) / 2;

const styles = StyleSheet.create((theme) => ({
    lead: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    markSpace: { width: AGENT_MARK_PX },
    // The place a row gives its leading marks: an identity mark's, half its overhang on each side. The head's own gap is 8.
    headLead: { justifyContent: 'center', minWidth: HAPPIER_PAGE_METRICS.rowIdentityMarkPx, marginLeft: -MARK_OVERHANG_PX,
        marginRight: HAPPIER_PAGE_METRICS.rowLeadingGapPx - MARK_OVERHANG_PX - theme.space.s8 },
    // A ticked row stands on a quiet ground of the text's own colour (lab `lhTable`); a phone row shows its box alone.
    ticked: { backgroundColor: theme.colors.surface.pressedOverlay },
    toolbar: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
    toolbarStacked: { gap: theme.space.s8 },
    search: { minWidth: 145, flex: 1 },
    tableHead: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s8,
        borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border.subtle },
    compactDetails: { alignItems: 'flex-start' },
    compactLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s4 },
    sortHead: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    sortHeadEnd: { justifyContent: 'flex-end' },
    sortActive: { ...Typography.default('medium'), color: theme.colors.text.primary },
    kept: { ...Typography.default('medium'), color: theme.colors.text.primary },
    stays: { color: theme.colors.text.tertiary },
    leavesSoon: { ...Typography.default('medium'), color: theme.colors.state.warning.textForeground },
    figures: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    title: { flex: 1 },
    activity: { width: 96 },
    size: { width: 72, textAlign: 'right' },
    subagents: { width: 75, textAlign: 'right' },
    link: { width: 55, alignItems: 'center', textAlign: 'center' },
    leaves: { width: 148, alignItems: 'flex-end', textAlign: 'right' },
    stay: { textAlign: 'right' },
    links: { gap: theme.space.s4 },
    meta: { ...Typography.default(), ...happierPageTextMetrics('meta'), color: theme.colors.text.secondary },
    number: { ...Typography.default('medium'), ...happierPageTextMetrics('rowTitle'), fontVariant: ['tabular-nums'], color: theme.colors.text.primary },
    pageControls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: theme.space.s12 },
}));
