import { z } from '../zodRuntimePolicy.js';
import { ArtifactAccessLevelV1Schema } from '../artifacts/artifactAccessV1.js';

/** Composer preview. The Review writer admits the audience afresh when Start is submitted. */
export const REVIEW_CREATION_AUDIENCE_PATH_V1 = '/v1/reviews/creation-audience';

export const ReviewCreationAudienceRequestV1Schema = z.strictObject({
  projectSourceId: z.string().check(z.minLength(1)),
});

export const ReviewCreationAudienceV1Schema = z.strictObject({
  teams: z.array(z.strictObject({
    teamId: z.string().check(z.minLength(1)),
    name: z.string(),
    accessLevel: ArtifactAccessLevelV1Schema,
    requiredByTeamPolicy: z.boolean(),
  })),
});
export type ReviewCreationAudienceV1 = z.infer<typeof ReviewCreationAudienceV1Schema>;

export const ReviewCreationAudienceErrorV1Schema = z.strictObject({
  error: z.enum(['source_invalid', 'source_unavailable', 'team_authentication_required', 'owner_grant_invalid', 'subject_not_found', 'subject_ineligible']),
});
