import { exactAnswerPart, createAnswerReadSchema } from '../json/storedReadSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { HomeAuditListResultV1Schema } from '../home/governance/audit.js';
import { LEGACY_RUN_WHEN_MANUAL_MIGRATION_V1 } from '../workflows/workflowValidationIssueV1.js';
import { CommunityIndexSlugV1Schema, CommunityIndexVersionV1Schema } from './communityIndexAssetAddressV1.js';
import { CommunityIndexCreatorProfileV1Schema } from './communityIndexCreatorProfileV1.js';
import { CommunityIndexIndexedTextV1Schema as indexedText, CommunityIndexListingDetailsV1Schema } from './communityIndexListingMetadataV1.js';
import { RegistryAssetMediaTypeV1Schema } from './registryAssetPackV1.js';
import { RegistryItemPayloadV1Schema, RegistryItemSummaryV1Schema, RegistryItemV1Schema } from './registryItemsV1.js';
import { COMMUNITY_INDEX_HTTP_PATH_V1, RegistryKindV1Schema } from './registrySourcesV1.js';

export { COMMUNITY_INDEX_HTTP_PATH_V1, CommunityIndexSlugV1Schema, CommunityIndexVersionV1Schema };
export const COMMUNITY_INDEX_PUBLISHER_CREDENTIAL_HTTP_PATH_V1 = '/v1/account-directory/community-index/publisher-credential';
export const COMMUNITY_INDEX_PUBLISHER_PREVIEW_HTTP_PATH_V1 = `${COMMUNITY_INDEX_HTTP_PATH_V1}/publisher-preview`;
export const COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1 = `${COMMUNITY_INDEX_HTTP_PATH_V1}/listings/updates`;

const nonemptyText = z.string().check(z.trim(), z.minLength(1));
const count = z.number().check(z.int(), z.nonnegative());
const publicReportKinds = ['abuse', 'malware', 'impersonation'] as const;
export const COMMUNITY_INDEX_PRESENT_USER_REPORT_KINDS_V1 = [...publicReportKinds, 'copyright_dmca'] as const;
export const CommunityIndexSlugParamsV1Schema = z.strictObject({ slug: CommunityIndexSlugV1Schema });
export const CommunityIndexVersionParamsV1Schema = z.strictObject({ slug: CommunityIndexSlugV1Schema, version: CommunityIndexVersionV1Schema });
export const CommunityIndexCreatorParamsV1Schema = z.strictObject({ accountId: indexedText });
export const CommunityIndexReportParamsV1Schema = z.strictObject({ reportId: indexedText });

export const COMMUNITY_INDEX_LISTING_MEDIA_HTTP_ROUTE_V1 = `${COMMUNITY_INDEX_HTTP_PATH_V1}/listings/:slug/assets/:key`;
export const communityIndexListingMediaHttpPathV1 = (slug: string, key: string): string =>
  COMMUNITY_INDEX_LISTING_MEDIA_HTTP_ROUTE_V1.replace(':slug', encodeURIComponent(slug)).replace(':key', encodeURIComponent(key));

export const CommunityIndexGalleryKeyV1Schema = z.string().check(z.regex(/^[a-f0-9]{64}$/u));
export const CommunityIndexListingMediaParamsV1Schema = z.strictObject({ slug: CommunityIndexSlugV1Schema, key: CommunityIndexGalleryKeyV1Schema });
export const CommunityIndexGalleryMediaV1Schema = z.strictObject({
  key: CommunityIndexGalleryKeyV1Schema,
  mediaType: z.union([RegistryAssetMediaTypeV1Schema, z.literal('image/gif')]),
  contentBase64: z.string().check(z.minLength(1), z.base64()),
});
export type CommunityIndexGalleryMediaV1 = z.infer<typeof CommunityIndexGalleryMediaV1Schema>;
/** A gallery without an explicit cover uses its first selected image. */
export function resolveCommunityIndexGalleryCoverV1(cover: string | null, firstKey: string | undefined): string | null {
  return cover ?? firstKey ?? null;
}

const galleryUpload = z.optional(z.array(CommunityIndexGalleryMediaV1Schema));

