import * as React from 'react';

import { parseActionExecuteFailure, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';

import { captureActiveServerAccountScopeCurrentness } from '@/sync/domains/scope/activeServerAccountScope';
import type { SessionReminderPresentation } from '@/sync/domains/session/organization/attentionStanding';
import type { SessionReminderPresetV1 } from '@/sync/domains/session/organization/sessionReminderPreset';
import { useSettingsSelector } from '@/sync/domains/state/storage';
import { useApplySessionReminderPresetIntent } from '@/sync/store/settingsWriters';

import { buildLaterMenuItem, type LaterWording } from './buildLaterMenuItem';
import { handleSessionReminderMenuSelection, type LaterWriter } from './handleSessionReminderMenuSelection';

const PRESET_KEYS = ['sessionReminderPresetsV1'] as const;
const EMPTY_KEYS = [] as const;
const EMPTY_PRESETS: readonly SessionReminderPresetV1[] = [];

export type LaterChoices = Readonly<{
    wording: LaterWording;
    iconColor?: string;
    current: SessionReminderPresentation | null;
    canSchedule: boolean;
    canClear: boolean;
    bind: () => LaterWriter;
}>;

export async function writeLaterResult(write: () => Promise<void>): Promise<ActionExecuteResult> {
    try {
        await write();
        return { ok: true, result: null };
    } catch (error) {
        return parseActionExecuteFailure(error) ?? { ok: false, errorCode: 'action_failed', error: 'action_failed' };
    }
}

export function bindLaterWriter(bind: LaterChoices['bind']) {
    const lifetime = captureActiveServerAccountScopeCurrentness();
    const writer = bind();
    return { lifetime, writer };
}

export function useLaterMenuChoices(options: LaterChoices, open: boolean) {
    const readPresets = open && options.canSchedule;
    const presets = useSettingsSelector(settings => readPresets ? settings.sessionReminderPresetsV1 : undefined,
        readPresets ? PRESET_KEYS : EMPTY_KEYS) ?? EMPTY_PRESETS;
    const applyPresetIntent = useApplySessionReminderPresetIntent();
    const { wording, iconColor, canSchedule, canClear } = options;
    const remindAt = options.current?.remindAt;
    const state = options.current?.state;
    const item = React.useMemo(() => open && (canSchedule || canClear)
        ? buildLaterMenuItem({ wording, iconColor, current: remindAt !== undefined && state ? { remindAt, state } : null,
            canSchedule, canClear, presets, nowMs: Date.now() })
        : undefined, [open, wording, iconColor, remindAt, state, canSchedule, canClear, presets]);
    const select = React.useCallback((itemId: string, writer: LaterWriter, signal?: AbortSignal) =>
        handleSessionReminderMenuSelection({ itemId, writer, presets, applyPresetIntent, canSchedule, canClear, signal }),
    [presets, applyPresetIntent, canSchedule, canClear]);
    return { item, select };
}

export function useLaterMenu(options: LaterChoices & Readonly<{ open: boolean }>) {
    const { item, select } = useLaterMenuChoices(options, options.open);
    const opening = React.useMemo((): { binding?: ReturnType<typeof bindLaterWriter> } => ({}), [options.open]);
    const { bind } = options;
    React.useLayoutEffect(() => {
        if (item && !opening.binding) opening.binding = bindLaterWriter(bind);
    }, [opening, item, bind]);
    const selectItem = React.useCallback((itemId: string) => {
        // Dropdown selection can be delivered after the menu closes. Use the opening's captured write.
        const binding = opening.binding;
        return binding?.lifetime.isCurrent() ? select(itemId, binding.writer) : Promise.resolve(false);
    }, [opening, select]);
    return { item, available: options.canSchedule || options.canClear, select: selectItem };
}
