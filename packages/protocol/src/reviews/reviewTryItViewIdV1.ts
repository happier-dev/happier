import { deriveWorkflowReplacementId } from '../workflows/workflowInvocationIdentityV1.js';
import type { ReviewRoundBindingV1 } from './reviewRoundBindingV1.js';

// Its own module: Review comments load the Try it shapes, and Workflows load Review comments.
/** Reusing a Session in another round must open new views with their own evidence. */
export function reviewTryItViewIdV1(round: ReviewRoundBindingV1, reviewerId: string, targetId: string): string {
  return deriveWorkflowReplacementId(['review.try', round.reviewId, String(round.roundOrdinal), reviewerId, targetId]);
}
