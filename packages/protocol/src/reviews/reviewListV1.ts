import { z } from '../zodRuntimePolicy.js';
import { ReviewArtifactBodyV1Schema, ReviewArtifactHeaderV1Schema, ReviewMetadataV1Schema } from './reviewArtifactV1.js';
import { ReviewFindingSeverityCountsSchema } from './reviewFindingClassification.js';
import { ReviewListFilterV1Schema } from './reviewListFilterV1.js';
import { ResourceSpaceMembershipV1Schema } from '../collections/spaces/resourceSpaceMembershipV1.js';
import { ReviewCommentAppearanceInputV1Schema } from './comments/v1.js';
import { ReviewHumanStateV1Schema, ReviewNeedsYouV1Schema } from './reviewHumanV1.js';
import { ArtifactHttpHeaderReadV1Schema, ArtifactHttpReadV1Schema, type ArtifactHttpReadV1 } from '../artifacts/artifactAccessV1.js';
import { computeCanonicalDomainSeparatedHexDigest } from '../crypto/canonicalDigest.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { ReviewCommentOperationErrorCodeV1Schema } from './comments/actions.js';
import { ReviewFindingContentSchema } from './ReviewFinding.js';
import { lazyZodSchema } from '../lazyZodSchema.js';

const id = z.string().check(z.minLength(1));
const ordinal = z.number().check(z.int(), z.minimum(1));
const timestamp = z.number().check(z.int(), z.minimum(0));

export const REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1 = 50;

export const ReviewCommentReadErrorV1Schema = lazyZodSchema(() => z.strictObject({
  error: ReviewCommentOperationErrorCodeV1Schema,
  message: z.optional(z.string()),
}));

/** Structural selection only. Sealed title/content search stays within demanded results. */
export const ReviewListRequestV1Schema = z.strictObject({
  ...ReviewListFilterV1Schema.shape,
  /** Intersect with sourceSessionId when both selectors are present. */
  sourceSessionIds: z.optional(z.array(ReviewListFilterV1Schema.shape.sourceSessionId._zod.def.innerType).check(z.minLength(1))),
  scope: z.optional(z.enum(['myWork', 'needsYou'])),
  reviewIds: z.optional(z.array(id).check(z.minLength(1))),
  limit: z._default(ordinal, REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1),
  cursor: z.optional(id),
  spaceId: z.optional(id),
  spaceMembershipMode: z.optional(ResourceSpaceMembershipV1Schema.shape.mode),
});
export type ReviewListRequestV1 = z.infer<typeof ReviewListRequestV1Schema>;

export const ReviewListItemV1Schema = z.strictObject({
  ...ReviewMetadataV1Schema.shape,
  reviewId: id,
  createdAt: timestamp,
  updatedAt: timestamp,
  counts: z.strictObject({
    total: timestamp, needsDecision: timestamp,
    findingsBySeverity: z.optional(ReviewFindingSeverityCountsSchema),
    blockingCount: z.optional(timestamp),
  }),
});
export type ReviewListItemV1 = z.infer<typeof ReviewListItemV1Schema>;
export const ReviewListResponseV1Schema = z.strictObject({
  items: z.array(z.strictObject({
    ...ReviewListItemV1Schema.shape, needsYou: ReviewNeedsYouV1Schema,
    /** A later round's own Workflow run; `workflowRunId` stays the one that created the Review. */
    currentRoundWorkflowRunId: z.optional(id),
  })),
  cursor: z.nullable(id),
});
export type ReviewListResponseV1 = z.infer<typeof ReviewListResponseV1Schema>;

export const REVIEW_GET_CONTENT_ARTIFACT_QUERY_V1 = 'includeContentArtifact';
export const REVIEW_GET_HEADER_ARTIFACT_QUERY_V1 = 'includeHeaderArtifact';
export const REVIEW_GET_KNOWN_CONTENT_ARTIFACT_TAG_QUERY_V1 = 'knownContentArtifactTag';
export const ReviewContentArtifactTagV1Schema = z.string().check(z.regex(/^[a-f0-9]{64}$/));

