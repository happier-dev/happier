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

export const ARTIFACT_KEY_HANDOFF_REQUIRED_V1 = 'artifact_key_handoff_required' as const;

/** References to encrypted Team items about to lose their last managing keyholder, without their contents. */
export const TeamArtifactCustodyLossV1Schema = lazyZodSchema(() => z.strictObject({
  artifactId: z.string().check(z.minLength(1)),
  teamId: z.string().check(z.minLength(1)),
  kind: z.nullable(ArtifactCoarseKindV1Schema),
}));
export type TeamArtifactCustodyLossV1 = z.infer<typeof TeamArtifactCustodyLossV1Schema>;

/** The items someone must hand off, so the person can find them. Homes before this field send the code alone. */
export const ArtifactKeyHandoffItemsV1Schema = lazyZodSchema(() => z.array(TeamArtifactCustodyLossV1Schema));
export const ArtifactKeyHandoffRequiredResponseV1Schema = lazyZodSchema(() => z.strictObject({
  error: z.literal(ARTIFACT_KEY_HANDOFF_REQUIRED_V1), items: z.optional(ArtifactKeyHandoffItemsV1Schema),
}));
/** The Team error's details, and the same items an Account refusal carries beside its code. */
export const ArtifactKeyHandoffDetailsV1Schema = lazyZodSchema(() => z.strictObject({ items: ArtifactKeyHandoffItemsV1Schema }));

/** The items a refused step names. Home nests them for a Team error and lists them beside the code elsewhere. */
export function readArtifactKeyHandoffItemsV1(code: unknown, body: unknown): readonly TeamArtifactCustodyLossV1[] {
  if (code !== ARTIFACT_KEY_HANDOFF_REQUIRED_V1 || !body || typeof body !== 'object') return [];
  const nested: unknown = Reflect.get(body, 'details');
  return ArtifactKeyHandoffItemsV1Schema.safeParse(nested && typeof nested === 'object' ? Reflect.get(nested, 'items') : Reflect.get(body, 'items')).data ?? [];
}

/** Whether approving this Action may first need to name Team items it would lock. */
export const hasTeamArtifactCustodyReviewV1 = (actionId: string): boolean => ['home.accounts.disable',
  'teams.directory.sources.remove', 'teams.members.remove', 'teams.members.suspend', 'teams.members.role.set'].includes(actionId);

/** What a person reads before offboarding someone who holds the last managing keys. */
export const TeamArtifactCustodyReviewV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('known'), items: ArtifactKeyHandoffItemsV1Schema, teamNames: z.record(z.string(), z.string()) }),
  z.strictObject({ status: z.literal('unavailable') }),
]));
export type TeamArtifactCustodyReviewV1 = z.infer<typeof TeamArtifactCustodyReviewV1Schema>;
