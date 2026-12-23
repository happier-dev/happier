import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isActionApprovalDeclinedErrorCode, isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1, RawIngressStructuredInputV1Schema } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { readSessionComposerMessageAdmission } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { settleNewSessionFirstTurnLaunch } from '@/components/sessions/new/navigation/presentCreatedNewSession';
import { Modal } from '@/modal';
import { readConflictingSessionMessageArrival } from '@/sync/api/session/sessionMessageInvocationApi';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import type { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { captureSessionDraftCurrentness, clearSessionDraftCurrentness, getSessionComposerDraftSnapshot } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { getSessionInputFailureLabelKey, hasOrdinaryRowForFirstTurn, isRetryableNewSessionFirstTurn, type RetryableNewSessionFirstTurn } from './pendingMessageVisualState';

async function hasFirstMessageArrived({ scope, ...message }: Readonly<{
    scope: ServerAccountScope; sessionId: string; localId: string; message: string;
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
 * Sends a new Session's first message again under its original id, from its notice or from the composer
 * that still holds it unchanged. The one way to repeat it, so Home can recognise a message it already has.
 */
export async function resendNewSessionFirstTurn({ sessionId, scope, message, executor }: Readonly<{
    sessionId: string;
    scope: ServerAccountScope;
    message: RetryableNewSessionFirstTurn;
    executor: Pick<ReturnType<typeof createDefaultActionExecutor>, 'execute'>;
}>): Promise<void> {
    const address = { kind: 'session' as const, sessionId };
    const text = message.text;
    const savedText = getSessionComposerDraftSnapshot(scope, address)?.composer.text.value;
    const currentness = savedText === text.trim()
        ? captureSessionDraftCurrentness({ scope, address, fieldIds: ['composer.text'] }) : null;
    const meta = message.rawRecord?.meta;
    const structuredInput = RawIngressStructuredInputV1Schema.safeParse(meta?.[HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]);
    const result = await executor.execute(SESSION_MESSAGE_SEND_ACTION_ID_V1, {
        sessionId, localId: message.localId, message: text, requestedAction: { v: 1, kind: 'send_now' },
        ...(structuredInput.success ? { structuredInput: structuredInput.data } : {}),
        messageMeta: { displayText: message.displayText, happier: meta?.happier },
    }, { surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId });
    const admission = result.ok ? readSessionComposerMessageAdmission(result.result) : null;
    const failureCode = !result.ok ? result.errorCode : admission?.kind === 'unaccepted' ? admission.code : null;
    if (isActionApprovalDeclinedErrorCode(failureCode)) return;
    // The first try may have reached Home by another route, which wraps the same message differently.
    const conflicts = failureCode === 'session_input_idempotency_conflict';
    const arrived = conflicts && await hasFirstMessageArrived({ scope, sessionId, localId: message.localId, message: text });
    // Without an answer the ordinary queue keeps the message and its id, and delivers it itself.
    const queued = hasOrdinaryRowForFirstTurn(storage.getState().sessionPending[sessionId]?.messages ?? [], message.localId, scope);
    if (failureCode !== null && !arrived && !queued) {
        // Only a definite refusal of a message that was never in doubt may say it wasn't sent.
        const refused = message.pendingLaunch.state === 'failed' && !conflicts && !isActionOutcomeUnknownErrorCodeV1(failureCode)
            && (admission === null || admission.kind === 'unaccepted' && admission.receipt?.status === 'rejected');
        const label = refused ? getSessionInputFailureLabelKey({ code: failureCode }) : null;
        if (!label) settleNewSessionFirstTurnLaunch({ sessionId, localId: message.localId, settlement: { state: 'unresolved' } });
        Modal.alert(t(label ? 'newSession.initialInputRejectedTitle' : 'newSession.initialInputNotConfirmedTitle'),
            t(label ?? 'newSession.initialInputNotConfirmed'));
        return;
    }
    const row = storage.getState().sessionPending[sessionId]?.messages
        .find(row => row.localId === message.localId && isRetryableNewSessionFirstTurn(row));
    if (row) storage.getState().removePendingMessage(sessionId, row.id);
    if (currentness) fireAndForget(clearSessionDraftCurrentness({ scope, address, currentness, fieldIds: ['composer.text'] }),
        { tag: 'PendingMessages.clearRetriedFirstMessageDraft' });
}