/** The admitted header includes the current body revision, content key envelope and caller's access. */
export function computeReviewContentArtifactTagV1(
  { body: _body, ...header }: Omit<ArtifactHttpReadV1, 'body'> & { body?: string },
): string {
  return computeCanonicalDomainSeparatedHexDigest('happier.review.content-artifact.v1', [createCanonicalJsonSigningInput(header)]);
}
export const ReviewGetHttpBodyV1Schema = z.strictObject({ reviewId: id });
export const ReviewGetRequestV1Schema = z.extend(ReviewGetHttpBodyV1Schema, {
  includeContentArtifact: z.optional(z.literal(true)),
  includeHeaderArtifact: z.optional(z.literal(true)),
  knownContentArtifactTag: z.optional(ReviewContentArtifactTagV1Schema),
});
export type ReviewGetRequestV1 = z.infer<typeof ReviewGetRequestV1Schema>;
const ReviewGetHeaderV1Schema = z.pick(ReviewArtifactHeaderV1Schema, { title: true, requestedBy: true });
export const ReviewGetResponseV1Schema = z.strictObject({
  review: ReviewListItemV1Schema,
  human: ReviewHumanStateV1Schema,
  contentArtifact: z.optional(ArtifactHttpReadV1Schema),
  contentArtifactUnchanged: z.optional(z.literal(true)),
  reviewHeader: z.optional(z.nullable(ReviewGetHeaderV1Schema)),
  /** Opened on the computer that created the Review, carried only inside the sealed Action reply. */
  reviewContent: z.optional(ReviewArtifactBodyV1Schema),
  reviewFindings: z.optional(z.array(ReviewFindingContentSchema)),
});
export const ReviewGetHttpResponseV1Schema = z.strictObject({
  review: ReviewGetResponseV1Schema.shape.review,
  human: ReviewGetResponseV1Schema.shape.human,
  contentArtifact: ReviewGetResponseV1Schema.shape.contentArtifact,
  contentArtifactUnchanged: ReviewGetResponseV1Schema.shape.contentArtifactUnchanged,
  headerArtifact: z.optional(z.nullable(ArtifactHttpHeaderReadV1Schema)),
});
export type ReviewGetHttpResponseV1 = z.infer<typeof ReviewGetHttpResponseV1Schema>;
export type ReviewGetResponseV1 = z.infer<typeof ReviewGetResponseV1Schema>;

/** Transport hands the admitted envelope to the host's Artifact opener before exposing Review facts. */
export async function openReviewGetHeaderV1(result: unknown, open: (
  header: NonNullable<ReviewGetHttpResponseV1['headerArtifact']>,
) => Promise<Readonly<Record<string, unknown>> | null>): Promise<unknown> {
  if (!result || typeof result !== 'object' || !('headerArtifact' in result)) return result;
  const { headerArtifact, ...detail } = ReviewGetHttpResponseV1Schema.parse(result);
  if (!headerArtifact) return { ...detail, reviewHeader: null };
  const raw = await open(headerArtifact);
  if (!raw) return { ...detail, reviewHeader: null };
  const title = typeof raw.title === 'string' ? raw.title : 'Review';
  const header = ReviewGetHeaderV1Schema.safeParse({ title, requestedBy: raw.requestedBy });
  return { ...detail, reviewHeader: header.success ? header.data : { title } };
}

export const ReviewWorkflowHistoryRequestV1Schema = z.strictObject({ workflowId: id, reviewId: id });
export type ReviewWorkflowHistoryRequestV1 = z.infer<typeof ReviewWorkflowHistoryRequestV1Schema>;
export const ReviewWorkflowHistoryResponseV1Schema = z.strictObject({
  previousReviewId: z.nullable(id),
  items: z.array(z.strictObject({
    findingIdentity: id,
    priorReviewCount: timestamp,
    priorRunCount: timestamp,
    firstObservedAt: timestamp,
    inCurrentReview: z.boolean(),
    inPreviousReview: z.boolean(),
    currentAppearances: z.array(ReviewCommentAppearanceInputV1Schema),
    previousAppearances: z.array(ReviewCommentAppearanceInputV1Schema),
    newSincePrevious: z.nullable(z.boolean()),
    openReviewCount: timestamp,
    /** The latest earlier Review where this finding still waits for a decision, and its comment there. */
    latestOpen: z.optional(z.strictObject({ reviewId: id, commentId: id, createdAt: timestamp })),
  })),
});
export type ReviewWorkflowHistoryResponseV1 = z.infer<typeof ReviewWorkflowHistoryResponseV1Schema>;
export const ReviewSeenBeforeRequestV1Schema = z.strictObject({ reviewId: id, findingIdentity: id });
export type ReviewSeenBeforeRequestV1 = z.infer<typeof ReviewSeenBeforeRequestV1Schema>;
export const ReviewSeenBeforeResponseV1Schema = z.strictObject({
  matches: z.array(z.strictObject({ reviewId: id, commentId: id, createdAt: timestamp })),
});
export type ReviewSeenBeforeResponseV1 = z.infer<typeof ReviewSeenBeforeResponseV1Schema>;
export const ReviewHistoryRequestV1Schema = z.union([ReviewWorkflowHistoryRequestV1Schema, ReviewSeenBeforeRequestV1Schema]);
export type ReviewHistoryRequestV1 = z.infer<typeof ReviewHistoryRequestV1Schema>;
export const ReviewHistoryResponseV1Schema = z.union([ReviewWorkflowHistoryResponseV1Schema, ReviewSeenBeforeResponseV1Schema]);
export type ReviewHistoryResponseV1 = z.infer<typeof ReviewHistoryResponseV1Schema>;
