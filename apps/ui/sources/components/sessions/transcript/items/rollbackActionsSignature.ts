import type { Message } from "@happier-dev/session-core/messages";

/**
 * Only `user-text` rows (point rollback targets + restored draft text) and non-tool,
 * non-event rows (`agent-text` anchors for latest-turn rollback) can affect
 * `resolveTranscriptRollbackActions`. Tool-call and agent-event arrivals during a
 * streaming turn never alter rollback actions and must not invalidate downstream memos.
 */
export function buildRollbackActionsInputSignature(params: Readonly<{
    messageIdsOldestFirst: readonly string[];
    messagesById: Readonly<Record<string, Message>>;
}>): string {
    let signature = '';
    for (const messageId of params.messageIdsOldestFirst) {
        const message = params.messagesById[messageId];
        if (!message || message.kind === 'tool-call' || message.kind === 'agent-event') {
            continue;
        }
        const seq = typeof message.seq === 'number' && Number.isFinite(message.seq) ? Math.trunc(message.seq) : '';
        if (message.kind === 'user-text') {
            const displayText = typeof message.displayText === 'string' ? `:${message.displayText}` : '';
            signature += `${message.id}:u:${seq}:${message.text}${displayText}|`;
        } else {
            signature += `${message.id}:${message.kind}:${seq}|`;
        }
    }
    return signature;
}
