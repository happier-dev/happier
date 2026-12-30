import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import type { ComposerTransactionV1 } from '@happier-dev/protocol/plugins/ui/composer';
import {
    buildSessionInputForgeEvidenceAttachmentValueV1,
    SESSION_INPUT_FORGE_EVIDENCE_ATTACHMENT_IDENTITY_V1,
} from '@happier-dev/protocol/sessions/messages/sessionInputForgeEvidenceAttachmentV1';

import { planComposerAttachmentAppend } from '@/components/sessions/composer/composerAttachmentAppend';
import { appendAdmittedToSessionDraft } from '@/components/sessions/composer/appendToSessionDraft';
import {
    applyMountedComposerPresentationTransaction,
    readMountedComposerPresentationSnapshot,
    requestRegisteredSessionComposerFocus,
} from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { createServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    getActiveServerAccountScope,
    selectActiveServerAccountScopeForServer,
} from '@/sync/domains/scope/activeServerAccountScope';
import { presentSideChatSessionComposer } from '@/components/sessions/sideChat/sideChatActionOwner';
import { HappyError } from '@/utils/errors/errors';

/** Composes into the answering client's ordinary mounted Session draft. */
export const composeSessionInputHandoff: NonNullable<ActionExecutorDeps['sessionInputHandoffCompose']> = async ({ session, input, context, media }) => {
    // Generic plugin-authored attachments need their actual caller's contribution
    // admission. Never silently drop them or credit them to the native evidence owner.
    if (input.attachments?.length) return 'composerUnavailable';
    // The mounted composer is known by the active scope's own Home identifier.
    const active = selectActiveServerAccountScopeForServer(getActiveServerAccountScope(), session.serverId);
    const scope = active?.accountId === context.runtimeAccountId
        ? active : createServerAccountScope(session.serverId, context.runtimeAccountId);
    if (!scope) return 'composerUnavailable';
    const mountedAddress = { serverId: scope.serverId, sessionId: session.sessionId };
    const ref = { kind: 'session' as const, sessionId: session.sessionId };
    let snapshot = readMountedComposerPresentationSnapshot({ ref, scope });
    let opened = false;
    if (!snapshot && (context.surface === 'ui'
        || (context.surface === 'plugin' && context.actionCaller?.kind === 'plugin' && context.actionCaller.originSurface === 'ui'))) {
        opened = await presentSideChatSessionComposer({
            scope, sessionId: session.sessionId, needsAttachmentComposition: input.forgeEvidence !== undefined || media !== undefined,
            ...(context.signal ? { signal: context.signal } : {}),
        });
        if (opened) snapshot = readMountedComposerPresentationSnapshot({ ref, scope });
    }
    if (!snapshot || context.signal?.aborted) return 'composerUnavailable';
    if (media) {
        const { readSessionInputHandoffMedia } = await import('./sessionInputHandoffMedia');
        const admission = readSessionInputHandoffMedia(media);
        if (!admission) return 'composerUnavailable';
        try {
            const result = await appendAdmittedToSessionDraft({ sessionTarget: { ...scope, sessionId: session.sessionId } }, {
                ...admission, items: [{ text: input.text }, ...admission.items],
            });
            if (result.status === 'applied') {
                if (opened) requestRegisteredSessionComposerFocus(mountedAddress);
                return 'composed';
            }
            const code = result.status === 'invalidOperation' ? result.reason : result.status;
            return { ok: false, errorCode: code, error: code, details: result };
        } catch (error) {
            if (!(error instanceof HappyError) || error.code !== 'attachment_persistence_failed') throw error;
            return { ok: false, errorCode: error.code, error: error.message,
                failureCause: error.failureCause, effectAttempted: error.effectAttempted };
        }
    }
    const appended = planComposerAttachmentAppend({ snapshot, items: [{ text: input.text }] });
    const operations: ComposerTransactionV1['operations'] = [
        { kind: 'text.insert', position: { offset: snapshot.text.length }, text: appended.text.slice(snapshot.text.length) },
        ...(input.forgeEvidence ? [{
            kind: 'attachment.add' as const,
            attachmentLocalId: SESSION_INPUT_FORGE_EVIDENCE_ATTACHMENT_IDENTITY_V1.localId,
            value: buildSessionInputForgeEvidenceAttachmentValueV1(input.forgeEvidence),
        }] : []),
    ];
    const result = applyMountedComposerPresentationTransaction({
        scope, ref, transaction: { expectedRevision: snapshot.revision, operations },
        ...(context.signal ? { signal: context.signal } : {}),
        ...(input.forgeEvidence ? { attachmentContributor: SESSION_INPUT_FORGE_EVIDENCE_ATTACHMENT_IDENTITY_V1 } : {}),
    });
    if (result.status === 'applied') {
        if (opened) requestRegisteredSessionComposerFocus(mountedAddress);
        return 'composed';
    }
    const code = result.status === 'invalidOperation' ? result.reason : result.status;
    return { ok: false, errorCode: code, error: code, details: result };
};
