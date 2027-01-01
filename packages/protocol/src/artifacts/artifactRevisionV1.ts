import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const ArtifactRevisionV1Schema = lazyZodSchema(() => z.strictObject({
  headerVersion: z.number().check(z.int(), z.positive()), bodyVersion: z.number().check(z.int(), z.positive()),
}));
export type ArtifactRevisionV1 = z.infer<typeof ArtifactRevisionV1Schema>;

/** Only body revisions are retained. The admitted current header must be at least as new as the requested header. */
export function isArtifactReadHeaderVersionAvailableV1(current: number, requested?: number): boolean {
  return requested === undefined || requested <= current;
}

/** Older Homes acknowledge only the versions; current Homes also return the write's persisted facts. */
export const ArtifactRestoreHttpSuccessV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.object({
  ...ArtifactRevisionV1Schema.shape,
  success: z.literal(true),
  persisted: z.optional(z.strictObject({
    seq: z.number().check(z.int(), z.nonnegative()),
    updatedAt: z.number().check(z.int(), z.nonnegative()),
  })),
})));
