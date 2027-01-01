import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { HappyError } from '@/utils/errors/errors';
import { type ActionExecuteFailure, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ExactSessionMachineTargetIdentity } from '@/sync/ops/sessionMachineTarget';
import type { ComposerRefV1 } from '@happier-dev/protocol/plugins/ui/composerRef';
import type { AttachmentDraft } from '@/components/sessions/attachments/attachmentDraftModel';
import type { AttachmentsUploadConfig } from '@/sync/domains/transfers/ops/uploadSessionAttachment';
import { flushAttachmentDraftsForKey, getAttachmentDraftsSnapshotForKey, patchAttachmentDraftForKey, retainAttachmentDraftsForKey, settleAttachmentDraftsForKey } from '@/components/sessions/attachments/attachmentDraftMemoryStore';
import { resolveSessionAttachmentDraftScope, sessionAttachmentDraftKey } from '@/components/sessions/attachments/sessionAttachmentDraftStore';
import { captureSessionMessageAttachmentDrafts, isAttachmentTargetUploadCheckpointFor,
    recordAttachmentTargetUploadCheckpoint } from '@/components/sessions/attachments/uploadSessionMessageAttachmentDrafts';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { buildStructuredInputMetaOverrides } from '@/components/sessions/agentInput/structuredInputMentions';
import { composerReferencesFromStructuredMentions } from '@/components/sessions/composer/composerScopeAdapters';
import { RawIngressStructuredInputV1Schema } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import type { AgentInputSendOptions } from '@/components/sessions/agentInput';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { readSessionComposerPresentationTargetAtAddress } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { createExistingSessionComposerDocumentOwner } from './existingSessionComposerDocumentOwner';
import { captureSessionDraftCurrentness, clearSessionMessagingDraftMutationAttempt, saveSessionDraftsForSend,
    getOrCreateSessionMessagingDraftMutationAttempt, getSessionDraftSnapshot, SESSION_MESSAGING_DRAFT_FIELD_PATH } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { getSessionDraftDocumentField } from '@/sync/ops/sessionDrafts/sessionDraftDocumentFields';
import { SessionDraftRecipientValueV1Schema } from '@happier-dev/protocol/drafts/sessionDrafts';
import { resolveAttachmentsUploadConfig } from '@/components/sessions/attachments/useAttachmentsUploadConfig';
import { captureSessionComposerMessageAttachments } from './sessionComposerMessaging';
import { observeComposerSubmissionCleanup } from '@/sync/domains/transfers/ops/observeComposerSubmissionCleanup';
import { readSessionComposerMessageAdmission, type AdmittedSessionComposerMessageResult } from './readSessionComposerMessageAdmission';
import { readMissingComposerAttachmentReferenceIds } from './composerSubmissionCoordinator';
import { selectComposerAttachmentDrafts } from '../attachments/attachmentDraftModel';

export type SessionDraftSubmitResult = ActionExecuteFailure | Readonly<{ ok: true; result: AdmittedSessionComposerMessageResult }>;

export function readSessionDraftSubmitResult(result: ActionExecuteResult): SessionDraftSubmitResult {
    if (!result.ok) return result;
    const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result);
    if (approval.success) return { ok: false, errorCode: approval.data.kind, error: approval.data.kind, details: approval.data };
    const admission = readSessionComposerMessageAdmission(result.result);
    return admission.kind === 'accepted' ? { ok: true, result: admission.receipt }
        : { ok: false, errorCode: admission.code, error: admission.code };
}

/** The person addressed this draft to a helper, a Run or other Sessions; only its open composer can send it there. */
function isSessionDraftAddressedElsewhere(sessionTarget: ExactSessionMachineTargetIdentity): boolean {
    const document = getSessionDraftSnapshot(sessionTarget, { kind: 'session', sessionId: sessionTarget.sessionId })?.document;
    if (document?.target.kind !== 'session') return false;
    const routing = SessionDraftRecipientValueV1Schema.safeParse(document.target.routing.recipient.value);
    return (routing.success && routing.data !== null && (routing.data.mode !== 'manual' || routing.data.recipient !== null))
        || (getSessionDraftDocumentField(document, SESSION_MESSAGING_DRAFT_FIELD_PATH)?.value ?? null) !== null;
}

