import * as React from 'react';
import { View } from 'react-native';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { StyleSheet } from 'react-native-unistyles';
import { happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { areSameAgentRoutingIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';
import type { LocalHistorySessionRowV1 } from '@happier-dev/protocol/storage/localHistoryV1';

import { AgentGlyphSlotMark } from '@/agents/registry/AgentIcon';
import { useMachineTabCompactLayout } from '@/components/machines/page/useMachineTabCompactLayout';
import { PolicyValueSelect } from '@/components/machines/policy/PolicyValueSelect';
import { formatMachineBytes } from '@/components/machines/vitals/machineVitalsPresentation';
import { StorageSayLine } from '@/components/storage/StorageSayLine';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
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
import type { MachineStorageSummaryHookResult } from '@/sync/domains/machines/storage/useMachineStorageSummary';
import { useMachineStorageCleanup } from '@/sync/domains/machines/storage/useMachineStorageCleanup';
import { useLocalHistoryPage, type LocalHistoryQuery } from '@/sync/domains/machines/storage/useMachineLocalHistory';
import { t } from '@/text';

import { AgentRetentionRow, type AgentCleanupResult } from './AgentRetentionRow';
import { StorageDueReadNotice, StorageKeptReviewDate, type MachineStorageHistory } from './StorageAgentSessionsBlock';
import { localHistoryRowKey, showLocalHistoryKeepSheet } from './LocalHistoryKeepSheet';
import { describeLocalHistoryStay, formatLocalHistoryCount, localHistorySourceKey, presentLocalHistorySources, type LocalHistorySourceStatus } from './localHistoryPresentation';
import { StorageCollectToggle, useStorageCollect, type StorageCollectController } from './StorageCollectToggle';
import { StoragePileDock } from './StoragePileDock';
import { StoragePageHead } from './StoragePageHead';
import { formatStorageDay } from './storageCategoryText';
import { describeStorageFailure, formatStorageSize } from './storageViewModel';

const SORTS = ['newest', 'oldest', 'largest', 'leaving'] as const satisfies readonly NonNullable<LocalHistoryQuery['sort']>[];
const NO_ROWS: readonly LocalHistorySessionRowV1[] = [];
const NO_SOURCES: readonly LocalHistorySourceStatus[] = [];

export function StorageAgentSessionsPage(props: Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    storage: MachineStorageSummaryHookResult;
    history: MachineStorageHistory;
    dueAt: number | null;
    onBack: () => void;
}>) {
    const { storage, dueAt } = props;
    const { target, totals, due } = props.history;
    const unsupported = storage.agentSessionsAvailable === false;
    const layout = useMachineTabCompactLayout();
    const dueRows = due.value?.rows;
    const [searchDraft, setSearchDraft] = React.useState('');
    const [projectDraft, setProjectDraft] = React.useState('');
    const [query, setQuery] = React.useState<LocalHistoryQuery>({ sort: 'newest' });
    const [cursorHistory, setCursorHistory] = React.useState<readonly (string | undefined)[]>([]);
    const list = useLocalHistoryPage(target, query);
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
                ? { ...row, retention: { ...row.retention, ...change } }
                : row) }));
        refresh();
    };
    const cleanup = useMachineStorageCleanup({ serverId: props.serverId, machineId: props.machineId });
    const onCleanupChanged = (agentId: string, { olderThanDays, applied }: AgentCleanupResult) => {
        totals.update(value => ({ ...value, sources: value.sources.map(row =>
            row.cleanup?.allowed && areSameAgentRoutingIdentityV1(row.source.agentId, agentId) ? { ...row, olderThanDays } : row) }));
        // The dock presents this batch, with Undo, like any other move to Trash.
        if (applied?.outcomes.length) cleanup.acceptTrashMove(applied);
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
    const removable = (row: LocalHistorySessionRowV1) => sourcesByKey.get(localHistorySourceKey(row.source))?.bulkRemove?.allowed === true;
    const collectable = rows.flatMap(row => row.item && removable(row) ? [row.item] : []);
    const ticks = !storage.offline && collectable.some(entry => entry.collectable);
    const removes = sources.some(row => row.bulkRemove?.allowed);
    const editQuery = (change: LocalHistoryQuery) => {
        setCursorHistory([]);
        setQuery(current => {
            const next = { ...current, ...change, cursor: undefined };
            if (current.cursor === undefined
                && current.search?.toLowerCase() === next.search?.toLowerCase()
                && current.project?.toLowerCase() === next.project?.toLowerCase()
                && current.sort === next.sort
                && current.leavingSoon === next.leavingSoon
                && (current.source && localHistorySourceKey(current.source)) === (next.source && localHistorySourceKey(next.source))) return current;
            return next;
        });
    };
    const sort = query.sort ?? 'newest';
    const sourceValue = query.source ? localHistorySourceKey(query.source) : '';
    const filter = query.leavingSoon ? 'leavingSoon' : 'all';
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
    const filtered = Boolean(query.search || query.project || query.source || query.leavingSoon);

    return (
        <View testID="machine-storage-agent-sessions" onLayout={layout.onLayout}>
            <StoragePageHead title={t('machineStorage.localHistory.title')} onBack={props.onBack}>
                {headline ? <StorageSayLine lead={headline}
                    text={totals.value?.leavingSoonCount ? `· ${t('machineStorage.localHistory.leavingSoonCount', { count: totals.value.leavingSoonCount })}` : ''} /> : null}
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
                                onPress={() => showLocalHistoryKeepSheet({ rows: dueRows, sources, target, beginDueReview: due.beginReview, onChanged: refreshInventory })} />
                        </ItemGroup>
                    ) : null}
                    {sources.length ? (
                        <ItemGroup title={t('machineStorage.localHistory.retentionTitle')}>
                            {sources.map(row => <AgentRetentionRow key={localHistorySourceKey(row.source)} row={row} compact={layout.compact} target={target} onRetentionChanged={onRetentionChanged} onCleanupChanged={onCleanupChanged} onRetentionStale={refresh} />)}
                        </ItemGroup>
                    ) : null}
                    <ItemGroup title={t('machineStorage.localHistory.sessionsTitle')} surface="none"
                        titleAccessory={refreshing ? <ActivitySpinner size="small" testID="local-history-refreshing" /> : undefined}>
                        <View style={styles.toolbar}>
                            <CompactSearchField testID="local-history-search" value={searchDraft} placeholder={t('machineStorage.localHistory.search')}
                                onChangeText={text => { setSearchDraft(text); if (!text) editQuery({ search: undefined }); }}
                                onSubmitEditing={() => editQuery({ search: searchDraft.trim() || undefined })}
                                style={styles.search} />
                            <CompactSearchField testID="local-history-project" value={projectDraft} placeholder={t('machineStorage.localHistory.project')}
                                onChangeText={text => { setProjectDraft(text); if (!text) editQuery({ project: undefined }); }}
                                onSubmitEditing={() => editQuery({ project: projectDraft.trim() || undefined })}
                                style={styles.search} />
                            <SegmentedTabBar<'all' | 'leavingSoon'> segmentSizing="content" role="radiogroup"
                                accessibilityLabel={t('machineStorage.localHistory.sessionsTitle')} testIDPrefix="local-history-filter"
                                tabs={[
                                    { id: 'all', label: t('machineStorage.localHistory.all'), count: allCounts ? String(count) : undefined },
                                    { id: 'leavingSoon', label: t('machineStorage.localHistory.leavingSoon'), count: totals.value?.leavingSoonCount?.toString() },
                                ]} activeTabId={filter} onSelectTab={id => editQuery({ leavingSoon: id === 'leavingSoon' || undefined })} />
                            {sources.length > 1 ? <PolicyValueSelect testID="local-history-source"
                                label={t('machineStorage.localHistory.allAgents')} value={sourcesByKey.get(sourceValue)?.label ?? t('machineStorage.localHistory.allAgents')}
                                selectedId={sourceValue} choices={[
                                    { id: '', title: t('machineStorage.localHistory.allAgents') },
                                    ...sources.map(row => ({ id: localHistorySourceKey(row.source), title: row.label })),
                                ]} onSelect={id => editQuery({ source: sourcesByKey.get(id)?.source })} /> : null}
                            <PolicyValueSelect testID="local-history-sort"
                                label={t('machineStorage.localHistory.sortLabel')} value={t(`machineStorage.localHistory.sort.${sort}`)}
                                choices={SORTS.map(id => ({ id, title: t(`machineStorage.localHistory.sort.${id}`) }))}
                                selectedId={sort} onSelect={id => editQuery({ sort: SORTS.find(value => value === id) })} />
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
                    {rows.length || cursorHistory.length || list.value?.nextCursor ? (
                        <ItemGroup header="none">
                            {rows.length > 0 && !layout.compact ? <SessionTableHead ticks={ticks} /> : null}
                            {rows.map((row, index) => {
                                const source = sourcesByKey.get(localHistorySourceKey(row.source));
                                return <AgentSessionRow key={localHistoryRowKey(row)} row={row}
                                    removable={removable(row)} collect={!ticks ? undefined
                                        : row.item && removable(row) ? collect.rowProps(row.item, collectable) : null}
                                    namesAgent={sources.some(other => other !== source && other.source.agentId === row.source.agentId)}
                                    source={source} serverId={props.serverId} compact={layout.compact}
                                    disabled={!target.enabled} showDivider={index < rows.length - 1 || Boolean(list.value?.nextCursor || cursorHistory.length)}
                                    onKeep={source?.canKeep && row.leavesAtMs !== null ? () => showLocalHistoryKeepSheet({
                                        rows: [row], sources, target, beginDueReview: due.beginReview, onChanged: refreshInventory,
                                    }) : undefined} />;
                            })}
                            {cursorHistory.length || list.value?.nextCursor ? (
                                <View style={styles.pageControls}>
                                    <Text style={styles.meta}>{t('machineStorage.localHistory.shown', { shown: rows.length, total: pageEntryCount })}</Text>
                                    <View style={styles.toolbar}>
                                        {cursorHistory.length ? <TextLinkButton label={t('common.back')} testID="local-history-previous" disabled={list.pending} onPress={() => {
                                            const previous = cursorHistory.at(-1);
                                            setCursorHistory(history => history.slice(0, -1));
                                            setQuery(current => ({ ...current, cursor: previous }));
                                        }} /> : null}
                                        {list.value?.nextCursor ? <TextLinkButton label={t('machineStorage.localHistory.showMore')}
                                            testID="local-history-next" disabled={list.pending} onPress={() => {
                                                setCursorHistory(history => [...history, query.cursor]);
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
                    {storage.summary && storage.status !== 'policy_unavailable' && (removes || receipt) ? (
                        <StoragePileDock capacityKey={storage.key} serverId={props.serverId} machineId={props.machineId}
                            machineName={props.machineName} summary={storage.summary} compact={layout.compact} readOnly={storage.offline} />
                    ) : null}
                </>
            )}
        </View>
    );
}

/** The width of a row's box, so that the head and a phone row's second line start where the names do. */
function TickSpace() {
    return <View style={styles.tickSpace}><StorageCollectToggle state={null} label="" /></View>;
}

/** The columns' names; a phone row carries its facts beneath the title, so it has none to name (lab `lhTable` phone). */
function SessionTableHead(props: Readonly<{ ticks: boolean }>) {
    return (
        <View style={styles.tableHead} accessibilityRole="header">
            {props.ticks ? <TickSpace /> : null}
            <View style={styles.markSpace} />
            <Text style={[styles.meta, styles.title]}>{t('machineStorage.localHistory.columns.session')}</Text>
            <Text style={[styles.meta, styles.activity]}>{t('machineStorage.localHistory.columns.activity')}</Text>
            <Text style={[styles.meta, styles.size]}>{t('machineStorage.localHistory.columns.size')}</Text>
            <Text style={[styles.meta, styles.subagents]}>{t('machineStorage.localHistory.columns.subagents')}</Text>
            <Text style={[styles.meta, styles.link]}>{t('machineStorage.localHistory.columns.linked')}</Text>
            <Text style={[styles.meta, styles.leaves]}>{t('machineStorage.localHistory.columns.leaves')}</Text>
        </View>
    );
}

function AgentSessionRow(props: Readonly<{
    row: LocalHistorySessionRowV1;
    source: LocalHistorySourceStatus | undefined;
    /** Two stores of one Agent carry the same mark, so their rows also say which. */
    namesAgent: boolean;
    /** Happier can move this Agent's logs to Trash; a row that stays says why. */
    removable: boolean;
    /** The row's box. Null keeps its place where only other rows on the page have one. */
    collect?: ReturnType<StorageCollectController['rowProps']> | null;
    serverId: string;
    compact: boolean;
    disabled: boolean;
    showDivider: boolean;
    onKeep?: () => void;
}>) {
    const router = useRouter();
    const { row, source } = props;
    const title = row.title || row.remoteSessionId;
    const activity = formatStorageDay(row.updatedAtMs);
    const size = row.sizeBytes === null ? '—' : formatMachineBytes(row.sizeBytes, 'storage');
    const leaves = describeLocalHistoryStay(row, props.removable, props.compact);
    const inUse = row.item?.verdict === 'forbidden' && row.item.reason.code === 'in_use';
    const onOpenLinked = row.linkedSessionId ? () => {
        router.push(buildScopedSessionRouteHref({ sessionId: row.linkedSessionId!, serverId: props.serverId }));
    } : undefined;
    const links = leaves || props.onKeep ? (
        <View style={[styles.links, props.compact ? null : styles.leaves]}>
            {leaves && inUse ? <InlineStatus tone="success" label={leaves} />
                : leaves ? <Text style={[styles.meta, props.compact ? null : styles.stay]}>{leaves}</Text> : null}
            {props.onKeep ? <View><TextLinkButton size="meta" label={t('machineStorage.localHistory.keep')} onPress={props.onKeep} disabled={props.disabled} /></View> : null}
        </View>
    ) : null;
    const linked = onOpenLinked && !props.compact ? (
        <IconButton iconName="link" variant="plain" size={24} iconSize={14} tooltip={t('machineStorage.localHistory.linked')}
            accessibilityLabel={t('machineStorage.localHistory.linked')} onPress={onOpenLinked} />
    ) : onOpenLinked ? <TextLinkButton label={t(leaves === null ? 'machineStorage.localHistory.staysLinked' : 'machineStorage.localHistory.linked')} onPress={onOpenLinked} size="meta" /> : null;
    const subtitle = [props.namesAgent ? source?.label : null, row.project, props.compact ? null : row.remoteSessionId]
        .filter(Boolean).join(' · ');
    return (
        <Item testID={`local-history-session-${row.remoteSessionId}`} title={title} titleLines={1} subtitle={subtitle} subtitleLines={1}
            mode="info" showDivider={props.showDivider} accessoryMaxWidth="row"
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
                        {row.subagentTranscripts ?? '—'}
                    </Text>
                    <View style={styles.link}>{linked}</View>
                    {links}
                </View>
            )}
            bottomElementInset="text"
            bottomElement={props.compact ? (
                <View style={styles.compactDetails}>
                    <Text style={styles.meta}>{activity}{row.subagentTranscripts ? ` · ${t('machineStorage.localHistory.subagents', { count: row.subagentTranscripts })}` : null}</Text>
                    {links}
                    {linked}
                </View>
            ) : undefined} />
    );
}

const AGENT_MARK_PX = 18;

const styles = StyleSheet.create((theme) => ({
    lead: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    markSpace: { width: AGENT_MARK_PX, marginRight: HAPPIER_PAGE_METRICS.rowLeadingGapPx - theme.space.s8 },
    toolbar: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
    search: { minWidth: 145, flex: 1 },
    tableHead: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s8,
        borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border.subtle },
    tickSpace: { marginRight: HAPPIER_PAGE_METRICS.rowLeadingGapPx - theme.space.s8 },
    compactDetails: { alignItems: 'flex-start', gap: theme.space.s4 },
    figures: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    title: { flex: 1 },
    activity: { width: 85 },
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
