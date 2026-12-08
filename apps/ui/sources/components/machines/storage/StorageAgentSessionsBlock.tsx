import * as React from 'react';

import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import { useMachineKeptReviewDate, useMachineLocalHistory, useLocalHistoryDue, useLocalHistoryTotals } from '@/sync/domains/machines/storage/useMachineLocalHistory';
import { useServerScopedMachine } from '@/sync/store/hooks';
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

export function StorageAgentSessionsBlock(props: Readonly<{
    machineId: string;
    serverId: string;
    revision: number;
    onOpen: () => void;
}>) {
    const managesLocalHistory = useServerScopedMachine(props.serverId, props.machineId, canManageMachine);
    const target = useMachineLocalHistory({ ...props, enabled: managesLocalHistory });
    const state = useLocalHistoryTotals(target, props.revision);
    const due = useLocalHistoryDue(target, useMachineKeptReviewDate(props));
    const sources = state.value?.sources;
    const dueRows = due.value?.rows;
    if (!managesLocalHistory) return null;
    return (
        <ItemGroup title={t('machineStorage.localHistory.title')}>
            {sources?.map(row => (
                <Item key={localHistorySourceKey(row.source)} title={row.label} mode="info"
                    subtitle={describeAgentSessionFootprint(row) || undefined} icon={<Icon name="chat" size={18} />} />
            ))}
            {dueRows?.length ? (
                <Item title={t('machineStorage.localHistory.dueCount', { count: dueRows.length })}
                    onPress={() => showLocalHistoryKeepSheet({ rows: dueRows, sources, target, onChanged: () => { state.retry(); due.retry(); } })} />
            ) : null}
            <Item testID="machine-storage-agent-sessions-entry"
                title={t('machineStorage.localHistory.openTable')}
                subtitle={t('machineStorage.localHistory.entryDescription')} onPress={props.onOpen} />
        </ItemGroup>
    );
}
