import { lazyZodSchema } from '../lazyZodSchema.js';
import { ScmRevisionRangeV1Schema } from '../scm/comparison.js';
import { z } from '../zodRuntimePolicy.js';
import { ReviewCommentPublicationVerdictV1Schema } from './comments/actions.js';
import type { ReviewCommentSnapshotV1, ReviewCommentV1 } from './comments/v1.js';
import { ReviewFindingSeveritySchema } from './reviewFindingClassification.js';
import { ReviewQualityAggregationV1Schema } from './reviewQualityAggregationV1.js';
import { projectReviewHeadCurrentnessV1 } from './reviewPublicationEvidence.js';

const roundOrdinal = z.number().check(z.int(), z.positive());
const identifier = z.string().check(z.minLength(1));
const verdictKind = ReviewCommentPublicationVerdictV1Schema.shape.kind;
const fullVerdicts: readonly z.infer<typeof verdictKind>[] = Object.freeze(['comment', 'approve', 'requestChanges']);
const rangeVerdicts: typeof fullVerdicts = Object.freeze(['comment']);

export const ReviewPublicationPreviewInputV1Schema = lazyZodSchema(() => z.strictObject({
  reviewId: identifier,
  roundOrdinal,
  headRevision: identifier,
  pullRequestUrl: z.url(),
  commentIds: z.array(identifier),
  verdict: z.optional(ReviewCommentPublicationVerdictV1Schema),
  includeWalkthrough: z._default(z.boolean(), true),
}));

export const ReviewPublicationPreviewOutputV1Schema = lazyZodSchema(() => z.strictObject({
  status: z.literal('current'),
  roundOrdinal,
  reviewedHead: identifier,
  supportedVerdicts: z.array(verdictKind),
  commentIds: z.array(identifier),
  findings: z.array(z.strictObject({ title: z.string(), severity: ReviewFindingSeveritySchema, happierCommentId: identifier })),
  range: z.optional(ScmRevisionRangeV1Schema),
  quality: z.optional(z.strictObject({
    aggregation: ReviewQualityAggregationV1Schema,
    score: z.number(),
    reviewers: z.array(z.strictObject({ displayName: z.optional(z.string()), score: z.number() })),
  })),
  walkthrough: z.optional(z.array(z.strictObject({ title: z.string(), explanationMarkdown: z.string() }))),
  summary: z.optional(z.strictObject({
    headingMarkdown: z.string(), headRevision: identifier, bodyMarkdown: z.string(), footerMarkdown: z.string(),
    walkthrough: z.nullable(z.strictObject({ title: z.string(), markdown: z.string() })),
  })),
}));

export function readReviewPublicationVerdictKindsV1(range: unknown): typeof fullVerdicts {
  return range === undefined ? fullVerdicts : rangeVerdicts;
}

/** The latest round of this commit, or of any commit without one, can advance the PR's original admitted Review binding. */
export function selectReviewPublicationRoundV1<T extends Readonly<{ ordinal: number; reviewedHead?: string }>>(
  rounds: readonly T[], firstOrdinal: number, reviewedHead?: string,
): T | undefined {
  let selected: T | undefined;
  for (const round of rounds) {
    if (round.ordinal >= firstOrdinal && round.reviewedHead !== undefined
      && (reviewedHead === undefined || projectReviewHeadCurrentnessV1(round.reviewedHead, reviewedHead) === 'current')
      && (selected === undefined || round.ordinal > selected.ordinal)) selected = round;
  }
  return selected;
}

export type ReviewPublicationCommentV1 = Omit<ReviewCommentV1, 'body' | 'snapshot'> & Readonly<{
  body: string;
  snapshot: ReviewCommentSnapshotV1;
}>;

type PublicationEntry = Readonly<{ kind: 'pullRequest'; url?: string }> | Readonly<{ kind: 'issue'; id: string }>;

/** What a person can still publish: every finding they neither ignored nor resolved. Only `proposed` ones start checked. */
export const REVIEW_PUBLICATION_COMMENT_STATES_V1 = [
  'proposed', 'open', 'delegated', 'pending_review',
] as const satisfies readonly ReviewCommentV1['state'][];
const PUBLISHABLE_STATES: ReadonlySet<ReviewCommentV1['state']> = new Set(REVIEW_PUBLICATION_COMMENT_STATES_V1);

/** Only canonical comments that are still publishable, with readable content, can appear in the addressed entry's preview. */
export function isReviewPublicationCommentForEntryV1(
  comment: ReviewCommentV1, entry: PublicationEntry,
): comment is ReviewPublicationCommentV1 {
  return PUBLISHABLE_STATES.has(comment.state) && typeof comment.body === 'string' && comment.body.trim().length > 0
    && typeof comment.snapshot === 'object' && comment.snapshot !== null && 'kind' in comment.snapshot
    && Boolean(comment.linkedRefs?.some(ref => entry.kind === 'pullRequest'
      ? ref.kind === 'pullRequest' && ref.url === entry.url
      : ref.kind === 'issue' && ref.id === entry.id));
}
