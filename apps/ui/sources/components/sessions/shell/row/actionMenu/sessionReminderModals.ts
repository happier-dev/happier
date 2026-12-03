import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { Modal } from '@/modal';
import { captureActiveServerAccountScopeCurrentness } from '@/sync/domains/scope/activeServerAccountScope';
import { createActionExecuteFailureError, type ActionExecuteFailure, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { SessionReminderPresetV1 } from '@/sync/domains/session/organization/sessionReminderPreset';
import { t } from '@/text';

import {
    SessionReminderDateTimeModal,
    type SessionReminderDateTimeResult,
} from './SessionReminderDateTimeModal';
import { SessionReminderPresetManagerModal } from './SessionReminderPresetManagerModal';

export async function showSessionReminderDateTimeModal(
    nowMs: number,
    onSubmit: (value: SessionReminderDateTimeResult, signal: AbortSignal) => Promise<ActionExecuteResult>,
    onSavePreset: (preset: SessionReminderPresetV1) => Promise<void>,
): Promise<SessionReminderDateTimeResult | null> {
    const lifetime = captureActiveServerAccountScopeCurrentness();
    const controller = new AbortController();
    const refused: ActionExecuteFailure = { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' };
    return await new Promise((resolve) => {
        let retirement: ReturnType<typeof lifetime.onRetire> | undefined;
        const finish = (value: SessionReminderDateTimeResult | null) => {
            retirement?.dispose();
            controller.abort();
            resolve(value);
        };
        const modalId = Modal.show({
            component: SessionReminderDateTimeModal,
            props: {
                nowMs,
                onSubmit: value => lifetime.isCurrent() && !controller.signal.aborted
                    ? onSubmit(value, controller.signal) : Promise.resolve(refused),
                onSavePreset: preset => {
                    if (!lifetime.isCurrent() || controller.signal.aborted) throw createActionExecuteFailureError(refused);
                    return onSavePreset(preset);
                },
                onResolve: finish,
            },
            onRequestClose: () => finish(null),
            onHostUnmount: () => finish(null),
            chrome: {
                kind: 'card',
                title: t('sessionsList.reminders.customTitle'),
                testID: 'session-reminder-date-time-modal',
                dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.default, maxHeightRatio: 0.86, size: 'md' },
            },
            closeOnBackdrop: true,
        });
        if (!modalId) {
            finish(null);
            return;
        }
        retirement = lifetime.onRetire(() => {
            finish(null);
            Modal.hide(modalId);
        });
    });
}

export async function showSessionReminderPresetManagerModal(
    presets: readonly SessionReminderPresetV1[],
    onSubmit: (value: SessionReminderPresetV1[]) => Promise<void>,
): Promise<SessionReminderPresetV1[] | null> {
    return await new Promise((resolve) => {
        Modal.show({
            component: SessionReminderPresetManagerModal,
            props: { presets, onSubmit, onResolve: resolve },
            onRequestClose: () => resolve(null),
            chrome: {
                kind: 'card',
                title: t('sessionsList.reminders.managePresets'),
                subtitle: t('sessionsList.reminders.managePresetsMessage'),
                testID: 'session-reminder-preset-manager-modal',
                dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.wide, maxHeightRatio: 0.86, size: 'md' },
            },
            closeOnBackdrop: true,
        });
    });
}
