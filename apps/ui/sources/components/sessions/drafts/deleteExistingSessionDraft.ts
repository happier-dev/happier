import { isMeaningfulSessionDraftRecipientValueV1 } from '@happier-dev/protocol/drafts/sessionDrafts';

import { createExistingSessionComposerDocumentOwner } from '@/components/sessions/composer/existingSessionComposerDocumentOwner';
import { appendMessageToComposer } from '@/components/sessions/composer/pendingMessageComposerDocumentOwner';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { Modal } from '@/modal';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { deleteSessionDraft, getSessionDraftSnapshot, type SessionDraftSnapshot } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { t } from '@/text';

/**
 * Whether Undo can write the whole draft back: words and mentions only. Deleting a draft lets its files go, and a chosen
 * recipient, a commit or pull request text, or a message still on its way out has no way back through the composer.
 */
function holdsOnlyText({ document, conflict, localSupplement }: SessionDraftSnapshot): boolean {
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
    const restorable = draft !== null && holdsOnlyText(draft);
    if (!restorable && !await Modal.confirm(t('sessionDrafts.delete.confirmTitle'), t('sessionDrafts.delete.confirmDescription'),
        { confirmText: t('common.delete'), cancelText: t('common.cancel'), destructive: true })) return;
    const composer = createExistingSessionComposerDocumentOwner({ scope, ref: address });
    const { document } = composer.read();
    if (!await deleteSessionDraft({ scope, address }) || !restorable) return;
    const key = `session-draft-deleted:${sessionId}`;
    publishPresentationNotice({ key, severity: 'info', message: t('sessionDrafts.delete.deleted'), undo: {
        label: t('common.undo'),
        // Words typed since then stay; the deleted ones go below them.
        run: () => {
            if (appendMessageToComposer(composer, document).status === 'applied') return;
            publishPresentationNotice({ key, severity: 'error', message: t('errors.unknownError') });
        },
    } });
}
