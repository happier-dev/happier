import * as React from 'react';

import { PolicyValueSelect } from '@/components/machines/policy/PolicyValueSelect';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Item } from '@/components/ui/lists/Item';
import { Icon } from '@/components/ui/icons/Icon';
import { Modal } from '@/modal';
import type { PileApplyResultV1 } from '@happier-dev/protocol/storage/storageV1';
import type { AgentLocalHistoryRetentionV1 } from '@happier-dev/protocol/storage/localHistoryV1';
import type { MachineStorageFailure } from '@/sync/domains/machines/storage/machineRpc';
import type { useMachineLocalHistory } from '@/sync/domains/machines/storage/useMachineLocalHistory';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { showCleanupPreviewSheet } from './CleanupPreviewSheet';
import { SwitchRuleRow } from './StorageTidySettings';

import {
    describeAgentRetention,
    describeAgentSessionFootprint,
    formatLocalHistoryDays,
    localHistoryFailureMessage,
    type LocalHistorySourceStatus,
} from './localHistoryPresentation';

export const AgentRetentionRow = React.memo(function AgentRetentionRow(props: Readonly<{
    row: LocalHistorySourceStatus;
    machineName: string;
    target: ReturnType<typeof useMachineLocalHistory>;
    onChanged: (result?: PileApplyResultV1) => void;
    onRetentionChanged: (source: LocalHistorySourceStatus['source'], change: Pick<AgentLocalHistoryRetentionV1, 'currentDays' | 'never'>) => void;
    onBrowseCleanup: (source: LocalHistorySourceStatus['source']) => void;
    showDivider?: boolean;
}>) {
    const { row, target, onChanged } = props;
    const [busy, setBusy] = React.useState(false);
    const retention = row.retention;
    const period = retention ? retention.currentDays ?? retention.defaultDays : null;
    const current = retention?.never ? 'never' : period === null ? null : String(period);
    const disabled = busy || !target.enabled;
    const testID = `local-history-retention-${row.source.agentId}-${row.source.sourceKey}`;
    const subtitle = [describeAgentSessionFootprint(row), describeAgentRetention(row)].filter(Boolean).join(' · ');

    function showFailure(failure: MachineStorageFailure) {
        if (failure.reason !== 'declined') Modal.alert(t('machineStorage.localHistory.changeFailed'), localHistoryFailureMessage(failure));
    }

    async function saveRetention(selection: string) {
        if (!retention || selection === current) return;
        const days = selection === 'never' ? 'never' : Number(selection);
        setBusy(true);
        try {
            let reviewedByPerson = false;
            // A longer period can't remove any of the sessions currently kept. The Action still
            // binds admission to the visible current value when the write reaches the machine.
            if (days !== 'never' && (retention.never || days < (retention.currentDays ?? retention.defaultDays))) {
                const preview = await target.previewRetention({ source: row.source, days });
                if (!preview.ok) { showFailure(preview); return; }
                const count = preview.value.retentionPreviewCount;
                if (count !== undefined) {
                    reviewedByPerson = await Modal.confirm(
                        t('machineStorage.localHistory.shortenTitle'),
                        t('machineStorage.localHistory.shorten', { label: row.label, days: formatLocalHistoryDays(days), count }),
                        { destructive: true, confirmText: t('machineStorage.localHistory.shortenConfirm') },
                    );
                    if (!reviewedByPerson) return;
                }
            }
            const result = await target.setRetention({ source: row.source, days, expectedCurrentDays: retention.currentDays }, reviewedByPerson);
            if (result.ok) props.onRetentionChanged(row.source, result.value);
            else showFailure(result);
        } finally {
            setBusy(false);
        }
    }

    function openCleanup() {
        showCleanupPreviewSheet({ row, target, machineName: props.machineName, onChanged });
    }

    async function disableCleanup() {
        setBusy(true);
        try {
            const result = await target.setCleanup(row.source.agentId, null, row.olderThanDays, false);
            if (result.ok) onChanged();
            else showFailure(result);
        } finally {
            setBusy(false);
        }
    }

    if (!retention && row.storage === 'files') {
        return (
            <SwitchRuleRow testID={testID} title={row.label} subtitle={subtitle} failed={false}
                value={row.olderThanDays !== null} editable={!disabled} showDivider={props.showDivider}
                onToggle={value => value ? openCleanup() : fireAndForget(disableCleanup(), { tag: 'AgentRetentionRow.disableCleanup' })}>
                {row.olderThanDays !== null ? (
                    <>
                        <TextLinkButton label={t('machineStorage.localHistory.cleanupEdit')} onPress={openCleanup} disabled={disabled} />
                        <TextLinkButton label={t('machineStorage.localHistory.cleanupBrowse')} disabled={disabled}
                            onPress={() => props.onBrowseCleanup(row.source)} />
                    </>
                ) : null}
            </SwitchRuleRow>
        );
    }

    return (
        <Item testID={testID} title={row.label} subtitle={subtitle} subtitleLines={3} showDivider={props.showDivider}
            mode="info" accessoryLayout="adaptive" icon={<Icon name="chat" size={18} />}
            rightElement={retention && current !== null ? (
                <PolicyValueSelect testID={`${testID}-period`} label={t('machineStorage.localHistory.retentionLabel')}
                    value={current === 'never' ? t('machineStorage.localHistory.never') : formatLocalHistoryDays(Number(current))}
                    selectedId={current} disabled={disabled || !retention.writable}
                    choices={[
                        ...retention.presets.map(days => ({ id: String(days), title: formatLocalHistoryDays(days) })),
                        ...(retention.neverDays === null ? [] : [{ id: 'never', title: t('machineStorage.localHistory.never') }]),
                    ]}
                    onSelect={id => fireAndForget(saveRetention(id), { tag: 'AgentRetentionRow.save' })} />
            ) : undefined}
        />
    );
});
