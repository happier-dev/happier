import * as React from 'react';

import { PolicyValueSelect } from '@/components/machines/policy/PolicyValueSelect';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { Modal } from '@/modal';
import type { MachineStorageFailure } from '@/sync/domains/machines/storage/machineRpc';
import type { useMachineLocalHistory } from '@/sync/domains/machines/storage/useMachineLocalHistory';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import {
    describeAgentRetention,
    describeAgentSessionFootprint,
    describeNeverRetention,
    formatLocalHistoryDays,
    localHistoryFailureMessage,
    readRetentionChoices,
    type LocalHistorySourceStatus,
} from './localHistoryPresentation';

type RetentionValue = Readonly<{ currentDays: number | null; never: boolean }>;

export const AgentRetentionRow = React.memo(function AgentRetentionRow({ row, target, onRetentionChanged, onRetentionStale }: Readonly<{
    row: LocalHistorySourceStatus;
    target: Pick<ReturnType<typeof useMachineLocalHistory>, 'previewRetention' | 'setRetention'>;
    onRetentionChanged: (source: LocalHistorySourceStatus['source'], value: RetentionValue) => void;
    /** The period moved since it was shown: the page reads it again. */
    onRetentionStale: () => void;
}>) {
    const [saving, setSaving] = React.useState(false);
    const id = `local-history-retention-${row.source.agentId}-${row.source.sourceKey}`;
    const subtitle = [describeAgentSessionFootprint(row), describeAgentRetention(row)].filter(Boolean).join(' · ');
    const choice = readRetentionChoices(row.retention);

    function showFailure(failure: MachineStorageFailure) {
        if (failure.reason === 'declined') return;
        Modal.alert(t('machineStorage.localHistory.changeFailed'), localHistoryFailureMessage(failure));
        if (failure.errorCode === 'local_history_policy_changed') onRetentionStale();
    }

    async function save(selection: string) {
        if (!choice || selection === choice.selectedId) return;
        const days = selection === 'never' ? 'never' : Number(selection);
        let reviewedByPerson = false;
        // A longer period removes nothing. A shorter one lets the Agent remove older logs, Kept ones too, so the
        // person sees how many first. The machine still applies it only against the period shown here.
        if (days !== 'never' && (choice.never || days < choice.currentDays)) {
            const preview = await target.previewRetention(row.source, days);
            if (!preview.ok) return showFailure(preview);
            const count = preview.value.retentionPreviewCount;
            if (count === undefined) {
                Modal.alert(t('machineStorage.localHistory.changeFailed'), t('machineStorage.localHistory.changed'));
                onRetentionStale();
                return;
            }
            reviewedByPerson = await Modal.confirm(
                t('machineStorage.localHistory.shortenTitle'),
                t('machineStorage.localHistory.shorten', { label: row.label, days: formatLocalHistoryDays(days), count }),
                { destructive: true, confirmText: t('machineStorage.localHistory.shortenConfirm') },
            );
            if (!reviewedByPerson) return;
        }
        const result = await target.setRetention({ source: row.source, days, expectedCurrentDays: choice.expectedCurrentDays }, reviewedByPerson);
        if (result.ok) onRetentionChanged(row.source, result.value);
        else showFailure(result);
    }

    const accessory = choice ? (
        <PolicyValueSelect testID={`${id}-period`} label={t('machineStorage.localHistory.retentionLabel')}
            value={choice.never ? t('machineStorage.localHistory.never') : formatLocalHistoryDays(choice.currentDays)}
            selectedId={choice.selectedId} disabled={saving}
            choices={[
                ...choice.presets.map(days => ({ id: String(days), title: formatLocalHistoryDays(days) })),
                ...(choice.neverDays === null ? [] : [{
                    id: 'never', title: t('machineStorage.localHistory.never'), subtitle: describeNeverRetention(row.label, choice.neverDays),
                }]),
            ]}
            onSelect={selection => {
                setSaving(true);
                fireAndForget(save(selection).finally(() => setSaving(false)), { tag: 'AgentRetentionRow.save' });
            }} />
    ) : null;
    return <Item testID={id} title={row.label} subtitle={subtitle} subtitleLines={3} mode="info"
        icon={<Icon name="chat" size={18} />} rightElement={accessory} />;
});
