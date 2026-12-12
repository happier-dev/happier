import type { Message } from '@/sync/domains/messages/messageTypes';

import { unwrapLegacyThinkingWrapper } from '../messageSelection/resolveSelectableMessageText';

export function mergeThinkingGroupMessage(params: Readonly<{
    message: Message;
    thinkingGroupMessageIds?: readonly string[];
    getMessageById: (messageId: string) => Message | null;
}>): Message {
    const { message, thinkingGroupMessageIds } = params;
    if (
        !thinkingGroupMessageIds ||
        thinkingGroupMessageIds.length < 2 ||
        message.kind !== 'agent-text' ||
        message.isThinking !== true
    ) {
        return message;
    }

    const texts: string[] = [];
    for (const groupedMessageId of thinkingGroupMessageIds) {
        const groupedMessage = groupedMessageId === message.id
            ? message
            : params.getMessageById(groupedMessageId);
        if (groupedMessage?.kind === 'agent-text' && groupedMessage.isThinking === true) {
            texts.push(unwrapLegacyThinkingWrapper(groupedMessage.text));
        }
    }
    return texts.length > 1
        ? { ...message, text: texts.join('\n\n') }
        : message;
}
