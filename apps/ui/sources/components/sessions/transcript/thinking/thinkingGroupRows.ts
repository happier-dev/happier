import type { ChatListItem } from '@/components/sessions/chatListItems';
import type { Message } from '@happier-dev/session-core/messages';
import { isThinkingTranscriptMessage } from './isThinkingTranscriptMessage';

type MessageRow = Extract<ChatListItem, { kind: 'message' }>;

export function transcriptMessageRowOwnsId(
    item: Readonly<{ messageId?: unknown; thinkingGroupMessageIds?: unknown }>,
    messageId: string | null,
): boolean {
    return messageId != null && (item.messageId === messageId ||
        (Array.isArray(item.thinkingGroupMessageIds) && item.thinkingGroupMessageIds.includes(messageId)));
}

export function groupAdjacentThinkingRows<T extends MessageRow | { kind: string }>(params: Readonly<{
    items: readonly T[];
    getMessageById: (messageId: string) => Message | null;
    captureGroupBodies?: boolean;
    rollbackActionsByMessageId?: Readonly<Record<string, unknown>>;
}>): T[] {
    const output: T[] = [];
    const asMessageRow = (item: T): (T & MessageRow) | null =>
        item.kind === 'message' && 'messageId' in item ? item as T & MessageRow : null;
    for (let index = 0; index < params.items.length; index += 1) {
        const item = params.items[index]!;
        const lead = asMessageRow(item);
        const firstMessage = lead ? params.getMessageById(lead.messageId) : null;
        if (!lead || !isThinkingTranscriptMessage(firstMessage ?? undefined)) {
            output.push(item);
            continue;
        }

        const messageBodies = params.captureGroupBodies && firstMessage?.kind === 'agent-text'
            ? [firstMessage.text]
            : undefined;
        let end = index + 1;
        while (end < params.items.length) {
            const next = asMessageRow(params.items[end]!);
            if (!next || next.originSessionId !== lead.originSessionId || next.isReadOnlyContext !== lead.isReadOnlyContext ||
                params.rollbackActionsByMessageId?.[next.messageId]) break;
            const nextMessage = params.getMessageById(next.messageId);
            if (!isThinkingTranscriptMessage(nextMessage ?? undefined)) break;
            if (nextMessage?.kind === 'agent-text') messageBodies?.push(nextMessage.text);
            end += 1;
        }
        const count = end - index;
        if (count === 1) {
            output.push(item);
            continue;
        }

        const messageIds = [lead.messageId];
        for (let offset = index + 1; offset < end; offset += 1) {
            messageIds.push(asMessageRow(params.items[offset]!)!.messageId);
        }
        output.push({ ...lead, thinkingGroupMessageIds: messageIds, thinkingGroupMessageBodies: messageBodies });
        index = end - 1;
    }
    return output;
}

/** Consecutive answers to people outside share one row, so they can stand beside each other. */
export function groupAdjacentAnswerLetters<T extends MessageRow | { kind: string }>(items: readonly T[]): T[] {
    const output: T[] = [];
    for (const item of items) {
        const row = asAnswerLetterRow(item);
        const lead = asAnswerLetterRow(output[output.length - 1]);
        if (row && lead && row.originSessionId === lead.originSessionId && row.isReadOnlyContext === lead.isReadOnlyContext) {
            output[output.length - 1] = { ...lead, thinkingGroupMessageIds: [...(lead.thinkingGroupMessageIds ?? [lead.messageId]), row.messageId] };
        } else output.push(item);
    }
    return output;
}

function asAnswerLetterRow<T extends MessageRow | { kind: string }>(item: T | undefined): (T & MessageRow) | null {
    return item?.kind === 'message' && 'answerLetter' in item && item.answerLetter ? item as T & MessageRow : null;
}
