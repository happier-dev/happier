import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionActionTarget } from '@/components/sessions/actions/sessionActionContext';
import {
    SESSION_ACTION_CLEAR_ATTENTION_STANDING_ID,
    SESSION_ACTION_SET_ATTENTION_STANDING_ID,
} from '@/components/sessions/actions/sessionActionIds';
import { createSessionListRenderableSessionFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { storage } = await import('@/sync/domains/state/storageStore');
const { useSessionRowActionMenu } = await import('./useSessionRowActionMenu');
const SESSION_ID = 'session_1';
const route = '/v2/session-organization/batch';
let serverId: string;
let previousState = storage.getState();

function renderRowMenu(params: Readonly<{
    attentionStandingEnabled: boolean;
    attentionStanding: boolean;
    agentStateVersion?: number;
    reminder?: Readonly<{ state: 'scheduled' | 'due'; remindAt: number }>;
}>) {
    const target = createSessionActionTarget({
        session: createSessionListRenderableSessionFixture({
            id: SESSION_ID, active: false, owner: 'user_1', metadata: null,
            seq: 4, lastViewedSessionSeq: 4, latestTurnStatus: 'completed', agentStateVersion: params.agentStateVersion ?? 0,
        }),
        serverId,
        currentUserId: 'user_1',
        isConnected: false,
        attentionStandingEnabled: params.attentionStandingEnabled,
        attentionStanding: params.attentionStanding,
    });
    return renderHook(() => useSessionRowActionMenu({
        target,
        sessionName: 'Session one',
        hideInactiveSessions: false,
        iconColor: '#000000',
        activeTags: [],
        knownTags: [],
        tagsEnabled: false,
        touchPrimaryPointer: false,
        setContextMenuOpen: () => undefined,
        openTagsMenuFromContext: () => undefined,
        reminder: params.reminder,
    }));
}

beforeEach(async () => {
    previousState = storage.getState();
    await home.reset();
    serverId = await home.addHome({ name: 'Row menu Home', serverUrl: 'https://row-menu-standing.test', accountId: 'user_1' });
});
afterEach(async () => {
    await standardCleanup();
    await home.reset();
    storage.setState(previousState, true);
});

describe('session row action menu attention standing', () => {
    it('renders Keep in Needs attention and commits standing when it is pressed', async () => {
        home.answer(serverId, route, { body: { results: [{ sessionId: SESSION_ID, ok: true, result: { standing: { sessionId: SESSION_ID, standing: true, updatedAt: 7 } } }] } });
        const menu = await renderRowMenu({ attentionStandingEnabled: true, attentionStanding: false });

        expect(menu.getCurrent().moreMenuItems.map((item) => item.id))
            .toContain(SESSION_ACTION_SET_ATTENTION_STANDING_ID);
        await menu.getCurrent().handleMoreMenuSelect(SESSION_ACTION_SET_ATTENTION_STANDING_ID);

        expect(home.requestsFor(route)).toMatchObject([{ serverId, input: { sessionIds: [SESSION_ID], op: { kind: 'attentionStanding', request: { standing: true } } } }]);
        expect(storage.getState().sessionOrganizationAttentionStandingsBySessionKey[
            buildSessionOrganizationSessionKey(serverId, SESSION_ID)
        ]).toEqual({ sessionId: SESSION_ID, standing: true, updatedAt: 7 });
    });

    it('renders Remove from Needs attention for a standing session and clears it', async () => {
        home.answer(serverId, route, { body: { results: [{ sessionId: SESSION_ID, ok: true, result: { standing: { sessionId: SESSION_ID, standing: false, updatedAt: 8 } } }] } });
        const menu = await renderRowMenu({ attentionStandingEnabled: true, attentionStanding: true });

        expect(menu.getCurrent().moreMenuItems.map((item) => item.id))
            .toContain(SESSION_ACTION_CLEAR_ATTENTION_STANDING_ID);
        await menu.getCurrent().handleMoreMenuSelect(SESSION_ACTION_CLEAR_ATTENTION_STANDING_ID);

        expect(home.requestsFor(route)).toMatchObject([{ serverId, input: { sessionIds: [SESSION_ID], op: { kind: 'attentionStanding', request: { standing: false } } } }]);
        expect(storage.getState().sessionOrganizationAttentionStandingsBySessionKey[
            buildSessionOrganizationSessionKey(serverId, SESSION_ID)
        ]).toEqual({ sessionId: SESSION_ID, standing: false, updatedAt: 8 });
    });

    it('renders neither direction while the attention band is off', async () => {
        const menu = await renderRowMenu({ attentionStandingEnabled: false, attentionStanding: false });
        const ids = menu.getCurrent().moreMenuItems.map((item) => item.id);

        expect(ids).not.toContain(SESSION_ACTION_SET_ATTENTION_STANDING_ID);
        expect(ids).not.toContain(SESSION_ACTION_CLEAR_ATTENTION_STANDING_ID);
        expect(home.requestsFor(route)).toEqual([]);
    });

    it('closes Custom snooze when its Account Scope retires and refuses the stale submit', async () => {
        const { Modal } = await import('@/modal');
        const { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } =
            await import('@/sync/domains/scope/activeServerAccountScope');
        const { SessionReminderDateTimeModal } = await import('./SessionReminderDateTimeModal');
        const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        publishAppliedActiveServerSnapshot({ serverId, serverUrl: 'https://row-menu-standing.test', generation: 1 });
        storage.setState({ profileScope: { serverId, accountId: 'user_1' } });
        expect(captureActiveServerAccountScopeLifetime()?.scope.accountId).toBe('user_1');
        const menu = await renderRowMenu({ attentionStandingEnabled: true, attentionStanding: true });
        const show = vi.spyOn(Modal, 'show').mockReturnValue('custom-snooze');
        const hide = vi.spyOn(Modal, 'hide').mockImplementation(() => {});
        try {
            const pending = menu.getCurrent().handleMoreMenuSelect('attention-reminder:custom');
            await vi.waitFor(() => expect(show).toHaveBeenCalled());
            const opened = show.mock.calls[0]?.[0];
            expect(opened?.component).toBe(SessionReminderDateTimeModal);
            const submit = (opened?.props as React.ComponentProps<typeof SessionReminderDateTimeModal>).onSubmit;
            retireActiveServerAccountScopeLifetime();
            expect(hide).toHaveBeenCalledWith('custom-snooze');
            await pending;
            expect(await submit({ remindAt: Date.now() + 60_000 })).toMatchObject({
                ok: false, errorCode: 'action_account_scope_changed',
            });
            expect(home.requestsFor(route)).toEqual([]);
        } finally {
            show.mockRestore();
            hide.mockRestore();
        }
    });

    it('keeps the typed refusal when new Agent work invalidates a Custom snooze', async () => {
        const { Modal } = await import('@/modal');
        const { SessionReminderDateTimeModal } = await import('./SessionReminderDateTimeModal');
        const { SESSION_ATTENTION_CHANGED } = await import('@happier-dev/protocol/sessions/organization/standings');
        home.answer(serverId, route, { body: { results: [{ sessionId: SESSION_ID, ok: false, error: SESSION_ATTENTION_CHANGED }] } });
        // The list draws its row without the document versions; the stored row keeps them.
        const { useSessionListRowRenderablesForItems } = await import('@/sync/domains/state/storage');
        storage.setState({ sessionListRowsByServerId: { [serverId]: { [SESSION_ID]: createSessionListRenderableSessionFixture({
            id: SESSION_ID, active: false, owner: 'user_1', metadata: null, agentStateVersion: 7 }) } } });
        const items = [{ type: 'session' as const, serverId, sessionId: SESSION_ID }];
        const drawn = await renderHook(() => useSessionListRowRenderablesForItems(items));
        const menu = await renderRowMenu({ attentionStandingEnabled: true, attentionStanding: true,
            agentStateVersion: [...drawn.getCurrent().values()][0]!.agentStateVersion });
        const show = vi.spyOn(Modal, 'show').mockReturnValue('custom-snooze');
        try {
            const pending = menu.getCurrent().handleMoreMenuSelect('attention-reminder:custom');
            await vi.waitFor(() => expect(show).toHaveBeenCalled());
            const opened = show.mock.calls[0]?.[0];
            const remindAt = Date.now() + 60_000;
            const form = opened?.props as React.ComponentProps<typeof SessionReminderDateTimeModal>;
            expect(await form.onSubmit({ remindAt })).toMatchObject({
                ok: false, errorCode: SESSION_ATTENTION_CHANGED, error: SESSION_ATTENTION_CHANGED,
            });
            expect(home.requestsFor(route)).toMatchObject([{ serverId, input: { sessionIds: [SESSION_ID], op: { kind: 'attentionStanding', request: { remindAt, expectedAgentStateVersion: 7 } } } }]);
            opened?.onRequestClose?.();
            await pending;
        } finally {
            show.mockRestore();
        }
    });

    it('clears the current reminder through the real standing mutation', async () => {
        home.answer(serverId, route, { body: { results: [{ sessionId: SESSION_ID, ok: true, result: { standing: { sessionId: SESSION_ID, standing: false, updatedAt: 9 } } }] } });
        const menu = await renderRowMenu({
            attentionStandingEnabled: true,
            attentionStanding: false,
            reminder: { state: 'scheduled', remindAt: Date.now() + 60_000 },
        });
        const reminderItem = menu.getCurrent().moreMenuItems.find((item) => item.id === 'attention-reminder');
        expect(reminderItem?.submenu?.items.at(-1)?.id).toBe('attention-reminder:remove');
        await menu.getCurrent().handleMoreMenuSelect('attention-reminder:remove');

        expect(home.requestsFor(route)).toMatchObject([{ serverId, input: { sessionIds: [SESSION_ID], op: { kind: 'attentionStanding', request: { remindAt: null } } } }]);
        expect(storage.getState().sessionOrganizationAttentionStandingsBySessionKey[
            buildSessionOrganizationSessionKey(serverId, SESSION_ID)
        ]).toEqual({ sessionId: SESSION_ID, standing: false, updatedAt: 9 });
    });
});