const listingMetadata = {
  title: indexedText,
  summary: z.string(),
  ...CommunityIndexListingDetailsV1Schema.shape,
  galleryKeys: z.array(indexedText),
  cover: z.nullable(indexedText),
  category: z.nullable(indexedText),
  license: indexedText,
  publisherByline: indexedText,
};

const communityIndexListingStatus = z.enum(['live', 'restricted', 'withdrawn']);

export const CommunityIndexPublisherPreviewQueryV1Schema = z.strictObject({ slug: z.optional(CommunityIndexSlugV1Schema) });
export const CommunityIndexMineQueryV1Schema = lazyZodSchema(() => z.object({
  ...CommunityIndexPublisherPreviewQueryV1Schema.shape, gallery: z.optional(z.literal('1')),
}));
export const CommunityIndexPublisherPreviewV1Schema = z.union([
  z.strictObject({ publicByline: z.nullable(z.string()) }),
  z.strictObject({ listing: z.strictObject({
    title: listingMetadata.title,
    summary: listingMetadata.summary,
    license: listingMetadata.license,
    publisherByline: listingMetadata.publisherByline,
    status: z.optional(communityIndexListingStatus),
    expectedWorkflowVersion: z.optional(CommunityIndexVersionV1Schema),
  }) }),
]);

export const CommunityIndexVersionInputV1Schema = lazyZodSchema(() => z.strictObject({
  version: CommunityIndexVersionV1Schema,
  changelog: z.optional(nonemptyText),
  payload: RegistryItemPayloadV1Schema,
}));
export type CommunityIndexVersionInputV1 = z.infer<typeof CommunityIndexVersionInputV1Schema>;

export const CommunityIndexRepublishInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...CommunityIndexVersionInputV1Schema.shape,
  expectedWorkflowVersion: z.optional(CommunityIndexVersionV1Schema),
}));
export type CommunityIndexRepublishInputV1 = z.infer<typeof CommunityIndexRepublishInputV1Schema>;

export const CommunityIndexPublishInputV1Schema = lazyZodSchema(() => z.strictObject({
  slug: CommunityIndexSlugV1Schema,
  kind: RegistryKindV1Schema,
  ...listingMetadata,
  galleryMedia: galleryUpload,
  ...CommunityIndexVersionInputV1Schema.shape,
}));
export type CommunityIndexPublishInputV1 = z.infer<typeof CommunityIndexPublishInputV1Schema>;
export const CommunityIndexMetadataPatchV1Schema = lazyZodSchema(() => {
  const fields = z.partial(z.strictObject(listingMetadata)).shape;
  return z.strictObject({
    ...fields,
    galleryMedia: galleryUpload,
    // The ordered gallery returned by the listing read used to prepare a replacement.
    expectedGalleryKeys: z.optional(listingMetadata.galleryKeys),
  }).check(z.refine(({ expectedGalleryKeys: _base, ...patch }) => Object.keys(patch).length > 0, 'Specify listing metadata to change'));
});
export type CommunityIndexMetadataPatchV1 = z.infer<typeof CommunityIndexMetadataPatchV1Schema>;

