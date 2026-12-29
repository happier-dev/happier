import { EXECUTION_RUN_START_ACTION_ID_V1, isReviewNewRoundRunActionV1, REVIEW_FOLLOW_UP_ACTION_ID_V1, REVIEW_NEW_ROUND_ACTION_ID_V1, REVIEW_COMMENT_SET_DISPOSITION_ACTION_ID_V1, REVIEW_COMMENT_TRANSITION_ACTION_ID_V1 } from '../actions/actionIds.js';
import { readRecord } from '../inputs/inputRecords.js';
import { isReviewCommentSuggestionDispositionV1 } from './comments/v1.js';
import { z } from '../zodRuntimePolicy.js';
import { projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';

/** The exact admitted Review and round, shared by receipts and their relations. */
export const ReviewRoundBindingV1Schema = z.strictObject({ reviewId: z.string().check(z.minLength(1)), roundOrdinal: z.number().check(z.int(), z.minimum(1)) });
export type ReviewRoundBindingV1 = z.infer<typeof ReviewRoundBindingV1Schema>;
export const ReviewRoundBindingV1ProtocolSchema = projectZodProtocolSchema(ReviewRoundBindingV1Schema);

/**
 * A Run request that can write to a Discussion. A Review start names the Discussion. A later round or
 * follow-up names the Run, whose record on the computer identifies the Discussion.
 */
export function readReviewRunRequestV1(actionId: string, input: unknown): Readonly<
  { kind: 'start'; discussionId: string | null } | { kind: 'new_round' | 'follow_up'; runId: string | null }> | null {
  const request = readRecord(input);
  if (isReviewNewRoundRunActionV1(actionId, request.actionId)
    || actionId === REVIEW_NEW_ROUND_ACTION_ID_V1 && ('sessionId' in request || 'target' in request)) {
    return { kind: 'new_round', runId: typeof request.runId === 'string' ? request.runId : null };
  }
  if (actionId === 'execution.run.action' && request.actionId === REVIEW_FOLLOW_UP_ACTION_ID_V1) {
    return { kind: 'follow_up', runId: typeof request.runId === 'string' ? request.runId : null };
  }
  if (actionId !== EXECUTION_RUN_START_ACTION_ID_V1 || request.intent !== 'review') return null;
  const round = ReviewRoundBindingV1Schema.safeParse(readRecord(request.intentInput).reviewRound);
  return { kind: 'start', discussionId: round.success ? round.data.reviewId : null };
}

/** The Review named by the sender selects its key and is left out of the Run input. */
export function takeNamedReviewV1(actionId: string, input: unknown): Readonly<{ input: unknown; reviewDiscussionId?: string }> {
  const kind = readReviewRunRequestV1(actionId, input)?.kind;
  if (kind !== 'follow_up' && kind !== 'new_round') return { input };
  const request = readRecord(input);
  const nativeRound = actionId === REVIEW_NEW_ROUND_ACTION_ID_V1;
  const operand = nativeRound ? request : readRecord(request.input);
  if (!Object.hasOwn(operand, 'continuedReviewId')) return { input };
  const { continuedReviewId, ...runInput } = operand;
  return { input: nativeRound ? runInput : { ...request, input: runInput },
    ...(typeof continuedReviewId === 'string' && continuedReviewId ? { reviewDiscussionId: continuedReviewId } : {}) };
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
