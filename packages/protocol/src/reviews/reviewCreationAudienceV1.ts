import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { AccountPrincipalRefV1Schema } from '../teams/principal.js';
import { ResourceAccessLevelV1Schema } from '../teams/resourceGrantAccessV1.js';

// The stored review principal key is VARCHAR(191) including the account namespace.
const maxRequiredReviewerAccountIdCharacters = 191 - 'account:'.length;
export const ReviewRequiredReviewerAccountIdsV1Schema = lazyZodSchema(() => z.array(
  AccountPrincipalRefV1Schema.shape.accountId.check(z.refine(accountId =>
    !accountId.includes('\0') && Array.from(accountId).length <= maxRequiredReviewerAccountIdCharacters)),
));

export function normalizeReviewRequiredReviewerAccountIdsV1(accountIds: readonly string[]): string[] {
  return [...new Set(accountIds)].sort();
}

/** Composer preview. The Review writer admits the audience afresh when Start is submitted. */
export const REVIEW_CREATION_AUDIENCE_PATH_V1 = '/v1/reviews/creation-audience';

export const ReviewCreationAudienceRequestV1Schema = z.strictObject({
  projectSourceId: z.string().check(z.minLength(1)),
});

export const ReviewCreationAudienceV1Schema = z.strictObject({
  teams: z.array(z.strictObject({
    teamId: z.string().check(z.minLength(1)),
    name: z.string(),
    accessLevel: ResourceAccessLevelV1Schema,
    requiredByTeamPolicy: z.boolean(),
  })),
  /** Sources with a required-person rule. This advisory response carries no reviewer identities. */
  requiredReviewerPolicySources: z.optional(z.array(z.enum(['project', 'team']))),
});
export type ReviewCreationAudienceV1 = z.infer<typeof ReviewCreationAudienceV1Schema>;

export const ReviewCreationAudienceErrorV1Schema = z.strictObject({
  error: z.enum(['source_invalid', 'source_unavailable', 'team_authentication_required', 'owner_grant_invalid', 'subject_not_found', 'subject_ineligible']),
});
