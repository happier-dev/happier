import { ReviewTryItStepRefV1Schema, type ReviewTryItStepRefV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

/** A tried step as the Review address's `step` value, so a finding's link and a reload open the same moment. */
export function writeTryItStepRouteParam(step: ReviewTryItStepRefV1): string {
  return JSON.stringify(step);
}

/** Null for anything that isn't a step of this Review. */
export function readTryItStepRouteParam(value: string | undefined, reviewId: string): ReviewTryItStepRefV1 | null {
  if (!value) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  const step = ReviewTryItStepRefV1Schema.safeParse(parsed);
  return step.success && step.data.reviewId === reviewId ? step.data : null;
}
