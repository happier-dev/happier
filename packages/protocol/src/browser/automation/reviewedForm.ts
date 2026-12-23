import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

/** What a submit control would send, read from the page itself. `null` marks a sensitive value the page holds. */
export const BrowserReviewedFormV1Schema = lazyZodSchema(() => z.strictObject({
  destination: z.string(),
  control: z.string(),
  fields: z.array(z.strictObject({ label: z.string(), value: z.nullable(z.union([z.string(), z.boolean()])) })),
}));
export type BrowserReviewedFormV1 = z.infer<typeof BrowserReviewedFormV1Schema>;
