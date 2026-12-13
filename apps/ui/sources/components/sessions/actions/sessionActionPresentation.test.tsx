import { describe, expect, it } from 'vitest';

import type { TranscriptToolCalls } from '@happier-dev/protocol/sessions/metadata/transcriptToolCalls';
import { ACTION_IDS } from '@happier-dev/protocol/actions/actionIds';

import { t } from '@/text';
import { getTranslationValue } from '@/text/i18n';
import { SUPPORTED_LANGUAGE_CODES } from '@/text/_all';
import { preloadLocaleBundle } from '@/text/localeBundlesSync';

import {
    SESSION_ACTION_ARCHIVE_ID,
    SESSION_ACTION_COORDINATOR_STOP_ID,
    SESSION_ACTION_DELETE_ID,
    SESSION_ACTION_EDIT_TAGS_ID,
    SESSION_ACTION_MARK_READ_ID,
    SESSION_ACTION_MARK_UNREAD_ID,
    SESSION_ACTION_MOVE_TO_FOLDER_ID,
    SESSION_ACTION_PIN_ID,
    SESSION_ACTION_RENAME_ID,
    SESSION_ACTION_STOP_ID,
    SESSION_ACTION_TOOL_CALLS_MENU_ID,
    SESSION_TOOL_CALLS_MENU_CHOICES,
    SESSION_ACTION_UNARCHIVE_ID,
    SESSION_ACTION_UNPIN_ID,
} from './sessionActionIds';
import { getSessionActionMetadata } from './sessionActionMetadata';
import { createSessionActionDropdownItem, createSessionActionInfoItemProps, resolveSessionDeleteWarning } from './sessionActionPresentation';
import type { SessionActionTarget } from './sessionActionTypes';
import { SESSION_BULK_ACTION_IDS } from './sessionBulkActionTypes';

// Only the facts the tool-call rows read; the rest of the target is irrelevant to this presentation.
function toolCallsTarget(input: Readonly<{ bot: boolean; override: TranscriptToolCalls | null }>): SessionActionTarget {
    return {
        session: { id: 's1', metadata: input.bot ? { path: '/p', bot: { kind: 'bot' } } : { path: '/p' } },
        toolCallsOverride: input.override,
    } as unknown as SessionActionTarget;
}

