import * as React from 'react';

import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import type { useMachineLocalHistory, useLocalHistoryDue, useLocalHistoryTotals } from '@/sync/domains/machines/storage/useMachineLocalHistory';
import { t } from '@/text';

import { showLocalHistoryKeepSheet } from './LocalHistoryKeepSheet';
import { describeAgentSessionFootprint, localHistorySourceKey, presentLocalHistorySources } from './localHistoryPresentation';
import { formatStorageDay } from './storageCategoryText';
import { describeStorageFailure } from './storageViewModel';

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

export function StorageAgentSessionsBlock({ history, onOpen }: Readonly<{
    history: MachineStorageHistory;
    onOpen: () => void;
}>) {
    const { target, totals, due } = history;
    const statuses = totals.value?.sources;
    const sources = React.useMemo(() => statuses && presentLocalHistorySources(statuses), [statuses]);
    const dueRows = due.value?.rows;
    return (
        <ItemGroup title={t('machineStorage.localHistory.title')}>
            {sources?.map(row => (
                <Item key={localHistorySourceKey(row.source)} title={row.label} mode="info"
                    subtitle={describeAgentSessionFootprint(row) || undefined} icon={<Icon name="chat" size={18} />} />
            ))}
            <StorageDueReadNotice due={due} insideGroup />
            {dueRows?.length ? (
                <Item title={t('machineStorage.localHistory.dueCount', { count: dueRows.length })}
                    onPress={() => showLocalHistoryKeepSheet({ rows: dueRows, sources, target, beginDueReview: due.beginReview, onChanged: totals.retry })} />
            ) : null}
            <Item testID="machine-storage-agent-sessions-entry"
                title={t('machineStorage.localHistory.openTable')}
                subtitle={t('machineStorage.localHistory.entryDescription')} onPress={onOpen} />
        </ItemGroup>
    );
}
