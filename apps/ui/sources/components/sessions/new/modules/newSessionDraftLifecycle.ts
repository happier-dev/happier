import type { ReviewCommentDraftMessageV1 } from '@happier-dev/protocol/messages/structured/reviewCommentsV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { composerRefV1Key } from '@happier-dev/protocol/plugins/ui/composerRef';
import { resolveSessionAttachmentDraftScope, sessionAttachmentDraftKey, writeSessionAttachmentDrafts } from '@/components/sessions/attachments/sessionAttachmentDraftStore';
import { readAttachmentDraftSourceId, type AttachmentDraft } from '@/components/sessions/attachments/attachmentDraftModel';
import { moveAttachmentDraftsForKey, preserveAttachmentDraftsForKey } from '@/components/sessions/attachments/attachmentDraftMemoryStore';
import { captureExceptionIfEnabled } from '@/utils/system/sentry';
import { newSessionAttachmentDraftKey, readNewSessionAttachmentDrafts } from '../attachments/newSessionAttachmentDraftStore';
import { resolveNewSessionDraftAttachmentFlowId } from '../attachments/newSessionDraftAttachmentFlowId';
import { clearOrdinaryNewSessionDraftIdExact } from '@/sync/domains/state/newSessionTargetUiState';
import {
    captureSessionDraftCurrentness,
    areSessionDraftCurrentnessCapturesEqual,
    captureSessionDraftLaunchCurrentness,
    clearSessionDraftCurrentness,
    clearSessionDraftLaunchCurrentness,
    getSessionComposerDraftSnapshot,
    getSessionDraftSnapshot,
    readSessionDraftLaunchCapture,
    readSessionDraftLaunchCurrentness,
    retainUndeliveredFirstMessage,
    writeExistingSessionDraft,
    writeSessionDraftLocalSupplement,
    type ExistingSessionDraftPatch,
    type SessionComposerDraftSnapshot,
    type SessionDraftCurrentness,
} from '@/sync/ops/sessionDrafts/sessionDraftRepository';

function addressFor(draftId: string) {
    return { kind: 'newSession' as const, draftId };
}

/** Carry only edits made after Send into the destination's canonical composer document. */
export function preserveCreatedSessionSuccessorDraft(params: Readonly<{
    scope: ServerAccountScope;
    draftId: string;
    launchUserAttemptId: string;
    sessionId: string;
}>): void {
    const files = readNewSessionAttachmentDrafts(resolveNewSessionDraftAttachmentFlowId(params.draftId), params.scope);
    if (files.length > 0) {
        writeSessionAttachmentDrafts({ ...params.scope, sessionId: params.sessionId,
            occurrenceId: composerRefV1Key({ kind: 'session', sessionId: params.sessionId }) }, files);
    }
    const address = addressFor(params.draftId);
    const captured = readSessionDraftLaunchCurrentness({ scope: params.scope, address, userAttemptId: params.launchUserAttemptId });
    const snapshot = getSessionComposerDraftSnapshot(params.scope, address);
    if (!captured || !snapshot) return;
    const current = captureSessionDraftCurrentness({ scope: params.scope, address });
    const composer = snapshot.composer;
    const changed = (field: 'text' | 'mentions' | 'attachments') =>
        current.mutationIds[`composer.${field}`] !== captured.mutationIds[`composer.${field}`];
    const textChanged = changed('text');
    const attachmentsChanged = changed('attachments');
    if (!textChanged && !attachmentsChanged) return;
    // References are ranges into the successor text, not an independent copy of the accepted turn.
    const patch: ExistingSessionDraftPatch = {
        ...(textChanged && typeof composer.text.value === 'string' ? { text: composer.text.value } : {}),
        ...(textChanged && Array.isArray(composer.mentions.value) ? { mentions: composer.mentions.value } : {}),
        ...(attachmentsChanged && Array.isArray(composer.attachments.value) ? { attachments: composer.attachments.value } : {}),
    };
    writeExistingSessionDraft({ scope: params.scope, sessionId: params.sessionId, patch, materializationIntent: 'seeded' });
}

