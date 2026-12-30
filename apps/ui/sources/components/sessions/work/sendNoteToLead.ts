import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

/** Tells a Session something it should know (it leads something now, what comes next in its experiment). Null when it was accepted, or when a person is asked to allow it first. */
export async function sendNoteToLead(input: Readonly<{
    sessionId: string; message: string; serverId: string; expectedAccountId: string;
    /** What it says when it isn't known whether the message arrived. */
    unconfirmedTitle?: string;
}>): Promise<Readonly<{ title: string; message?: string }> | null> {
    const title = input.unconfirmedTitle ?? t('sessionWork.putUnder.noteDeliveryUnconfirmed');
    try {
        const sent = await createFrontDoorActionExecute()('session.message.send', { sessionId: input.sessionId, message: input.message, reply: 'none' }, {
            surface: 'ui', serverId: input.serverId, expectedAccountId: input.expectedAccountId,
        });
        if (!sent.ok) return { title, message: resolveActionExecutionFailureMessage(sent, t('transcript.selection.sendTo.sendFailed')) ?? undefined };
        if (ActionApprovalRequestCreatedResultSchema.safeParse(sent.result).success) return null;
        const receipt = SessionMessageSendResultV1Schema.safeParse(sent.result);
        if (!receipt.success) return { title };
        const { status } = receipt.data;
        if (status !== 'rejected' && status !== 'failed' && status !== 'cancelled' && status !== 'outcomeUnknown') return null;
        return 'code' in receipt.data
            ? { title, message: resolveActionExecutionFailureMessage({ ok: false, errorCode: receipt.data.code }, title) ?? undefined } : { title };
    } catch {
        return { title };
    }
}