/** Mounted and offscreen submission retain target uploads on the same attachment owner. */
export function createSessionDraftMessageExecute(input: Readonly<{
    sessionTarget: ExactSessionMachineTargetIdentity;
    sourceComposerRef: ComposerRefV1;
    drafts: readonly AttachmentDraft[];
    config: AttachmentsUploadConfig;
    originalMessage: string;
    isCurrent: () => boolean;
    signal?: AbortSignal;
}>) {
    const key = sessionAttachmentDraftKey(resolveSessionAttachmentDraftScope(input.sessionTarget));
    const currentDraft = (submitted: AttachmentDraft) => getAttachmentDraftsSnapshotForKey(key)
        .find(draft => draft.id === submitted.id && draft.source === submitted.source);
    const isCurrent = () => input.isCurrent() && !input.signal?.aborted;
    return createFrontDoorActionExecute(undefined, { sessionMessageComposerSubmission: {
        sourceComposerRef: input.sourceComposerRef, isCurrent,
        ...(input.drafts.length > 0 ? { legacyAttachments: {
            drafts: captureSessionMessageAttachmentDrafts(input.drafts), config: input.config, originalMessage: input.originalMessage,
            onUploadedDraftCheckpoint: checkpoint => {
                if (!isCurrent()) return;
                const submitted = input.drafts.find(draft => draft.id === checkpoint.id);
                const current = submitted && currentDraft(submitted);
                if (current) patchAttachmentDraftForKey(key, current.id, { targetUploadedCheckpoints:
                    recordAttachmentTargetUploadCheckpoint(current.targetUploadedCheckpoints, checkpoint) }, current.source);
            },
            onUploadedDraftCheckpointStale: stale => {
                if (!isCurrent()) return;
                const attemptedIds = new Set(stale.handles.map(handle => handle.id));
                for (const submitted of input.drafts) {
                    const current = currentDraft(submitted);
                    if (!current) continue;
                    const previous = current.targetUploadedCheckpoints ?? [];
                    const retained = previous.filter(checkpoint =>
                        !isAttachmentTargetUploadCheckpointFor(checkpoint, stale.target, stale.messageLocalId, stale.executionTarget)
                        || !checkpoint.attachmentHandle || !attemptedIds.has(checkpoint.attachmentHandle.id));
                    if (retained.length !== previous.length) patchAttachmentDraftForKey(key, current.id,
                        { targetUploadedCheckpoints: retained }, current.source);
                }
            },
        } } : {}),
    }, ...(input.signal ? { hostActionApprovalLifetime: { actionId: 'session.message.send', signal: input.signal, surface: 'ui' } } : {}) });
}

/** Submit the target's whole draft; a failed attempt never appends or discards its sources. */
export async function submitSessionDraft(input: Readonly<{
    sessionTarget: ExactSessionMachineTargetIdentity;
    sendOptions?: AgentInputSendOptions;
    signal?: AbortSignal;
    retryFailedAttachmentSave?: boolean;
}>): Promise<SessionDraftSubmitResult> {
    const key = sessionAttachmentDraftKey(resolveSessionAttachmentDraftScope(input.sessionTarget));
    const release = retainAttachmentDraftsForKey(key);
    try {
        return await submitRetainedSessionDraft(input, key);
    } finally { release(); }
}

