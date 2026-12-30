import { deriveWorkflowReplacementId } from '../workflows/workflowInvocationIdentityV1.js';
import type { ReviewRoundBindingV1 } from './reviewRoundBindingV1.js';

// Its own module: Review comments load the Try it shapes, and Workflows load Review comments.
/** Each admitted Workflow attempt opens its own views, even in a reused Session. */
export function reviewTryItViewIdV1(
  round: Pick<ReviewRoundBindingV1, 'reviewId' | 'roundOrdinal'>, reviewerId: string, targetId: string, invocationRecordId: string,
): string {
  return deriveWorkflowReplacementId(['review.try', round.reviewId, String(round.roundOrdinal), reviewerId, targetId, invocationRecordId]);
}
