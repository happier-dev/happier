import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { SIDE_CHAT_ACTION_IDS } from '@happier-dev/protocol/actions/sideChatActionIds';
import { createSessionActionTarget } from '@/components/sessions/actions/sessionActionContext';
import { SideChatContext } from '@/components/sessions/sideChat/SideChatProvider';
import { createSideChatPresentation } from '@/components/sessions/sideChat/sideChatPresentation';
import { registerSideChatActionOwner } from '@/components/sessions/sideChat/sideChatActionOwner';
import { createSessionListRenderableSessionFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { Modal } from '@/modal';
import { SESSION_ROW_ACTION_OPEN_SIDE_CHAT_ID } from './sessionRowActionMenuTypes';
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { useSessionRowActionMenu } = await import('./useSessionRowActionMenu');

it('admits a row open through the UI Action policy before claiming its qualified Session', async () => {
    await homes.reset();
    const accountId = 'side-chat-owner';
    const serverId = await homes.addHome({ name: 'Side Chat policy', serverUrl: 'https://side-chat-row-policy.test', accountId });
    const presentation = createSideChatPresentation(serverId, true);
    const open = vi.fn(async (target: { serverId: string; sessionId: string }) => {
        presentation.open(target);
        return { status: 'applied' as const };
    });
    const release = registerSideChatActionOwner({ lifetime: { scope: { serverId, accountId }, isCurrent: () => true,
        onRetire: () => ({ dispose() {} }) }, presentation, isWindowPresented: () => true, open, close: presentation.close });
    const alert = vi.spyOn(Modal, 'alert').mockImplementation(async () => {});
    const session = createSessionListRenderableSessionFixture({ id: 'known-good', owner: accountId, metadata: null });
    const target = createSessionActionTarget({ session, serverId, currentUserId: accountId, isConnected: false });
    const opened = vi.fn();
    try {
        const hook = await renderHook(() => useSessionRowActionMenu({ target, sessionName: 'Known good', hideInactiveSessions: false,
            iconColor: '#000000', activeTags: [], knownTags: [], tagsEnabled: false, touchPrimaryPointer: false,
            setContextMenuOpen() {}, openTagsMenuFromContext() {}, onOpenedInSideChat: opened,
        }), { wrapper: ({ children }) => <SideChatContext.Provider value={{ serverId, presentation, open,
            openDraft: () => false, toggleSwitcher() {} }}>{children}</SideChatContext.Provider> });
        await act(async () => hook.getCurrent().handleMoreMenuSelect(SESSION_ROW_ACTION_OPEN_SIDE_CHAT_ID));
        expect(open).toHaveBeenCalledOnce();
        expect(opened).toHaveBeenCalledOnce();
        presentation.close(session.id);
        open.mockClear();
        opened.mockClear();
        homes.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {
            actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, actions: { [SIDE_CHAT_ACTION_IDS.open]: { enabled: false } } }),
        } }, version: 2 } });
        await act(async () => hook.getCurrent().handleMoreMenuSelect(SESSION_ROW_ACTION_OPEN_SIDE_CHAT_ID));
        expect(open).not.toHaveBeenCalled();
        expect(presentation.read()).toHaveLength(0);
        expect(opened).not.toHaveBeenCalled();
        expect(alert).toHaveBeenCalledOnce();
    } finally {
        release();
        alert.mockRestore();
        await standardCleanup();
        await homes.reset();
    }
});