export function preserveCreatedSessionDraftAfterUnacceptedFirstTurn(params: Readonly<{
    scope: ServerAccountScope | null | undefined;
    sessionId: string;
    draftText: string;
    composer?: SessionComposerDraftSnapshot['composer'];
    messageLocalId?: string;
    taskFirstTurn?: Parameters<typeof retainUndeliveredFirstMessage>[0]['taskFirstTurn'];
    attachmentDrafts?: readonly AttachmentDraft[];
    mentions?: ExistingSessionDraftPatch['mentions'];
    attachments?: ExistingSessionDraftPatch['attachments'];
    reviewComments?: readonly ReviewCommentDraftMessageV1[];
}>): boolean {
    const composer = params.composer;
    const composerText = composer?.text.value;
    const authoredText = params.draftText.trim();
    // References are ranges into the text, so text that carries them is kept to the letter.
    const draftText = params.mentions?.length ? params.draftText
        : typeof composerText === 'string' && composerText.trim() === authoredText ? composerText : authoredText;
    const mentions = params.mentions
        ?? (draftText === composerText && Array.isArray(composer?.mentions.value) ? composer.mentions.value : undefined);
    const attachments = params.attachments ?? (Array.isArray(composer?.attachments.value) ? composer.attachments.value : undefined);
    if (!params.scope || (!draftText && !params.attachmentDrafts?.length && !attachments?.length && !params.reviewComments?.length)) return false;
    if (params.messageLocalId) {
        return retainUndeliveredFirstMessage({ scope: params.scope, sessionId: params.sessionId, text: draftText,
            mentions, attachments, reviewComments: params.reviewComments, taskFirstTurn: params.taskFirstTurn,
            localId: params.messageLocalId, attachmentSourceIds: (params.attachmentDrafts ?? []).map(readAttachmentDraftSourceId) });
    }
    writeExistingSessionDraft({
        scope: params.scope,
        sessionId: params.sessionId,
        patch: { text: draftText, mentions, attachments },
        materializationIntent: 'seeded',
    });
    return true;
}

/** The Session receives the message's text without its chips, so its files stand as rows of their own there. */
function withoutChip({ inline: _inline, ...draft }: AttachmentDraft): AttachmentDraft {
    return draft;
}

export function preserveCreatedSessionPictureDrafts(params: Readonly<{
    scope: ServerAccountScope;
    sessionId: string;
    drafts: readonly AttachmentDraft[];
}>): Promise<void> {
    const scope = resolveSessionAttachmentDraftScope({ ...params.scope, sessionId: params.sessionId });
    return preserveAttachmentDraftsForKey(sessionAttachmentDraftKey(scope), params.drafts.map(withoutChip));
}

export async function preserveRecoveredNewSessionFirstTurnDraft(params: Readonly<{
    sourceScope: ServerAccountScope;
    draftId: string;
    destinationScope: ServerAccountScope;
    sessionId: string;
    text: string;
}>): Promise<void> {
    preserveCreatedSessionDraftAfterUnacceptedFirstTurn({
        scope: params.destinationScope, sessionId: params.sessionId, draftText: params.text,
    });
    await moveAttachmentDraftsForKey(
        newSessionAttachmentDraftKey(resolveNewSessionDraftAttachmentFlowId(params.draftId), params.sourceScope),
        sessionAttachmentDraftKey(resolveSessionAttachmentDraftScope({ ...params.destinationScope, sessionId: params.sessionId })),
        withoutChip,
    ).catch(error => captureExceptionIfEnabled(error, { tags: { area: 'new_session', action: 'move_created_session_files' } }));
}

/**
 * Re-entry may only reuse the visible draft text when it is still the exact
 * text mutation captured by the launch. A later edit remains owned by the New
 * Session draft and must never be presented as the already-accepted first turn.
 */
export function readCapturedNewSessionFirstTurnText(params: Readonly<{
    scope: ServerAccountScope;
    draftId: string;
    launchUserAttemptId: string;
    requireExactComposer?: true;
}>): string | null {
    const address = addressFor(params.draftId);
    const captured = readSessionDraftLaunchCurrentness({
        scope: params.scope,
        address,
        userAttemptId: params.launchUserAttemptId,
    });
    const capturedTextMutationId = captured?.mutationIds['composer.text'] ?? null;
    if (!capturedTextMutationId) return null;
    const current = captureSessionDraftCurrentness({ scope: params.scope, address });
    if (current.mutationIds['composer.text'] !== capturedTextMutationId) return null;
    if (params.requireExactComposer && (
        current.mutationIds['composer.mentions'] !== captured?.mutationIds['composer.mentions']
        || current.mutationIds['composer.attachments'] !== captured?.mutationIds['composer.attachments']
    )) return null;
    const textValue = getSessionComposerDraftSnapshot(params.scope, address)?.composer.text?.value;
    if (typeof textValue !== 'string') return null;
    const text = textValue.trim();
    return text.length > 0 ? text : null;
}

/**
 * Captures the submitted field revisions before execution receives custody.
 * The token is local-only, but crash-stable, so terminal re-entry can clear
 * exactly those revisions without deleting edits made after submission.
 */
export function captureNewSessionDraftLaunchCurrentness(params: Readonly<{
    scope: ServerAccountScope;
    draftId: string;
    launchUserAttemptId: string;
    currentness?: SessionDraftCurrentness;
    configurationUpdatedAtMs?: number;
}>): SessionDraftCurrentness | null {
    const address = addressFor(params.draftId);
    return captureSessionDraftLaunchCurrentness({
        scope: params.scope,
        address,
        userAttemptId: params.launchUserAttemptId,
        ...(params.currentness ? { currentness: params.currentness } : {}),
        ...(params.configurationUpdatedAtMs !== undefined
            ? { configurationUpdatedAtMs: params.configurationUpdatedAtMs }
            : {}),
    });
}

