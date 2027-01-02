import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { ReviewArtifactBodyV1Schema, ReviewArtifactHeaderV1Schema, ReviewMetadataV1Schema } from './reviewArtifactV1.js';
import { ReviewHandoverFactV1Schema } from './reviewHumanV1.js';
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
import { projectReviewHeadCurrentnessV1 } from './reviewPublicationEvidence.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { scmComparisonSourceMatches, type ScmComparisonSource } from '../scm/comparison.js';
import { readScmHostingRepositoryIdentity } from '../scm/hostingRepositoryIdentity.js';
import { resolveLegacyScmHostingProviderId, type ScmPullRequestSummary } from '../scm/pullRequests.js';

const id = z.string().check(z.minLength(1));
const ordinal = z.number().check(z.int(), z.minimum(1));
const timestamp = z.number().check(z.int(), z.minimum(0));

export const REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1 = 50;

const ReviewRoundEvidenceAddressV1Schema = z.strictObject({ reviewId: id, roundOrdinal: ordinal });
export type ReviewRoundEvidenceAddressV1 = z.infer<typeof ReviewRoundEvidenceAddressV1Schema>;
export const reviewRoundEvidenceKeyV1 = ({ reviewId, roundOrdinal }: ReviewRoundEvidenceAddressV1): string =>
  JSON.stringify([reviewId, roundOrdinal]);

const ReviewRoundEvidenceFactsV1Schema = z.strictObject({
  roundOrdinal: ordinal,
  requiredRepliesSettled: z.boolean(),
  changesRequested: z.boolean(),
  /** Null when a saved resolution has no proven association with this round. */
  hasOpenFinding: z.nullable(z.boolean()),
  /** Whether this round reported a finding. Omitted when attribution is unknown. */
  hasFinding: z.optional(z.boolean()),
});
export type ReviewRoundEvidenceFactsV1 = z.infer<typeof ReviewRoundEvidenceFactsV1Schema>;

const ReviewRoundEvidenceReadV1Schema = z.strictObject({
  rounds: z.array(ReviewRoundEvidenceFactsV1Schema),
  contentArtifact: z.optional(ArtifactHttpReadV1Schema),
});

export type ReviewEvidenceRoundV1 = Pick<z.infer<typeof ReviewArtifactBodyV1Schema>['rounds'][number],
  'ordinal' | 'comparisonId' | 'comparisonCapture' | 'reviewedHead' | 'subjectCoverage' | 'state' | 'reviewerOutcomes'>;
type CheckedReviewEvidence = Readonly<{
  outcome: Exclude<ReviewEvidenceRoundV1['state'], 'running'>;
  coverage: Readonly<{ filesRead: number; totalFiles: number }> | null;
  reviewerOutcomes: ReviewEvidenceRoundV1['reviewerOutcomes'];
}>;
export type ReviewResultEvidenceV1 = ReviewRoundEvidenceAddressV1 & (
  Readonly<{ kind: 'no_access' | 'unknown' | 'reported' }>
  | (Readonly<{ kind: 'checked' | 'verified' | 'changed' }> & CheckedReviewEvidence)
);
export type ReviewComparisonSubjectV1 = Readonly<{
  comparisonId?: string;
  source: ScmComparisonSource;
  local?: Readonly<{ machineId: string; cwd: string }>;
}>;

