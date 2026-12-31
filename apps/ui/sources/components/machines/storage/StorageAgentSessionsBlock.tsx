import * as React from 'react';

import { readHappierVisibleLayoutWidth } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { View } from 'react-native';

import { AgentGlyphSlotMark } from '@/agents/registry/AgentIcon';
import { StorageBreakdownRow, StorageBreakdownTrailingText } from '@/components/storage/StorageBreakdownRow';
import { Item } from '@/components/ui/lists/Item';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import type { useMachineLocalHistory, useLocalHistoryDue, useLocalHistoryTotals } from '@/sync/domains/machines/storage/useMachineLocalHistory';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import { showLocalHistoryKeepSheet } from './LocalHistoryKeepSheet';
import { agentSessionsStay, describeAgentSessionFacts, formatAgentSessionsTotal, localHistorySourceKey, presentLocalHistorySources, type LocalHistorySourceStatus } from './localHistoryPresentation';
import { FULL_FIGURES_MIN_ROW, StorageSectionAccessory } from './StorageBreakdown';
import { formatStorageDay } from './storageCategoryText';
import { StorageHint } from './StoragePageHead';
import { describeStorageFailure, formatStorageSize } from './storageViewModel';

export function StorageKeptReviewDate({ dueAt }: Readonly<{ dueAt: number | null }>) {
    if (dueAt === null) return null;
    return (
        <ItemGroup header="none">
            <Item testID="machine-storage-kept-review-date" mode="info"
                title={t('machineStorage.localHistory.keptReviewFrom', { date: formatStorageDay(dueAt) })} />
        </ItemGroup>
    );
}

export type MachineStorageHistory = Readonly<{
    target: ReturnType<typeof useMachineLocalHistory>;
    totals: ReturnType<typeof useLocalHistoryTotals>;
    due: ReturnType<typeof useLocalHistoryDue>;
}>;

export function StorageDueReadNotice({ due, insideGroup = false }: Readonly<{
    due: MachineStorageHistory['due'];
    insideGroup?: boolean;
}>) {
    if (!due.failure && !due.value?.incomplete) return null;
    const card = (
        <SurfaceStateCard kind="warning" title={t('machineStorage.localHistory.dueOfflineTitle')}
            {...(due.failure ? describeStorageFailure(due.failure, { closedCopyOnly: true }) : {})}
            action={{ label: t('machineStorage.tryAgain'), onPress: due.retry, testID: 'local-history-due-retry' }} />
    );
    return insideGroup ? card : <ItemGroup header="none">{card}</ItemGroup>;
}

/** What the Agents keep here (lab `lhStorage`): one breakdown row per Agent, on the scale of the largest. */
export function StorageAgentSessionsBlock({ history, machineName, compact, onOpen }: Readonly<{
    history: MachineStorageHistory;
    machineName: string;
    compact: boolean;
    /** The table of every Agent, or of the one whose row was pressed. */
    onOpen: (source?: LocalHistorySourceStatus['source']) => void;
}>) {
    const [width, setWidth] = React.useState(0);
    const { target, totals, due } = history;
    const statuses = totals.value?.sources;
    // Largest first, like the kinds above; a store that gives no size reads last.
    const sources = React.useMemo(() => statuses && [...presentLocalHistorySources(statuses)]
        .sort((left, right) => (right.sizeBytes ?? -1) - (left.sizeBytes ?? -1)), [statuses]);
    const dueRows = due.value?.rows;
    const largest = Math.max(0, ...(sources?.map(row => row.sizeBytes ?? 0) ?? []));
    const amount = formatAgentSessionsTotal(sources);
    const count = sources?.length && sources.every(row => row.count !== null) ? sources.reduce((sum, row) => sum + (row.count ?? 0), 0) : null;
    return (
        <>
            <ItemGroup title={t('machineStorage.localHistory.title')}
                titleAccessory={amount ? (
                    <StorageSectionAccessory text={compact ? amount : t('machineStorage.localHistory.agentsKeep', { amount, machine: machineName })} />
                ) : undefined}
                action={<SectionActionButton testID="machine-storage-agent-sessions-entry" destination onPress={() => onOpen()}
                    title={count === null ? t('machineStorage.localHistory.openTable') : t('machineStorage.localHistory.allCount', { count })}
                    accessibilityLabel={t('machineStorage.localHistory.openTable')} />}>
                {sources?.length ? (
                    <View onLayout={event => {
                        const visibleWidth = readHappierVisibleLayoutWidth(event.nativeEvent.layout.width);
                        if (visibleWidth !== null) setWidth(Math.round(visibleWidth));
                    }}>
                        {sources.map((row, index) => (
                            <StorageBreakdownRow key={localHistorySourceKey(row.source)} testID={`machine-storage-agent-sessions-${row.source.agentId}-${index}`}
                                icon={<AgentGlyphSlotMark agentId={row.source.agentId} slotPx={18} />} title={row.label} facts={describeAgentSessionFacts(row)} compactFactsLines={2}
                                bytes={row.sizeBytes} largest={largest} size={row.sizeBytes === null ? '–' : formatStorageSize(row.sizeBytes, false)}
                                trailing={agentSessionsStay(row) ? <StorageBreakdownTrailingText text={t('machineStorage.localHistory.agentStays')} />
                                    : row.leavingSoonCount !== undefined ? <StorageBreakdownTrailingText strong={formatWithCachedNumberFormatter(row.leavingSoonCount)}
                                        text={t('machineStorage.localHistory.leaveSoon', { count: row.leavingSoonCount })} /> : null}
                                compact={compact} narrowFigures={width < FULL_FIGURES_MIN_ROW}
                                showDivider={index < sources.length - 1} onPress={() => onOpen(row.source)} />
                        ))}
                    </View>
                ) : null}
                <StorageDueReadNotice due={due} insideGroup />
            </ItemGroup>
            {dueRows?.length ? (
                <StorageHint icon="info" text={`${t('machineStorage.localHistory.dueCount', { count: dueRows.length })}.`} action={{
                    label: t('approvals.review'), testID: 'machine-storage-kept-review',
                    onPress: () => showLocalHistoryKeepSheet({ rows: dueRows, sources, target, beginDueReview: due.beginReview, onChanged: totals.retry, dueOnMachine: machineName }),
                }} />
            ) : null}
        </>
    );
}
