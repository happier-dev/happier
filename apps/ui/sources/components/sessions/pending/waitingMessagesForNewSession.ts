import { MENTION_BOUNDS } from '@happier-dev/protocol/runtime/input/mentionRefV1';
import { readMessageDisplayText } from '@happier-dev/session-core/messages';

import { joinSubmittedComposerDocument, type ComposerDraftDocument } from '@/components/sessions/composer/composerDocumentOwner';
import { composerStructuredMentionsFromReferences } from '@/components/sessions/composer/composerScopeAdapters';
import { hasContentOutsideComposer, hydratePendingMessageComposerAttachmentDrafts } from '@/components/sessions/shell/pendingMessageComposerEditSnapshot';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';

import { getPendingMessageVisualState, isAcceptedLocalPendingProjection, isPendingMessageReturnableTo, resolvePendingMessageContentPresentation } from './pendingMessageVisualState';

export type WaitingMessagesForNewSession = Readonly<{
    /** The messages as one first message, in their order. */
    document: ComposerDraftDocument;
    /** They leave the old Session once the new one accepted that first message. */
    localIds: readonly string[];
    /** One of the viewer's messages can't move: it holds files, can't be read, or may already have arrived. */
    someStay: boolean;
}>;

/** What the viewer still had waiting, for the form that continues this Session. Other people's messages aren't theirs to send. */
export function readWaitingMessagesForNewSession(messages: readonly PendingMessage[], viewer: ServerAccountScope | null): WaitingMessagesForNewSession {
    let document: ComposerDraftDocument = { text: '', structuredInputMentions: [], composerAttachments: [] };
    const localIds: string[] = [];
    let someStay = false;
    for (const message of messages) {
        const content = resolvePendingMessageContentPresentation(message);
        if (content.isHostInput || content.sentByAgent || isAcceptedLocalPendingProjection(message)
            || !isPendingMessageReturnableTo(message, viewer)) continue;
        const next = appendMessage(document, message);
        if (next === null) { someStay = true; continue; }
        document = next;
        localIds.push(message.localId ?? message.id);
    }
    return { document, localIds, someStay };
}

function appendMessage(document: ComposerDraftDocument, message: PendingMessage): ComposerDraftDocument | null {
    const meta = message.rawRecord?.meta;
    if (message.pendingDecryption?.kind === 'loading' || message.pendingDecryptFailure || hasContentOutsideComposer(meta)
        || getPendingMessageVisualState(message).deliveryMutationPolicy === 'effect_possible') return null;
    const shown = readMessageDisplayText(message);
    const hydration = hydratePendingMessageComposerAttachmentDrafts(meta, shown);
    if (hydration.status !== 'ready') return null;
    const joined = joinSubmittedComposerDocument(
        { text: document.text, mentions: document.structuredInputMentions, attachments: document.composerAttachments },
        { text: hydration.text ?? shown, attachments: hydration.attachments,
            mentions: composerStructuredMentionsFromReferences({ references: hydration.mentions ?? [], existing: [] }) });
    // One message holds this many references and attachments; the rest stays rather than being dropped.
    return joined.mentions.length > MENTION_BOUNDS.maxPerMessage || joined.attachments.length > MENTION_BOUNDS.maxPerMessage ? null
        : { text: joined.text, structuredInputMentions: joined.mentions, composerAttachments: joined.attachments };
}
