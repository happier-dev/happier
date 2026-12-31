import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isActionApprovalDeclinedErrorCode, isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1, RawIngressStructuredInputV1Schema } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { isSessionInputClearlyRefusedV1 } from '@happier-dev/protocol/sessions/creation/sessionInputRefusalV1';
import { readSessionComposerMessageAdmission } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { getAttachmentDraftsSnapshotForKey, loadAttachmentDraftsForKey, retainAttachmentDraftsForKey, settleAttachmentDraftsForKey } from '@/components/sessions/attachments/attachmentDraftMemoryStore';
import { assertAttachmentDraftSourcesAvailable, type AttachmentDraft } from '@/components/sessions/attachments/attachmentDraftModel';
import { resolveSessionAttachmentDraftScope, sessionAttachmentDraftKey } from '@/components/sessions/attachments/sessionAttachmentDraftStore';
import { settleNewSessionFirstTurnLaunch } from '@/components/sessions/new/navigation/presentCreatedNewSession';
import { getHomeSessionPictureFailureLabelKey } from '@/components/sessions/pending/sessionInputFailureLabel';
import { Modal } from '@/modal';
import type { HomeSessionPictureSubmission } from '@/sync/api/homeSessionInputPictures';
import { readConflictingSessionMessageArrival } from '@/sync/api/session/sessionMessageInvocationApi';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import type { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { finishRetainedTaskTake, projectRetainedTaskFirstTurn, readRetainedTaskFirstTurn } from '@/sync/ops/sessionDrafts/retainedTaskFirstTurn';
import { captureSessionDraftCurrentness, clearSessionDraftCurrentness, clearUndeliveredFirstMessage, getSessionComposerDraftSnapshot } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { getSessionInputFailureLabelKey, hasOrdinaryRowForFirstTurn, isAnotherAccountsUnsentMessage, isRetryableNewSessionFirstTurn, type RetryableNewSessionFirstTurn } from './pendingMessageVisualState';

async function hasFirstMessageArrived({ scope, ...message }: Readonly<{
    scope: ServerAccountScope; sessionId: string; localId: string; message: string;
    expectedHomePictureUploadIds?: readonly string[];
}>): Promise<boolean> {
    try {
        const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
        try {
            return await readConflictingSessionMessageArrival({ ...message, scope: account.accountLifetime.scope,
                isCurrent: account.accountLifetime.isCurrent }) === 'arrived';
        } finally {
            account.dispose();
        }
    } catch {
        // Not readable now: the message stays unconfirmed.
        return false;
    }
}

/**
 * Delivers a held first turn under its original id. The launch, retry notice and unchanged composer
 * all use this path so Home can recognise an input it already has.
 */
export async function resendNewSessionFirstTurn({ sessionId, scope, localId, executor, signal, onRefusal, onFirstTurnAccepted }: Readonly<{
    sessionId: string;
    scope: ServerAccountScope;
    localId: string;
    executor: Pick<ReturnType<typeof createDefaultActionExecutor>, 'execute'>;
    signal?: AbortSignal;
    onFirstTurnAccepted?: () => void;
    /** Return true when the source composer retains this turn for a new Send. */
    onRefusal?: () => Promise<boolean>;
}>): Promise<boolean> {
    const readRow = () => storage.getState().sessionPending[sessionId]?.messages
        .find((row): row is RetryableNewSessionFirstTurn => row.localId === localId && isRetryableNewSessionFirstTurn(row));
    const snapshot = getSessionComposerDraftSnapshot(scope, { kind: 'session', sessionId });
    const retainedFirstTurn = projectRetainedTaskFirstTurn(snapshot, scope);
    const message = readRow() ?? (retainedFirstTurn?.localId === localId ? retainedFirstTurn : undefined);
    if (!message || isAnotherAccountsUnsentMessage(message, scope)) return false;
    const homePictures = message.pendingLaunch.homePictures;
    const key = homePictures ? sessionAttachmentDraftKey(resolveSessionAttachmentDraftScope({ ...scope, sessionId })) : null;
    const release = key ? retainAttachmentDraftsForKey(key) : undefined;
    let drafts: AttachmentDraft[] | undefined;
    try {
        if (key && homePictures) {
            try {
                await loadAttachmentDraftsForKey(key);
                const byId = new Map(getAttachmentDraftsSnapshotForKey(key).map(draft => [draft.id, draft]));
                drafts = homePictures.draftIds.flatMap(id => byId.get(id) ?? []);
                if (homePictures.uploadIds === undefined) {
                    if (drafts.length !== homePictures.draftIds.length) throw new Error('Missing first-turn picture');
                    assertAttachmentDraftSourcesAvailable(drafts);
                }
            } catch {
                if (homePictures.uploadIds === undefined) {
                    Modal.alert(t('newSession.initialInputRejectedTitle'), t('files.transfers.failureReasons.sourceUnavailable'));
                    return false;
                }
            }
        }
        return await resend({
            sessionId, scope, message, executor, drafts, readRow, signal, onRefusal, onFirstTurnAccepted,
            settlePictures: () => { if (key && drafts) settleAttachmentDraftsForKey(key, drafts); },
        });
    } finally {
        release?.();
    }
}

async function resend({ sessionId, scope, message, executor, drafts, readRow, signal, onRefusal, onFirstTurnAccepted, settlePictures }: Readonly<{
    sessionId: string;
    scope: ServerAccountScope;
    message: RetryableNewSessionFirstTurn;
    executor: Pick<ReturnType<typeof createDefaultActionExecutor>, 'execute'>;
    drafts?: readonly AttachmentDraft[];
    readRow(): RetryableNewSessionFirstTurn | undefined;
    signal?: AbortSignal;
    onRefusal?: () => Promise<boolean>;
    onFirstTurnAccepted?: () => void;
    settlePictures(): void;
}>): Promise<boolean> {
    const address = { kind: 'session' as const, sessionId };
    const text = message.text;
    const snapshot = getSessionComposerDraftSnapshot(scope, address);
    const retainedFirstTurn = readRetainedTaskFirstTurn(snapshot);
    const retained = retainedFirstTurn?.localId === message.localId ? retainedFirstTurn : null;
    const taskRefusal = retained?.taskFirstTurn.take && await finishRetainedTaskTake({
        sessionId, scope, take: retained.taskFirstTurn.take, executor, signal,
    });
    if (taskRefusal) {
        const { resolveActionExecutionFailureMessage } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
        const fallback = t('newSession.initialInputNotConfirmed');
        Modal.alert(t('common.error'), resolveActionExecutionFailureMessage(taskRefusal, fallback) ?? fallback);
        return false;
    }
    const savedText = snapshot?.composer.text.value;
    const currentness = savedText === text.trim()
        ? captureSessionDraftCurrentness({ scope, address, fieldIds: ['composer.text'] }) : null;
    const meta = message.rawRecord?.meta;
    const structuredInput = RawIngressStructuredInputV1Schema.safeParse(meta?.[HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]);
    const homePictures = message.pendingLaunch.homePictures;
    let attemptedUploadIds = homePictures?.uploadIds;
    const pictureSubmission: HomeSessionPictureSubmission | undefined = homePictures
        ? {
            drafts: drafts ?? [],
            uploadIds: attemptedUploadIds,
            onUploadIdsChanged(uploadIds) {
                if (uploadIds !== undefined) attemptedUploadIds = uploadIds;
                const latest = readRow();
                if (!latest || latest.pendingLaunch.homePictures?.draftIds !== homePictures.draftIds) return;
                settleNewSessionFirstTurnLaunch({
                    sessionId, localId: message.localId,
                    settlement: { ...latest.pendingLaunch, homePictures: { ...homePictures, uploadIds } },
                });
            },
        } : undefined;
    const hasAuthoredMessageMeta = message.displayText !== text || meta?.happier !== undefined;
    const input = {
        sessionId, localId: message.localId, message: text, requestedAction: { v: 1, kind: 'send_now' },
        ...(structuredInput.success ? { structuredInput: structuredInput.data } : {}),
        ...(!pictureSubmission || hasAuthoredMessageMeta ? { messageMeta: { displayText: message.displayText, happier: meta?.happier } } : {}),
    } as const;
    const execute = pictureSubmission ? createFrontDoorActionExecute(undefined, {
        sessionMessageAuthoringInput: () => input,
        sessionMessageComposerSubmission: {
            sourceComposerRef: address,
            isCurrent: () => readRow()?.pendingLaunch.homePictures?.draftIds === homePictures?.draftIds,
            homePictureSubmission: pictureSubmission,
        },
    }) : executor.execute;
    const result = await execute(SESSION_MESSAGE_SEND_ACTION_ID_V1, input, {
        surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId, signal,
        ...(pictureSubmission ? { actionRequestId: message.localId } : {}),
    });
    const admission = result.ok ? readSessionComposerMessageAdmission(result.result) : null;
    const failureCode = !result.ok ? result.errorCode : admission?.kind === 'unaccepted' ? admission.code : null;
    if (isActionApprovalDeclinedErrorCode(failureCode)) return false;
    // The first try may have reached Home by another route, which wraps the same message differently.
    const conflicts = failureCode === 'session_input_idempotency_conflict';
    const arrived = conflicts && await hasFirstMessageArrived({
        scope, sessionId, localId: message.localId, message: text,
        expectedHomePictureUploadIds: pictureSubmission ? attemptedUploadIds ?? [] : undefined,
    });
    if (admission?.kind === 'accepted' || arrived) onFirstTurnAccepted?.();
    // Without an answer the ordinary queue keeps the message and its id, and delivers it itself.
    const queued = !pictureSubmission && hasOrdinaryRowForFirstTurn(
        storage.getState().sessionPending[sessionId]?.messages ?? [], message.localId, scope,
    );
    const unaccepted = failureCode !== null && !arrived && !queued;
    if (unaccepted) {
        const outcome = result.ok ? (admission?.kind === 'unaccepted' ? admission.receipt : null) : result;
        // An id conflict can follow an earlier Send whose outcome was lost.
        const firstSendRefused = onRefusal !== undefined && !conflicts && isSessionInputClearlyRefusedV1(outcome);
        const returnedToComposer = firstSendRefused && await onRefusal();

        // A retry can only say it wasn't sent when the original attempt was never in doubt.
        const refused = firstSendRefused || message.pendingLaunch.state === 'failed' && !conflicts && !isActionOutcomeUnknownErrorCodeV1(failureCode)
            && (admission === null || admission.kind === 'unaccepted' && admission.receipt?.status === 'rejected');
        const label = refused
            ? (pictureSubmission ? getHomeSessionPictureFailureLabelKey(failureCode) : null)
                ?? getSessionInputFailureLabelKey({ code: failureCode })
            : null;
        if (!label) settleNewSessionFirstTurnLaunch({ sessionId, localId: message.localId, settlement: { state: 'unresolved' } });
        Modal.alert(t(label ? 'newSession.initialInputRejectedTitle' : 'newSession.initialInputNotConfirmedTitle'),
            t(label ?? 'newSession.initialInputNotConfirmed'));
        if (!returnedToComposer) return false;
    }
    const row = readRow();
    if (row) storage.getState().removePendingMessage(sessionId, row.id);
    settlePictures();
    if (retained) {
        clearUndeliveredFirstMessage({ scope, sessionId, acceptedLocalId: message.localId });
    } else if (currentness) fireAndForget(clearSessionDraftCurrentness({ scope, address, currentness, fieldIds: ['composer.text'] }),
        { tag: 'PendingMessages.clearRetriedFirstMessageDraft' });
    return !unaccepted;
}
