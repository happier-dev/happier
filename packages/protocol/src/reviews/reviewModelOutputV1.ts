import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { ReviewFindingsV2Schema } from '../messages/structured/reviewFindingsV2.js';
import { ReviewModelFindingSchema } from './ReviewFinding.js';
import { ReviewQuestionSchema } from './ReviewQuestion.js';
import { ReviewAssumptionSchema } from './ReviewAssumption.js';
import { ReviewTryItModelReportV1Schema, ReviewTryItModelStepRefV1Schema } from './reviewTryItV1.js';

/** Model-authored initial review content, shared by native and Session reviewers. */
export const ReviewModelOutputV1Schema = lazyZodSchema(() => z.strictObject({
  ...z.pick(ReviewFindingsV2Schema, { reviewOutcome: true, quality: true, summary: true, overviewMarkdown: true }).shape,
  reviewOutcome: z.nonoptional(ReviewFindingsV2Schema.shape.reviewOutcome),
  findings: z.array(ReviewModelFindingSchema),
  questions: z.array(z.strictObject(ReviewQuestionSchema.shape)),
  assumptions: z.array(z.strictObject(ReviewAssumptionSchema.shape)),
}));

export type ReviewModelOutputV1 = z.infer<typeof ReviewModelOutputV1Schema>;

export const ReviewTryItModelOutputV1Schema = lazyZodSchema(() => z.strictObject({
  ...ReviewModelOutputV1Schema.shape,
  findings: z.array(z.strictObject({ ...ReviewModelFindingSchema.shape,
    tryItStep: z.optional(ReviewTryItModelStepRefV1Schema),
  })),
  tryIt: ReviewTryItModelReportV1Schema,
}));
