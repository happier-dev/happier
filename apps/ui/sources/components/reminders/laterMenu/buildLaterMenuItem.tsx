import * as React from 'react';

import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import type { SessionReminderPresentation } from '@/sync/domains/session/organization/attentionStanding';
import type { SessionReminderPresetV1 } from '@/sync/domains/session/organization/sessionReminderPreset';
import { t } from '@/text';

import {
    SESSION_ATTENTION_REMINDER_CUSTOM_ID,
    SESSION_ATTENTION_REMINDER_MENU_ID,
    SESSION_ATTENTION_REMINDER_NEXT_WEEK_ID,
    SESSION_ATTENTION_REMINDER_ONE_HOUR_ID,
    SESSION_ATTENTION_REMINDER_THREE_HOURS_ID,
    SESSION_ATTENTION_REMINDER_TOMORROW_ID,
    SESSION_ATTENTION_REMINDER_MANAGE_PRESETS_ID,
    SESSION_ATTENTION_REMINDER_PRESET_PREFIX,
    SESSION_ATTENTION_REMINDER_CURRENT_ID,
    SESSION_ATTENTION_REMINDER_REMOVE_ID,
    formatSessionAttentionReminderDateTime,
    resolveSessionAttentionReminderSelection,
} from './sessionAttentionReminderAction';
import { formatSessionReminderPresetRuleLabel, resolveSessionReminderPresetRule, sessionReminderPresetRuleKey } from '@/sync/domains/session/organization/sessionReminderPreset';

export type LaterWording = 'later' | 'remind' | 'quiet';

export function laterTitle(wording: LaterWording): string {
    if (wording === 'later') return t('sessionsList.reminders.later');
    if (wording === 'quiet') return t('sessionsList.reminders.quiet');
    return t('sessionsList.reminders.title');
}

export function buildLaterMenuItem(params: Readonly<{
    wording: LaterWording;
    iconColor?: string;
    presets: readonly SessionReminderPresetV1[];
    current: SessionReminderPresentation | null;
    nowMs: number;
    canSchedule: boolean;
    canClear: boolean;
}>): DropdownMenuItem & { submenu: { items: readonly DropdownMenuItem[] } } {
    const { wording, presets, current: reminder, nowMs, canSchedule, canClear } = params;
    const quiet = wording === 'quiet';
    const title = laterTitle(wording);
    const selectedAt = reminder?.remindAt ?? null;
    const builtInItems: DropdownMenuItem[] = [
        { id: SESSION_ATTENTION_REMINDER_ONE_HOUR_ID, title: t(quiet ? 'sessionsList.reminders.quietOneHour' : 'sessionsList.reminders.inOneHour') },
        { id: SESSION_ATTENTION_REMINDER_THREE_HOURS_ID, title: t(quiet ? 'sessionsList.reminders.quietThreeHours' : 'sessionsList.reminders.inThreeHours') },
        { id: SESSION_ATTENTION_REMINDER_TOMORROW_ID, title: t(quiet ? 'sessionsList.reminders.quietTomorrowMorning' : 'sessionsList.reminders.tomorrowMorning') },
        { id: SESSION_ATTENTION_REMINDER_NEXT_WEEK_ID, title: t(quiet ? 'sessionsList.reminders.quietNextWeek' : 'sessionsList.reminders.nextWeek') },
    ].map((item) => {
        const selection = resolveSessionAttentionReminderSelection(item.id, nowMs);
        return selection?.kind === 'timestamp' && selection.remindAt === selectedAt ? { ...item, checked: true } : item;
    });
    const savedItems: DropdownMenuItem[] = (presets ?? []).map((preset) => ({
        id: `${SESSION_ATTENTION_REMINDER_PRESET_PREFIX}${sessionReminderPresetRuleKey(preset.rule)}`,
        title: preset.label ?? formatSessionReminderPresetRuleLabel(preset.rule),
        ...(resolveSessionReminderPresetRule(preset.rule, nowMs) === selectedAt ? { checked: true } : {}),
    }));
    const matched = canSchedule && [...builtInItems, ...savedItems].some((item) => item.checked === true);
    const currentItem: DropdownMenuItem[] = reminder && !matched ? [{
        id: SESSION_ATTENTION_REMINDER_CURRENT_ID,
        title: formatSessionAttentionReminderDateTime(reminder.remindAt, nowMs),
        checked: true,
    }] : [];
    return {
        id: SESSION_ATTENTION_REMINDER_MENU_ID,
        title: reminder && !quiet
            ? wording === 'remind' && reminder.state === 'due'
                ? t('sessionsList.reminders.due')
                : `${title} · ${formatSessionAttentionReminderDateTime(reminder.remindAt, nowMs)}`
            : title,
        icon: params.iconColor ? <Icon name="clock" size={16} color={params.iconColor} /> : undefined,
        submenu: {
            items: [
                ...(!quiet ? currentItem : []),
                ...(canSchedule ? builtInItems : []),
                ...(canSchedule ? savedItems : []),
                ...(canSchedule ? [{ id: SESSION_ATTENTION_REMINDER_CUSTOM_ID, title: t('sessionsList.reminders.custom') }] : []),
                ...(quiet ? currentItem : []),
                ...(canSchedule && !quiet && presets.length > 0 ? [{ id: SESSION_ATTENTION_REMINDER_MANAGE_PRESETS_ID, title: t('sessionsList.reminders.managePresets') }] : []),
                ...(canClear ? [{
                    id: SESSION_ATTENTION_REMINDER_REMOVE_ID,
                    title: t(wording === 'later' ? 'sessionsList.reminders.bringBackNow' : quiet ? 'sessionsList.reminders.stopQuiet' : 'sessionsList.reminders.remove'),
                }] : []),
            ],
        },
    };
}

