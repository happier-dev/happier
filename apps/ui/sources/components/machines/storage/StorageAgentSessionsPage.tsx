import * as React from 'react';
import { View } from 'react-native';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { StyleSheet } from 'react-native-unistyles';
import { happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';
import type { LocalHistorySessionRowV1 } from '@happier-dev/protocol/storage/localHistoryV1';

import { useMachineTabCompactLayout } from '@/components/machines/page/useMachineTabCompactLayout';
import { PolicyValueSelect } from '@/components/machines/policy/PolicyValueSelect';
import { formatMachineBytes } from '@/components/machines/vitals/machineVitalsPresentation';
import { StorageSayLine } from '@/components/storage/StorageSayLine';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { Modal } from '@/modal';
import { useMachineStorageSummary } from '@/sync/domains/machines/storage/useMachineStorageSummary';
import { useMachineKeptReviewDate, useMachineLocalHistory, useLocalHistoryDue, useLocalHistoryPage, useLocalHistoryTotals, type LocalHistoryQuery } from '@/sync/domains/machines/storage/useMachineLocalHistory';
import { t } from '@/text';

import { AgentRetentionRow } from './AgentRetentionRow';
import { StorageKeptReviewDate } from './StorageAgentSessionsBlock';
import { localHistoryRowKey, showLocalHistoryKeepSheet } from './LocalHistoryKeepSheet';
import { formatLocalHistoryCount, localHistoryFailureMessage, localHistorySourceKey, type LocalHistorySourceStatus } from './localHistoryPresentation';
import { StoragePageHead } from './StoragePageHead';
import { formatStorageDay } from './storageCategoryText';
import { describeStorageFailure, formatStorageSize } from './storageViewModel';

type Target = Readonly<{ machineId: string; serverId: string; machineName: string }>;
const SORTS = ['newest', 'oldest', 'largest', 'leaving'] as const satisfies readonly NonNullable<LocalHistoryQuery['sort']>[];
const NO_ROWS: readonly LocalHistorySessionRowV1[] = [];
const NO_SOURCES: readonly LocalHistorySourceStatus[] = [];

export function StorageAgentSessionsPage(props: Target & Readonly<{ onBack: () => void }>) {
    const storage = useMachineStorageSummary(props);
    const target = useMachineLocalHistory({ ...props, enabled: storage.agentSessionsAvailable === true });
    const unsupported = storage.agentSessionsAvailable === false;
    const layout = useMachineTabCompactLayout();
    const revision = storage.itemsRevision;
    const totals = useLocalHistoryTotals(target, revision);
    const dueAt = useMachineKeptReviewDate(props);
    const due = useLocalHistoryDue(target, dueAt);
    const dueRows = due.value?.rows;
    const [searchDraft, setSearchDraft] = React.useState('');
    const [projectDraft, setProjectDraft] = React.useState('');
    const [query, setQuery] = React.useState<LocalHistoryQuery>({ sort: 'newest' });
    const [cursorHistory, setCursorHistory] = React.useState<readonly (string | undefined)[]>([]);
    const list = useLocalHistoryPage(target, query, revision);
    const rows = list.value?.rows ?? NO_ROWS;
    const unavailable = list.value?.unavailableSources;
    const sources = totals.value?.sources ?? NO_SOURCES;
    const sourcesByKey = React.useMemo(() => new Map(sources.map(row => [localHistorySourceKey(row.source), row])), [sources]);
    const refresh = () => {
        totals.retry();
        list.retry();
        due.retry();
    };
    const setNever = async (source: LocalHistorySourceStatus['source']) => {
        const result = await target.setNever(source);
        if (!result.ok) {
            Modal.alert(t('machineStorage.localHistory.changeFailed'), localHistoryFailureMessage(result));
            return;
        }
        const key = localHistorySourceKey(source);
        totals.update(value => ({ ...value, sources: value.sources.map(row =>
            row.retention && localHistorySourceKey(row.source) === key
                ? { ...row, retention: { ...row.retention, ...result.value } }
                : row) }));
        list.retry();
        due.retry();
    };
    const editQuery = (change: LocalHistoryQuery) => {
        setCursorHistory([]);
        setQuery(current => ({ ...current, ...change, cursor: undefined }));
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
    const pending = list.pending || storage.agentSessionsAvailable === null;
    const retry = () => { if (storage.agentSessionsAvailable === null) storage.retry(); refresh(); };
    const failure = totals.failure ?? list.failure ?? storage.failure;
    const pageEntryCount = list.value?.totalCount ?? rows.length;
    const filtered = Boolean(query.search || query.project || query.source || query.leavingSoon);

    return (
        <View testID="machine-storage-agent-sessions" onLayout={layout.onLayout}>
            <StoragePageHead title={t('machineStorage.localHistory.title')} onBack={props.onBack}>
                {headline ? <StorageSayLine lead={headline}
                    text={totals.value?.leavingSoonCount ? t('machineStorage.localHistory.leavingSoonCount', { count: totals.value.leavingSoonCount }) : ''} /> : null}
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
                    {due.value?.incomplete ? (
                        <ItemGroup header="none">
                            <SurfaceStateCard kind="warning" title={t('machineStorage.localHistory.dueOfflineTitle')}
                                action={{ label: t('machineStorage.tryAgain'), onPress: due.retry, testID: 'local-history-due-retry' }} />
                        </ItemGroup>
                    ) : null}
                    {dueRows?.length ? (
                        <ItemGroup header="none">
                            <Item testID="local-history-due-review" title={t('machineStorage.localHistory.dueCount', { count: dueRows.length })}
                                onPress={() => showLocalHistoryKeepSheet({ rows: dueRows, sources, target, onChanged: refresh })} />
                        </ItemGroup>
                    ) : null}
                    {sources.length ? (
                        <ItemGroup title={t('machineStorage.localHistory.retentionTitle')}>
                            {sources.map(row => <AgentRetentionRow key={localHistorySourceKey(row.source)} row={row} onSetNever={setNever} />)}
                        </ItemGroup>
                    ) : null}
                    <ItemGroup title={t('machineStorage.localHistory.sessionsTitle')} surface="none">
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
                                title={row.label} reason={t('machineStorage.localHistory.sourceUnavailable')} diagnosticCode={row.code} />)}
                        </ItemGroup>
                    ) : null}
                    {rows.length ? (
                        <ItemGroup header="none">
                            <SessionTableHead compact={layout.compact} />
                            {rows.map((row, index) => {
                                const source = sourcesByKey.get(localHistorySourceKey(row.source));
                                return <AgentSessionRow key={localHistoryRowKey(row)} row={row}
                                    source={source} serverId={props.serverId} compact={layout.compact}
                                    disabled={!target.enabled} showDivider={index < rows.length - 1 || Boolean(list.value?.nextCursor || cursorHistory.length)}
                                    onKeep={source?.canKeep && row.leavesAtMs !== null ? () => showLocalHistoryKeepSheet({
                                        rows: [row], sources, target, onChanged: refresh,
                                    }) : undefined} />;
                            })}
                            {cursorHistory.length || list.value?.nextCursor ? (
                                <View style={styles.pageControls}>
                                    <Text style={styles.meta}>{t('machineStorage.localHistory.shown', { shown: rows.length, total: pageEntryCount })}</Text>
                                    <View style={styles.toolbar}>
                                        {cursorHistory.length ? <TextLinkButton label={t('common.back')} testID="local-history-previous" onPress={() => {
                                            const previous = cursorHistory.at(-1);
                                            setCursorHistory(history => history.slice(0, -1));
                                            setQuery(current => ({ ...current, cursor: previous }));
                                        }} /> : null}
                                        {list.value?.nextCursor ? <TextLinkButton label={t('machineStorage.localHistory.showMore')}
                                            testID="local-history-next" onPress={() => {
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
                </>
            )}
        </View>
    );
}

function SessionTableHead(props: Readonly<{ compact: boolean }>) {
    return (
        <View style={styles.tableHead} accessibilityRole="header">
            <Text style={[styles.meta, styles.title]}>{t('machineStorage.localHistory.columns.session')}</Text>
            {!props.compact ? <>
                <Text style={[styles.meta, styles.activity]}>{t('machineStorage.localHistory.columns.activity')}</Text>
                <Text style={[styles.meta, styles.size]}>{t('machineStorage.localHistory.columns.size')}</Text>
                <Text style={[styles.meta, styles.subagents]}>{t('machineStorage.localHistory.columns.subagents')}</Text>
                <Text style={[styles.meta, styles.link]}>{t('machineStorage.localHistory.columns.linked')}</Text>
                <Text style={[styles.meta, styles.leaves]}>{t('machineStorage.localHistory.columns.leaves')}</Text>
            </> : null}
        </View>
    );
}

function AgentSessionRow(props: Readonly<{
    row: LocalHistorySessionRowV1;
    source: LocalHistorySourceStatus | undefined;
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
    const leaves = row.item?.reason.code === 'in_use' ? t('machineStorage.localHistory.inUse')
        : row.leavesAtMs === null ? t('machineStorage.localHistory.stays')
            : t(row.kept ? 'machineStorage.localHistory.keptUntil' : 'machineStorage.localHistory.leavesOn', { date: formatStorageDay(row.leavesAtMs) });
    const onOpenLinked = row.linkedSessionId ? () => {
        router.push(buildScopedSessionRouteHref({ sessionId: row.linkedSessionId!, serverId: props.serverId }));
    } : undefined;
    const links = (
        <View style={[styles.links, props.compact ? null : styles.leaves]}>
            <Text style={styles.meta} numberOfLines={1}>{leaves}</Text>
            {props.onKeep ? <TextLinkButton size="meta" label={t('machineStorage.localHistory.keep')} onPress={props.onKeep} disabled={props.disabled} /> : null}
        </View>
    );
    const linked = onOpenLinked ? <TextLinkButton label={t('machineStorage.localHistory.linked')} onPress={onOpenLinked} size="meta" /> : null;
    const subtitle = [source?.label ?? row.source.agentId, row.project, props.compact ? activity : row.remoteSessionId,
        props.compact && row.subagentTranscripts ? t('machineStorage.localHistory.subagents', { count: row.subagentTranscripts }) : null]
        .filter(Boolean).join(' · ');
    return (
        <Item testID={`local-history-session-${row.remoteSessionId}`} title={title} subtitle={subtitle} subtitleLines={1}
            mode="info" showDivider={props.showDivider} accessoryMaxWidth="row"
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
            bottomElement={props.compact ? (
                <View style={styles.figures}>{links}{linked}</View>
            ) : undefined} />
    );
}

const styles = StyleSheet.create((theme) => ({
    toolbar: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8 },
    search: { minWidth: 145, flex: 1 },
    tableHead: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s8,
        borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border.subtle },
    figures: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    title: { flex: 1 },
    activity: { width: 85 },
    size: { width: 72, textAlign: 'right' },
    subagents: { width: 75, textAlign: 'right' },
    link: { width: 55, alignItems: 'center', textAlign: 'center' },
    leaves: { width: 118, alignItems: 'flex-end', textAlign: 'right' },
    links: { gap: theme.space.s4 },
    meta: { ...Typography.default(), ...happierPageTextMetrics('meta'), color: theme.colors.text.secondary },
    number: { ...Typography.default('medium'), ...happierPageTextMetrics('rowTitle'), fontVariant: ['tabular-nums'], color: theme.colors.text.primary },
    pageControls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: theme.space.s12 },
}));
