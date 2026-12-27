import * as React from 'react';

import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import {
    SESSION_ACTION_CLEAR_ATTENTION_STANDING_ID,
    SESSION_ACTION_CLEAR_STATUS_ID,
    SESSION_ACTION_MARK_READ_ID,
    SESSION_ACTION_MARK_UNREAD_ID,
    SESSION_ACTION_MOVE_TO_FOLDER_ID,
    SESSION_ACTION_PUT_UNDER_ID,
    SESSION_ACTION_ARCHIVE_ID,
    SESSION_ACTION_UNARCHIVE_ID,
    SESSION_ACTION_RAIL_PIN_ID,
    SESSION_ACTION_RAIL_UNPIN_ID,
    SESSION_ACTION_RENAME_ID,
    SESSION_ACTION_SET_APPEARANCE_COLOR_ID,
    SESSION_ACTION_SET_ATTENTION_STANDING_ID,
} from '@/components/sessions/actions/sessionActionIds';
import { buildSessionAppearanceColorMenuItem } from '@/components/sessions/organization/sessionAppearanceColorMenu';
import { listVisibleSessionActionIds } from '@/components/sessions/actions/sessionActionAvailability';
import { createSessionActionDropdownItem } from '@/components/sessions/actions/sessionActionPresentation';
import { t } from '@/text';

import { SESSION_ROW_ACTION_GO_TO_PROJECT_ID, SESSION_ROW_ACTION_OPEN_ID, SESSION_ROW_ACTION_OPEN_SIDE_CHAT_ID, SESSION_ROW_ACTION_SELECT_ID, type SessionRowMoreMenuBuildParams } from './sessionRowActionMenuTypes';
import { Icon } from '@/components/ui/icons/Icon';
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

