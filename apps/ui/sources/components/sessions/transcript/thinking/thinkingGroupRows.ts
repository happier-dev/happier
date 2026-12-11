import type { ChatListItem } from '@/components/sessions/chatListItems';
import { isThinkingTranscriptMessage, type Message } from '@/sync/domains/messages/messageTypes';
import { isMessageRolledBack, type SessionRollbackRangeV1 } from '@/sync/domains/sessionRollback/rollbackUiSupport';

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
    previousItems?: readonly { kind: string }[];
    getMessageById: (messageId: string) => Message | null;
    captureGroupBodies?: boolean;
    rollbackRanges?: readonly SessionRollbackRangeV1[];
    rollbackActionsByMessageId?: Readonly<Record<string, unknown>>;
}>): T[] {
    const output: T[] = [];
    const rollbackRanges = params.rollbackRanges ?? [];
    const asMessageRow = <Item extends { kind: string }>(item: Item): (Item & MessageRow) | null =>
        item.kind === 'message' && 'messageId' in item ? item as Item & MessageRow : null;
    const previousGroups = new Map<string, MessageRow>();
    for (const item of params.previousItems ?? []) {
        const row = asMessageRow(item);
        if (row?.thinkingGroupMessageIds) previousGroups.set(row.id, row);
    }
    for (let index = 0; index < params.items.length; index += 1) {
        const item = params.items[index]!;
        const lead = asMessageRow(item);
        const firstMessage = lead ? params.getMessageById(lead.messageId) : null;
        if (!lead || !isThinkingTranscriptMessage(firstMessage ?? undefined)) {
            output.push(item);
            continue;
        }

        const historical = isMessageRolledBack({ message: firstMessage, rollbackRanges });
        const messageBodies = params.captureGroupBodies && firstMessage?.kind === 'agent-text'
            ? [firstMessage.text]
            : undefined;
        let end = index + 1;
        while (end < params.items.length) {
            const next = asMessageRow(params.items[end]!);
            if (!next || next.originSessionId !== lead.originSessionId || next.isReadOnlyContext !== lead.isReadOnlyContext ||
                params.rollbackActionsByMessageId?.[next.messageId]) break;
            const nextMessage = params.getMessageById(next.messageId);
            if (!isThinkingTranscriptMessage(nextMessage ?? undefined) ||
                historical !== isMessageRolledBack({ message: nextMessage, rollbackRanges })) break;
            if (nextMessage?.kind === 'agent-text') messageBodies?.push(nextMessage.text);
            end += 1;
        }
        const count = end - index;
        if (count === 1) {
            output.push(item);
            continue;
        }

        const previous = previousGroups.get(lead.id) as (T & MessageRow) | undefined;
        const previousIds = previous?.thinkingGroupMessageIds;
        if (previous && previousIds?.length === count
            && previous.createdAt === lead.createdAt && previous.seq === lead.seq
            && previous.originSessionId === lead.originSessionId && previous.isReadOnlyContext === lead.isReadOnlyContext
            && previousIds.every((id, offset) => id === asMessageRow(params.items[index + offset]!)?.messageId)
            && (messageBodies?.length === previous.thinkingGroupMessageBodies?.length
                && (!messageBodies || messageBodies.every((body, offset) => body === previous.thinkingGroupMessageBodies?.[offset])))) {
            output.push(previous);
        } else {
            const messageIds = [lead.messageId];
            for (let offset = index + 1; offset < end; offset += 1) {
                messageIds.push(asMessageRow(params.items[offset]!)!.messageId);
            }
            output.push({ ...lead, thinkingGroupMessageIds: messageIds, thinkingGroupMessageBodies: messageBodies });
        }
        index = end - 1;
    }
    return output;
}