describe('session action presentation', () => {
    it('draws only an irreversible Session operation in danger ink; operations a person can undo stay neutral', () => {
        const destructive = (actionId: Parameters<typeof createSessionActionDropdownItem>[0]['actionId']) =>
            createSessionActionDropdownItem({ actionId, iconColor: '#000' })?.destructive;
        expect(destructive(SESSION_ACTION_DELETE_ID)).toBe(true);
        // Archive (Unarchive), Stop (Resume) and Stop managing (Make coordinator) are undone in one press.
        expect(destructive(SESSION_ACTION_ARCHIVE_ID)).toBeUndefined();
        expect(destructive(SESSION_ACTION_STOP_ID)).toBeUndefined();
        expect(destructive(SESSION_ACTION_COORDINATOR_STOP_ID)).toBeUndefined();
        expect(destructive(SESSION_ACTION_RENAME_ID)).toBeUndefined();
    });

    it('shows the effective visibility and checks the stored choice or Use default', () => {
        const item = (target: SessionActionTarget, accountToolCalls: TranscriptToolCalls) =>
            createSessionActionDropdownItem({ actionId: SESSION_ACTION_TOOL_CALLS_MENU_ID, target, accountToolCalls, iconColor: '#000' });
        const checked = (menu: ReturnType<typeof item>) => menu?.submenu?.items.find(choice => choice.checked)?.id;
        const choiceId = (value: TranscriptToolCalls | null) => SESSION_TOOL_CALLS_MENU_CHOICES.find(choice => choice.toolCalls === value)?.id;

        const bot = item(toolCallsTarget({ bot: true, override: null }), 'shown');
        expect(bot?.subtitle).toBe(t('session.toolCallActions.hidden'));
        expect(checked(bot)).toBe(choiceId(null));

        const ordinary = item(toolCallsTarget({ bot: false, override: null }), 'grouped');
        expect(ordinary?.subtitle).toBe(t('session.toolCallActions.grouped'));
        expect(checked(ordinary)).toBe(choiceId(null));

        const shownBot = item(toolCallsTarget({ bot: true, override: 'shown' }), 'hidden');
        expect(shownBot?.subtitle).toBe(t('session.toolCallActions.shown'));
        expect(checked(shownBot)).toBe(choiceId('shown'));
    });

    it('resolves tool visibility action labels without replacing the transcript group label in any locale', async () => {
        for (const language of SUPPORTED_LANGUAGE_CODES) {
            await preloadLocaleBundle(language);
            expect(typeof getTranslationValue('session.toolCalls', language)).toBe('string');
            for (const actionId of [SESSION_ACTION_TOOL_CALLS_MENU_ID]) {
                const metadata = getSessionActionMetadata(actionId);
                expect(metadata).not.toBeNull();
                const title = getTranslationValue(metadata!.titleKey, language);
                expect(typeof title).toBe('string');
                expect(title).not.toBe(metadata!.titleKey);
            }
        }
    });
    it('discloses retained files for an offline managed session without exposing its private path', () => {
        const input = {
            defaultWarning: 'delete session',
            offlineManagedWarning: t('sessionDirectoryRecovery.offlineDelete', { machine: 'Work computer' }),
            machineOnline: false,
        };
        const metadata = { path: '/private/session-root', sessionDirectoryV1: { v: 1, kind: 'managed' } };
        const warning = resolveSessionDeleteWarning({ ...input, metadata });
        expect(warning).toBe('delete session\n\nIts private folder on Work computer will stay until you remove it from Storage.');
        expect(warning).not.toContain(metadata.path);
        expect(resolveSessionDeleteWarning({ ...input, metadata: {} })).toBe(input.defaultWarning);
        expect(resolveSessionDeleteWarning({ ...input, metadata, machineOnline: true })).toBe(input.defaultWarning);
        expect(resolveSessionDeleteWarning({ ...input, metadata, machineOnline: null })).toBe(input.defaultWarning);
    });
    it('uses unarchive-specific info copy', () => {
        const props = createSessionActionInfoItemProps({
            actionId: SESSION_ACTION_UNARCHIVE_ID,
        });

        expect(props?.title).toBe(t('sessionInfo.unarchiveSession'));
        expect(props?.subtitle).toBe(t('sessionInfo.unarchiveSessionSubtitle'));
    });

    it('uses one metadata source for shared single and bulk actions', () => {
        expect(getSessionActionMetadata(SESSION_BULK_ACTION_IDS.stop)).toBe(getSessionActionMetadata(SESSION_ACTION_STOP_ID));
        expect(getSessionActionMetadata(SESSION_BULK_ACTION_IDS.archive)).toBe(getSessionActionMetadata(SESSION_ACTION_ARCHIVE_ID));
        expect(getSessionActionMetadata(SESSION_BULK_ACTION_IDS.markRead)).toBe(getSessionActionMetadata(SESSION_ACTION_MARK_READ_ID));
    });

    it('keeps UI-local session action ids out of the protocol action namespace', () => {
        const protocolActionIds = new Set<string>(ACTION_IDS);
        const uiSessionActionIds = [
            SESSION_ACTION_MARK_READ_ID,
            SESSION_ACTION_MARK_UNREAD_ID,
            SESSION_ACTION_RENAME_ID,
            SESSION_ACTION_STOP_ID,
            SESSION_ACTION_ARCHIVE_ID,
            SESSION_ACTION_UNARCHIVE_ID,
            SESSION_ACTION_DELETE_ID,
            SESSION_ACTION_PIN_ID,
            SESSION_ACTION_UNPIN_ID,
            SESSION_ACTION_EDIT_TAGS_ID,
            SESSION_ACTION_MOVE_TO_FOLDER_ID,
            ...Object.values(SESSION_BULK_ACTION_IDS),
        ];

        expect(uiSessionActionIds.filter((id) => protocolActionIds.has(id))).toEqual([]);
    });
});
