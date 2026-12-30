import { isMeaningfulSessionDraftRecipientValueV1 } from '@happier-dev/protocol/drafts/sessionDrafts';
import { INLINE_REFERENCE_ATTACHMENT_SCHEME_V1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';

import {
    flushAttachmentDraftsForKey,
    getAttachmentDraftsSnapshotForKey,
    loadAttachmentDraftsForKey,
    preserveAttachmentDraftsForKey,
    retainAttachmentDraftsForKey,
    settleAttachmentDraftsForKey,
} from '@/components/sessions/attachments/attachmentDraftMemoryStore';
import { findMissingAttachmentDraftSource } from '@/components/sessions/attachments/attachmentDraftModel';
import { resolveSessionAttachmentDraftScope, sessionAttachmentDraftKey } from '@/components/sessions/attachments/sessionAttachmentDraftStore';
import { createExistingSessionComposerDocumentOwner } from '@/components/sessions/composer/existingSessionComposerDocumentOwner';
import { appendMessageToComposer } from '@/components/sessions/composer/pendingMessageComposerDocumentOwner';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { Modal } from '@/modal';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { deleteSessionDraft, getSessionDraftSnapshot, type SessionDraftSnapshot } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';
import { fireAndForget } from '@/utils/system/fireAndForget';

/** The composer inverse restores text and references. Routing, extensions and submitted input need confirmation. */
function canRestoreComposerDocument({ document, conflict, localSupplement }: SessionDraftSnapshot): boolean {
    if (conflict || localSupplement.submittedComposers || localSupplement.sessionMessagingMutationAttempt) return false;
    if (document.target.kind !== 'session' || !('composer' in document) || !('extensions' in document)) return false;
    const { recipient, agentContinuation, executionRunDelivery } = document.target.routing;
    return document.composer.attachments.value.length === 0
        && Object.values(document.extensions).every((fields) => Object.keys(fields).length === 0)
        && !isMeaningfulSessionDraftRecipientValueV1(recipient.value)
        && agentContinuation.value === null && executionRunDelivery.value === null;
}

/** Deletes what is written for a Session. Undo takes the place of the question wherever it brings everything back. */
export async function deleteExistingSessionDraft(params: Readonly<{ scope: ServerAccountScope; sessionId: string }>): Promise<void> {
    const { scope, sessionId } = params;
    const address = { kind: 'session', sessionId } as const;
    const draft = getSessionDraftSnapshot(scope, address);
    if (!draft) return;
    const composer = createExistingSessionComposerDocumentOwner({ scope, ref: address });
    const { document } = composer.read();
    const attachmentScope = resolveSessionAttachmentDraftScope({ ...scope, sessionId });
    const attachmentKey = sessionAttachmentDraftKey(attachmentScope);
    const releaseAttachments = retainAttachmentDraftsForKey(attachmentKey);
    try {
        const filesLoaded = await loadAttachmentDraftsForKey(attachmentKey).then(() => true, (error: unknown) => {
            if (!(error instanceof HappyError) || error.code !== 'attachment_persistence_failed') throw error;
            // The attachment owner already reported the read failure.
            return false;
        });
        let picked = getAttachmentDraftsSnapshotForKey(attachmentKey);
        const restorable = canRestoreComposerDocument(draft) && (filesLoaded
            ? !findMissingAttachmentDraftSource(picked)
            : picked.length === 0 && !document.structuredInputMentions.some(mention => mention.kind === INLINE_REFERENCE_ATTACHMENT_SCHEME_V1));
        if (!restorable) {
            if (!await Modal.confirm(t('sessionDrafts.delete.confirmTitle'), t('sessionDrafts.delete.confirmDescription'),
                { confirmText: t('common.delete'), cancelText: t('common.cancel'), destructive: true })) return;
            picked = getAttachmentDraftsSnapshotForKey(attachmentKey);
        }
        if (!await deleteSessionDraft({ scope, address, expectedSnapshot: draft })) return;

        const key = `session-draft-deleted:${sessionId}`;
        const showFailure = (noticeKey: string, error?: unknown) => publishPresentationNotice({
            key: noticeKey, severity: 'error',
            message: error instanceof HappyError ? error.message : t('errors.unknownError'),
            ...(error instanceof HappyError ? { code: error.code } : {}),
        });
        const restoreDocument = () => {
            if (appendMessageToComposer(composer, document).status !== 'applied') showFailure(key);
        };
        // Queue removal before exposing Undo, so the attachment owner's next write restores the files.
        const cleanupFiles = async () => {
            if (picked.length === 0) return;
            try {
                settleAttachmentDraftsForKey(attachmentKey, picked);
                await flushAttachmentDraftsForKey(attachmentKey);
            } catch (error) {
                showFailure(`${key}:file-cleanup`, error);
            }
        };
        const cleaning = cleanupFiles();
        if (restorable) {
            publishPresentationNotice({ key, severity: 'info', message: t('sessionDrafts.delete.deleted'), undo: {
                label: t('common.undo'),
                run: () => {
                    if (picked.length === 0) {
                        restoreDocument();
                        return;
                    }
                    // The original composer may have closed and released its attachment entry.
                    const restoreKey = sessionAttachmentDraftKey(attachmentScope);
                    // The words come back after the files, and also when the files could not be saved.
                    fireAndForget(preserveAttachmentDraftsForKey(restoreKey, picked).finally(restoreDocument), {
                        tag: 'sessionDraft.undoPickedFiles', onError: error => showFailure(key, error),
                    });
                },
            } });
        }
        await cleaning;
    } finally {
        releaseAttachments();
    }
}
