import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installMessageViewCommonModuleMocks } from './messageViewTestHelpers';
import type { Message } from '@/sync/domains/messages/messageTypes';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installMessageViewCommonModuleMocks({
    storage: async (importOriginal) => importOriginal(),
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key: string) => key });
    },
});

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
    Octicons: 'Octicons',
}));

const sessionId = 'answered-reply-options-session';

function rawAgentText(id: string, seq: number, text: string) {
    return {
        id, seq, localId: null, createdAt: seq, isSidechain: false, role: 'agent' as const,
        content: [{ type: 'text' as const, text, uuid: id, parentUUID: null }],
    };
}

function rawUserText(id: string, seq: number, text: string) {
    return {
        id, seq, localId: `local-${id}`, createdAt: seq, isSidechain: false, role: 'user' as const,
        content: { type: 'text' as const, text },
    };
}

async function renderAgentMessageWithOptions(options: Readonly<{ hideAfterReply: boolean }>) {
    vi.resetModules();
    const { storage } = await import('@/sync/domains/state/storage');
    storage.setState((state) => ({
        settings: {
            ...state.settings,
            transcriptStreamingSmoothingEnabled: false,
            transcriptHideSuggestedRepliesAfterReply: options.hideAfterReply,
        },
    }));
    storage.getState().applyMessages(sessionId, [
        rawAgentText('agent-options', 1, 'Which direction?\n\n<options>\n<option>Run command</option>\n<option>Review first</option>\n</options>'),
    ]);
    const { MessageView } = await import('./MessageView');
    const transcript = storage.getState().sessionMessages[sessionId]!;
    const message = transcript.messagesById[transcript.messageIdsOldestFirst[0]!] as Message;
    expect(message.kind).toBe('agent-text');
    const screen = await renderScreen(
        <MessageView message={message} metadata={null} sessionId={sessionId}
            interaction={{ canSendMessages: true, canApprovePermissions: false }} />,
    );
    const optionButtons = () => screen.findAll((node) => String(node.type) === 'Pressable'
        && typeof node.props.onLongPress === 'function');
    const visibleText = () => screen.findAllByType('EnrichedMarkdownText').map((node) => node.props.markdown);
    const reply = async () => {
        await act(async () => {
            storage.getState().applyMessages(sessionId, [rawUserText('user-reply', 2, 'Something else')]);
        });
    };
    const setHideAfterReply = async (value: boolean) => {
        await act(async () => {
            storage.setState((state) => ({ settings: { ...state.settings, transcriptHideSuggestedRepliesAfterReply: value } }));
        });
    };
    return { optionButtons, visibleText, reply, setHideAfterReply };
}

describe('MessageView answered suggested replies', () => {
    afterEach(() => {
        standardCleanup();
    });

    it('removes suggested replies once the user sends a later message, keeping the agent text', async () => {
        const view = await renderAgentMessageWithOptions({ hideAfterReply: true });
        expect(view.optionButtons()).toHaveLength(2);

        await view.reply();

        expect(view.optionButtons()).toHaveLength(0);
        expect(view.visibleText()).toContain('Which direction?');
    });

    it('brings answered suggested replies back when the setting is turned off', async () => {
        const view = await renderAgentMessageWithOptions({ hideAfterReply: true });
        await view.reply();
        expect(view.optionButtons()).toHaveLength(0);

        await view.setHideAfterReply(false);

        expect(view.optionButtons()).toHaveLength(2);
    });

    it('keeps answered suggested replies when the setting is off', async () => {
        const view = await renderAgentMessageWithOptions({ hideAfterReply: false });

        await view.reply();

        expect(view.optionButtons()).toHaveLength(2);
    });
});
