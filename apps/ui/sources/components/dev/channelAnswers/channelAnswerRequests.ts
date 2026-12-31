import { SEND_CHANNEL_ANSWER_ACTION_REF } from '@happier-dev/channels-protocol/v1';
import { TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';

const HANDLE = 'Hello Paul,\nI’m sorry about the handle. We’ll send you a new one. You don’t have to send the broken one back.\n\nNora and Sam';
const ASKED = { question: 'My new cup arrived with a broken handle.', channel: 'telegram' };
export const SENT_AT = new Date(2026, 2, 12, 9, 12).getTime();

/** One request to send `text`, in the state the Home would keep it. */
function channelAnswerRequest(text: string, to: string | null, asked: Readonly<{ question: string | null; channel: string | null }>, settled: Readonly<Record<string, unknown>> = {}) {
    return TargetActionApprovalRequestV1Schema.parse({
        v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'agent', sessionId: 'dev-channel-answers' }, requestedSurface: 'agent',
        qualifiedActionId: SEND_CHANNEL_ANSWER_ACTION_REF, summary: 'Send conversation answer', secretInputPaths: [],
        input: { text }, approvalInputCustody: 'live_only',
        approvalPreparation: { preview: { from: { accountName: '@littlekiln', ownerName: 'Nora' }, to: { conversationName: to }, ...asked, text }, retained: null },
        sourceCustody: { kind: 'development', registeredRootId: 'dev-root' },
        policyFingerprint: 'b'.repeat(64), subjectFingerprint: 'a'.repeat(64), ...settled,
    });
}

const APPROVED = { decision: { kind: 'approve', decidedAtMs: SENT_AT } };

type ChannelAnswerScene = 'waiting' | 'unnamed' | 'sent' | 'notSent' | 'kept';

/** Requests to send an answer to somebody outside, as the Home keeps them. */
export const CHANNEL_ANSWER_REQUESTS: Readonly<Record<ChannelAnswerScene, readonly [TargetActionApprovalRequestV1]>> = {
    waiting: [channelAnswerRequest(HANDLE, 'Paul', ASKED)],
    unnamed: [channelAnswerRequest(HANDLE, null, { question: null, channel: null })],
    sent: [channelAnswerRequest(HANDLE, 'Paul', ASKED, { ...APPROVED, status: 'executed', updatedAtMs: SENT_AT,
        execution: { executedAtMs: SENT_AT, ok: true, result: { kind: 'accepted', custodyId: 'd'.repeat(43) } } })],
    notSent: [channelAnswerRequest(HANDLE, 'Paul', ASKED, { ...APPROVED, status: 'failed', updatedAtMs: SENT_AT, execution: { executedAtMs: SENT_AT, ok: false,
        errorCode: 'channels_session_answer_binding_changed', error: 'channels_session_answer_binding_changed' } })],
    kept: [channelAnswerRequest(HANDLE, 'Paul', ASKED, { status: 'rejected', decision: { kind: 'reject', decidedAtMs: 2 } })],
};
