import * as React from 'react';

import { PolicyValueSelect } from '@/components/machines/policy/PolicyValueSelect';
import { AgentGlyphSlotMark } from '@/agents/registry/AgentIcon';
import { Item } from '@/components/ui/lists/Item';
import { Modal } from '@/modal';
import { localHistoryCleanupNeedsReview, type LocalHistoryCleanupSetResultV1Schema } from '@happier-dev/protocol/storage/localHistoryV1';
import { formatMachineBytes } from '@/components/machines/vitals/machineVitalsPresentation';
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
import { AGENT_SESSION_CLEANUP_PRESET_DAYS } from './storageTidyChoices';

type RetentionValue = Readonly<{ currentDays: number | null; never: boolean }>;
export type AgentCleanupResult = ReturnType<typeof LocalHistoryCleanupSetResultV1Schema.parse>;
const CLEANUP_OFF = 'off';

export const AgentRetentionRow = React.memo(function AgentRetentionRow({ row, compact, target, onRetentionChanged, onCleanupChanged, onRetentionStale }: Readonly<{
    row: LocalHistorySourceStatus;
    /** A phone's title line holds the name alone (lab `lhTable` phone); the overview row above already counts. */
    compact: boolean;
    target: Pick<ReturnType<typeof useMachineLocalHistory>, 'previewRetention' | 'setRetention' | 'previewCleanup' | 'setCleanup'>;
    onRetentionChanged: (source: LocalHistorySourceStatus['source'], value: RetentionValue) => void;
    onCleanupChanged: (agentId: string, result: AgentCleanupResult) => void;
    /** The period moved since it was shown: the page reads it again. */
    onRetentionStale: () => void;
}>) {
    const [saving, setSaving] = React.useState(false);
    const id = `local-history-retention-${row.source.agentId}-${row.source.sourceKey}`;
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

    /** Off and a longer period move nothing and apply at once. Turning on or a shorter one shows what goes to Trash first. */
    async function saveCleanup(selection: string): Promise<void> {
        const { agentId } = row.source;
        const expectedCurrentDays = row.olderThanDays;
        const olderThanDays = selection === CLEANUP_OFF ? null : Number(selection);
        if (olderThanDays === expectedCurrentDays) return;
        let reviewedBatch: string | undefined;
        if (olderThanDays !== null && localHistoryCleanupNeedsReview(olderThanDays, expectedCurrentDays)) {
            const preview = await target.previewCleanup(agentId, olderThanDays);
            if (!preview.ok) return showFailure(preview);
            const { count, bytes } = preview.value;
            reviewedBatch = preview.value.reviewedBatch;
            if (!reviewedBatch) {
                Modal.alert(t('machineStorage.localHistory.changeFailed'), t('machineStorage.localHistory.cleanupPreviewIncomplete'));
                return;
            }
            const days = formatLocalHistoryDays(olderThanDays);
            const confirmed = await Modal.confirm(
                t('machineStorage.localHistory.cleanupTitle', { label: row.label }),
                count === 0 ? t('machineStorage.localHistory.cleanupPreviewNone', { days })
                    : t('machineStorage.localHistory.cleanupPreview', { count, size: formatMachineBytes(bytes, 'storage'), days }),
                { confirmText: count === 0 ? t('common.save') : t('machineStorage.review.moveToTrash', { count }) },
            );
            if (!confirmed) return;
        }
        const result = await target.setCleanup({ agentId, olderThanDays, expectedCurrentDays,
            ...(reviewedBatch ? { reviewedBatch } : {}) }, reviewedBatch !== undefined);
        if (result.ok) {
            onCleanupChanged(agentId, result.value);
            if (result.value.applicationFailure) {
                Modal.alert(t('common.warning'), t('machineStorage.localHistory.cleanupApplicationFailed'));
            }
            return;
        }
        // Other Sessions are due than the person saw: they see the new number before anything moves.
        if (result.errorCode === 'local_history_batch_changed') return saveCleanup(selection);
        showFailure(result);
    }

    const run = (change: Promise<void>) => {
        setSaving(true);
        fireAndForget(change.finally(() => setSaving(false)), { tag: 'AgentRetentionRow.save' });
    };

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
            onSelect={selection => run(save(selection))} />
    ) : row.cleanup?.allowed ? (
        <PolicyValueSelect testID={`${id}-cleanup`} label={t('machineStorage.localHistory.cleanupLabel')}
            value={row.olderThanDays === null ? t('common.off') : formatLocalHistoryDays(row.olderThanDays)}
            selectedId={row.olderThanDays === null ? CLEANUP_OFF : String(row.olderThanDays)} disabled={saving}
            choices={[
                { id: CLEANUP_OFF, title: t('common.off') },
                ...AGENT_SESSION_CLEANUP_PRESET_DAYS.map(days => ({ id: String(days), title: formatLocalHistoryDays(days) })),
            ]}
            onSelect={selection => run(saveCleanup(selection))} />
    ) : null;
    return <Item testID={id} title={row.label} titleQualifier={compact ? undefined : describeAgentSessionFootprint(row) || undefined}
        subtitle={describeAgentRetention(row)} subtitleLines={3} mode="info"
        icon={<AgentGlyphSlotMark agentId={row.source.agentId} slotPx={18} />} rightElement={accessory} />;
});
