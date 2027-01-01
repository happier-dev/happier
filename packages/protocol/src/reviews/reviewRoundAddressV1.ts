import { TaskResourceAddressV1Schema } from '../todos/taskResourceAddressV1.js';
import { z } from '../zodRuntimePolicy.js';

/** The exact admitted Review and round, shared by receipts and their relations. */
export const ReviewRoundBindingV1Schema = z.strictObject({ reviewId: z.string().check(z.minLength(1)), roundOrdinal: z.number().check(z.int(), z.minimum(1)) });
export type ReviewRoundBindingV1 = z.infer<typeof ReviewRoundBindingV1Schema>;

/** A correction can name the Task from which the person opened the Review. */
export const ReviewTaskHandoverBindingV1Schema = z.strictObject({
  ...ReviewRoundBindingV1Schema.shape,
  task: z.optional(TaskResourceAddressV1Schema),
});
