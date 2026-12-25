import { readAgentStartupFailureCode, type SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { INPUT_STOPPED_BEFORE_READ } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import { SESSION_HOST_LOST_TURN_ISSUE_CODE } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';
import { ProviderErrorCodeV1Schema } from '@happier-dev/protocol/providers/errors';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';

/** The two failures a visitor is told apart by: whether writing again can help. Worded by `presentSessionRuntimeIssue`. */
export const VISITOR_FAILURE_COPY = {
    answer_failed: 'session.embedded.answerFailed',
    answer_failed_for_now: 'session.embedded.answerFailedForNow',
} as const;
export type VisitorFailureCode = keyof typeof VISITOR_FAILURE_COPY;

export function readVisitorFailureCode(code: unknown): VisitorFailureCode | null {
    return typeof code === 'string' && Object.hasOwn(VISITOR_FAILURE_COPY, code) ? code as VisitorFailureCode : null;
}

/** Limits, sign-ins, bills and computers are the owner's; only a failure of the turn itself may go better a second time. */
function writingAgainCanHelp(issue: SessionRuntimeIssueV1): boolean {
    if (issue.usageLimit || issue.teamCredential || issue.temporaryThrottle || issue.code === 'usage_limit'
        || !['agent_session_error', 'agent_status_error', 'agent_process_exit', 'stream_error', 'unknown'].includes(issue.source)
        || ProviderErrorCodeV1Schema.safeParse(issue.code).success || readAgentStartupFailureCode(issue.code)) return false;
    const cause = issue.failureCause;
    return cause?.retryable ?? (!cause || cause.phase === 'turn' && !cause.httpStatus
        && (cause.failureReason === 'unknown' || cause.failureReason === 'unclassified_provider_error'));
}

/**
 * A failed turn as this window may read it. In an embed window the visitor learns that the answer failed and
 * whether writing again can help, never the owner's Provider, account, plan or computer. Applied where a failure
 * enters the App (the Session store, a transcript row), so no reader has to leave anything out by itself.
 */
export function readableRuntimeIssue(issue: SessionRuntimeIssueV1): SessionRuntimeIssueV1 {
    if (!isEmbedWindowContext() || readVisitorFailureCode(issue.code)) return issue;
    // These name nothing of the owner's and keep their own words.
    const ownWords = issue.code === SESSION_HOST_LOST_TURN_ISSUE_CODE || issue.code === INPUT_STOPPED_BEFORE_READ;
    const code = ownWords ? issue.code
        : issue.inputRejected || writingAgainCanHelp(issue) ? 'answer_failed' : 'answer_failed_for_now';
    return {
        v: issue.v, scope: issue.scope, status: issue.status, occurredAt: issue.occurredAt, source: 'unknown', code,
        ...(issue.sessionSeq === undefined ? {} : { sessionSeq: issue.sessionSeq }),
        ...(issue.agentTurnId === undefined ? {} : { agentTurnId: issue.agentTurnId }),
        ...(issue.inputRejected ? { inputRejected: true as const } : {}),
        // A failure within the turn offers "Send again" and "Edit and resend" on its row.
        ...(code === 'answer_failed' && issue.failureCause?.phase === 'turn' ? { failureCause: { phase: 'turn' as const, failureReason: 'unknown' as const } } : {}),
    };
}