export const CommunityIndexVersionSummaryV1Schema = z.strictObject({
  version: CommunityIndexVersionV1Schema, changelog: z.nullable(z.string()), createdAt: count,
});
const communityIndexListingV1Fields = () => ({
  status: z.literal('live'), summary: RegistryItemSummaryV1Schema, markdownDescription: CommunityIndexListingDetailsV1Schema.shape.markdownDescription,
  galleryKeys: z.array(z.string()), cover: z.nullable(z.string()), creatorAccountId: z.nullable(z.string()),
  versions: z.array(CommunityIndexVersionSummaryV1Schema),
});
export { CommunityIndexCreatorProfileV1Schema, type CommunityIndexCreatorProfileV1 } from './communityIndexCreatorProfileV1.js';
export { CommunityIndexListingDetailsV1Schema } from './communityIndexListingMetadataV1.js';
export const CommunityIndexListingReadQueryV1Schema = z.strictObject({
  creatorProfile: z.optional(z.literal('1')),
  listingDetails: z.optional(z.literal('1')),
  workflowPreview: z.optional(z.literal('1')),
});
/** Original V1 detail representation remains closed for existing catalog clients. */
export const CommunityIndexListingV1Schema = lazyZodSchema(() => z.strictObject(communityIndexListingV1Fields()));
export const CommunityIndexListingWithCreatorProfileV1Schema = lazyZodSchema(() => z.strictObject({
  ...communityIndexListingV1Fields(),
  creatorProfile: CommunityIndexCreatorProfileV1Schema,
}));
/** The opt-in detail route also accepts the original shape from servers that do not implement the query. */
export const CommunityIndexListingReadV1Schema = createAnswerReadSchema(z.union([
  CommunityIndexListingV1Schema,
  CommunityIndexListingWithCreatorProfileV1Schema,
  lazyZodSchema(() => z.strictObject({
    ...communityIndexListingV1Fields(),
    tags: z.optional(CommunityIndexListingDetailsV1Schema.shape.tags),
    creatorProfile: z.optional(CommunityIndexCreatorProfileV1Schema),
    workflowPreview: z.optional(z.array(z.strictObject({
      nodeId: z.string(), parentNodeId: z.nullable(z.string()), label: z.string(),
    }))),
  })),
]));
export const CommunityIndexRestrictedV1Schema = z.strictObject({ status: z.literal('restricted'), reason: z.string() });
export const CommunityIndexNotFoundV1Schema = z.strictObject({ status: z.literal('not_found') });
export const CommunityIndexListingUpdatesInputV1Schema = z.strictObject({ slugs: z.array(CommunityIndexSlugV1Schema) });
export const CommunityIndexListingUpdatesV1Schema = z.strictObject({ listings: z.array(z.discriminatedUnion('status', [
  z.strictObject({ ...CommunityIndexSlugParamsV1Schema.shape, status: z.literal('live'), kind: RegistryKindV1Schema, version: CommunityIndexVersionV1Schema }),
  z.strictObject({ ...CommunityIndexSlugParamsV1Schema.shape, ...CommunityIndexRestrictedV1Schema.shape }),
  z.strictObject({ ...CommunityIndexSlugParamsV1Schema.shape, ...CommunityIndexNotFoundV1Schema.shape }),
])) });
export type CommunityIndexListingUpdatesV1 = z.infer<typeof CommunityIndexListingUpdatesV1Schema>;
export const CommunityIndexPublisherListingV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string(), slug: CommunityIndexSlugV1Schema, kind: RegistryKindV1Schema,
  status: communityIndexListingStatus, restrictionReason: z.nullable(z.string()),
  ...listingMetadata,
  versions: z.array(CommunityIndexVersionSummaryV1Schema), reportCount: count,
  restrictedGallery: z.optional(z.array(CommunityIndexGalleryMediaV1Schema)),
}));
export const CommunityIndexMineV1Schema = lazyZodSchema(() => z.strictObject({ listings: z.array(CommunityIndexPublisherListingV1Schema) }));

export const CommunityIndexPublicReportInputV1Schema = z.strictObject({
  kind: z.enum(publicReportKinds), details: nonemptyText,
});
export const CommunityIndexReportDetailsInputV1Schema = z.strictObject({ details: nonemptyText });
export const CommunityIndexPresentUserReportInputV1Schema = z.strictObject({
  ...CommunityIndexReportDetailsInputV1Schema.shape,
  kind: z.enum(COMMUNITY_INDEX_PRESENT_USER_REPORT_KINDS_V1),
});
export const CommunityIndexReportKindV1Schema = z.enum([...COMMUNITY_INDEX_PRESENT_USER_REPORT_KINDS_V1, 'appeal_counter_notice']);
export const CommunityIndexReportV1Schema = z.strictObject({
  id: z.string(), slug: CommunityIndexSlugV1Schema,
  /** Empty once the listing's words are purged. */
  title: z.optional(z.string()),
  kind: CommunityIndexReportKindV1Schema, details: z.string(),
  status: z.enum(['open', 'triaged', 'resolved', 'dismissed']), createdAt: count,
  listingOperation: z.optional(z.nullable(z.enum(['restrict', 'restore']))),
});
export const CommunityIndexReviewedPublicationV1Schema = z.strictObject({
  version: CommunityIndexVersionV1Schema,
  publisherByline: listingMetadata.publisherByline,
});
export type CommunityIndexReviewedPublicationV1 = z.infer<typeof CommunityIndexReviewedPublicationV1Schema>;
export const CommunityIndexReportsQueryV1Schema = z.strictObject({
  reportId: z.optional(indexedText),
  slug: z.optional(CommunityIndexSlugV1Schema),
  compareVersion: z.optional(CommunityIndexVersionV1Schema),
}).check(z.refine(query => query.slug === undefined
  ? query.compareVersion === undefined || query.reportId !== undefined
  : query.reportId === undefined && query.compareVersion === undefined));

