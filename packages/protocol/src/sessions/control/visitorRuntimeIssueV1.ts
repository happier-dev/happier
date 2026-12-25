import { ProviderErrorCodeV1Schema } from '../../providers/errors.js';
import { INPUT_STOPPED_BEFORE_READ } from '../messages/pendingDeliveryBlockedReason.js';
import { SESSION_HOST_LOST_TURN_ISSUE_CODE } from '../turns/sessionTurnMutationV1.js';
import { readAgentStartupFailureCode, type SessionRuntimeIssueV1 } from './runtimeIssueV1.js';

/** The two failures an Embed's visitor is told apart by: whether writing again can help. */
export const VISITOR_FAILURE_CODES_V1 = ['answer_failed', 'answer_failed_for_now'] as const;
export type VisitorFailureCodeV1 = (typeof VISITOR_FAILURE_CODES_V1)[number];

export function readVisitorFailureCodeV1(code: unknown): VisitorFailureCodeV1 | null {
  return VISITOR_FAILURE_CODES_V1.find(known => known === code) ?? null;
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
 * A failed turn as an Embed's visitor may read it: that the answer failed and whether writing again can help,
 * never the owner's Provider, account, plan or computer. Home reduces what it sends to a visitor with it, and the
 * embed page what an older Home still sends in full or what only the page can decrypt.
 */
export function projectSessionRuntimeIssueForVisitorV1(issue: SessionRuntimeIssueV1): SessionRuntimeIssueV1 {
  // These name nothing of the owner's and keep their own words.
  const ownWords = issue.code === SESSION_HOST_LOST_TURN_ISSUE_CODE || issue.code === INPUT_STOPPED_BEFORE_READ;
  const code = readVisitorFailureCodeV1(issue.code) ?? (ownWords ? issue.code
    : issue.inputRejected || writingAgainCanHelp(issue) ? 'answer_failed' : 'answer_failed_for_now');
  return {
    v: issue.v, scope: issue.scope, status: issue.status, occurredAt: issue.occurredAt, source: 'unknown', code,
    ...(issue.sessionSeq === undefined ? {} : { sessionSeq: issue.sessionSeq }),
    ...(issue.agentTurnId === undefined ? {} : { agentTurnId: issue.agentTurnId }),
    ...(issue.inputRejected ? { inputRejected: true as const } : {}),
    // A failure within the turn offers "Send again" and "Edit and resend" on its row.
    ...(code === 'answer_failed' && issue.failureCause?.phase === 'turn'
      ? { failureCause: { phase: 'turn' as const, failureReason: 'unknown' as const } } : {}),
  };
}
