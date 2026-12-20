import { REVIEW_COMMENT_SET_DISPOSITION_ACTION_ID_V1 } from '../actions/actionIds.js';
import { readRecord } from '../inputs/inputRecords.js';
import { isReviewCommentSuggestionDispositionV1 } from './comments/v1.js';
import { z } from '../zodRuntimePolicy.js';
import { projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';

/** The exact admitted Review and round, shared by receipts and their relations. */
export const ReviewRoundBindingV1Schema = z.strictObject({ reviewId: z.string().check(z.minLength(1)), roundOrdinal: z.number().check(z.int(), z.minimum(1)) });
export type ReviewRoundBindingV1 = z.infer<typeof ReviewRoundBindingV1Schema>;
export const ReviewRoundBindingV1ProtocolSchema = projectZodProtocolSchema(ReviewRoundBindingV1Schema);

/** Host-admitted authority for a verification leaf's Review suggestions. */
export const ReviewVerificationScopeV1Schema = z.strictObject({
  reviewId: ReviewRoundBindingV1Schema.shape.reviewId,
  verify: z.literal(true),
});
export type ReviewVerificationScopeV1 = z.infer<typeof ReviewVerificationScopeV1Schema>;

export function matchesAdmittedReviewVerificationSuggestion(
  scope: ReviewVerificationScopeV1 | undefined,
  actionId: string,
  input: unknown,
): boolean {
  if (scope?.verify !== true || actionId !== REVIEW_COMMENT_SET_DISPOSITION_ACTION_ID_V1) return false;
  const operand = readRecord(input);
  return operand.reviewId === scope.reviewId && isReviewCommentSuggestionDispositionV1(operand.disposition);
}
