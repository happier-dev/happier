import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import {
    installTranscriptCommonModuleMocks,
    resetTranscriptCommonModuleMockState,
} from './transcriptTestHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let messagesById: Record<string, any> = {};
let renderedMessageViewProps: any[] = [];
let renderedMessageViewWithCommonProps: any[] = [];

installTranscriptCommonModuleMocks({
    storage: async () => {
        const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
        return createStorageModuleStub({
            useMessage: (_sessionId: string, messageId: string) => messagesById[messageId] ?? null,
            useMessagesByIds: (_sessionId: string, messageIds: readonly string[]) =>
                messageIds.map((id) => messagesById[id]).filter(Boolean),
        });
    },
});

vi.mock('@/components/sessions/transcript/MessageView', () => ({
    MessageView: (props: any) => {
        renderedMessageViewProps.push(props);
        return React.createElement('MessageView', props);
    },
    MessageViewWithSessionCommon: (props: any) => {
        renderedMessageViewWithCommonProps.push(props);
        return React.createElement('MessageViewWithSessionCommon', props);
    },
}));

function thinkingMessage(id: string, text: string, createdAt: number) {
    return {
        kind: 'agent-text',
        id,
        localId: null,
        createdAt,
        text,
        isThinking: true,
    };
}

function renderedMessages(): any[] {
    return [...renderedMessageViewProps, ...renderedMessageViewWithCommonProps];
}

describe('ChatListMessageRow grouped thinking', () => {
    beforeEach(() => {
        resetTranscriptCommonModuleMockState();
        messagesById = {
            t1: thinkingMessage('t1', 'first thought', 1),
            t2: thinkingMessage('t2', 'second thought', 2),
        };
        renderedMessageViewProps = [];
        renderedMessageViewWithCommonProps = [];
    });

    it('renders one thinking row with the grouped thoughts in chronological order', async () => {
        const { ChatListMessageRow } = await import('./ChatListRows');

        await renderScreen(React.createElement(ChatListMessageRow, {
            sessionId: 's1',
            messageId: 't1',
            thinkingGroupMessageIds: ['t1', 't2'],
            metadata: null,
            activeThinkingMessageId: null,
            resolveThinkingExpanded: () => false,
            setThinkingExpanded: () => {},
            interaction: { kind: 'public', canSendMessages: false, canApprovePermissions: false, canFork: false, disableToolNavigation: true },
            rollbackRanges: [],
            messagePins: [],
            onToggleMessagePin: () => {},
        } as any));

        const rows = renderedMessages().filter((props) => props?.message?.isThinking === true);
        expect(rows).toHaveLength(1);
        expect(rows[0]?.message).toMatchObject({
            id: 't1',
            text: 'first thought\n\nsecond thought',
            isThinking: true,
        });
    });
});
