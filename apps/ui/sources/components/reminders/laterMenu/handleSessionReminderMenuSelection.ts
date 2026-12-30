import {
    resolveSessionReminderPresetRule,
    sessionReminderPresetRuleKey,
    type SessionReminderPresetIntent,
    type SessionReminderPresetV1,
} from '@/sync/domains/session/organization/sessionReminderPreset';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { alertActionExecutionFailure } from '@/sync/ops/actions/alertActionExecutionFailure';

import { resolveSessionAttentionReminderSelection, SESSION_ATTENTION_REMINDER_MENU_ID } from './sessionAttentionReminderAction';
import { showSessionReminderDateTimeModal, showSessionReminderPresetManagerModal } from './sessionReminderModals';

export function isSessionReminderMenuItemId(itemId: string): boolean {
    return itemId.startsWith(`${SESSION_ATTENTION_REMINDER_MENU_ID}:`);
}

export type LaterWriter = Readonly<{
    schedule: (remindAt: number, signal?: AbortSignal) => Promise<ActionExecuteResult>;
    clear: (signal?: AbortSignal) => Promise<ActionExecuteResult>;
}>;

export async function handleSessionReminderMenuSelection(params: Readonly<{
    itemId: string;
    canSchedule: boolean;
    canClear: boolean;
    presets: readonly SessionReminderPresetV1[];
    applyPresetIntent: (intent: SessionReminderPresetIntent) => Promise<void>;
    writer: LaterWriter;
    signal?: AbortSignal;
}>): Promise<boolean> {
    const nowMs = Date.now();
    const selection = resolveSessionAttentionReminderSelection(params.itemId, nowMs);
    if (params.signal?.aborted || selection?.kind === 'current') return false;
    if (selection?.kind === 'remove') {
        if (!params.canClear) return false;
        const result = await params.writer.clear(params.signal);
        if (!result.ok && !params.signal?.aborted) alertActionExecutionFailure(result);
        return result.ok && !params.signal?.aborted;
    }
    if (!params.canSchedule) return false;
    if (selection?.kind === 'custom') {
        // The modal owns the draft until the one canonical save succeeds, so a failed save
        // keeps the chosen instant and the Add-to-presets switch for a retry.
        return (await showSessionReminderDateTimeModal(
            nowMs,
            (value, signal) => params.writer.schedule(value.remindAt, signal),
            async (preset) => await params.applyPresetIntent({ kind: 'upsert', preset }),
        )) !== null;
    }
    if (selection?.kind === 'manage_presets') {
        await showSessionReminderPresetManagerModal(params.presets, async (presets) => {
            await params.applyPresetIntent({ kind: 'replace', presets, expectedPresets: params.presets });
        });
        return false;
    }
    let remindAt = selection?.kind === 'timestamp' ? selection.remindAt : null;
    if (selection?.kind === 'preset') {
        const preset = params.presets.find((candidate) => sessionReminderPresetRuleKey(candidate.rule) === selection.ruleKey);
        remindAt = preset ? resolveSessionReminderPresetRule(preset.rule, nowMs) : null;
    }
    if (remindAt !== null) {
        const result = await params.writer.schedule(remindAt, params.signal);
        if (!result.ok && !params.signal?.aborted) alertActionExecutionFailure(result);
        return result.ok && !params.signal?.aborted;
    }
    return false;
}
