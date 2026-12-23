import { zodSchemaToJsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { buildClosedNativeOutputSchema } from '@/agent/executionRuns/profiles/shared/nativeOutputSchema';
import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { ReviewModelFindingSchema } from '@happier-dev/protocol/reviews/ReviewFinding';
import { ReviewModelOutputV1Schema } from '@happier-dev/protocol/reviews/reviewModelOutputV1';
import { ReviewFollowUpV1Schema } from '@happier-dev/protocol/messages/structured/reviewFollowUpV1';
import { ReviewQuestionSchema } from '@happier-dev/protocol/reviews/ReviewQuestion';
import { ReviewAssumptionSchema } from '@happier-dev/protocol/reviews/ReviewAssumption';
import { z } from '@happier-dev/protocol/zodRuntimePolicy';

import { ReviewFollowUpIntentInputSchema } from '../followUp/reviewFollowUpIntentInput';

export function buildNativeReviewOutputSchema(intentInput: unknown): PluginJsonSchemaV2 {
  const finding = ReviewModelFindingSchema;
  const questions = z.array(z.strictObject(ReviewQuestionSchema.shape));
  const assumptions = z.array(z.strictObject(ReviewAssumptionSchema.shape));
  const model = ReviewFollowUpIntentInputSchema.safeParse(intentInput).success
    ? z.strictObject({ answerMarkdown: ReviewFollowUpV1Schema.shape.answerMarkdown,
      updatedFindings: z.optional(z.array(finding)), questions: z.optional(questions), assumptions: z.optional(assumptions) })
    : ReviewModelOutputV1Schema;
  return buildClosedNativeOutputSchema(zodSchemaToJsonSchemaObject(model, { target: 'draft-7' }));
}
