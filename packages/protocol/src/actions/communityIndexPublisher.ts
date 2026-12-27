import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import {
  CommunityIndexMetadataPatchV1Schema, CommunityIndexPublishInputV1Schema,
  CommunityIndexRepublishInputV1Schema, CommunityIndexReportDetailsInputV1Schema,
  CommunityIndexMineQueryV1Schema, CommunityIndexPublisherPreviewQueryV1Schema, CommunityIndexSlugParamsV1Schema,
  CommunityIndexCreatorParamsV1Schema, CommunityIndexFollowInputV1Schema, CommunityIndexLikeInputV1Schema,
} from '../registries/communityIndexV1.js';

/** Host routing only. The selected Account Service's credential owner admits the exact saved target. */
export const CommunityIndexPublisherDestinationV1Schema = z.strictObject({
  kind: z.literal('account_service'),
  endpoint: z.string().check(z.trim(), z.minLength(1)),
  serverIdentityId: z.string().check(z.trim(), z.minLength(1)),
  accountId: z.string().check(z.trim(), z.minLength(1)),
});
export type CommunityIndexPublisherDestinationV1 = z.infer<typeof CommunityIndexPublisherDestinationV1Schema>;
const destination = z.optional(CommunityIndexPublisherDestinationV1Schema);

export const CommunityIndexPublishActionInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...CommunityIndexPublishInputV1Schema.shape, destination,
}));
export const CommunityIndexRepublishActionInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...CommunityIndexSlugParamsV1Schema.shape, ...CommunityIndexRepublishInputV1Schema.shape, destination,
}));
export const CommunityIndexMetadataActionInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...CommunityIndexSlugParamsV1Schema.shape, ...CommunityIndexMetadataPatchV1Schema.shape, destination,
}).check(z.refine(({ slug: _slug, destination: _destination, ...patch }) => CommunityIndexMetadataPatchV1Schema.safeParse(patch).success)));
export const CommunityIndexListingActionInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...CommunityIndexSlugParamsV1Schema.shape, destination,
}));
export const CommunityIndexLikeActionInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...CommunityIndexSlugParamsV1Schema.shape, ...CommunityIndexLikeInputV1Schema.shape, destination,
}));
export const CommunityIndexFollowActionInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...CommunityIndexCreatorParamsV1Schema.shape, ...CommunityIndexFollowInputV1Schema.shape, destination,
}));
export const CommunityIndexFollowingActionInputV1Schema = lazyZodSchema(() => z.strictObject({ destination }));
export const CommunityIndexMineActionInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...CommunityIndexMineQueryV1Schema.shape, destination,
}));
/** The publisher preview takes the optional slug and the connected Index. */
export const CommunityIndexPublisherReadActionInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...CommunityIndexPublisherPreviewQueryV1Schema.shape, destination,
}));
export const CommunityIndexAppealActionInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...CommunityIndexSlugParamsV1Schema.shape, ...CommunityIndexReportDetailsInputV1Schema.shape, destination,
}));

/** Invocation inputs have already crossed their Action schema before this host routing projection. */
export function splitCommunityIndexPublisherRequestV1(input: unknown) {
  if (!input || typeof input !== 'object' || !('destination' in input) || input.destination === undefined) return undefined;
  const { destination, ...payload } = input;
  return { destination: CommunityIndexPublisherDestinationV1Schema.parse(destination), payload };
}
