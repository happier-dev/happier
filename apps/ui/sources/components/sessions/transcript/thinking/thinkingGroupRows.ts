import type { ChatListItem } from '@/components/sessions/chatListItems';
import type { Message } from '@happier-dev/session-core/messages';
import { isThinkingTranscriptMessage } from './isThinkingTranscriptMessage';
import { isMessageRolledBack, type SessionRollbackRangeV1 } from '@/sync/domains/sessionRollback/rollbackUiSupport';

type MessageRow = Extract<ChatListItem, { kind: 'message' }>;

export function transcriptMessageRowOwnsId(
    item: Readonly<{ messageId?: unknown; thinkingGroupMessageIds?: unknown }>,
    messageId: string | null,
): boolean {
    return messageId != null && (item.messageId === messageId ||
        (Array.isArray(item.thinkingGroupMessageIds) && item.thinkingGroupMessageIds.includes(messageId)));
}

const groupedRowByLead = new WeakMap<MessageRow, MessageRow>();

export function groupAdjacentThinkingRows<T extends MessageRow | { kind: string }>(params: Readonly<{
    items: readonly T[];
    getMessageById: (messageId: string) => Message | null;
    rollbackRanges?: readonly SessionRollbackRangeV1[];
    rollbackActionsByMessageId?: Readonly<Record<string, unknown>>;
}>): T[] {
    const output: T[] = [];
    const rollbackRanges = params.rollbackRanges ?? [];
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

        const historical = isMessageRolledBack({ message: firstMessage, rollbackRanges });
        let end = index + 1;
        while (end < params.items.length) {
            const next = asMessageRow(params.items[end]!);
            if (!next || next.originSessionId !== lead.originSessionId || next.isReadOnlyContext !== lead.isReadOnlyContext ||
                params.rollbackActionsByMessageId?.[next.messageId]) break;
            const nextMessage = params.getMessageById(next.messageId);
            if (!isThinkingTranscriptMessage(nextMessage ?? undefined) ||
                historical !== isMessageRolledBack({ message: nextMessage, rollbackRanges })) break;
            end += 1;
        }
        const count = end - index;
        if (count === 1) {
            output.push(item);
            continue;
        }

        const cached = groupedRowByLead.get(lead) as (T & MessageRow) | undefined;
        const cachedIds = cached?.thinkingGroupMessageIds;
        if (cached && cachedIds?.length === count &&
            cachedIds.every((id, offset) => id === asMessageRow(params.items[index + offset]!)?.messageId)) {
            output.push(cached);
        } else {
            const messageIds = [lead.messageId];
            for (let offset = index + 1; offset < end; offset += 1) {
                messageIds.push(asMessageRow(params.items[offset]!)!.messageId);
            }
            const grouped = { ...lead, thinkingGroupMessageIds: messageIds };
            groupedRowByLead.set(lead, grouped);
            output.push(grouped);
        }
        index = end - 1;
    }
    return output;
}