/**
 * The spawn configuration timestamp first submitted under a persisted attempt,
 * so a retry after reload replays the identical Action input.
 */
export function readNewSessionDraftLaunchConfigurationUpdatedAtMs(params: Readonly<{
    scope: ServerAccountScope;
    draftId: string;
    launchUserAttemptId: string;
}>): number | null {
    return readSessionDraftLaunchCapture({
        scope: params.scope,
        address: addressFor(params.draftId),
        userAttemptId: params.launchUserAttemptId,
    })?.configurationUpdatedAtMs ?? null;
}

/**
 * Ends a persisted attempt that terminated without creating a Session, leaving
 * the draft content untouched, so the next submission mints a new attempt.
 */
export function releaseNewSessionDraftLaunchAttempt(params: Readonly<{
    scope: ServerAccountScope;
    draftId: string;
    launchUserAttemptId: string;
}>): void {
    clearSessionDraftLaunchCurrentness({
        scope: params.scope,
        address: addressFor(params.draftId),
        userAttemptId: params.launchUserAttemptId,
    });
}

const composerFieldIds = ['composer.text', 'composer.mentions', 'composer.attachments'] as const;

export function hasNewSessionComposerEditsSinceSubmission(params: Readonly<{
    scope: ServerAccountScope;
    draftId: string;
    submitted: SessionDraftCurrentness;
}>): boolean {
    const current = captureSessionDraftCurrentness({
        scope: params.scope, address: addressFor(params.draftId), fieldIds: composerFieldIds,
    });
    return !areSessionDraftCurrentnessCapturesEqual(current, params.submitted);
}

export function captureNewSessionDraftWorkflowCurrentness(params: Readonly<{
    scope: ServerAccountScope;
    draftId: string;
    submittedComposerCurrentness?: SessionDraftCurrentness;
}>): SessionDraftCurrentness {
    const current = captureSessionDraftCurrentness({ scope: params.scope, address: addressFor(params.draftId) });
    const submitted = params.submittedComposerCurrentness;
    if (submitted?.address.kind !== 'newSession' || submitted.address.draftId !== params.draftId) return current;
    const mutationIds = { ...current.mutationIds };
    for (const field of composerFieldIds) {
        const submittedMutationId = submitted.mutationIds[field];
        if (submittedMutationId === undefined) delete mutationIds[field];
        else mutationIds[field] = submittedMutationId;
    }
    return { address: current.address, mutationIds };
}

/**
 * Completes launch custody by clearing only fields whose mutation ids still
 * match the submitted snapshot. Later edits remain in the same draft, but the computer
 * made for this launch does not: it now belongs to the created Session.
 */
export async function clearCapturedNewSessionDraftAfterLaunch(params: Readonly<{
    scope: ServerAccountScope;
    draftId: string;
    currentness?: SessionDraftCurrentness | null;
    launchUserAttemptId?: string | null;
}>): Promise<void> {
    const address = addressFor(params.draftId);
    const launchUserAttemptId = params.launchUserAttemptId?.trim() || null;
    const capture = launchUserAttemptId
        ? readSessionDraftLaunchCapture({ scope: params.scope, address, userAttemptId: launchUserAttemptId })
        : null;
    const currentness = launchUserAttemptId ? capture?.currentness : params.currentness;
    const localState = getSessionDraftSnapshot(params.scope, address)?.localSupplement.newSessionLocalState;
    if (localState?.managedMachineAcquisition) {
        const { managedMachineAcquisition: _used, ...rest } = localState;
        writeSessionDraftLocalSupplement({ scope: params.scope, address, patch: { newSessionLocalState: rest } });
    }
    if (currentness) {
        await clearSessionDraftCurrentness({ scope: params.scope, address, currentness });
    }
    if (launchUserAttemptId) {
        clearSessionDraftLaunchCurrentness({
            scope: params.scope,
            address,
            userAttemptId: launchUserAttemptId,
        });
    }
    const capturedPictures = capture?.homePictureStart;
    if (capturedPictures) {
        const text = getSessionComposerDraftSnapshot(params.scope, address)?.composer.text.value;
        const pictures = readNewSessionAttachmentDrafts(resolveNewSessionDraftAttachmentFlowId(params.draftId), params.scope);
        if ((typeof text === 'string' && text.trim()) || pictures.some(picture => !capturedPictures.sourceIds.includes(picture.id))) return;
    }
    clearOrdinaryNewSessionDraftIdExact(params.scope, params.draftId);
}
