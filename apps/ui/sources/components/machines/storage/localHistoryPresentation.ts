import type { LocalHistoryStatusResultV1 } from '@happier-dev/protocol/storage/localHistoryV1';

import { formatMachineBytes } from '@/components/machines/vitals/machineVitalsPresentation';
import type { MachineStorageFailure } from '@/sync/domains/machines/storage/machineRpc';
import { t } from '@/text';
import { describeStorageFailure } from './storageViewModel';

export type LocalHistorySourceStatus = LocalHistoryStatusResultV1['sources'][number];

export function localHistorySourceKey(source: LocalHistorySourceStatus['source']): string {
    return JSON.stringify([source.agentId, source.sourceKey]);
}

export function formatLocalHistoryDays(days: number): string {
    return t('machineStorage.localHistory.days', { days });
}

export function describeNeverRetention(label: string, days: number): string {
    const period = days % 365 === 0 ? t('machineStorage.localHistory.years', { years: days / 365 }) : formatLocalHistoryDays(days);
    return t('machineStorage.localHistory.neverDescription', { label, period });
}

export function readNeverRetentionChoice(retention: LocalHistorySourceStatus['retention']) {
    const choice = readRetentionChoices(retention);
    if (!choice || choice.never || choice.neverDays === null) return null;
    return { currentDays: choice.currentDays, neverDays: choice.neverDays };
}

/** The row's period choices: the Agent's presets and, where it has one, Never. Null while the period is not ours to change. */
export function readRetentionChoices(retention: LocalHistorySourceStatus['retention']) {
    if (!retention?.writable) return null;
    const currentDays = retention.currentDays ?? retention.defaultDays;
    return {
        currentDays, never: retention.never, expectedCurrentDays: retention.currentDays,
        selectedId: retention.never ? 'never' : String(currentDays), presets: retention.presets, neverDays: retention.neverDays,
    };
}

export function formatLocalHistoryCount(count: number): string {
    return t('machineStorage.localHistory.count', { count });
}

export function localHistoryFailureMessage(failure: MachineStorageFailure): string {
    if (failure.reason === 'approval_requested') return t('machineStorage.localHistory.approvalRequested');
    if (failure.errorCode === 'local_history_policy_changed' || failure.errorCode === 'local_history_cleanup_changed') {
        return t('machineStorage.localHistory.changed');
    }
    if (failure.errorCode === 'local_history_annotations_incomplete') return t('machineStorage.localHistory.cleanupPreviewIncomplete');
    if (failure.reason === 'older_happier') return t('machineStorage.localHistory.updateRequired');
    return describeStorageFailure(failure, { closedCopyOnly: true }).reason ?? t('machineStorage.tryAgain');
}

export function describeAgentRetention(row: LocalHistorySourceStatus): string {
    if (row.unavailableCode) return t('machineStorage.localHistory.sourceUnavailable');
    const retention = row.retention;
    if (retention) {
        if (retention.blockedReason === 'managed') return t('machineStorage.localHistory.managed');
        if (retention.blockedReason === 'unreadable') return t('machineStorage.localHistory.unreadable');
        if (retention.never && retention.neverDays !== null) {
            return describeNeverRetention(row.label, retention.neverDays);
        }
        return t('machineStorage.localHistory.retentionDays', {
            label: row.label, days: formatLocalHistoryDays(retention.currentDays ?? retention.defaultDays),
        });
    }
    if (row.storage === 'database') return t('machineStorage.localHistory.cleanupDatabase');
    return row.olderThanDays === null ? t('machineStorage.localHistory.cleanupOff')
        : t('machineStorage.localHistory.cleanupOn', { days: formatLocalHistoryDays(row.olderThanDays) });
}

export function describeAgentSessionFootprint(row: LocalHistorySourceStatus): string {
    return [
        row.count === null ? null : formatLocalHistoryCount(row.count),
        row.sizeBytes === null ? null : formatMachineBytes(row.sizeBytes, 'storage'),
    ].filter(Boolean).join(' · ');
}
