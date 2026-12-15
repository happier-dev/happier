import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 } from '../plugins/data/collectionLimitsV1.js';
import { SOCIAL_SCHEDULED_POST_ACTION_IDS_V1, SOCIAL_SCHEDULED_POST_ACTION_V1 } from './actionIdsSocialPostsV1.js';

export const SOCIAL_SCHEDULED_POST_BODY_PATH_V1 = '/v1/growth/social/scheduled-posts';
const metadataPath = '/v1/growth/social/scheduled-post-metadata';
export const SOCIAL_SCHEDULED_POST_METADATA_TRANSPORT_V1 = {
  [SOCIAL_SCHEDULED_POST_ACTION_V1.list]: { method: 'GET', path: metadataPath },
  [SOCIAL_SCHEDULED_POST_ACTION_V1.get]: { method: 'GET', path: `${metadataPath}/:scheduledPostId` },
} as const;

const id = z.string().check(z.minLength(1));
const revision = z.number().check(z.int(), z.positive());
export const SocialScheduledPostPageSizeV1Schema = lazyZodSchema(() =>
  z.number().check(z.int(), z.positive(), z.maximum(PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1)));

/** Home transport carries plaintext only after the explicit Cloud disclosure. */
export const SocialScheduledPostCreateWireV1Schema = lazyZodSchema(() => z.strictObject({
  value: z.json(), serverReadableApproved: z.literal(true),
}));
export const SocialScheduledPostPutWireV1Schema = lazyZodSchema(() => z.strictObject({
  value: z.json(), expectedRevision: revision,
}));
export const SocialScheduledPostDeleteWireV1Schema = lazyZodSchema(() => z.strictObject({ expectedRevision: revision }));
export const SocialScheduledPostDeleteResultWireV1Schema = lazyZodSchema(() => z.strictObject({ ok: z.literal(true) }));
export const SocialScheduledPostRowWireV1Schema = lazyZodSchema(() => z.strictObject({ value: z.json(), revision }));
export const SocialScheduledPostListWireV1Schema = lazyZodSchema(() => z.strictObject({
  rows: z.array(SocialScheduledPostRowWireV1Schema), nextAfterId: z.optional(id),
}));
export const SocialScheduledPostErrorWireV1Schema = lazyZodSchema(() => z.strictObject({ error: id }));

export const SocialScheduledPostActionIdV1Schema = lazyZodSchema(() => z.enum(SOCIAL_SCHEDULED_POST_ACTION_IDS_V1));
export type SocialScheduledPostActionIdV1 = z.infer<typeof SocialScheduledPostActionIdV1Schema>;

export const SocialScheduledPostActionInputSchemasV1 = {
  'growth.social.post.create': lazyZodSchema(() => z.strictObject({
    scheduledPostId: id, siteId: id, teamId: z.nullable(id), cloudDisclosureAccepted: z.literal(true),
  })),
  'growth.social.post.get': lazyZodSchema(() => z.strictObject({ scheduledPostId: id })),
  'growth.social.post.list': lazyZodSchema(() => z.strictObject({ take: z.optional(SocialScheduledPostPageSizeV1Schema), afterId: z.optional(id) })),
  'growth.social.post.put': lazyZodSchema(() => z.strictObject({ scheduledPostId: id, expectedRevision: revision })),
  'growth.social.post.delete': lazyZodSchema(() => z.strictObject({ scheduledPostId: id, expectedRevision: revision })),
} as const;

const saved = lazyZodSchema(() => z.strictObject({ scheduledPostId: id, revision }));
export const SocialScheduledPostActionOutputSchemasV1 = {
  'growth.social.post.create': saved,
  'growth.social.post.get': lazyZodSchema(() => z.union([
    z.strictObject({ found: z.literal(true), revision }),
    z.strictObject({ found: z.literal(false) }),
  ])),
  'growth.social.post.list': lazyZodSchema(() => z.strictObject({ count: z.number().check(z.int(), z.nonnegative()), nextAfterId: z.optional(id) })),
  'growth.social.post.put': saved,
  'growth.social.post.delete': lazyZodSchema(() => z.strictObject({ ok: z.literal(true) })),
} as const;
