import type { Message } from "@happier-dev/session-core/messages";
import { prepareTranscriptMessageBody } from '../messageDisplayText';

export function readStructuredUserMessageText(message: Message, ownerAccountId: string | undefined): string | null {
    if (message.kind !== 'user-text') return null;
    const text = (prepareTranscriptMessageBody(message, { ownerAccountId }).text ?? '').trim();
    return text.length > 0 ? text : null;
}