async function submitRetainedSessionDraft(input: Parameters<typeof submitSessionDraft>[0], key: string): Promise<SessionDraftSubmitResult> {
    const { sessionTarget, signal } = input;
    try {
        await flushAttachmentDraftsForKey(key, input.retryFailedAttachmentSave);
    } catch (error) {
        if (!(error instanceof HappyError) || error.code !== 'attachment_persistence_failed') throw error;
        return { ok: false, errorCode: error.code, error: error.message,
            failureCause: error.failureCause, effectAttempted: false };
    }
    const mounted = readSessionComposerPresentationTargetAtAddress(sessionTarget);
    if (mounted?.submitDraft && areServerAccountScopesEqual(mounted.readScope?.(), sessionTarget)) {
        return readSessionDraftSubmitResult(await mounted.submitDraft(input.sendOptions));
    }
    const account = await captureLazyActionAccountContext(sessionTarget.serverId, signal);
    try {
        if (!areServerAccountScopesEqual(account.accountLifetime.scope, sessionTarget)) {
            return { ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' };
        }
        const isCurrent = () => account.accountLifetime.isCurrent() && !signal?.aborted;
        const sourceComposerRef = { kind: 'session', sessionId: sessionTarget.sessionId } as const;
        const owner = createExistingSessionComposerDocumentOwner({ scope: sessionTarget, scopeLifetime: account.accountOnlyLifetime,
            ref: sourceComposerRef, isCurrent });
        if (isSessionDraftAddressedElsewhere(sessionTarget)) {
            return { ok: false, errorCode: 'session_input_target_unavailable', error: 'session_input_target_unavailable', effectAttempted: false };
        }
        const document = owner.read().document;
        const currentness = owner.captureCurrentness();
        const references = composerReferencesFromStructuredMentions({ text: document.text, mentions: document.structuredInputMentions });
        const drafts = selectComposerAttachmentDrafts(getAttachmentDraftsSnapshotForKey(key), references);
        const missingAttachmentReferenceIds = readMissingComposerAttachmentReferenceIds(
            references,
            [...document.composerAttachments.map(attachment => attachment.instanceId), ...drafts.map(draft => draft.id)],
        );
        if (missingAttachmentReferenceIds.length > 0) {
            return { ok: false, errorCode: 'attachment_unavailable', error: 'attachment_unavailable', effectAttempted: false };
        }
        const attempt = getOrCreateSessionMessagingDraftMutationAttempt({ scope: sessionTarget, sessionId: sessionTarget.sessionId,
            currentness: captureSessionDraftCurrentness({ scope: sessionTarget, address: sourceComposerRef }),
            intent: { kind: 'send', target: sessionTarget.sessionId } });
        if (!attempt) return { ok: false, errorCode: 'session_input_target_unavailable', error: 'session_input_target_unavailable' };
        const meta = buildStructuredInputMetaOverrides({ text: document.text, mentions: document.structuredInputMentions,
            composerAttachments: document.composerAttachments });
        const authoredStructuredInput = meta.happierStructuredInputV1 === undefined ? undefined
            : RawIngressStructuredInputV1Schema.parse(meta.happierStructuredInputV1);
        const structuredInput = drafts.length > 0
            ? { ...(authoredStructuredInput ?? { v: 1 as const }), sessionAttachments: [] }
            : authoredStructuredInput;
        const captured = await captureSessionComposerMessageAttachments({ structuredInput, sourceComposerRef,
            messageLocalId: attempt.localId, signal, isCurrent });
        if (!captured) return { ok: false, errorCode: 'session_input_target_unavailable', error: 'session_input_target_unavailable' };
        try {
            const config = resolveAttachmentsUploadConfig(await account.readSettings());
            const execute = createSessionDraftMessageExecute({ sessionTarget, sourceComposerRef, drafts, config,
                originalMessage: document.text, isCurrent, signal });
            await saveSessionDraftsForSend({ scope: sessionTarget });
            const result = readSessionDraftSubmitResult(await execute('session.message.send', {
                sessionId: sessionTarget.sessionId, message: document.text, localId: attempt.localId,
                requestedAction: { v: 1, kind: 'send_now' }, reply: 'none',
                ...(captured.structuredInput ? { structuredInput: captured.structuredInput } : {}),
            }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                serverId: sessionTarget.serverId, expectedAccountId: sessionTarget.accountId, signal }));
            if (result.ok && account.accountOnlyLifetime.isCurrent()) {
                owner.clearAccepted(currentness);
                settleAttachmentDraftsForKey(key, drafts);
                clearSessionMessagingDraftMutationAttempt({ scope: sessionTarget, sessionId: sessionTarget.sessionId, localId: attempt.localId });
            }
            return result;
        } finally { await observeComposerSubmissionCleanup(captured.releaseSnapshots); }
    } finally { account.dispose(); }
}
