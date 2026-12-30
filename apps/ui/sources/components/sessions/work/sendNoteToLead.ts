import { ActionApprovalRequestCreatedResultSchema, isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { randomUUID } from '@/platform/randomUUID';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

type NoteInput = Readonly<{
    sessionId: string; message: string; serverId: string; expectedAccountId: string;
    /** One name for one note: a caller that offers another try gives the same one, so the note never arrives twice. */
    localId?: string;
    /** What it says when it isn't known whether the message arrived. */
    unconfirmedTitle?: string;
}>;
type NoteFailure = Readonly<{ title: string; message?: string }>;

/**
 * Tells a Session something it should know (it leads something now, what comes next in its experiment). Null when it was
 * accepted, or when a person is asked to allow it first. An answer that got lost on the way is asked for once more.
 */
export async function sendNoteToLead(input: NoteInput): Promise<NoteFailure | null> {
    const note = { ...input, localId: input.localId ?? randomUUID() };
    const first = await sendOnce(note);
    const settled = first === 'unknown' ? await sendOnce(note) : first;
    return settled === 'unknown' ? { title: input.unconfirmedTitle ?? t('sessionWork.putUnder.noteDeliveryUnconfirmed') } : settled;
}

async function sendOnce(input: NoteInput & Readonly<{ localId: string }>): Promise<NoteFailure | null | 'unknown'> {
    const title = input.unconfirmedTitle ?? t('sessionWork.putUnder.noteDeliveryUnconfirmed');
    try {
        const sent = await createFrontDoorActionExecute()('session.message.send', {
            sessionId: input.sessionId, message: input.message, localId: input.localId, reply: 'none',
        }, { surface: 'ui', serverId: input.serverId, expectedAccountId: input.expectedAccountId });
        if (!sent.ok) return isActionOutcomeUnknownErrorCodeV1(sent.errorCode) ? 'unknown'
            : { title, message: resolveActionExecutionFailureMessage(sent, t('transcript.selection.sendTo.sendFailed')) ?? undefined };
        if (ActionApprovalRequestCreatedResultSchema.safeParse(sent.result).success) return null;
        const receipt = SessionMessageSendResultV1Schema.safeParse(sent.result);
        if (!receipt.success || receipt.data.status === 'outcomeUnknown') return 'unknown';
        const { status } = receipt.data;
        if (status !== 'rejected' && status !== 'failed' && status !== 'cancelled') return null;
        return 'code' in receipt.data
            ? { title, message: resolveActionExecutionFailureMessage({ ok: false, errorCode: receipt.data.code }, title) ?? undefined } : { title };
    } catch {
        return 'unknown';
    }
}
