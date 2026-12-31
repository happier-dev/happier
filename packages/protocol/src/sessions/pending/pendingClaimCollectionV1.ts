import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

/** Zero continues a released collection without starting another wait. */
export const PendingClaimCollectAfterMinutesSchema = lazyZodSchema(() => z.nullable(z.int().check(z.nonnegative())));

export const PendingClaimCollectionDeferredSchema = lazyZodSchema(() => z.object({
  deferredReason: z.literal('collecting_session_messages'),
  collectUntilMs: z.int().check(z.nonnegative()),
  collectionWaitMs: z.int().check(z.positive()),
}));
export type PendingClaimCollectionDeferred = z.infer<typeof PendingClaimCollectionDeferredSchema>;
