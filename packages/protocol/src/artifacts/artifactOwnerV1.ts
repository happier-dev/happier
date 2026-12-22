import { lazyZodSchema } from '../lazyZodSchema.js';
import { ArtifactCoarseKindV1Schema } from './artifactKindV1.js';
import { z } from '../zodRuntimePolicy.js';

/**
 * Artifact and Project Source lifetime use the same Account-or-Team principal.
 * Keep the Artifact name as a domain-facing import without creating a second
 * discriminator that could drift from Source ownership.
 */
export { ProjectSourceOwnerV1Schema as ArtifactOwnerV1Schema } from '../projects/sources/projectSourceIdentityV1.js';
export type { ProjectSourceOwnerV1 as ArtifactOwnerV1 } from '../projects/sources/projectSourceIdentityV1.js';

export const ARTIFACT_KEY_HANDOFF_REQUIRED_V1 = 'artifact_key_handoff_required';
export const ArtifactKeyHandoffRequiredResponseV1Schema = z.strictObject({ error: z.literal(ARTIFACT_KEY_HANDOFF_REQUIRED_V1) });

/** Safe references for a forced offboarding confirmation, without encrypted item contents. */
export const TeamArtifactCustodyLossV1Schema = lazyZodSchema(() => z.strictObject({
  artifactId: z.string().check(z.minLength(1)),
  teamId: z.string().check(z.minLength(1)),
  kind: z.nullable(ArtifactCoarseKindV1Schema),
}));
export type TeamArtifactCustodyLossV1 = z.infer<typeof TeamArtifactCustodyLossV1Schema>;