/** Opened by the caller's Artifact codec. Missing pages or unavailable content never supply a review verdict. */
export function projectReviewResultEvidenceV1(input: Readonly<{
  address: ReviewRoundEvidenceAddressV1;
  record: Readonly<{ reviewId: string; rounds: readonly ReviewEvidenceRoundV1[] }> | null;
  admitted: boolean;
  facts?: ReviewRoundEvidenceFactsV1 | undefined;
  subject?: ReviewComparisonSubjectV1;
  observedPullRequest?: ScmPullRequestSummary;
  /** A checked round alone does not establish that it still matches the subject. */
  requireCurrentSubject?: true;
}>): ReviewResultEvidenceV1 {
  const { address, record, facts } = input;
  if (!input.admitted) return { ...address, kind: 'no_access' };
  const round = record?.reviewId === address.reviewId ? record.rounds.find(({ ordinal }) => ordinal === address.roundOrdinal) : undefined;
  if (!round) return { ...address, kind: 'unknown' };
  const coverage = round.subjectCoverage && 'filesRead' in round.subjectCoverage ? round.subjectCoverage : undefined;
  const capture = round.comparisonCapture;
  const source = capture?.input.source;
  const observation = input.observedPullRequest;
  let subject = input.subject;
  if (observation && source?.kind === 'pullRequest') {
    const identity = readScmHostingRepositoryIdentity(observation.provider);
    const providerId = resolveLegacyScmHostingProviderId(source.locator.providerId) ?? source.locator.providerId;
    if (identity && observation.number && observation.headSha && providerId === observation.provider.id) {
      // The public GitHub and Bitbucket source locators have an implicit deployment.
      const publicDeployment = identity.kind === 'github' && identity.deployment === 'https://github.com'
        || identity.kind === 'bitbucket' && identity.deployment === 'https://bitbucket.org';
      const repository = publicDeployment && !source.locator.repository.includes('://')
        ? identity.repository : `${identity.deployment}/${identity.repository}`;
      subject = { source: { kind: 'pullRequest', locator: { providerId: source.locator.providerId,
        repository, number: observation.number, headOid: observation.headSha } } };
    }
  }
  if (input.requireCurrentSubject && !subject) return { ...address, kind: 'unknown' };
  let matches = false;
  let changed = false;
  if (subject) {
    if (!source || !round.comparisonId || source.kind !== subject.source.kind) return { ...address, kind: 'unknown' };
    if (source.kind === 'pullRequest') {
      const current = subject.source;
      const { providerId, repository, number } = source.locator;
      if (current.kind !== 'pullRequest'
          || !scmComparisonSourceMatches({ kind: 'pullRequest', locator: { providerId, repository, number } }, current)) {
        return { ...address, kind: 'unknown' };
      }
      const currentness = projectReviewHeadCurrentnessV1(round.reviewedHead, current.locator.headOid);
      if (currentness === 'unknown') return { ...address, kind: 'unknown' };
      changed = currentness === 'changed';
    } else {
      if (!subject.comparisonId || !subject.local || !capture || capture.target.machineId !== subject.local.machineId
          || capture.input.cwd !== subject.local.cwd || !scmComparisonSourceMatches(source, subject.source)) {
        return { ...address, kind: 'unknown' };
      }
      changed = round.comparisonId !== subject.comparisonId;
    }
    matches = !changed;
  }
  if (round.state === 'running') return { ...address, kind: 'reported' };
  const checked = { ...address, outcome: round.state, reviewerOutcomes: round.reviewerOutcomes,
    coverage: coverage ? { filesRead: coverage.filesRead, totalFiles: coverage.totalFiles } : null };
  if (changed) return { ...checked, kind: 'changed' };
  if (matches && round.state === 'completed' && coverage?.scope === 'whole' && coverage.independent
      && coverage.filesRead === coverage.totalFiles
      && facts?.roundOrdinal === address.roundOrdinal && facts.requiredRepliesSettled
      && !facts.changesRequested && facts.hasOpenFinding === false) {
    return { ...checked, kind: 'verified' };
  }
  return { ...checked, kind: 'checked' };
}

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
  /** True reads the listed round. Addresses read only selected rounds of Reviews admitted to this page. */
  includeRoundEvidence: z.optional(z.union([z.literal(true), z.array(ReviewRoundEvidenceAddressV1Schema).check(z.minLength(1))])),
  limit: z._default(ordinal, REVIEW_LIST_PAGE_LIMIT_DEFAULT_V1),
  cursor: z.optional(id),
  spaceId: z.optional(id),
  spaceMembershipMode: z.optional(ResourceSpaceMembershipV1Schema.shape.mode),
});
export type ReviewListRequestV1 = z.infer<typeof ReviewListRequestV1Schema>;

export const REVIEW_LIST_ROUND_EVIDENCE_QUERY_V1 = 'includeRoundEvidence';
export const ReviewListHttpBodyV1Schema = z.strictObject({
  ...ReviewListRequestV1Schema.shape,
  includeRoundEvidence: z.optional(z.array(ReviewRoundEvidenceAddressV1Schema).check(z.minLength(1))),
});

export const ReviewTaskLinkV1Schema = z.strictObject({
  currentRoundOrdinal: ReviewMetadataV1Schema.shape.currentRoundOrdinal,
  owningTask: ReviewMetadataV1Schema.shape.owningTask,
  owningTaskRefusal: z.optional(z.enum(['task_not_found', 'task_content_unavailable', 'team_authentication_required'])),
});
export type ReviewTaskLinkV1 = z.infer<typeof ReviewTaskLinkV1Schema>;

