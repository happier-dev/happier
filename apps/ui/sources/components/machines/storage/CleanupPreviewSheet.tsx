import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { PileApplyResultV1 } from '@happier-dev/protocol/storage/storageV1';

import { formatMachineBytes } from '@/components/machines/vitals/machineVitalsPresentation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { ModalCardFrame } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { useMachineLocalHistory } from '@/sync/domains/machines/storage/useMachineLocalHistory';
import { t } from '@/text';

import { localHistoryFailureMessage, type LocalHistorySourceStatus } from './localHistoryPresentation';

type Preview = Readonly<{ days: number; count: number; bytes: number; annotationsIncomplete?: boolean }>;
type CleanupPreviewProps = Readonly<{
    row: LocalHistorySourceStatus;
    machineName: string;
    target: ReturnType<typeof useMachineLocalHistory>;
    onChanged: (result?: PileApplyResultV1) => void;
}>;

export function showCleanupPreviewSheet(props: CleanupPreviewProps): void {
    Modal.show({ component: CleanupPreviewSheet, props });
}

function CleanupPreviewSheet(props: CleanupPreviewProps & CustomModalInjectedProps) {
    const { row, target, onChanged, onClose } = props;
    const editing = row.olderThanDays !== null;
    const [period, setPeriod] = React.useState(row.olderThanDays === null ? '' : String(row.olderThanDays));
    const [preview, setPreview] = React.useState<Preview | null>(null);
    const [message, setMessage] = React.useState<string | null>(null);
    const [loading, setLoading] = React.useState(false);
    const [saving, setSaving] = React.useState(false);
    const pending = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => pending.current?.abort(), []);

    const days = /^\d+$/u.test(period.trim()) ? Number(period) : 0;
    const valid = Number.isSafeInteger(days) && days > 0 && days !== row.olderThanDays;

    async function readPreview() {
        if (!valid || loading || saving) return;
        const controller = new AbortController();
        pending.current = controller;
        setLoading(true);
        setMessage(null);
        setPreview(null);
        const result = await target.previewCleanup(row.source.agentId, days, controller.signal);
        if (controller.signal.aborted) return;
        pending.current = null;
        setLoading(false);
        if (result.ok) setPreview({ days, ...result.value });
        else setMessage(localHistoryFailureMessage(result));
    }

    async function confirm() {
        if (!preview || preview.days !== days || preview.annotationsIncomplete || saving) return;
        setSaving(true);
        setMessage(null);
        try {
            const result = await target.setCleanup(row.source.agentId, days, row.olderThanDays, true);
            if (!result.ok) {
                setMessage(localHistoryFailureMessage(result));
                return;
            }
            onChanged(result.value.applied ?? undefined);
            onClose();
        } finally {
            setSaving(false);
        }
    }

    return (
        <ModalCardFrame testID="local-history-cleanup-sheet" size="md" onClose={onClose}
            title={t('machineStorage.localHistory.cleanupTitle', { label: row.label })} subtitle={props.machineName}>
            <View style={styles.body}>
                <Text style={styles.text}>{t('machineStorage.localHistory.cleanupPeriod')}</Text>
                <FieldTextInput testID="local-history-cleanup-days" value={period} editable={!loading && !saving}
                    accessibilityLabel={t('machineStorage.localHistory.cleanupPeriod')} inputMode="numeric"
                    onChangeText={value => { setPeriod(value); setPreview(null); setMessage(null); }} />
                {preview ? (
                    <Text style={styles.text} accessibilityLiveRegion="polite">
                        {preview.annotationsIncomplete ? t('machineStorage.localHistory.cleanupPreviewIncomplete')
                            : t('machineStorage.localHistory.cleanupPreviewMessage', {
                                count: preview.count, size: formatMachineBytes(preview.bytes, 'storage'),
                            })}
                    </Text>
                ) : null}
                {message ? <Text style={styles.text} accessibilityLiveRegion="polite">{message}</Text> : null}
                <View style={styles.actions}>
                    <RoundButton display="inverted" title={t('common.cancel')} disabled={saving} onPress={onClose} />
                    {preview && !preview.annotationsIncomplete ? (
                        <RoundButton testID="local-history-cleanup-confirm" disabled={saving}
                            title={t(editing ? 'machineStorage.localHistory.cleanupConfirmEdit' : 'machineStorage.localHistory.cleanupConfirm')}
                            action={confirm} />
                    ) : (
                        <RoundButton testID="local-history-cleanup-preview" disabled={!valid || loading}
                            title={t('machineStorage.localHistory.cleanupPreview')} action={readPreview} />
                    )}
                </View>
            </View>
        </ModalCardFrame>
    );
}

const styles = StyleSheet.create((theme) => ({
    body: {
        padding: theme.space.s16,
        gap: theme.space.s12,
    },
    text: {
        ...Typography.body(),
        color: theme.colors.text.primary,
    },
    actions: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'flex-end',
        gap: theme.space.s8,
    },
}));
