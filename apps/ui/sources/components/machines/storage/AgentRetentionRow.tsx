import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';

import { PolicyValueSelect } from '@/components/machines/policy/PolicyValueSelect';
import { AgentGlyphSlotMark } from '@/agents/registry/AgentIcon';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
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
/** What the switch turns on first; the rule beneath changes it. */
const CLEANUP_FIRST_DAYS: (typeof AGENT_SESSION_CLEANUP_PRESET_DAYS)[number] = 90;

export const AgentRetentionRow = React.memo(function AgentRetentionRow({ row, compact, target, onRetentionChanged, onCleanupChanged, onRetentionStale }: Readonly<{
    row: LocalHistorySourceStatus;
    /** A phone's title line holds the name alone and the control stands beneath the sentence (lab `lhTable` phone). */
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
    async function saveCleanup(olderThanDays: number | null): Promise<void> {
        const { agentId } = row.source;
        const expectedCurrentDays = row.olderThanDays;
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
        if (result.errorCode === 'local_history_batch_changed') return saveCleanup(olderThanDays);
        showFailure(result);
    }

    const run = (change: Promise<void>) => {
        setSaving(true);
        fireAndForget(change.finally(() => setSaving(false)), { tag: 'AgentRetentionRow.save' });
    };

    const period = choice ? (
        <PolicyValueSelect testID={`${id}-period`} fieldSpan={compact ? 'row' : 'content'} label={t('machineStorage.localHistory.retentionLabel')}
            value={choice.never ? t('machineStorage.localHistory.never') : formatLocalHistoryDays(choice.currentDays)}
            selectedId={choice.selectedId} disabled={saving}
            choices={[
                ...choice.presets.map(days => ({ id: String(days), title: formatLocalHistoryDays(days) })),
                ...(choice.neverDays === null ? [] : [{
                    id: 'never', title: t('machineStorage.localHistory.never'), subtitle: describeNeverRetention(row.label, choice.neverDays),
                }]),
            ]}
            onSelect={selection => run(save(selection))} />
    ) : null;
    // Happier's own cleanup is off until someone turns it on; on, its period stands in the rule beneath (lab `lhRetention`).
    const cleanup = !choice && row.cleanup?.allowed ? (
        <Switch testID={`${id}-cleanup-switch`} value={row.olderThanDays !== null} disabled={saving}
            accessibilityLabel={`${row.label}: ${t('machineStorage.localHistory.cleanupLabel')}`}
            onValueChange={on => run(saveCleanup(on ? CLEANUP_FIRST_DAYS : null))} />
    ) : null;
    const rule = cleanup && row.olderThanDays !== null ? (
        <View style={styles.rule}>
            <Text style={styles.ruleText}>{t('machineStorage.localHistory.cleanupOlderThan')}</Text>
            <PolicyValueSelect testID={`${id}-cleanup`} label={t('machineStorage.localHistory.cleanupLabel')}
                value={formatLocalHistoryDays(row.olderThanDays)} selectedId={String(row.olderThanDays)} disabled={saving}
                choices={AGENT_SESSION_CLEANUP_PRESET_DAYS.map(days => ({ id: String(days), title: formatLocalHistoryDays(days) }))}
                onSelect={selection => run(saveCleanup(Number(selection)))} />
            <Text style={styles.ruleNext}>· {t('machineStorage.localHistory.cleanupNext')}</Text>
        </View>
    ) : null;
    const control = period ?? cleanup;
    const beneath = compact ? control : null;
    const { text, strong } = describeAgentRetention(row);
    const at = strong ? text.indexOf(strong) : -1;
    return <Item testID={id} title={row.label} titleQualifier={compact ? undefined : describeAgentSessionFootprint(row) || undefined}
        subtitle={strong && at >= 0 ? <Text style={styles.sentence}>{text.slice(0, at)}<Text style={styles.strong}>{strong}</Text>{text.slice(at + strong.length)}</Text> : text}
        subtitleLines={3} mode="info" contentAlign="start"
        icon={<AgentGlyphSlotMark agentId={row.source.agentId} slotPx={18} />} rightElement={compact ? undefined : control}
        bottomElementInset="text"
        bottomElement={beneath || rule ? <View style={[styles.beneath, period ? null : styles.beneathStart]}>{beneath}{rule}</View> : undefined} />;
});

const styles = StyleSheet.create((theme) => ({
    sentence: { ...Typography.default(), ...happierPageTextMetrics('rowDescription'), color: theme.colors.text.secondary },
    strong: { ...Typography.default('semiBold'), color: theme.colors.text.primary },
    beneathStart: { alignItems: 'flex-start' },
    beneath: { gap: theme.space.s12, paddingTop: theme.space.s4 },
    rule: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8 },
    ruleText: { ...Typography.default(), ...happierPageTextMetrics('rowDescription'), color: theme.colors.text.primary },
    ruleNext: { ...Typography.default(), ...happierPageTextMetrics('rowDescription'), color: theme.colors.text.secondary },
}));