export const CommunityIndexReportedListingV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string(),
  status: z.enum(['live', 'restricted', 'withdrawn', 'erased', 'purged']),
  preview: z.nullable(RegistryItemV1Schema),
  /** The listing's pictures as they are now, with their bytes: a restricted listing's have no public address. */
  gallery: z.optional(z.array(CommunityIndexGalleryMediaV1Schema)),
  comparison: z.nullable(RegistryItemV1Schema),
  versions: z.array(CommunityIndexVersionSummaryV1Schema),
  history: HomeAuditListResultV1Schema,
}));
export const CommunityIndexReportsV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  reports: z.array(CommunityIndexReportV1Schema),
  listing: z.optional(CommunityIndexReportedListingV1Schema),
  reviewedPublication: z.optional(CommunityIndexReviewedPublicationV1Schema),
})));
export const CommunityIndexModerateInputV1Schema = z.strictObject({ reason: nonemptyText });
export const CommunityIndexVerificationGrantInputV1Schema = z.strictObject({
  ...CommunityIndexModerateInputV1Schema.shape,
  reviewedPublication: CommunityIndexReviewedPublicationV1Schema,
});
export const CommunityIndexPurgeInputV1Schema = z.strictObject({
  ...CommunityIndexModerateInputV1Schema.shape,
  version: z.optional(CommunityIndexVersionV1Schema),
});
export const CommunityIndexReportReceiptV1Schema = createAnswerReadSchema(z.strictObject({ id: z.string() }));
export const CommunityIndexAdoptionReceiptV1Schema = z.strictObject({ recorded: z.boolean() });
export const CommunityIndexListingUpdateReceiptV1Schema = CommunityIndexSlugParamsV1Schema;
export const CommunityIndexPublishReceiptV1Schema = CommunityIndexVersionParamsV1Schema;
export const CommunityIndexRepublishReceiptV1Schema = z.strictObject({
  ...CommunityIndexVersionParamsV1Schema.shape, status: z.enum(['live', 'restricted']),
});
export type CommunityIndexRepublishReceiptV1 = z.infer<typeof CommunityIndexRepublishReceiptV1Schema>;
/** The signed-in viewer's own current engagement; never part of the public catalog/read cache. */
export const CommunityIndexEngagementV1Schema = z.strictObject({ liked: z.boolean(), following: z.boolean() });
export type CommunityIndexEngagementV1 = z.infer<typeof CommunityIndexEngagementV1Schema>;
export const CommunityIndexLikeInputV1Schema = z.strictObject({ liked: z.boolean() });
export const CommunityIndexFollowInputV1Schema = z.strictObject({ following: z.boolean() });
export const CommunityIndexModerationReceiptV1Schema = z.strictObject({ ok: z.literal(true) });
export const CommunityIndexActionErrorV1Schema = createAnswerReadSchema(z.strictObject({ error: z.enum([
  'community_index_not_found', 'not_found', 'invalid_payload', 'slug_taken', LEGACY_RUN_WHEN_MANUAL_MIGRATION_V1,
  'version_exists', 'byline_changed', 'listing_unavailable', 'unknown_gallery_key', 'gallery_changed', 'community_index_publication_changed',
]) }));
export const CommunityIndexFollowingV1Schema = lazyZodSchema(() => z.strictObject({ listings: z.array(RegistryItemSummaryV1Schema) }));
export const CommunityIndexPublisherCredentialV1Schema = exactAnswerPart(z.strictObject({ token: z.string() }));
