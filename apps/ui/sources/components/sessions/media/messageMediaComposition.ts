import type { AttachmentsMessageMetaV1 } from '@/sync/domains/attachments/attachmentsMessageMeta';
import type { ParsedSessionMediaMessageMeta } from '@/sync/domains/session/media/sessionMediaMessageMeta';
import type { MessageStructuredReferences } from '@/components/sessions/transcript/references/messageStructuredReferences';

export type MessageMediaPictureKey = Readonly<{ path: string; numberKey: string }>;

/**
 * Where a user utterance lays its media out, decided once for the committed row and the queued row
 * that becomes it: a message composed with inline references (or whose attachments carry ids, as the
 * daemon always sets them) shows its numbered pictures above the bubble and keeps its files inside;
 * a legacy (0.2) message keeps every part inside the bubble.
 */
export function resolveMessageMediaComposition(input: Readonly<{
    attachments: AttachmentsMessageMetaV1 | null;
    sessionMedia: ParsedSessionMediaMessageMeta | null;
    references: Pick<MessageStructuredReferences, 'hasAuthoredInline' | 'inline'>;
}>): Readonly<{ inlineComposition: boolean; pictureKeys: readonly MessageMediaPictureKey[] }> {
    const { attachments, sessionMedia, references } = input;
    return {
        inlineComposition: (references.hasAuthoredInline ?? references.inline.size > 0)
            || (attachments?.attachments.some((attachment) => attachment.id !== undefined) ?? false),
        pictureKeys: [
            ...(attachments?.attachments ?? []).map((attachment) => ({ path: attachment.path, numberKey: attachment.id ?? attachment.path })),
            ...(sessionMedia?.inlineMedia ?? []).flatMap((media) => ('path' in media ? [{ path: media.path, numberKey: `session-media:${media.id}` }] : [])),
        ],
    };
}