export function buildSessionReminderMenuItem(
    iconColor: string,
    presets: SessionRowMoreMenuBuildParams['reminderPresets'],
    reminder: SessionRowMoreMenuBuildParams['reminder'],
    nowMs: number,
    canSchedule: boolean,
): DropdownMenuItem {
    const selectedAt = reminder?.remindAt ?? null;
    const builtInItems: DropdownMenuItem[] = [
        { id: SESSION_ATTENTION_REMINDER_ONE_HOUR_ID, title: t('sessionsList.reminders.inOneHour') },
        { id: SESSION_ATTENTION_REMINDER_THREE_HOURS_ID, title: t('sessionsList.reminders.inThreeHours') },
        { id: SESSION_ATTENTION_REMINDER_TOMORROW_ID, title: t('sessionsList.reminders.tomorrowMorning') },
        { id: SESSION_ATTENTION_REMINDER_NEXT_WEEK_ID, title: t('sessionsList.reminders.nextWeek') },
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
    return {
        id: SESSION_ATTENTION_REMINDER_MENU_ID,
        title: reminder
            ? reminder.state === 'due'
                ? t('sessionsList.reminders.due')
                : `${t('sessionsList.reminders.title')} · ${formatSessionAttentionReminderDateTime(reminder.remindAt, nowMs)}`
            : t('sessionsList.reminders.title'),
        icon: <Icon name="clock" size={16} color={iconColor} />,
        submenu: {
            items: [
                ...(reminder && !matched ? [{
                    id: SESSION_ATTENTION_REMINDER_CURRENT_ID,
                    title: formatSessionAttentionReminderDateTime(reminder.remindAt, nowMs),
                    checked: true,
                }] : []),
                ...(canSchedule ? builtInItems : []),
                ...(canSchedule ? savedItems : []),
                ...(canSchedule ? [{ id: SESSION_ATTENTION_REMINDER_CUSTOM_ID, title: t('sessionsList.reminders.custom') }] : []),
                ...(canSchedule && (presets?.length ?? 0) > 0 ? [{ id: SESSION_ATTENTION_REMINDER_MANAGE_PRESETS_ID, title: t('sessionsList.reminders.managePresets') }] : []),
                ...(reminder ? [{ id: SESSION_ATTENTION_REMINDER_REMOVE_ID, title: t('sessionsList.reminders.remove') }] : []),
            ],
        },
    };
}

/**
 * The Bots roster's row menu (lab `b-rail M`): Open, Talk, the rail choice with what it does, Instructions and
 * voice, then Make a regular session. The list's organising rows (rename, read state, folders) stay
 * in the Sessions list and the session's own menu.
 */
function buildBotsRosterRowMenuItems(params: SessionRowMoreMenuBuildParams, sideChatItems: DropdownMenuItem[]): DropdownMenuItem[] {
    const items: DropdownMenuItem[] = [{
        id: SESSION_ROW_ACTION_OPEN_ID,
        title: t('common.open'),
        icon: <Icon name="arrow-right" size={16} color={params.iconColor} />,
    }, ...sideChatItems];
    for (const actionId of listVisibleSessionActionIds({ target: params.target, surface: 'botsRoster' })) {
        const item = createSessionActionDropdownItem({ actionId, target: params.target, iconColor: params.iconColor, archivePending: params.archivePending });
        if (!item) continue;
        items.push(actionId === SESSION_ACTION_RAIL_PIN_ID || actionId === SESSION_ACTION_RAIL_UNPIN_ID
            ? { ...item, subtitle: t('bots.roster.pinHint') }
            : item);
    }
    return items;
}

/** Move to section files the row, so it sits with the other filing items (lab `clsections:menu`): before Put under…, never after Archive. */
function placeMoveToSection(items: readonly DropdownMenuItem[], move: DropdownMenuItem | null): DropdownMenuItem[] {
    if (!move) return [...items];
    const anchor = [SESSION_ACTION_PUT_UNDER_ID, SESSION_ACTION_ARCHIVE_ID, SESSION_ACTION_UNARCHIVE_ID]
        .map((id) => items.findIndex((item) => item.id === id)).find((index) => index >= 0) ?? items.length;
    return [...items.slice(0, anchor), move, ...items.slice(anchor)];
}

export function buildSessionRowMoreMenuItems(params: SessionRowMoreMenuBuildParams): DropdownMenuItem[] {
    const sideChatItems: DropdownMenuItem[] = params.sideChatAvailable ? [{
        id: SESSION_ROW_ACTION_OPEN_SIDE_CHAT_ID,
        title: t('sideChat.openInSideChat'),
        icon: <Icon name="chats-circle" size={16} color={params.iconColor} />,
        ...(params.sideChatShortcut ? { shortcut: params.sideChatShortcut } : {}),
    }] : [];
    const reminderItems = (params.target.reminderAction.canSchedule
        || (params.reminder && params.target.reminderAction.canClear)) ? [buildSessionReminderMenuItem(
            params.iconColor, params.reminderPresets, params.reminder,
            params.reminderNowMs ?? Date.now(), params.target.reminderAction.canSchedule,
        )] : [];
    if (params.surface === 'botsRoster') return [...buildBotsRosterRowMenuItems(params, sideChatItems), ...reminderItems];
    const selectItems = (params.leadingItems ?? []).filter((item) => item.id === SESSION_ROW_ACTION_SELECT_ID);
    const contextualItems = (params.leadingItems ?? []).filter((item) => item.id !== SESSION_ROW_ACTION_SELECT_ID);
    const primaryActionIds = new Set([
        SESSION_ACTION_RENAME_ID,
        SESSION_ACTION_MARK_READ_ID,
        SESSION_ACTION_MARK_UNREAD_ID,
        SESSION_ACTION_SET_ATTENTION_STANDING_ID,
        SESSION_ACTION_CLEAR_ATTENTION_STANDING_ID,
        // Beside the other per-row state items (lab ideas-1118-shell scene 7), only while a note or count is set.
        SESSION_ACTION_CLEAR_STATUS_ID,
    ]);
    const primaryItems: DropdownMenuItem[] = [];
    const remainingItems: DropdownMenuItem[] = [];
    let moveToFolderItem: DropdownMenuItem | null = null;

    let appearanceItem: DropdownMenuItem | null = null;
    for (const actionId of listVisibleSessionActionIds({
        target: params.target,
        surface: 'rowMenu',
        sessionAppearancesSupported: params.appearance != null,
    })) {
        if (actionId === SESSION_ACTION_SET_APPEARANCE_COLOR_ID) {
            if (!params.appearance) continue;
            appearanceItem = buildSessionAppearanceColorMenuItem({
                ...params.appearance,
                menuId: SESSION_ACTION_SET_APPEARANCE_COLOR_ID,
                iconColor: params.iconColor,
                base: createSessionActionDropdownItem({ actionId, iconColor: params.iconColor }),
            });
            continue;
        }
        if (actionId === SESSION_ACTION_MOVE_TO_FOLDER_ID) {
            if (params.canMoveToFolder === false) continue;
            moveToFolderItem = {
                id: SESSION_ACTION_MOVE_TO_FOLDER_ID,
                title: t('sessionsList.moveToFolder'),
                icon: <Icon name="folder" size={16} color={params.iconColor} />,
                disabled: false,
                ...(params.sectionMoveItems?.length ? { submenu: {
                    items: params.sectionMoveItems,
                    showCategoryTitles: true,
                    separateCategories: true,
                } } : {}),
            };
            continue;
        }

        const item = createSessionActionDropdownItem({
            actionId,
            target: params.target,
            followDefaults: params.followDefaults,
            archivePending: params.archivePending,
            iconColor: params.iconColor,
        });
        if (item) {
            (primaryActionIds.has(actionId) ? primaryItems : remainingItems).push(item);
        }
    }

    primaryItems.sort((left, right) => {
        const priority = (id: string) => id === SESSION_ACTION_RENAME_ID
            ? 0
            : (id === SESSION_ACTION_MARK_READ_ID || id === SESSION_ACTION_MARK_UNREAD_ID)
                ? 1
                : 2;
        return priority(left.id) - priority(right.id);
    });

    return [
        ...selectItems,
        ...sideChatItems,
        ...(params.canGoToProject ? [{
            id: SESSION_ROW_ACTION_GO_TO_PROJECT_ID,
            title: t('sessionsList.goToProject'),
            icon: <Icon name="folder-open" size={16} color={params.iconColor} />,
        }] : []),
        ...primaryItems,
        ...(appearanceItem ? [appearanceItem] : []),
        ...reminderItems,
        ...contextualItems,
        ...(params.spaceMembershipMenu?.items ?? []),
        ...placeMoveToSection(remainingItems, moveToFolderItem),
        ...(params.trailingItems ?? []),
    ];
}
