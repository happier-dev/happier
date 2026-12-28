import { EXECUTION_RUN_START_ACTION_ID_V1, isReviewNewRoundRunActionV1, REVIEW_NEW_ROUND_ACTION_ID_V1, REVIEW_COMMENT_SET_DISPOSITION_ACTION_ID_V1, REVIEW_COMMENT_TRANSITION_ACTION_ID_V1 } from '../actions/actionIds.js';
import { readRecord } from '../inputs/inputRecords.js';
import { isReviewCommentSuggestionDispositionV1 } from './comments/v1.js';
import { z } from '../zodRuntimePolicy.js';
import { projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';

/** The exact admitted Review and round, shared by receipts and their relations. */
export const ReviewRoundBindingV1Schema = z.strictObject({ reviewId: z.string().check(z.minLength(1)), roundOrdinal: z.number().check(z.int(), z.minimum(1)) });
export type ReviewRoundBindingV1 = z.infer<typeof ReviewRoundBindingV1Schema>;
export const ReviewRoundBindingV1ProtocolSchema = projectZodProtocolSchema(ReviewRoundBindingV1Schema);

/**
 * A Run request that writes to a Discussion: a Review's start names it, a new round names only its Run, whose own
 * record on the computer knows the Discussion. It is signed as `review.new_round` and reaches the Run as a Run action;
 * a new round of a Workflow names neither a Session nor a detached target. Null for every other request.
 */
export function readReviewRunRequestV1(actionId: string, input: unknown): Readonly<
  { kind: 'start'; discussionId: string | null } | { kind: 'new_round'; runId: string | null }> | null {
  const request = readRecord(input);
  if (isReviewNewRoundRunActionV1(actionId, request.actionId)
    || actionId === REVIEW_NEW_ROUND_ACTION_ID_V1 && ('sessionId' in request || 'target' in request)) {
    return { kind: 'new_round', runId: typeof request.runId === 'string' ? request.runId : null };
  }
  if (actionId !== EXECUTION_RUN_START_ACTION_ID_V1 || request.intent !== 'review') return null;
  const round = ReviewRoundBindingV1Schema.safeParse(readRecord(request.intentInput).reviewRound);
  return { kind: 'start', discussionId: round.success ? round.data.reviewId : null };
}

/** The Review a native new round names helps only the sending device pick its key; an older computer refuses the unknown field. */
export function takeNamedReviewV1(actionId: string, input: unknown): Readonly<{ input: unknown; reviewDiscussionId?: string }> {
  if (readReviewRunRequestV1(actionId, input)?.kind !== 'new_round' || actionId !== REVIEW_NEW_ROUND_ACTION_ID_V1) return { input };
  const { continuedReviewId, ...request } = readRecord(input);
  return { input: request, ...(typeof continuedReviewId === 'string' && continuedReviewId ? { reviewDiscussionId: continuedReviewId } : {}) };
}

/** Host-admitted authority for a verification leaf's Review suggestions. */
export const ReviewVerificationScopeV1Schema = z.strictObject({
  reviewId: ReviewRoundBindingV1Schema.shape.reviewId,
  verify: z.literal(true),
  /** Fix checking is limited to the exact durable comments admitted by review.apply. */
  commentIds: z.optional(z.array(z.string().check(z.minLength(1))).check(z.minLength(1))),
});
export type ReviewVerificationScopeV1 = z.infer<typeof ReviewVerificationScopeV1Schema>;

export function matchesAdmittedReviewVerificationAction(
  scope: ReviewVerificationScopeV1 | undefined,
  actionId: string,
  input: unknown,
): boolean {
  if (scope?.verify !== true) return false;
  const operand = readRecord(input);
  if (operand.reviewId !== scope.reviewId || (scope.commentIds !== undefined
    && (typeof operand.commentId !== 'string' || !scope.commentIds.includes(operand.commentId)))) return false;
  if (actionId === REVIEW_COMMENT_SET_DISPOSITION_ACTION_ID_V1) return isReviewCommentSuggestionDispositionV1(operand.disposition);
  return actionId === REVIEW_COMMENT_TRANSITION_ACTION_ID_V1 && scope.commentIds !== undefined
    && operand.expectedState === 'resolved' && operand.toState === 'open' && operand.reviewTriageStatus === undefined
    && typeof operand.reason === 'string' && operand.reason.trim().length > 0;
}
