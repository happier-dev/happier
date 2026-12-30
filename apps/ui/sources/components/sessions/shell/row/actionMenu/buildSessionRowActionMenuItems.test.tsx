import * as React from 'react';
import { describe, expect, it } from 'vitest';

import {
    SESSION_ACTION_ARCHIVE_ID,
    SESSION_ACTION_DELETE_ID,
    SESSION_ACTION_SET_ATTENTION_STANDING_ID,
    SESSION_ACTION_MARK_UNREAD_ID,
    SESSION_ACTION_MOVE_TO_FOLDER_ID,
    SESSION_ACTION_PUT_UNDER_ID,
    SESSION_ACTION_RENAME_ID,
    SESSION_ACTION_STOP_ID,
} from '@/components/sessions/actions/sessionActionIds';
import { createSessionActionTarget } from '@/components/sessions/actions/sessionActionContext';
import { createSessionAccessFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { buildSessionSpaceMembershipMenu } from '@/components/sessions/organization/sessionSpaceMembershipMenu';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';

import { SESSION_ATTENTION_REMINDER_MENU_ID } from '@/components/reminders/laterMenu/sessionAttentionReminderAction';
import { buildLaterMenuItem } from '@/components/reminders/laterMenu/buildLaterMenuItem';
import { buildSessionRowMoreMenuItems } from './buildSessionRowActionMenuItems';
import { SESSION_ROW_ACTION_OPEN_ID, SESSION_ROW_ACTION_SELECT_ID } from './sessionRowActionMenuTypes';

function makeSession(): SessionListRenderableSession {
    return {
        id: 'session_1',
        active: true,
        archivedAt: null,
        owner: 'user_1',
        access: createSessionAccessFixture(),
        viewer: {
            latestFailureSeq: null,
            readState: { state: 'tracking', lastViewedSessionSeq: 4, unreadSince: null },
            relevance: { relevant: true, reasons: ['owned_by_me'] },
            attention: { needsAttention: false, reasons: [], primary: null, presentation: 'full' },
            follow: { follows: false, notificationLevel: null },
            notification: { level: 'important', source: 'owner' },
        },
        seq: 4,
        lastViewedSessionSeq: 4,
        latestTurnStatus: 'completed',
        createdAt: 1,
        updatedAt: 1,
        activeAt: 1,
        metadataVersion: 1,
        agentStateVersion: 1,
        metadata: null,
        thinking: false,
        thinkingAt: 0,
        presence: 1,
    };
}

function makeViewOnlySession(overrides?: Partial<SessionListRenderableSession>): SessionListRenderableSession {
    return {
        ...makeSession(),
        ...overrides,
        access: createSessionAccessFixture('view', {
            readTranscript: true,
            editSessionRecords: false,
            renameSession: false,
            archiveSession: false,
            stopSession: false,
            deleteSession: false,
        }),
    };
}

function reminderFor(target: ReturnType<typeof createSessionActionTarget>, options: Partial<Parameters<typeof buildLaterMenuItem>[0]> = {}) {
    const current = options.current ?? null;
    const { canSchedule, canClear } = target.reminderAction;
    return canSchedule || canClear && current ? buildLaterMenuItem({
        wording: 'remind', nowMs: 1_000_000, current, presets: [], canSchedule, canClear: canClear && current !== null, ...options,
    }) : undefined;
}

describe('buildSessionRowMoreMenuItems', () => {
    it('can open a read-only Session in Side Chat from both ordinary and Bot rows', () => {
        const target = createSessionActionTarget({ session: makeViewOnlySession(), serverId: 'server_1', currentUserId: 'viewer', isConnected: true });
        for (const surface of ['rowMenu', 'botsRoster'] as const) {
            expect(buildSessionRowMoreMenuItems({ target, iconColor: 'c', surface, sideChatAvailable: true })
                .some(item => item.id === 'row.open-in-side-chat')).toBe(true);
            expect(buildSessionRowMoreMenuItems({ target, iconColor: 'c', surface })
                .some(item => item.id === 'row.open-in-side-chat')).toBe(false);
        }
    });

    it('offers Add, explicit source-to-destination Move, and Remove for an opted-in Space catalog', () => {
        const target = createSessionActionTarget({ session: makeSession(), serverId: 'server_1', currentUserId: 'user_1', isConnected: true });
        const menu = buildSessionSpaceMembershipMenu([
            { id: 'a', name: 'Release', membership: { mode: 'manual_only', tags: [] } }, { id: 'b', name: 'Review' },
        ]);
        const items = buildSessionRowMoreMenuItems({ target, iconColor: 'test',
            spaceMembershipMenu: menu,
        });
        const add = items.find(item => item.id === 'space-membership:add');
        expect(add?.submenu?.items.map(item => item.title)).toEqual(['Release', 'Review']);
        const move = items.find(item => item.id === 'space-membership:move');
        expect(move?.submenu?.items.map(item => [item.title, item.submenu?.items.map(destination => destination.title)]))
            .toEqual([['Release', ['Review']], ['Review', ['Release']]]);
        expect(items.find(item => item.id === 'space-membership:remove')?.submenu?.items.map(item => item.title))
            .toEqual(['Release', 'Review']);
        expect(menu.choices.get(add!.submenu!.items[0]!.id)).toEqual({ operation: 'add', spaceId: 'a' });
        expect(menu.choices.get(move!.submenu!.items[0]!.submenu!.items[0]!.id))
            .toEqual({ operation: 'move', sourceSpaceId: 'a', spaceId: 'b' });
        const remove = items.find(item => item.id === 'space-membership:remove')!.submenu!.items;
        expect(menu.choices.get(remove[1]!.id)).toEqual({ operation: 'remove', spaceId: 'b' });
        expect(remove[0]!.subtitle).toBeUndefined();
        expect(remove[1]!.subtitle).toBeTypeOf('string');
    });

    it('gives a Bot in the roster its compact menu: Open, Talk, the rail choice with what it does, Instructions and voice, Make a regular session', () => {
        const target = createSessionActionTarget({
            session: {
                ...makeSession(), metadataLayoutVersion: 1,
                metadata: { path: '/project', host: 'host', bot: { kind: 'bot' } },
                ownerMetadataView: { path: '/project', host: 'host', bot: { kind: 'bot' } },
                // A loaded Session (not only its list row) carries the owner view the marker setter needs.
                agentState: null,
            } as SessionListRenderableSession,
            serverId: 'server_1',
            currentUserId: 'user_1',
            isConnected: true,
            isPinned: false,
        });

        const items = buildSessionRowMoreMenuItems({ target, iconColor: 'test-icon-color', surface: 'botsRoster', canMoveToFolder: true, reminderMenu: reminderFor(target) });

        expect(items.map((item) => item.id)).toEqual([
            SESSION_ROW_ACTION_OPEN_ID,
            'ui.session.talk',
            'ui.session.rail.pin',
            'ui.session.work.open',
            'ui.session.make-regular',
            SESSION_ATTENTION_REMINDER_MENU_ID,
        ]);
        // Only the rail choice explains itself; the list's organising rows stay in the Sessions list.
        expect(items.filter((item) => item.subtitle !== undefined).map((item) => item.id))
            .toEqual(['ui.session.rail.pin', 'ui.session.make-regular']);
        expect(items.map((item) => item.id)).not.toContain(SESSION_ACTION_RENAME_ID);
        expect(items.map((item) => item.id)).not.toContain(SESSION_ACTION_MOVE_TO_FOLDER_ID);

        // A bare list row cannot read the owner view, so it never offers a change it cannot make.
        const rowOnly = createSessionActionTarget({
            session: { ...makeSession(), metadata: { path: '/project', host: 'host', bot: { kind: 'bot' } } },
            serverId: 'server_1', currentUserId: 'user_1', isConnected: true, isPinned: false,
        });
        expect(buildSessionRowMoreMenuItems({ target: rowOnly, iconColor: 'c', surface: 'botsRoster' }).map((item) => item.id))
            .not.toContain('ui.session.make-regular');
    });

    it('composes leading row actions with shared session actions and the folder chooser', () => {
        const target = createSessionActionTarget({
            session: makeSession(),
            serverId: 'server_1',
            currentUserId: 'user_1',
            isConnected: true,
            isPinned: false,
        });

        const items = buildSessionRowMoreMenuItems({
            target,
            iconColor: 'test-icon-color',
            leadingItems: [
                { id: SESSION_ROW_ACTION_SELECT_ID, title: 'Select', icon: React.createElement('Icon') },
            ],
            canMoveToFolder: true,
            reminderMenu: reminderFor(target),
        });

        expect(items.map((item) => item.id)).toEqual([
            SESSION_ROW_ACTION_SELECT_ID,
            SESSION_ACTION_RENAME_ID,
            SESSION_ACTION_MARK_UNREAD_ID,
            'attention-reminder',
            SESSION_ACTION_MOVE_TO_FOLDER_ID,
            SESSION_ACTION_PUT_UNDER_ID,
            SESSION_ACTION_STOP_ID,
            SESSION_ACTION_ARCHIVE_ID,
            SESSION_ACTION_DELETE_ID,
        ]);
        expect(items.find((item) => item.id === SESSION_ACTION_MOVE_TO_FOLDER_ID)).toEqual(expect.objectContaining({ disabled: false }));
        const withSections = buildSessionRowMoreMenuItems({ target, iconColor: 'test-icon-color', canMoveToFolder: true,
            sectionMoveItems: [{ id: 'session.section.move:section:launch', title: 'Launch 0.3', category: 'Sections' }] });
        expect(withSections.find((item) => item.id === SESSION_ACTION_MOVE_TO_FOLDER_ID)?.submenu).toEqual(expect.objectContaining({
            items: [expect.objectContaining({ title: 'Launch 0.3' })], showCategoryTitles: true, separateCategories: true,
        }));
    });

    it('omits the folder action when folder movement is unavailable and no targets exist', () => {
        const target = createSessionActionTarget({
            session: makeSession(),
            serverId: 'server_1',
            currentUserId: 'user_1',
            isConnected: true,
            isPinned: false,
        });

        const items = buildSessionRowMoreMenuItems({
            target,
            iconColor: 'test-icon-color',
            canMoveToFolder: false,
        });

        expect(items.some((item) => item.id === SESSION_ACTION_MOVE_TO_FOLDER_ID)).toBe(false);
    });

    it('puts frequent session actions first and offers a concise reminder submenu', () => {
        const target = createSessionActionTarget({
            session: makeSession(),
            serverId: 'server_1',
            currentUserId: 'user_1',
            isConnected: true,
            attentionStandingEnabled: true,
            attentionStanding: false,
        });

        const items = buildSessionRowMoreMenuItems({
            target,
            iconColor: 'test-icon-color',
            canMoveToFolder: false,
            leadingItems: [{ id: 'session.fork', title: 'Fork session' }],
            reminderMenu: reminderFor(target, { presets: [{ rule: { kind: 'relative_day', daysAhead: 1, minuteOfDay: 840 } }] }),
        });

        expect(items.map((item) => item.id)).toEqual([
            SESSION_ACTION_RENAME_ID,
            SESSION_ACTION_MARK_UNREAD_ID,
            SESSION_ACTION_SET_ATTENTION_STANDING_ID,
            'attention-reminder',
            'session.fork',
            SESSION_ACTION_PUT_UNDER_ID,
            SESSION_ACTION_STOP_ID,
            SESSION_ACTION_ARCHIVE_ID,
            SESSION_ACTION_DELETE_ID,
        ]);
        const reminder = items.find((item) => item.id === 'attention-reminder');
        expect(reminder?.subtitle).toBeUndefined();
        expect(reminder?.submenu?.items.map((item) => item.id)).toEqual([
            'attention-reminder:3600000',
            'attention-reminder:10800000',
            'attention-reminder:tomorrow',
            'attention-reminder:next-week',
            'attention-reminder:preset:relative_day:1:840',
            'attention-reminder:custom',
            'attention-reminder:manage-presets',
        ]);
    });

    it('offers personal reminders to a qualified view-only reader independently of the attention band', () => {
        const target = createSessionActionTarget({
            session: makeViewOnlySession(),
            serverId: 'server_1',
            currentUserId: 'user_2',
            attentionStandingEnabled: false,
        });

        const ids = buildSessionRowMoreMenuItems({
            target,
            iconColor: 'test-icon-color',
            canMoveToFolder: false,
            reminderMenu: reminderFor(target),
        }).map((item) => item.id);

        expect(ids).toContain('attention-reminder');
        expect(ids).not.toContain(SESSION_ACTION_SET_ATTENTION_STANDING_ID);
    });

    it('lets an archived readable row remove its reminder without offering a replacement time', () => {
        const target = createSessionActionTarget({
            session: makeViewOnlySession({ archivedAt: 1, active: false }),
            serverId: 'server_1',
            currentUserId: 'user_2',
            attentionStandingEnabled: true,
        });

        expect(buildSessionRowMoreMenuItems({
            target,
            iconColor: 'test-icon-color',
        }).some((item) => item.id === 'attention-reminder')).toBe(false);

        const reminder = reminderFor(target, {
            current: { state: 'scheduled', remindAt: 2_000_000 },
            nowMs: 1_000_000,
        });

        expect(reminder?.submenu?.items.map((item) => item.id)).toEqual([
            'attention-reminder:current',
            'attention-reminder:remove',
        ]);
    });

    it('shows and checks the current reminder and offers removal', () => {
        const target = createSessionActionTarget({
            session: makeSession(), serverId: 'server_1', currentUserId: 'user_1', isConnected: true,
            attentionStandingEnabled: true, attentionStanding: false,
        });
        const nowMs = new Date(2026, 8, 8, 14, 30).getTime();
        const remindAt = new Date(2026, 8, 9, 14, 0).getTime();
        const reminder = reminderFor(target, {
            current: { state: 'scheduled', remindAt },
            nowMs: nowMs,
            presets: [{ rule: { kind: 'relative_day', daysAhead: 1, minuteOfDay: 840 } }],
        });

        expect(reminder?.title).toContain('·');
        expect(reminder?.submenu?.items.find((item) => item.id === 'attention-reminder:preset:relative_day:1:840')?.checked).toBe(true);
        expect(reminder?.submenu?.items.at(-1)?.id).toBe('attention-reminder:remove');
    });

    it('uses the concise due-state vocabulary instead of presenting a stale scheduled date', () => {
        const target = createSessionActionTarget({
            session: makeSession(), serverId: 'server_1', currentUserId: 'user_1', isConnected: true,
            attentionStandingEnabled: false,
        });
        const reminder = reminderFor(target, {
            current: { state: 'due', remindAt: 900 },
            nowMs: 1_000,
        });

        expect(reminder?.title).toBe('Reminder due');
    });

    it('offers the quiet wording, the common choices, and the quiet removal for Follow', () => {
        const reminder = buildLaterMenuItem({
            wording: 'quiet', nowMs: 1_000_000, current: { state: 'scheduled', remindAt: 4_600_000 },
            presets: [{ rule: { kind: 'relative_day', daysAhead: 1, minuteOfDay: 840 }, label: 'Saved time' }],
            canSchedule: true, canClear: true,
        });
        expect(reminder.title).toBe('Tell me if it stays quiet');
        expect(reminder.submenu.items.map(item => item.title)).toEqual([
            '1 hour', '3 hours', 'Until tomorrow morning', 'Until next week', 'Saved time', 'Choose date and time…', 'Don’t tell me',
        ]);
        expect(reminder.submenu.items[0]?.checked).toBe(true);
    });

    it('names each time of Later by its part of the day and its clock', () => {
        const clock = (hour: number) => new Date(2026, 11, 30, hour).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
        const titles = (hour: number) => buildLaterMenuItem({
            wording: 'later', nowMs: new Date(2026, 11, 30, hour).getTime(), current: null, presets: [], canSchedule: true, canClear: false,
        }).submenu.items.slice(0, 4).map(item => item.title);
        expect(titles(11)).toEqual([`This afternoon at ${clock(12)}`, `This afternoon at ${clock(14)}`, `Tomorrow at ${clock(9)}`, `On Monday at ${clock(9)}`]);
        // Three hours from late evening are tomorrow already.
        expect(titles(22).slice(0, 2)).toEqual([`This evening at ${clock(23)}`, `Tomorrow at ${clock(1)}`]);
    });

    it('inserts an exact selected timestamp when no preset matches', () => {
        const target = createSessionActionTarget({
            session: makeSession(), serverId: 'server_1', currentUserId: 'user_1', isConnected: true,
            attentionStandingEnabled: true, attentionStanding: false,
        });
        const reminder = reminderFor(target, { current: { state: 'scheduled', remindAt: 2_000_000 }, nowMs: 1_000_000,
        });

        expect(reminder?.submenu?.items[0]).toEqual(expect.objectContaining({ id: 'attention-reminder:current', checked: true }));
    });
});
