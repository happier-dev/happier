import { ArtifactRevisionV1Schema } from '../artifacts/artifactRevisionV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const ProfileRowRevisionV1Schema = lazyZodSchema(() => z.number().check(z.int(), z.nonnegative(), z.maximum(Number.MAX_SAFE_INTEGER)));

/**
 * Which saved version of a launch Profile a start was shown: its private row and, for a published
 * Profile, its document. Only a built-in Profile has neither (an unconverted catalog is never read
 * for a start), and it is identified by its fixed edit time. Never carries Profile content.
 */
export const LaunchProfileRevisionV1Schema = lazyZodSchema(() => z.strictObject({
  record: z.optional(ProfileRowRevisionV1Schema),
  artifact: z.optional(ArtifactRevisionV1Schema),
  updatedAt: z.optional(z.number().check(z.nonnegative())),
}));
export type LaunchProfileRevisionV1 = z.infer<typeof LaunchProfileRevisionV1Schema>;
