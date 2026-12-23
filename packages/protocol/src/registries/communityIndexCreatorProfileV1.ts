import { z } from '../zodRuntimePolicy.js';
import { PublicProfileHttpsUrlV1Schema } from '../account/publicProfile.js';

/** The Account Profile owner authorizes disclosure before Community lists these fields. */
export const CommunityIndexCreatorProfileV1Schema = z.strictObject({
  profileUrl: PublicProfileHttpsUrlV1Schema,
  avatarUrl: z.optional(PublicProfileHttpsUrlV1Schema),
});
export type CommunityIndexCreatorProfileV1 = z.infer<typeof CommunityIndexCreatorProfileV1Schema>;
