import { stripLegacyAttachmentsBlock } from '@/components/sessions/transcript/messageSelection/resolveSelectableMessageText';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';
import { parseSessionMediaMessageMeta } from '@/sync/domains/sessionMedia/sessionMediaMessageMeta';

type PendingMessageTextSource = Pick<PendingMessage, 'text' | 'displayText' | 'rawRecord'>;

export function readPendingMessageMeta(message: Pick<PendingMessage, 'rawRecord'>): unknown {
    const record: unknown = message.rawRecord;
    if (typeof record !== 'object' || record === null) return undefined;
    return (record as { meta?: unknown }).meta;
}

/**
 * The text a queued message paints — the same resolution `MessageView` applies to its committed
 * twin: the display form when present, otherwise the prompt text with the provider-facing
 * attachments block removed when the attachments are painted from metadata instead.
 *
 * Shared by the pending block, its row signature and its height estimate so all three size and
 * paint the same string.
 */
export function resolvePendingMessageDisplayText(message: PendingMessageTextSource): string {
    if (message.displayText !== undefined) return String(message.displayText ?? '');
    const text = String(message.text ?? '');
    if (!text.includes('[attachments]')) return text;
    return parseSessionMediaMessageMeta(readPendingMessageMeta(message)).legacyAttachments
        ? stripLegacyAttachmentsBlock(text)
        : text;
}
