import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';

export const SequenceSchema = lazyZodSchema(() => z.number().check(z.int(), z.minimum(0)));

/** Content-free outcome of the most recently admitted built-in Discussion round. */
export const DiscussionRoundOutcomeV1Schema = lazyZodSchema(() => z.strictObject({
  runId: z.string().check(z.minLength(1)),
  pattern: z.enum(['fresh_opinions', 'answer_and_review']),
  answerCount: SequenceSchema,
  synthesized: z.boolean(),
  settled: z.boolean(),
}));
export type DiscussionRoundOutcomeV1 = z.infer<typeof DiscussionRoundOutcomeV1Schema>;
export const DiscussionRoundOutcomeV1StoredSchema = createStoredReadSchema(DiscussionRoundOutcomeV1Schema);
