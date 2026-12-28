import { z } from '../zodRuntimePolicy.js';

// String keys fit the shared MySQL indexed String representation.
export const CommunityIndexIndexedTextV1Schema = z.string().check(z.trim(), z.minLength(1), z.maxLength(191));

export const CommunityIndexListingDetailsV1Schema = z.strictObject({
  markdownDescription: z.string(),
  tags: z.array(CommunityIndexIndexedTextV1Schema),
  /** The publisher's pictures in the publisher's order. */
  galleryKeys: z.optional(z.array(z.string())),
});
