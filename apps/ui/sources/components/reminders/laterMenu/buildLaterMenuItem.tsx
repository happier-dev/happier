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
import { formatSessionReminderClock, formatSessionReminderPresetRuleLabel, resolveSessionReminderPresetRule, sessionReminderPresetRuleKey } from '@/sync/domains/session/organization/sessionReminderPreset';

export type LaterWording = 'later' | 'remind' | 'quiet';

export function laterTitle(wording: LaterWording): string {
    if (wording === 'later') return t('sessionsList.reminders.later');
    if (wording === 'quiet') return t('sessionsList.reminders.quiet');
    return t('sessionsList.reminders.title');
}

/** "This afternoon at 14:00": the moment itself, so nobody works out what three hours come to. */
function laterTimeTitle(remindAt: number, nowMs: number, named?: string): string {
    const at = new Date(remindAt);
    const hour = at.getHours();
    const when = named ?? (at.getDate() !== new Date(nowMs).getDate() ? t('sessionsList.reminders.tomorrow')
        : t(`sessionsList.reminders.dayPart.${hour < 5 ? 'night' : hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening'}`));
    return t('sessionsList.reminders.atTime', { when, time: formatSessionReminderClock(at) });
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
    const clock = params.iconColor ? <Icon name="clock" size={16} color={params.iconColor} /> : undefined;
    const builtInItems: DropdownMenuItem[] = [
        { id: SESSION_ATTENTION_REMINDER_ONE_HOUR_ID, title: t('sessionsList.reminders.quietOneHour') },
        { id: SESSION_ATTENTION_REMINDER_THREE_HOURS_ID, title: t('sessionsList.reminders.quietThreeHours') },
        { id: SESSION_ATTENTION_REMINDER_TOMORROW_ID, title: t('sessionsList.reminders.quietTomorrowMorning') },
        { id: SESSION_ATTENTION_REMINDER_NEXT_WEEK_ID, title: t('sessionsList.reminders.quietNextWeek') },
    ].map((item) => {
        const selection = resolveSessionAttentionReminderSelection(item.id, nowMs);
        if (selection?.kind !== 'timestamp') return item;
        return {
            ...item,
            ...(quiet ? {} : {
                title: laterTimeTitle(selection.remindAt, nowMs,
                    item.id === SESSION_ATTENTION_REMINDER_NEXT_WEEK_ID ? t('sessionsList.reminders.onMonday') : undefined),
                icon: clock,
            }),
            ...(selection.remindAt === selectedAt ? { checked: true } : {}),
        };
    });
    const savedItems: DropdownMenuItem[] = (presets ?? []).map((preset) => ({
        id: `${SESSION_ATTENTION_REMINDER_PRESET_PREFIX}${sessionReminderPresetRuleKey(preset.rule)}`,
        title: preset.label ?? formatSessionReminderPresetRuleLabel(preset.rule),
        ...(quiet ? {} : { icon: clock }),
        ...(resolveSessionReminderPresetRule(preset.rule, nowMs) === selectedAt ? { checked: true } : {}),
    }));
    const matched = canSchedule && [...builtInItems, ...savedItems].some((item) => item.checked === true);
    const currentItem: DropdownMenuItem[] = reminder && !matched ? [{
        id: SESSION_ATTENTION_REMINDER_CURRENT_ID,
        title: formatSessionAttentionReminderDateTime(reminder.remindAt, nowMs),
        ...(quiet ? {} : { icon: clock }),
        checked: true,
    }] : [];
    return {
        id: SESSION_ATTENTION_REMINDER_MENU_ID,
        title: reminder && !quiet
            ? wording === 'remind' && reminder.state === 'due'
                ? t('sessionsList.reminders.due')
                : `${title} · ${formatSessionAttentionReminderDateTime(reminder.remindAt, nowMs)}`
            : title,
        icon: clock,
        submenu: {
            items: [
                ...(!quiet ? currentItem : []),
                ...(canSchedule ? builtInItems : []),
                ...(canSchedule ? savedItems : []),
                ...(canSchedule ? [{ id: SESSION_ATTENTION_REMINDER_CUSTOM_ID, title: t('sessionsList.reminders.custom'),
                    ...(!quiet && params.iconColor ? { icon: <Icon name="calendar" size={16} color={params.iconColor} /> } : {}) }] : []),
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