export const ReviewListItemV1Schema = z.strictObject({
  ...ReviewMetadataV1Schema.shape,
  ...ReviewTaskLinkV1Schema.shape,
  handover: z.optional(ReviewHandoverFactV1Schema),
  reviewId: id,
  createdAt: timestamp,
  updatedAt: timestamp,
  counts: z.strictObject({
    total: timestamp,
    // Includes findings marked fixed before the latest round found them again.
    needsDecision: timestamp,
    findingsBySeverity: z.optional(ReviewFindingSeverityCountsSchema),
    blockingCount: z.optional(timestamp),
  }),
});
export type ReviewListItemV1 = z.infer<typeof ReviewListItemV1Schema>;
export const ReviewListResponseV1Schema = createAnswerReadSchema(z.strictObject({
  items: z.array(z.strictObject({
    ...ReviewListItemV1Schema.shape, needsYou: ReviewNeedsYouV1Schema,
    /** A later round's own Workflow run; `workflowRunId` stays the one that created the Review. */
    currentRoundWorkflowRunId: z.optional(id),
    roundEvidence: z.optional(ReviewRoundEvidenceReadV1Schema),
  })),
  cursor: z.nullable(id),
}));
export type ReviewListResponseV1 = z.infer<typeof ReviewListResponseV1Schema>;

export const REVIEW_GET_FINDINGS_HTTP_PROJECTION_V1 = 'application/vnd.happier.review-findings.v1+json';
export const REVIEW_GET_ROUND_EVIDENCE_QUERY_V1 = REVIEW_LIST_ROUND_EVIDENCE_QUERY_V1;
export const REVIEW_GET_CONTENT_ARTIFACT_QUERY_V1 = 'includeContentArtifact';
export const REVIEW_GET_HEADER_ARTIFACT_QUERY_V1 = 'includeHeaderArtifact';
export const REVIEW_GET_KNOWN_CONTENT_ARTIFACT_TAG_QUERY_V1 = 'knownContentArtifactTag';
export const ReviewContentArtifactTagV1Schema = z.string().check(z.regex(/^[a-f0-9]{64}$/));

/** The admitted header includes the current body revision, content key envelope and caller's access. */
export function computeReviewContentArtifactTagV1(
  { body: _body, sharedWithOthers: _sharedWithOthers, ...header }: Omit<ArtifactHttpReadV1, 'body'> & { body?: string },
): string {
  return computeCanonicalDomainSeparatedHexDigest('happier.review.content-artifact.v1', [createCanonicalJsonSigningInput(header)]);
}
export const ReviewGetHttpBodyV1Schema = z.strictObject({
  reviewId: id,
  roundOrdinal: z.optional(ordinal),
});
export const ReviewGetRequestV1Schema = z.extend(ReviewGetHttpBodyV1Schema, {
  includeRoundEvidence: z.optional(z.literal(true)),
  includeContentArtifact: z.optional(z.literal(true)),
  includeHeaderArtifact: z.optional(z.literal(true)),
  knownContentArtifactTag: z.optional(ReviewContentArtifactTagV1Schema),
});
export type ReviewGetRequestV1 = z.infer<typeof ReviewGetRequestV1Schema>;
const ReviewGetHeaderV1Schema = z.pick(ReviewArtifactHeaderV1Schema, { title: true, requestedBy: true });
export const ReviewGetResponseV1Schema = z.strictObject({
  review: ReviewListItemV1Schema,
  human: ReviewHumanStateV1Schema,
  roundFacts: z.optional(ReviewRoundEvidenceFactsV1Schema),
  contentArtifact: z.optional(ArtifactHttpReadV1Schema),
  contentArtifactUnchanged: z.optional(z.literal(true)),
  reviewHeader: z.optional(z.nullable(ReviewGetHeaderV1Schema)),
  /** Opened on the computer that created the Review, carried only inside the sealed Action reply. */
  reviewContent: z.optional(ReviewArtifactBodyV1Schema),
  /** Omitted when unavailable; an empty array means the readable Review has no findings. */
  reviewFindings: z.optional(z.array(ReviewFindingContentSchema)),
});
export const ReviewGetHttpResponseV1Schema = z.strictObject({
  review: ReviewGetResponseV1Schema.shape.review,
  human: ReviewGetResponseV1Schema.shape.human,
  roundFacts: ReviewGetResponseV1Schema.shape.roundFacts,
  contentArtifact: ReviewGetResponseV1Schema.shape.contentArtifact,
  contentArtifactUnchanged: ReviewGetResponseV1Schema.shape.contentArtifactUnchanged,
  reviewFindings: ReviewGetResponseV1Schema.shape.reviewFindings,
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
