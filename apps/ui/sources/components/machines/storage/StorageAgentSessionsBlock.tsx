import * as React from 'react';

import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import type { useMachineLocalHistory, useLocalHistoryDue, useLocalHistoryTotals } from '@/sync/domains/machines/storage/useMachineLocalHistory';
import { t } from '@/text';

import { showLocalHistoryKeepSheet } from './LocalHistoryKeepSheet';
import { describeAgentSessionFootprint, localHistorySourceKey } from './localHistoryPresentation';
import { formatStorageDay } from './storageCategoryText';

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

export function StorageAgentSessionsBlock({ history, onOpen }: Readonly<{
    history: MachineStorageHistory;
    onOpen: () => void;
}>) {
    const { target, totals, due } = history;
    const sources = totals.value?.sources;
    const dueRows = due.value?.rows;
    return (
        <ItemGroup title={t('machineStorage.localHistory.title')}>
            {sources?.map(row => (
                <Item key={localHistorySourceKey(row.source)} title={row.label} mode="info"
                    subtitle={describeAgentSessionFootprint(row) || undefined} icon={<Icon name="chat" size={18} />} />
            ))}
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
