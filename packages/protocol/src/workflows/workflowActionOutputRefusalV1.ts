import { REVIEW_START_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '../actions/actionIds.js';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '../actions/actionIdsDatabaseV1.js';
import { ReviewStartTerminalValueV1Schema } from '../actions/specs/executionRunCompletion.js';
import { readRecord } from '../inputs/inputRecords.js';
import { ReviewCommentPublicationResultV1Schema } from '../reviews/comments/actions.js';

export const PAID_AUTOMATIC_WORK_REQUIRES_PERSON = 'paid_automatic_work_requires_person';
import {
  ActionFailureCauseV1Schema,
  type ActionFailureCauseV1,
} from '../actions/actionExecutionResult.js';
import { SessionInputAdmissionRejectionCodeV1Schema } from '../sessions/messages/sessionInputAdmissionRejectionV1.js';

export type WorkflowActionOutputRefusalV1 = Readonly<{
  code: string;
  failureCause?: ActionFailureCauseV1;
  message?: string;
}>;

/** Every code host's review publication returns this shared result; its own schema identifies it. */
function readReviewPublicationRefusal(output: Readonly<Record<string, unknown>>): WorkflowActionOutputRefusalV1 | null {
  if (output.kind !== 'settled') return null;
  const publication = ReviewCommentPublicationResultV1Schema.safeParse(output.publication);
  if (!publication.success) return null;
  const { entries, verdict } = publication.data;
  const outcomes = [...entries.map(entry => entry.outcome), ...('outcome' in verdict ? [verdict.outcome] : [])];
  // A failure beside a complete publication is only a failed read afterwards.
  if (outcomes.every(outcome => outcome.kind === 'published')) return null;
  const failure = readRecord(output.failure);
  const failed = outcomes.find(outcome => outcome.kind === 'failed');
  const code = typeof failure.code === 'string' && failure.code ? failure.code : failed?.code ?? 'review_publication_unconfirmed';
  const sentence = typeof failure.detail === 'string' && failure.detail ? failure.detail : failed?.message;
  // The publication owner sends no part twice: a repeat confirms or only reads what may have arrived.
  const present = outcomes.some(outcome => outcome.kind === 'published')
    ? 'Part of this review is already published. Retry sends nothing twice.'
    : outcomes.some(outcome => outcome.kind === 'uncertain')
      ? 'Some of this review may already be published. Retry sends nothing twice.' : undefined;
  const message = [sentence, present].filter(Boolean).join(' ');
  return { code, ...(message ? { message } : {}) };
}

/**
 * A validated successful Action output that is its owner's definitive refusal.
 * Callers such as Agents and plugins keep reading it as data; a Workflow step
 * settles failed with the owner's code and cause instead of succeeding.
 */
export function readWorkflowActionOutputRefusalV1(
  actionId: string,
  output: unknown,
  input?: unknown,
): WorkflowActionOutputRefusalV1 | null {
  if (!output || typeof output !== 'object') return null;
  if (actionId === REVIEW_START_ACTION_ID_V1) {
    const request = readRecord(input);
    // Prepared reviewer leaves carry their receipts into the shared round settlement.
    if (request.scope !== 'repository' || request.reviewRoundSettlement === 'workflow') return null;
    const receipt = ReviewStartTerminalValueV1Schema.safeParse(output);
    if (!receipt.success) return null;
    const reviewers = receipt.data.perEngineOutcome;
    const first = reviewers[0];
    if (!first || reviewers.some(reviewer => reviewer.outcome === 'completed')) return null;
    if (first.errorCode && reviewers.every(reviewer => reviewer.errorCode === first.errorCode)) {
      return { code: first.errorCode, ...(reviewers.length === 1 && first.failureCause ? { failureCause: first.failureCause } : {}),
        ...(reviewers.length === 1 && first.error ? { message: first.error } : {}) };
    }
    return { code: 'review_output_unavailable' };
  }
  const record = output as Readonly<Record<string, unknown>>;
  if (actionId === DATABASE_STATEMENT_RUN_ACTION_ID_V1
    && record.ok === false && record.code === PAID_AUTOMATIC_WORK_REQUIRES_PERSON) {
    return { code: record.code, ...(typeof record.reason === 'string' ? { message: record.reason } : {}) };
  }
  const publication = readReviewPublicationRefusal(record);
  if (publication) return publication;
  if (actionId !== SESSION_MESSAGE_SEND_ACTION_ID_V1 || record.status !== 'rejected') return null;
  const code = SessionInputAdmissionRejectionCodeV1Schema.safeParse(
    record.code,
  );
  if (!code.success) return null;
  const failureCause =
    record.failureCause === undefined
      ? undefined
      : ActionFailureCauseV1Schema.safeParse(record.failureCause);
  return {
    code: code.data,
    ...(failureCause?.success ? { failureCause: failureCause.data } : {}),
  };
}
