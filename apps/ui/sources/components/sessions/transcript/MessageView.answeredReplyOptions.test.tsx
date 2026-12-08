import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '@happier-dev/session-core/messages';
import type { NormalizedMessage } from '@happier-dev/session-core/raw';
import { installMessageViewCommonModuleMocks } from './messageViewTestHelpers';

// Platform boundaries only: storage, the "answered" rule and Markdown stay real.
installMessageViewCommonModuleMocks({ storage: (importOriginal) => importOriginal() });
const { initializeRealAppRuntimeForTests } = await import('@/dev/testkit/harness/realAppRuntimeHarness');
await initializeRealAppRuntimeForTests();
const { standardCleanup, renderWithSessionTranscriptSource } = await import('@/dev/testkit');
const { storage } = await import('@/sync/domains/state/storage');
const { MessageView } = await import('./MessageView');

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
    storage.setState(storage.getInitialState(), true);
});

const sessionId = 's1';

function agentText(id: string, seq: number, text: string): NormalizedMessage {
    return {
        id, seq, localId: null, createdAt: seq, isSidechain: false, role: 'agent',
        content: [{ type: 'text', text, uuid: id, parentUUID: null }],
    } as NormalizedMessage;
}

function userText(id: string, seq: number, text: string): NormalizedMessage {
    return {
        id, seq, localId: `local-${id}`, createdAt: seq, isSidechain: false, role: 'user',
        content: { type: 'text', text },
    } as NormalizedMessage;
}

async function renderAgentMessageWithOptions(hideAfterReply: boolean) {
    storage.getState().applySettingsLocal({ transcriptStreamingSmoothingEnabled: false, transcriptHideSuggestedRepliesAfterReply: hideAfterReply });
    storage.getState().applyMessages(sessionId, [
        agentText('agent-options', 1, 'Which direction?\n\n<options>\n<option>Run command</option>\n<option>Review first</option>\n</options>'),
    ]);
    const transcript = storage.getState().sessionMessages[sessionId]!;
    const message = transcript.messagesById[transcript.messageIdsOldestFirst[0]!] as Message;
    expect(message.kind).toBe('agent-text');
    const screen = await renderWithSessionTranscriptSource(<MessageView sessionId={sessionId} metadata={null} message={message} />);
    return {
        optionButtons: () => screen.tree.root.findAll((node) => String(node.type) === 'Pressable'
            && typeof node.props.onLongPress === 'function'),
        visibleText: () => screen.findAllByType('EnrichedMarkdownText').map((node) => String(node.props.markdown)),
        reply: async () => {
            await act(async () => { storage.getState().applyMessages(sessionId, [userText('user-reply', 2, 'Something else')]); });
        },
        setHideAfterReply: async (value: boolean) => {
            await act(async () => { storage.getState().applySettingsLocal({ transcriptHideSuggestedRepliesAfterReply: value }); });
        },
    };
}

describe('MessageView answered suggested replies', () => {
    it('removes suggested replies once the user sends a later message, keeping the agent text', async () => {
        const view = await renderAgentMessageWithOptions(true);
        expect(view.optionButtons()).toHaveLength(2);

        await view.reply();

        expect(view.optionButtons()).toHaveLength(0);
        expect(view.visibleText().some((text) => text.includes('Which direction?'))).toBe(true);
    });

    it('brings answered suggested replies back when the setting is turned off', async () => {
        const view = await renderAgentMessageWithOptions(true);
        await view.reply();
        expect(view.optionButtons()).toHaveLength(0);

        await view.setHideAfterReply(false);

        expect(view.optionButtons()).toHaveLength(2);
    });

    it('keeps answered suggested replies when the setting is off', async () => {
        const view = await renderAgentMessageWithOptions(false);

        await view.reply();

        expect(view.optionButtons()).toHaveLength(2);
    });
});
