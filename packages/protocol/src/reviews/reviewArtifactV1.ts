import { z } from '../zodRuntimePolicy.js';
import { readActionErrorCodeV1 } from '../actions/actionErrorClassV1.js';
import { ActionActorV1Schema, type ActionActorV1 } from '../actions/actionActorV1.js';
import { ARTIFACT_VIEW_ONLY_V1, type ArtifactCallerAccessV1 } from '../artifacts/artifactAccessV1.js';
import { hasResourceAccessLevelV1 } from '../teams/resourceGrantAccessV1.js';
import { createActionExecuteFailureError, type ActionExecuteFailure } from '../actions/actionExecutionResult.js';
import { ReviewTryItComparisonLinkV1Schema, type ReviewTryItComparisonAddressV1, type ReviewTryItComparisonLinkV1 } from './reviewTryItV1.js';
import { REVIEW_ARTIFACT_KIND_V1 } from '../artifacts/artifactKindV1.js';
import type { ArtifactOwnerV1 } from '../artifacts/artifactOwnerV1.js';
import { ArtifactProjectSourceV1Schema, nameArtifactProjectSourceV1 } from '../artifacts/artifactProjectSourceV1.js';
import {
  projectReviewReviewerOutcomeV1,
  projectReviewRoundOutcomeV1,
  ReviewQualityV1Schema,
  ReviewQuestionSummaryV1Schema,
  ReviewReviewerOutcomeV1Schema,
  type ReviewQualityAggregationV1,
  type ReviewReviewerOutcomeV1,
  type ReviewQuestionSummaryV1,
} from './reviewPublicationEvidence.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { SessionRuntimeFailureCauseV1Schema, SessionRuntimeIssueSourceV1Schema } from '../sessions/control/runtimeIssueV1.js';
import { agentRoutingIdAddressesContributionIdentityV1, parseQualifiedPluginContributionKey } from '../plugins/contributionIdentity.js';
import { ExternalActionTargetV1Schema } from '../actions/externalActionTargetV1.js';
import { ScmComparisonCaptureInputSchema } from '../scm/diffSummary.js';
import { ReviewEngineIdSchema, type ReviewEngineId } from './reviewKindsV1.js';
import type { ReviewRoundBindingV1 } from './reviewRoundAddressV1.js';
import { TaskResourceAddressV1Schema } from '../todos/taskResourceAddressV1.js';
import { normalizeReviewTryItStepAddressV1, projectReviewTryItExpectationsV1, projectReviewTryItRetryV1, reviewTryItExpectationKeyV1,
  type ReviewTryItReportV1, type ReviewTryItRetryV1 } from './reviewTryItV1.js';
export { ReviewRoundBindingV1Schema } from './reviewRoundAddressV1.js';
export type { ReviewRoundBindingV1 } from './reviewRoundAddressV1.js';
export { REVIEW_ARTIFACT_KIND_V1 } from '../artifacts/artifactKindV1.js';

import { ReviewDocumentSubjectV1Schema, ReviewRoundStateV1Schema, ReviewSourceKindV1Schema, ReviewSubjectKindV1Schema } from './reviewKindsV1.js';
import type { ReviewDocumentSubjectV1, ReviewRoundStateV1, ReviewSourceKindV1, ReviewSubjectKindV1 } from './reviewKindsV1.js';
export {
  ReviewRoundStateV1Schema, ReviewSourceKindV1Schema, ReviewSubjectKindV1ProtocolSchema, ReviewSubjectKindV1Schema,
  type ReviewRoundStateV1, type ReviewSourceKindV1, type ReviewSubjectKindV1,
} from './reviewKindsV1.js';
/** The original SCM address, sealed with the round; opening it never captures current code. */
export const ReviewRoundComparisonCaptureV1Schema = lazyZodSchema(() => z.strictObject({
  target: ExternalActionTargetV1Schema._zod.def.options[0],
  input: z.safeExtend(ScmComparisonCaptureInputSchema, {
    comparisonId: z.nonoptional(ScmComparisonCaptureInputSchema.shape.comparisonId),
    source: z.nonoptional(ScmComparisonCaptureInputSchema.shape.source),
    projection: z.optional(z.never()),
  }),
}));
export type ReviewRoundComparisonCaptureV1 = z.infer<typeof ReviewRoundComparisonCaptureV1Schema>;
export const ReviewRunReferenceV1Schema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('execution'), runId: z.string(), machineId: z.string(), sessionId: z.optional(z.string()) }),
  z.strictObject({ kind: z.literal('workflow'), runId: z.string() }),
]);
export type ReviewRunReferenceV1 = z.infer<typeof ReviewRunReferenceV1Schema>;
export const ReviewMetadataV1Schema = z.strictObject({
  projectSourceId: z.nullable(z.string()), workflowId: z.nullable(z.string()),
  subjectKind: ReviewSubjectKindV1Schema, sourceKind: ReviewSourceKindV1Schema,
  state: ReviewRoundStateV1Schema, currentRoundOrdinal: z.number().check(z.int(), z.minimum(1)),
  startedAt: z.number(), finishedAt: z.nullable(z.number()),
  /** The Workflow run that created this Review; later rounds keep it, like workflowId. */
  workflowRunId: z.optional(z.nullable(z.string())),
  /** The Session whose changes the current round reviews; the server records that Session's
   * message seq at round start, so later turns are not covered by this round. */
  sourceSessionId: z.optional(z.nullable(z.string())),
  sourceSessionSeq: z.optional(z.nullable(z.number().check(z.int(), z.minimum(0)))),
  /** Address only. Opening a missing Task never gates the Review read. */
  owningTask: z.optional(z.nullable(TaskResourceAddressV1Schema)),
});
export type ReviewMetadataV1 = z.infer<typeof ReviewMetadataV1Schema>;

/** Immutable, server-readable routing facts for a Review AccountChange. */
const ReviewChangeScopeV1Schema = z.strictObject({
  v: z.literal(1),
  ...z.pick(ReviewMetadataV1Schema, { projectSourceId: true, workflowId: true }).shape,
});
export type ReviewChangeScopeV1 = z.infer<typeof ReviewChangeScopeV1Schema>;

export function readReviewChangeScopeV1(hint: unknown): ReviewChangeScopeV1 | undefined {
  if (!hint || typeof hint !== 'object' || !('reviewScope' in hint)) return undefined;
  const parsed = ReviewChangeScopeV1Schema.safeParse(hint.reviewScope);
  return parsed.success ? parsed.data : undefined;
}
export const ReviewRoundSettlementMetadataV1Schema = z.strictObject({
  currentRoundOrdinal: z.number().check(z.int(), z.minimum(1)),
  state: z.enum(['completed', 'partial', 'failed', 'cancelled']), finishedAt: z.number(),
});
const { workflowRunId: _workflowRunId, sourceSessionId: _sourceSessionId, sourceSessionSeq: _sourceSessionSeq,
  owningTask: _owningTask,
  ...reviewRoundStartIdentityShape } = ReviewMetadataV1Schema.shape;
/** The writer names the run and source Session; only the server reads the Session's position. */
const reviewRoundStartShape = { ...reviewRoundStartIdentityShape,
  workflowRunId: z.optional(z.string().check(z.minLength(1))),
  composedWorkflowRunId: z.optional(z.string().check(z.minLength(1))),
  sourceSessionId: z.optional(z.string().check(z.minLength(1))),
  originRunId: z.optional(z.string().check(z.trim(), z.minLength(1))) };
const reviewRoundRunningShape = { ...reviewRoundStartShape, state: z.literal('running'), finishedAt: z.null() };
const reviewRoundCompletedShape = { ...reviewRoundStartShape, state: z.literal('completed'), finishedAt: z.number() };
export const ReviewRoundStartMetadataV1Schema = z.union([
  z.strictObject(reviewRoundRunningShape),
  z.strictObject(reviewRoundCompletedShape),
]);
export type ReviewRoundStartMetadataV1 = z.infer<typeof ReviewRoundStartMetadataV1Schema>;
/** A Task address is admitted on creation and retained across subsequent rounds. */
export const ReviewCreateMetadataV1Schema = z.union([
  z.strictObject({ ...reviewRoundRunningShape, owningTask: z.optional(TaskResourceAddressV1Schema) }),
  z.strictObject({ ...reviewRoundCompletedShape, owningTask: z.optional(TaskResourceAddressV1Schema) }),
]);
export type ReviewCreateMetadataV1 = z.infer<typeof ReviewCreateMetadataV1Schema>;
/** Explicit non-content mutation projection; settlement cannot overwrite source identity. */
export const ReviewMetadataWriteV1Schema = z.union([ReviewRoundStartMetadataV1Schema, ReviewRoundSettlementMetadataV1Schema]);
export type ReviewMetadataWriteV1 = z.infer<typeof ReviewMetadataWriteV1Schema>;
export const ReviewArtifactHeaderV1Schema = z.strictObject({ kind: z.literal(REVIEW_ARTIFACT_KIND_V1), v: z.literal(1),
  reviewId: z.string(), title: z.string(), requestedBy: z.optional(ActionActorV1Schema),
  // Only the subject's kind goes in the sealed header. Branch names and commit IDs stay in the round.
  comparisonSubjectKind: z.optional(z.enum(['branch', 'commit'])),
  implementationRunIds: z.optional(z.array(z.string().check(z.minLength(1)))),
  /** On an encrypted Account the Project's people get this Review's key, as far as the Home lets them read it. */
  projectSource: z.optional(ArtifactProjectSourceV1Schema) });
const ReviewRoundReviewerQualityV1Schema = lazyZodSchema(() => z.strictObject({
  reviewerId: z.string().check(z.minLength(1)),
  displayName: z.optional(z.string().check(z.minLength(1))), ...ReviewQualityV1Schema.shape,
}));
const ReviewerAgentIdSchema = z.string().check(z.refine(value => parseQualifiedPluginContributionKey(value) !== null));
/** One admitted reviewer's settled result. Canonical once written; older rounds have none and read as aggregate only. */
export const ReviewRoundReviewerOutcomeV1Schema = lazyZodSchema(() => z.strictObject({
  reviewerId: z.string().check(z.minLength(1)),
  displayName: z.optional(z.string().check(z.minLength(1))),
  agentId: z.optional(ReviewerAgentIdSchema),
  engineId: z.optional(ReviewEngineIdSchema),
  outcome: z.enum(['completed', 'partial', 'failed', 'cancelled']),
  runId: z.optional(z.string().check(z.minLength(1))),
  startedAt: z.optional(z.number().check(z.int(), z.nonnegative())),
  finishedAt: z.optional(z.number().check(z.int(), z.nonnegative())),
  /** Why a reviewer did not complete, projected from its own receipt's existing run failure facts. */
  reason: z.optional(z.strictObject({
    run: ReviewReviewerOutcomeV1Schema.shape.outcome,
    errorCode: ReviewReviewerOutcomeV1Schema.shape.errorCode,
    error: ReviewReviewerOutcomeV1Schema.shape.error,
    requestId: ReviewReviewerOutcomeV1Schema.shape.requestId,
    failureCause: ReviewReviewerOutcomeV1Schema.shape.failureCause,
    details: ReviewReviewerOutcomeV1Schema.shape.details,
    effectAttempted: ReviewReviewerOutcomeV1Schema.shape.effectAttempted,
    // The issue's typed cause and HTTP status, without native text.
    runtimeIssue: z.optional(z.strictObject({ source: SessionRuntimeIssueSourceV1Schema, code: z.string().check(z.minLength(1)),
      failureCause: z.optional(z.strictObject({ phase: SessionRuntimeFailureCauseV1Schema.shape.phase,
        failureReason: SessionRuntimeFailureCauseV1Schema.shape.failureReason, httpStatus: SessionRuntimeFailureCauseV1Schema.shape.httpStatus })) })),
    reviewOutcome: ReviewReviewerOutcomeV1Schema.shape.reviewOutcome,
    materialization: z.optional(z.enum(['partial', 'failed'])),
  })),
  /** What this reviewer tried in the running app, when it was a tester. */
  tryIt: ReviewReviewerOutcomeV1Schema.shape.tryIt,
}));
export type ReviewRoundReviewerOutcomeV1 = z.infer<typeof ReviewRoundReviewerOutcomeV1Schema>;
// Capturing the comparison establishes its size before any reviewer reads it.
const ReviewCapturedCoverageV1Schema = z.strictObject({
  totalFiles: z.number().check(z.int(), z.nonnegative()),
  lineChanges: z.optional(z.strictObject({
    additions: z.number().check(z.int(), z.nonnegative()),
    deletions: z.number().check(z.int(), z.nonnegative()),
  })),
});
const ReviewSubjectCoverageV1Schema = z.union([
  z.strictObject({
    ...ReviewCapturedCoverageV1Schema.shape,
    filesRead: z.number().check(z.int(), z.nonnegative()),
    scope: z.enum(['whole', 'partial']),
    independent: z.boolean(),
  }).check(z.refine(({ filesRead, totalFiles, scope }) => filesRead <= totalFiles
    && (scope !== 'whole' || filesRead === totalFiles))),
  ReviewCapturedCoverageV1Schema,
]);

const ReviewTaskReturnBindingV1Schema = z.strictObject({
  task: TaskResourceAddressV1Schema,
  version: z.number().check(z.int(), z.nonnegative()),
});
export type ReviewTaskReturnBindingV1 = z.infer<typeof ReviewTaskReturnBindingV1Schema>;

export const ReviewArtifactBodyV1Schema = z.strictObject({ v: z.literal(1), rounds: z.array(z.strictObject({
  subject: z.optional(ReviewDocumentSubjectV1Schema),
  ordinal: z.number().check(z.int(), z.minimum(1)), comparisonId: z.optional(z.string()),
  comparisonCapture: z.optional(ReviewRoundComparisonCaptureV1Schema),
  reviewedHead: z.optional(z.string().check(z.minLength(1))),
  taskReturn: z.optional(ReviewTaskReturnBindingV1Schema),
  subjectCoverage: z.optional(ReviewSubjectCoverageV1Schema),
  state: ReviewRoundStateV1Schema, startedAt: z.number(), finishedAt: z.nullable(z.number()),
  reviewerIds: z.array(z.string()), runs: z.array(ReviewRunReferenceV1Schema),
  partialTranscriptReviewerIds: z.optional(z.array(z.string())),
  /** The reviewers that try the running app; absent when the round has none. */
  tryItReviewerIds: z.optional(z.array(z.string())),
  reviewerDisplayNames: z.optional(z.record(z.string(), z.string().check(z.minLength(1)))),
  reviewerAgentIds: z.optional(z.record(z.string(), ReviewerAgentIdSchema)),
  reviewerEngineIds: z.optional(z.record(z.string(), ReviewEngineIdSchema)),
  reviewerQuality: z.optional(z.array(ReviewRoundReviewerQualityV1Schema)),
  medianQualityScore: z.optional(z.number().check(z.minimum(1), z.maximum(5))),
  reviewerOutcomes: z.optional(z.array(ReviewRoundReviewerOutcomeV1Schema)),
  reviewerQuestionSummaries: z.optional(z.array(lazyZodSchema(() => z.strictObject({
    reviewerId: z.string().check(z.minLength(1)), ...ReviewQuestionSummaryV1Schema.shape,
  })))),
  summary: z.optional(z.string()),
})) });
export type ReviewArtifactBodyV1 = z.infer<typeof ReviewArtifactBodyV1Schema>;
export type ReviewArtifactV1 = Readonly<z.infer<typeof ReviewArtifactHeaderV1Schema> & ReviewArtifactBodyV1>;

export function readLatestReviewRoundForWorkflowV1(review: ReviewArtifactV1 | null | undefined,
  workflowRunId: string): ReviewArtifactV1['rounds'][number] | undefined {
  if (!review) return undefined;
  for (let index = review.rounds.length - 1; index >= 0; index -= 1) {
    const round = review.rounds[index];
    if (round?.runs.some(run => run.kind === 'workflow' && run.runId === workflowRunId)) return round;
  }
  return undefined;
}

/** A Workflow reference records the round's source. Executable reviewers and their Runs determine how it repeats. */
export function isPersonOnlyReviewRoundV1(round: Pick<ReviewArtifactBodyV1['rounds'][number], 'reviewerIds' | 'runs'>): boolean {
  return round.reviewerIds.length === 0 && round.runs.every(run => run.kind === 'workflow');
}

export type ReviewRoundEngineRosterV1 = Pick<ReviewArtifactBodyV1['rounds'][number], 'ordinal' | 'reviewerEngineIds' | 'reviewerAgentIds'>;
/** The engine that held a reviewer slot in one round, else its Agent. Another round can fill the slot anew; older rounds recorded neither. */
export function readReviewRoundReviewerEngineV1(rounds: readonly ReviewRoundEngineRosterV1[] | undefined, roundOrdinal: number,
  reviewerId: string): string | undefined {
  const round = rounds?.find(item => item.ordinal === roundOrdinal);
  return round?.reviewerEngineIds?.[reviewerId] ?? round?.reviewerAgentIds?.[reviewerId];
}
/** One engine can be recorded by its short id or by its Agent's full identity. */
export function isSameReviewEngineV1(left: string, right: string): boolean {
  if (left === right) return true;
  const [leftAgent, rightAgent] = [parseQualifiedPluginContributionKey(left), parseQualifiedPluginContributionKey(right)];
  return Boolean(leftAgent && agentRoutingIdAddressesContributionIdentityV1(right, leftAgent)
    || rightAgent && agentRoutingIdAddressesContributionIdentityV1(left, rightAgent));
}

export function readReviewRoundRangeV1(round: Pick<ReviewArtifactV1['rounds'][number], 'comparisonCapture'> | undefined) {
  const source = round?.comparisonCapture?.input.source;
  return source?.kind === 'revisionRange' ? source : undefined;
}
export type ReviewRoundReviewerQualityV1 = z.infer<typeof ReviewRoundReviewerQualityV1Schema>;
export type ReviewRoundQualityV1 = Readonly<{
  aggregation: ReviewQualityAggregationV1;
  score: number;
  reviewers: readonly ReviewRoundReviewerQualityV1[];
}>;

export function projectReviewRoundQualityV1(
  round: ReviewArtifactV1['rounds'][number] | undefined, aggregation: ReviewQualityAggregationV1,
): ReviewRoundQualityV1 | null {
  return describeReviewRoundQualityV1(round, aggregation).quality;
}

export type ReviewRoundQualityUnavailableReasonV1 = Exclude<ReviewRoundStateV1, 'completed'> | 'no_scores' | 'no_round';

export function describeReviewRoundQualityV1(
  round: ReviewArtifactV1['rounds'][number] | undefined, aggregation: ReviewQualityAggregationV1,
): Readonly<{ quality: ReviewRoundQualityV1 | null; unavailableReason: ReviewRoundQualityUnavailableReasonV1 | null;
  reviewers: readonly ReviewRoundReviewerQualityV1[] }> {
  const reviewers = round?.reviewerQuality ?? [];
  if (!round) return { quality: null, unavailableReason: 'no_round', reviewers };
  if (round.state !== 'completed') return { quality: null, unavailableReason: round.state, reviewers };
  if (reviewers.length === 0) return { quality: null, unavailableReason: 'no_scores', reviewers };
  const score = aggregation === 'lowest'
    ? reviewers.reduce((lowest, reviewer) => Math.min(lowest, reviewer.score), reviewers[0]!.score)
    : round.medianQualityScore ?? medianReviewerScore(reviewers);
  return { quality: { aggregation, score, reviewers }, unavailableReason: null, reviewers };
}

function medianReviewerScore(reviewers: readonly ReviewRoundReviewerQualityV1[]): number {
  const scores = reviewers.map(reviewer => reviewer.score).sort((left, right) => left - right);
  const midpoint = Math.floor(scores.length / 2);
  return scores.length % 2 === 0 ? (scores[midpoint - 1]! + scores[midpoint]!) / 2 : scores[midpoint]!;
}

type Revision = Readonly<{ headerVersion: number; bodyVersion: number }>;
type Opened = Readonly<{ artifactId: string; header: Readonly<Record<string, unknown>>; body: unknown; revision: Revision;
  access?: ArtifactCallerAccessV1; update?: ReviewArtifactTransportV1['update'] }>;
/** Internal mutation result; only reviewRound crosses an Action or Workflow boundary. */
export type ReviewRecordStartResultV1 = Readonly<{ reviewRound: ReviewRoundBindingV1;
  retryFromRuns?: Readonly<Record<string, string>>;
  tryItRetry?: ReviewTryItRetryV1;
  updateHandle: Opened & Readonly<{ body: string; reviewMetadata: ReviewRoundStartMetadataV1 }> }>;
export type ReviewWorkflowLinkV1 = Readonly<{
  artifactId: string;
  expectedRevision: Revision;
  reviewMetadata: ReviewRoundStartMetadataV1 & Readonly<{ workflowRunId: string }>;
  signal?: AbortSignal;
}>;
export type ReviewWorkflowLinkResultV1 = Readonly<{ ok: true } | { ok: false; errorCode: string }> | 'unsupported';
export interface ReviewArtifactTransportV1 {
  read(artifactId: string, options?: Readonly<{ signal?: AbortSignal }>): Promise<Opened | null>;
  /** One bounded read/transform/CAS operation reuses its admitted resource and Account mode. */
  withUpdate?<T>(artifactId: string, operation: (row: Opened | null, update: ReviewArtifactTransportV1['update']) => Promise<T>,
    options?: Readonly<{ signal?: AbortSignal }>): Promise<T>;
  create(input: Readonly<{ artifactId: string; header: Readonly<Record<string, unknown>>; body: string; reviewMetadata: ReviewCreateMetadataV1; signal?: AbortSignal }>): Promise<Opened>;
  /** Older Homes reject the metadata-only form before applying an effect. */
  linkWorkflowRun?(input: ReviewWorkflowLinkV1): Promise<ReviewWorkflowLinkResultV1>;
  update(input: Readonly<{ artifactId: string; expectedRevision: Revision; header: Readonly<Record<string, unknown>>; body: string; reviewMetadata?: ReviewMetadataWriteV1; signal?: AbortSignal }>): Promise<Readonly<
    { ok: true; revision: Revision } | { ok: false; errorCode: string; failureCause?: ActionExecuteFailure['failureCause'] }>>;
}
export type ReviewRoundStartV1 = Readonly<{ reviewId: string; title: string; subjectKind: ReviewSubjectKindV1;
  requestedBy?: ActionActorV1; subject?: ReviewDocumentSubjectV1; owningTask?: ReviewCreateMetadataV1['owningTask'];
  sourceKind: ReviewSourceKindV1; projectSourceId?: string; projectOwner?: ArtifactOwnerV1;
  workflowId?: string; workflowRunId?: string; comparisonId?: string;
  /** The composed round can run in a child of the source Workflow. */
  roundWorkflowRunId?: string;
  comparisonCapture?: ReviewRoundComparisonCaptureV1; sourceSessionId?: string; originRunId?: string; reviewedHead?: string;
  taskReturn?: ReviewTaskReturnBindingV1;
  subjectCoverage?: z.infer<typeof ReviewCapturedCoverageV1Schema>;
  reviewerIds: readonly string[]; reviewerDisplayNames?: Readonly<Record<string, string>>;
  reviewerAgentIds?: Readonly<Record<string, string>>; reviewerEngineIds?: Readonly<Record<string, ReviewEngineId>>;
  startedAt: number; initialState?: 'running' | 'completed'; newRound?: boolean;
  partialTranscriptReviewerIds?: readonly string[];
  tryItReviewerIds?: readonly string[];
  summary?: string;
  replayOfRoundOrdinal?: number;
  replayWorkflowRunId?: string; retryReviewerOutcomes?: true; retryFailedTryIt?: true; signal?: AbortSignal }>;
export type ReviewRoundSettlementV1 = Readonly<ReviewRoundBindingV1 & {
  outcome: Exclude<ReviewRoundStateV1, 'running'>; finishedAt: number; runs: readonly ReviewRunReferenceV1[];
  /** Reserved composed Workflow whose launch was never attempted. */
  unlaunchedWorkflowRunId?: string;
  /** Only start-admission cleanup carries the original completed creation revision. */
  updateHandle?: ReviewRecordStartResultV1['updateHandle'];
  reviewerOutcomes?: readonly ReviewReviewerOutcomeV1[];
  summary?: string; signal?: AbortSignal }>;
export type ReviewRecordPortV1 = ReturnType<typeof createReviewRecordPortV1>;

/** Opens one Review Artifact row (header + sealed body) into its record; every reader uses this one decoder. */
export function openReviewArtifactV1(row: Omit<Opened, 'revision'>): ReviewArtifactV1 {
  const header = createStoredReadSchema(ReviewArtifactHeaderV1Schema).parse(row.header);
  if (header.reviewId !== row.artifactId || typeof row.body !== 'string') refused('artifact_content_unavailable');
  return { ...header, ...ReviewArtifactBodyV1Schema.parse(JSON.parse(row.body)) };
}
/** Whether an opened private header is this Review's own; its key may leave the device only then. */
export function isReviewArtifactHeaderV1(header: unknown, reviewId: string): boolean {
  const parsed = createStoredReadSchema(ReviewArtifactHeaderV1Schema).safeParse(header);
  return parsed.success && parsed.data.reviewId === reviewId;
}
function content(record: ReviewArtifactV1) {
  const { rounds, ...header } = record;
  return { header, body: JSON.stringify({ v: 1, rounds }) };
}
/** The Session whose changes a captured comparison reviews: its Session selector, else the capturing Session. */
export function resolveReviewSourceSessionIdV1(capture: ReviewRoundComparisonCaptureV1 | undefined): string | undefined {
  const source = capture?.input.source;
  if ((source?.kind === 'session' || source?.kind === 'turnCheckpoint') && source.sessionId) return source.sessionId;
  return capture?.input.sessionId;
}
function reviewRoundStartMetadata(input: Omit<ReviewRoundStartV1, 'title'>, ordinal: number): ReviewRoundStartMetadataV1 {
  const sourceSessionId = resolveReviewSourceSessionIdV1(input.comparisonCapture) ?? input.sourceSessionId;
  return { projectSourceId: input.projectSourceId ?? null,
        workflowId: input.workflowId ?? null, subjectKind: input.subjectKind, sourceKind: input.sourceKind,
        ...(input.initialState === 'completed' ? { state: 'completed', finishedAt: input.startedAt } as const
          : { state: 'running', finishedAt: null } as const),
        currentRoundOrdinal: ordinal, startedAt: input.startedAt,
        ...(input.workflowRunId ? { workflowRunId: input.workflowRunId } : {}),
        ...(sourceSessionId ? { sourceSessionId } : {}) };
}
export function selectReviewReviewerFailureReceiptV1(own: readonly ReviewReviewerOutcomeV1[]): ReviewReviewerOutcomeV1 | undefined {
  return own.find(item => item.outcome !== 'completed'
    || item.reviewOutcome !== 'complete' || item.materialization?.kind !== 'complete') ?? own[0];
}

function refuseTryItRetry(): never {
  throw createActionExecuteFailureError({ ok: false, errorCode: 'review_reviewer_retry_unavailable', error: 'review_reviewer_retry_unavailable' });
}

function readFailedTryItRound(reviewId: string, source: ReviewArtifactV1['rounds'][number] | undefined, roster: readonly string[]) {
  if (!source || source.state === 'running') return refuseTryItRetry();
  const retry: ReviewTryItRetryV1 = {};
  const carried: ReviewRoundReviewerOutcomeV1[] = [];
  const outcomes = (source.reviewerOutcomes ?? []).filter(({ reviewerId }) => roster.includes(reviewerId));
  const selected = projectReviewTryItRetryV1(outcomes.flatMap(({ tryIt }) => tryIt ? [tryIt] : []));
  for (const { reviewerId, displayName, agentId, engineId, outcome, tryIt } of outcomes) {
    if (!tryIt) continue;
    const failed = selected.get(tryIt) ?? [];
    const retried = new Set(failed.map(reviewTryItExpectationKeyV1));
    if (failed.length) retry[reviewerId] = [...failed];
    const steps = projectReviewTryItExpectationsV1(tryIt).filter(group => !retried.has(group.key))
      .flatMap(group => group.all.map(step => ({ ...step, carriedFrom: step.carriedFrom ?? {
        reviewId, roundOrdinal: source.ordinal, reviewerId, ...normalizeReviewTryItStepAddressV1(step),
      } })));
    const scenarioIds = new Set(steps.map(step => step.scenarioId));
    const scenarios = tryIt.scenarios.filter(scenario => scenario.reason !== undefined || scenarioIds.has(scenario.scenarioId));
    if (!scenarios.length && !steps.length) continue;
    const recordingIds = new Set(steps.flatMap(step => step.moments.map(moment => moment.recordingId)));
    const { sourceTurn: _sourceTurn, sourceTurnsByTarget: _sourceTurnsByTarget, comparison: _comparison, ...report } = tryIt;
    carried.push({ reviewerId, displayName, agentId, engineId, outcome, tryIt: {
      ...report, steps, recordings: report.recordings.filter(recording => recordingIds.has(recording.recordingId)),
      scenarios,
    } });
  }
  if (Object.keys(retry).length === 0) return refuseTryItRetry();
  return { retry, carried };
}

function mergeRetriedTryItReport(carried: ReviewTryItReportV1 | undefined, current: ReviewTryItReportV1 | undefined) {
  const steps = carried?.steps.filter(step => step.carriedFrom) ?? [];
  if (!carried || (!steps.length && !carried.scenarios.some(scenario => scenario.reason !== undefined))) return current;
  if (!current) return { ...carried, steps };
  const recordings = new Set(steps.flatMap(step => step.moments.map(moment => moment.recordingId)));
  const scenarios = new Map(carried.scenarios.map(scenario => [scenario.scenarioId, scenario]));
  for (const scenario of current.scenarios) {
    if (scenarios.get(scenario.scenarioId)?.reason === undefined) scenarios.set(scenario.scenarioId, scenario);
  }
  const targets = new Map([...carried.targets, ...current.targets].map(target => [target.targetId, target]));
  const appOrigin = current.appOrigin ?? carried.appOrigin;
  return { ...current, ...(appOrigin ? { appOrigin } : {}), steps: [...steps, ...current.steps], scenarios: [...scenarios.values()], targets: [...targets.values()],
    recordings: [...current.recordings, ...carried.recordings.filter(recording => recordings.has(recording.recordingId))] };
}

/** Join only the evidence retained by the Session assigned to a size. Legacy outcomes already hold one report. */
function joinReviewTryItReports(own: readonly ReviewReviewerOutcomeV1[]): ReviewTryItReportV1 | undefined {
  const split = own.filter(item => item.targetId !== undefined);
  if (!split.length) return own.find(item => item.tryIt)?.tryIt;
  const reports = new Map(split.flatMap(({ targetId, tryIt }) => targetId && tryIt ? [[targetId, tryIt] as const] : []));
  const first = reports.values().next().value;
  if (!first) return undefined;
  const { sourceTurn: _sourceTurn, ...report } = first;
  const scenarios = new Map<string, ReviewTryItReportV1['scenarios'][number]>();
  const entries = [...reports];
  for (const [, item] of entries) for (const scenario of item.scenarios) {
    if (!scenarios.has(scenario.scenarioId) || scenario.reason !== undefined) scenarios.set(scenario.scenarioId, scenario);
  }
  const appOrigin = entries.find(([, item]) => item.appOrigin)?.[1].appOrigin;
  return { ...report, ...(appOrigin ? { appOrigin } : {}),
    sourceTurnsByTarget: Object.fromEntries(entries.flatMap(([targetId, item]) =>
      item.sourceTurn ? [[targetId, item.sourceTurn] as const] : [])),
    targets: entries.flatMap(([targetId, item]) => item.targets.filter(target => target.targetId === targetId)),
    steps: entries.flatMap(([targetId, item]) => item.steps.filter(step => step.targetId === targetId)),
    recordings: entries.flatMap(([targetId, item]) => item.recordings.filter(film => film.targetId === targetId)),
    notCovered: entries.flatMap(([targetId, item]) => item.notCovered.map(reason =>
      (item.targets.find(target => target.targetId === targetId)?.label ?? targetId) + ' — ' + reason)),
    scenarios: [...scenarios.values()],
  };
}

export function projectReviewRoundReviewerOutcomeV1(reviewerId: string, round: ReviewArtifactV1['rounds'][number],
  input: Pick<ReviewRoundSettlementV1, 'outcome' | 'reviewerOutcomes'>): ReviewRoundReviewerOutcomeV1 {
  const own = (input.reviewerOutcomes ?? []).filter(item => item.key === reviewerId);
  const cancelled = own.length === 0 ? input.outcome === 'cancelled' : own.every(item => item.outcome === 'cancelled');
  const runId = own.find(item => item.runId)?.runId;
  const outcome = cancelled ? 'cancelled' : projectReviewReviewerOutcomeV1(own);
  const receipt = outcome === 'completed' ? undefined : selectReviewReviewerFailureReceiptV1(own);
  const starts = own.flatMap(item => item.startedAt === undefined ? [] : [item.startedAt]);
  const finishes = own.flatMap(item => item.finishedAt === undefined ? [] : [item.finishedAt]);
  const displayName = round.reviewerDisplayNames?.[reviewerId];
  const agentId = round.reviewerAgentIds?.[reviewerId];
  const engineId = round.reviewerEngineIds?.[reviewerId];
  const tryIt = mergeRetriedTryItReport(round.reviewerOutcomes?.find(item => item.reviewerId === reviewerId)?.tryIt,
    joinReviewTryItReports(own));
  return { reviewerId, ...(displayName ? { displayName } : {}), ...(agentId ? { agentId } : {}), ...(engineId ? { engineId } : {}),
    outcome,
    ...(tryIt ? { tryIt } : {}),
    ...(runId ? { runId } : {}),
    ...(receipt ? { reason: { run: receipt.outcome,
      ...(receipt.errorCode ? { errorCode: receipt.errorCode } : {}),
      ...(receipt.error === undefined ? {} : { error: receipt.error }),
      ...(receipt.requestId === undefined ? {} : { requestId: receipt.requestId }),
      ...(receipt.failureCause === undefined ? {} : { failureCause: receipt.failureCause }),
      ...(receipt.details === undefined ? {} : { details: receipt.details }),
      ...(receipt.effectAttempted === undefined ? {} : { effectAttempted: receipt.effectAttempted }),
      ...(receipt.runtimeIssueV1 ? { runtimeIssue: { source: receipt.runtimeIssueV1.source, code: receipt.runtimeIssueV1.code,
        ...(receipt.runtimeIssueV1.failureCause ? { failureCause: { phase: receipt.runtimeIssueV1.failureCause.phase,
          failureReason: receipt.runtimeIssueV1.failureCause.failureReason,
          ...(receipt.runtimeIssueV1.failureCause.httpStatus === undefined ? {} : { httpStatus: receipt.runtimeIssueV1.failureCause.httpStatus }) } } : {}) } } : {}),
      ...(receipt.reviewOutcome && receipt.reviewOutcome !== 'complete' ? { reviewOutcome: receipt.reviewOutcome } : {}),
      ...(receipt.materialization && receipt.materialization.kind !== 'complete' ? { materialization: receipt.materialization.kind } : {}),
    } } : {}),
    ...(starts.length ? { startedAt: Math.min(...starts) } : {}),
    ...(finishes.length ? { finishedAt: Math.max(...finishes) } : {}) };
}
function refused(code: string, failureCause?: ActionExecuteFailure['failureCause']): never {
  if (failureCause) throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code, failureCause });
  throw Object.assign(new Error(code), { code });
}

/** Seals one start and one whole-round terminal projection over the existing Artifact CAS.
 * Native/workflow lifecycle owners supply the outcome; the server relation owns current state.
 */
export function createReviewRecordPortV1(transport: ReviewArtifactTransportV1) {
  const withUpdate = <T>(artifactId: string,
    operation: (row: Opened | null, update: ReviewArtifactTransportV1['update']) => Promise<T>, signal?: AbortSignal): Promise<T> =>
    transport.withUpdate ? transport.withUpdate(artifactId, operation, { signal })
      : transport.read(artifactId, { signal }).then(row => operation(row, transport.update));
  return {
    async startTryItComparison(address: ReviewTryItComparisonAddressV1,
      start: (report: ReviewTryItReportV1, review: ReviewArtifactV1) => Promise<{ ok: true; comparison: ReviewTryItComparisonLinkV1 } | ActionExecuteFailure>,
      signal?: AbortSignal) {
      return withUpdate(address.reviewId, async (row, update) => {
        if (!row) refused('artifact_not_found');
        if (!hasResourceAccessLevelV1(row.access ?? null, 'edit')) {
          throw createActionExecuteFailureError({ ok: false, errorCode: ARTIFACT_VIEW_ONLY_V1,
            error: ARTIFACT_VIEW_ONLY_V1, effectAttempted: false });
        }
        const record = openReviewArtifactV1(row);
        const round = record.rounds.find(item => item.ordinal === address.roundOrdinal);
        const tester = round?.reviewerOutcomes?.find(item => item.reviewerId === address.reviewerId);
        const report = tester?.tryIt;
        if (!report) refused('artifact_content_unavailable');
        signal?.throwIfAborted();
        const started = await start(report, record);
        if (!started.ok) return started;
        const comparison = ReviewTryItComparisonLinkV1Schema.parse(started.comparison);

        const rounds = record.rounds.map(item => item !== round ? item : {
          ...item,
          reviewerOutcomes: item.reviewerOutcomes?.map(outcome => outcome !== tester ? outcome : {
            ...outcome, tryIt: { ...report, comparison },
          }),
        });
        // The accepted Run remains visible if this exact revision loses its write.
        const saved = await update({ artifactId: address.reviewId, header: row.header,
          body: content({ ...record, rounds }).body, expectedRevision: row.revision, signal });
        if (!saved.ok) throw createActionExecuteFailureError({
          ok: false, errorCode: saved.errorCode, error: saved.errorCode, effectAttempted: true,
        });
        return { ok: true as const, comparison };
      }, signal);
    },
    async read(reviewId: string, signal?: AbortSignal): Promise<ReviewArtifactV1 | null> {
      const row = await transport.read(reviewId, { signal });
      return row ? openReviewArtifactV1(row) : null;
    },
    async start(input: ReviewRoundStartV1): Promise<ReviewRecordStartResultV1> {
      input.signal?.throwIfAborted();
      const start = async (row: Opened | null, update: ReviewArtifactTransportV1['update']): Promise<ReviewRecordStartResultV1> => {
        if (input.newRound && !row) refused('artifact_not_found');
        const previous = row ? openReviewArtifactV1(row) : null;
        const previousSubject = previous?.rounds.at(-1)?.subject;
        if (previous && previousSubject?.artifactId !== input.subject?.artifactId) refused('invalid_parameters');
        const workflowReplaySource = input.replayWorkflowRunId
          ? readLatestReviewRoundForWorkflowV1(previous, input.replayWorkflowRunId) : undefined;
        const failedTryIt = input.retryFailedTryIt
          ? readFailedTryItRound(input.reviewId, workflowReplaySource, input.tryItReviewerIds ?? []) : undefined;
        const reviewerIds = failedTryIt ? input.reviewerIds.filter(id => Object.hasOwn(failedTryIt.retry, id)) : input.reviewerIds;
        const retrySource = input.retryReviewerOutcomes ? workflowReplaySource : undefined;
        const retryFromRuns = retrySource && Object.fromEntries((retrySource.reviewerOutcomes ?? [])
          .flatMap(outcome => outcome.runId && outcome.outcome !== 'completed' && input.reviewerIds.includes(outcome.reviewerId)
            ? [[outcome.reviewerId, outcome.runId]] : []));
        const replaySource = workflowReplaySource ?? (input.replayOfRoundOrdinal === undefined ? undefined
          : previous?.rounds.find(round => round.ordinal === input.replayOfRoundOrdinal));
        const partialTranscriptReviewerIds = (input.partialTranscriptReviewerIds ?? replaySource?.partialTranscriptReviewerIds)
          ?.filter(id => input.reviewerIds.includes(id));
        const tryItReviewerIds = input.tryItReviewerIds?.filter(id => reviewerIds.includes(id)
          || failedTryIt?.carried.some(outcome => outcome.reviewerId === id));
        const lastOrdinal = previous?.rounds.at(-1)?.ordinal ?? 0;
        const ordinal = lastOrdinal + 1;
        // A selected retry omits other slots; their admitted identities still belong to
        // the retained roster when a later round includes them again.
        const admittedDisplayNames: Record<string, string> = {};
        const admittedAgentIds: Record<string, string> = {};
        const admittedEngineIds: Record<string, string> = {};
        for (const round of previous?.rounds ?? []) {
          Object.assign(admittedDisplayNames, round.reviewerDisplayNames);
          Object.assign(admittedAgentIds, round.reviewerAgentIds);
          Object.assign(admittedEngineIds, round.reviewerEngineIds);
        }
        // Another engine in a slot doesn't take over the name and mark of the reviewer it replaces.
        for (const id of input.reviewerIds) {
          if (!input.reviewerEngineIds?.[id] || input.reviewerEngineIds[id] === admittedEngineIds[id]) continue;
          delete admittedDisplayNames[id];
          delete admittedAgentIds[id];
        }
        Object.assign(admittedDisplayNames, input.reviewerDisplayNames);
        Object.assign(admittedAgentIds, input.reviewerAgentIds);
        const reviewerDisplayNames = Object.fromEntries(input.reviewerIds.flatMap(id => {
          const name = admittedDisplayNames[id];
          return name ? [[id, name]] : [];
        }));
        const reviewerAgentIds = Object.fromEntries(input.reviewerIds.flatMap(id => {
          const agentId = admittedAgentIds[id];
          return agentId ? [[id, agentId]] : [];
        }));
        const reviewerEngineIds = Object.fromEntries(input.reviewerIds.flatMap(id => {
          const engineId = input.reviewerEngineIds?.[id];
          return engineId ? [[id, engineId]] : [];
        }));
        const comparisonId = input.comparisonCapture?.input.comparisonId ?? input.comparisonId;
        const reviewMetadata = reviewRoundStartMetadata(input, ordinal);
        const workflowRunId = input.roundWorkflowRunId ?? input.workflowRunId;
        const requestedBy = previous ? previous.requestedBy : input.requestedBy;
        const capturedKind = input.comparisonCapture?.input.source.kind;
        const comparisonSubjectKind = previous ? previous.comparisonSubjectKind
          : capturedKind === 'branch' || capturedKind === 'commit' ? capturedKind : undefined;
        // Only a Team is named as the Project's owner: a personal Project's people are in its owner's own record.
        const projectSource = previous ? previous.projectSource : !input.projectSourceId ? undefined : input.projectOwner
          ? nameArtifactProjectSourceV1({}, input.projectSourceId, input.projectOwner).projectSource : { id: input.projectSourceId };
        const next: ReviewArtifactV1 = { kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: input.reviewId,
          ...(projectSource ? { projectSource } : {}),
          // Later writers and rounds cannot replace the person who requested this Review.
          ...(requestedBy ? { requestedBy } : {}),
          ...(comparisonSubjectKind ? { comparisonSubjectKind } : {}),
          ...(previous?.implementationRunIds ? { implementationRunIds: previous.implementationRunIds } : {}),
          title: previous?.title ?? input.title, rounds: [...previous?.rounds ?? [], { ordinal,
            ...(input.subject ? { subject: input.subject } : {}),
            ...(comparisonId ? { comparisonId } : {}),
            ...(input.reviewedHead ? { reviewedHead: input.reviewedHead } : {}),
            ...(input.taskReturn ? { taskReturn: input.taskReturn } : {}),
            ...(input.subjectCoverage ? { subjectCoverage: input.subjectCoverage } : {}),
            ...(input.comparisonCapture ? { comparisonCapture: input.comparisonCapture } : {}), state: reviewMetadata.state, startedAt: input.startedAt,
            finishedAt: reviewMetadata.finishedAt, reviewerIds: [...reviewerIds],
            ...(input.summary === undefined ? {} : { summary: input.summary }),
            ...(failedTryIt?.carried.length ? { reviewerOutcomes: failedTryIt.carried } : {}),
            ...(partialTranscriptReviewerIds?.length ? { partialTranscriptReviewerIds } : {}),
            ...(tryItReviewerIds?.length ? { tryItReviewerIds } : {}),
            runs: workflowRunId ? [{ kind: 'workflow', runId: workflowRunId }] : [],
            ...(Object.keys(reviewerDisplayNames).length ? { reviewerDisplayNames } : {}),
            ...(Object.keys(reviewerAgentIds).length ? { reviewerAgentIds } : {}),
            ...(Object.keys(reviewerEngineIds).length ? { reviewerEngineIds } : {}) }] };
        const nextContent = content(next);
        let revision: Revision;
        if (!row) {
          try {
            const created = await transport.create({
              artifactId: input.reviewId,
              ...nextContent,
              reviewMetadata: {
                ...reviewMetadata,
                ...(input.originRunId ? { originRunId: input.originRunId } : {}),
                ...(input.owningTask ? { owningTask: input.owningTask } : {}),
              },
              signal: input.signal,
            });
            // Same-id creates may acknowledge an incumbent rather than our proposed content.
            const retained = created.body === nextContent.body ? next : openReviewArtifactV1(created);
            const roundOrdinal = retained.rounds.at(-1)?.ordinal ?? 0;
            return { reviewRound: { reviewId: input.reviewId, roundOrdinal },
              updateHandle: { ...created, body: typeof created.body === 'string' ? created.body : content(retained).body,
                reviewMetadata: { ...reviewMetadata, currentRoundOrdinal: roundOrdinal } } };
          } catch (error) {
            if (readActionErrorCodeV1(error) !== 'conflict') throw error;
            const existing = await transport.read(input.reviewId, { signal: input.signal });
            if (!existing) throw error;
            const retained = openReviewArtifactV1(existing);
            const roundOrdinal = retained.rounds.at(-1)?.ordinal ?? 0;
            return { reviewRound: { reviewId: input.reviewId, roundOrdinal },
              updateHandle: { ...existing, ...content(retained), reviewMetadata: { ...reviewMetadata, currentRoundOrdinal: roundOrdinal } } };
          }
        }
        else {
          const result = await update({ artifactId: input.reviewId, expectedRevision: row.revision, ...nextContent, reviewMetadata, signal: input.signal });
          if (!result.ok) refused(result.errorCode);
          revision = result.revision;
        }
        return { reviewRound: { reviewId: input.reviewId, roundOrdinal: ordinal },
          ...(failedTryIt ? { tryItRetry: failedTryIt.retry } : {}),
          ...(retryFromRuns && Object.keys(retryFromRuns).length > 0 ? { retryFromRuns } : {}),
          updateHandle: { artifactId: input.reviewId, ...nextContent, revision, reviewMetadata } };
      };
      return input.newRound ? withUpdate(input.reviewId, start, input.signal) : start(null, transport.update);
    },
    /** The follow-up Workflow is linked separately from the reviewer's round and its lifecycle. */
    async linkImplementationRun(reviewId: string, runId: string, signal?: AbortSignal): Promise<void> {
      function refuseLink(errorCode: string): never {
        throw createActionExecuteFailureError({ ok: false, errorCode, error: errorCode });
      }
      const link = async (row: Opened | null, update: ReviewArtifactTransportV1['update']) => {
        if (!row || typeof row.body !== 'string') refuseLink('artifact_content_unavailable');
        const record = openReviewArtifactV1(row);
        const linked = record.implementationRunIds ?? [];
        if (linked.includes(runId)) return;
        return update({ artifactId: reviewId, expectedRevision: row.revision, body: row.body,
          header: { ...row.header, implementationRunIds: [...linked, runId] }, signal });
      };
      const result = await withUpdate(reviewId, link, signal);
      if (!result || result.ok) return;
      if (result.errorCode !== 'version_mismatch') refuseLink(result.errorCode);
      const retried = await withUpdate(reviewId, link, signal);
      if (retried && !retried.ok) refuseLink(retried.errorCode);
    },
    /** The composed Workflow exists before its identity becomes visible in the Review. */
    async linkWorkflowRun(input: Omit<ReviewRoundStartV1, 'title'> & ReviewRoundBindingV1
      & Readonly<{ workflowRunId: string; callingWorkflowRunId?: string;
        updateHandle: ReviewRecordStartResultV1['updateHandle'] }>): Promise<void> {
      function refuseLink(result: Readonly<{ ok: false; errorCode: string; error?: string }>): never {
        throw createActionExecuteFailureError({ ...result, error: result.error ?? result.errorCode });
      }
      const row = input.updateHandle;
      const { callingWorkflowRunId, workflowRunId } = input;
      const reviewMetadata = { ...reviewRoundStartMetadata(input, input.roundOrdinal),
        workflowRunId: callingWorkflowRunId ?? workflowRunId,
        ...(callingWorkflowRunId && callingWorkflowRunId !== workflowRunId ? { composedWorkflowRunId: workflowRunId } : {}) };
      const link = async (basis: Opened, body: string, update: ReviewArtifactTransportV1['update']) => {
        const request = { artifactId: input.reviewId, expectedRevision: basis.revision, reviewMetadata, signal: input.signal };
        const projected = await transport.linkWorkflowRun?.(request);
        if (projected !== undefined && projected !== 'unsupported') return projected;
        return update({ ...request, header: basis.header, body });
      };
      const result = await link(row, row.body, row.update ?? transport.update);
      if (result.ok) return;
      if (result.errorCode !== 'version_mismatch' || input.roundOrdinal !== 1) refuseLink(result);
      // The Workflow can settle before the start acknowledgment. Link the original
      // run against the current revision while preserving the settled content.
      await withUpdate(input.reviewId, async (current, update) => {
        if (!current || typeof current.body !== 'string') refuseLink(result);
        const round = openReviewArtifactV1(current).rounds.at(-1);
        if (round?.ordinal !== input.roundOrdinal
          || !round.runs.some(run => run.kind === 'workflow' && run.runId === input.workflowRunId)) refuseLink(result);
        const linked = await link(current, current.body, update);
        if (!linked.ok) refuseLink(linked);
      }, input.signal);
    },
    async linkExecutionRun(input: Readonly<ReviewRoundBindingV1 & {
      run: Extract<ReviewRunReferenceV1, { kind: 'execution' }>;
      updateHandle: ReviewRecordStartResultV1['updateHandle']; signal?: AbortSignal;
    }>): Promise<void> {
      input.signal?.throwIfAborted();
      const link = async (row: Opened | null, update: ReviewArtifactTransportV1['update']) => {
        if (!row) refused('artifact_not_found');
        const record = openReviewArtifactV1(row);
        const round = record.rounds.at(-1);
        if (!round || round.ordinal !== input.roundOrdinal || round.state !== 'running' || round.runs.length > 0) return;
        const next = { ...record, rounds: record.rounds.map(item => item === round ? { ...round, runs: [input.run] } : item) };
        return update({ artifactId: input.reviewId, expectedRevision: row.revision, ...content(next),
          reviewMetadata: input.updateHandle.reviewMetadata, signal: input.signal });
      };
      const row = input.updateHandle;
      const result = await link(row, row.update ?? transport.update);
      if (!result || result.ok) return;
      if (result.errorCode !== 'version_mismatch') refused(result.errorCode);
      const linked = await withUpdate(input.reviewId, link, input.signal);
      if (linked && !linked.ok) refused(linked.errorCode);
    },
    async settle(input: ReviewRoundSettlementV1): Promise<ReviewArtifactBodyV1['rounds'][number]> {
      input.signal?.throwIfAborted();
      const [execution] = input.runs;
      const matchesReportedExecution = (linked: ReviewRunReferenceV1 | undefined) =>
        input.runs.length === 1 && execution?.kind === 'execution' && linked?.kind === 'execution'
        && linked.runId === execution.runId && linked.machineId === execution.machineId
        && linked.sessionId === execution.sessionId;
      const matchesLinkedExecution = (runs: readonly ReviewRunReferenceV1[]) =>
        runs.length === 1 && matchesReportedExecution(runs[0]);
      const settle = async (row: Opened | null, update: ReviewArtifactTransportV1['update'], canResolveReceiptRace: boolean):
        Promise<ReviewArtifactBodyV1['rounds'][number]> => {
        if (!row) refused('artifact_not_found');
        const current = openReviewArtifactV1(row);
        const round = current.rounds.find(item => item.ordinal === input.roundOrdinal);
        if (!round) refused('invalid-params');
        const failedInitialAdmission = input.updateHandle && round.state === 'completed'
          && round.finishedAt === round.startedAt && isPersonOnlyReviewRoundV1(round)
          && (input.outcome === 'failed' || input.outcome === 'cancelled');
        // A start whose answer was lost counted as failed; the Run that began after all still brings its result.
        const lateStart = round.state === 'failed' && round === current.rounds.at(-1)
          && !round.reviewerOutcomes?.some(reviewer => reviewer.runId)
          && input.reviewerOutcomes?.some(reviewer => reviewer.runId) === true
          && (round.runs.length === 0 || input.runs.some(({ runId }) => round.runs.some(run => run.runId === runId)));
        const receipts = input.reviewerOutcomes ?? [];
        // A reviewer can report on the text it received, but cannot recover the portion omitted at admission.
        const partialTranscriptReviewers = new Set(round.partialTranscriptReviewerIds);
        const coverageReceipts = partialTranscriptReviewers.size === 0 ? receipts : receipts.map(receipt =>
          partialTranscriptReviewers.has(receipt.key) && receipt.outcome === 'completed'
            && (receipt.reviewOutcome === undefined || receipt.reviewOutcome === 'complete')
            ? { ...receipt, reviewOutcome: 'partial' as const } : receipt);
        const reviewerCoverage = projectReviewRoundOutcomeV1(round.reviewerIds, coverageReceipts);
        // A resumed Run can replace a failed round when it brings review coverage.
        const resumedResult = round.state === 'failed' && round === current.rounds.at(-1)
          && input.outcome === 'completed' && matchesLinkedExecution(round.runs) && reviewerCoverage !== 'failed';
        if (round.state === 'cancelled') return round;
        if (round.state !== 'running' && !failedInitialAdmission && !lateStart && !resumedResult) {
          if (input.runs.length === 1 && execution?.kind === 'execution'
            && !round.runs.some(matchesReportedExecution)) return refused('version_mismatch');
          return round;
        }
        const byReviewer = new Map<string, NonNullable<ReviewReviewerOutcomeV1['quality']>>();
        for (const { key, outcome, quality } of receipts) {
          if (outcome !== 'completed' || !quality) continue;
          const previous = byReviewer.get(key);
          if (!previous || quality.score < previous.score) byReviewer.set(key, quality);
        }
        const reviewerQuality = round.reviewerIds.flatMap(reviewerId => {
          const quality = byReviewer.get(reviewerId);
          const displayName = round.reviewerDisplayNames?.[reviewerId];
          return quality ? [{ reviewerId, ...(displayName ? { displayName } : {}), ...quality }] : [];
        });
        const reviewerOutcomes = round.reviewerIds.map(reviewerId =>
          projectReviewRoundReviewerOutcomeV1(reviewerId, round, { outcome: input.outcome, reviewerOutcomes: coverageReceipts }));
        // Reviewer receipts own coverage even when the containing Workflow failed.
        // With no executable reviewers, the lifecycle owner supplies the result.
        const outcome = reviewerOutcomes.length === 0 ? input.outcome
          : reviewerOutcomes.every(reviewer => reviewer.outcome === 'cancelled') ? 'cancelled'
          : reviewerCoverage;
        const carriedOnly = round.reviewerOutcomes?.filter(reviewer => !round.reviewerIds.includes(reviewer.reviewerId)) ?? [];
        const reviewerQuestionSummaries = round.reviewerIds.flatMap(reviewerId => {
          const summaries = receipts.filter(receipt => receipt.key === reviewerId && receipt.questionSummary);
          const first = summaries[0]?.questionSummary;
          if (!first) return [];
          if (summaries.length === 1) return [{ reviewerId, ...first }];
          const combined: ReviewQuestionSummaryV1 = { ...first, questions: [], assumptions: [] };
          const overviews: string[] = [];
          for (const { targetId, questionSummary } of summaries) {
            if (!questionSummary) continue;
            if (questionSummary.overviewMarkdown) overviews.push(questionSummary.overviewMarkdown);
            combined.questions.push(...questionSummary.questions.map(question =>
              targetId ? { ...question, id: JSON.stringify([targetId, question.id]) } : question));
            combined.assumptions.push(...questionSummary.assumptions.map(assumption =>
              targetId ? { ...assumption, id: JSON.stringify([targetId, assumption.id]) } : assumption));
          }
          if (overviews.length) combined.overviewMarkdown = overviews.join('\n\n');
          return [{ reviewerId, ...combined }];
        });
        const admittedWorkflow = round.runs.find(run =>
          run.kind === 'workflow' && run.runId !== input.unlaunchedWorkflowRunId);
        const runs = admittedWorkflow ? [admittedWorkflow, ...input.runs.filter(run =>
          run.kind !== 'workflow' || run.runId !== admittedWorkflow.runId)] : [...input.runs];
        const nextRound = { ...round, reviewerQuestionSummaries, state: outcome, finishedAt: input.finishedAt, runs,
          ...(reviewerQuality.length ? { reviewerQuality } : {}),
          ...(reviewerOutcomes.length || carriedOnly.length ? { reviewerOutcomes: [...reviewerOutcomes, ...carriedOnly] } : {}),
          ...(outcome === 'completed' && reviewerQuality.length > 0 ? { medianQualityScore: medianReviewerScore(reviewerQuality) } : {}),
          ...(input.summary === undefined ? {} : { summary: input.summary }) };
        const next = { ...current, rounds: current.rounds.map(item => item === round ? nextRound : item) };
        const reviewMetadata: ReviewMetadataWriteV1 = { currentRoundOrdinal: input.roundOrdinal, state: outcome, finishedAt: input.finishedAt };
        const result = await update({ artifactId: input.reviewId, expectedRevision: row.revision, ...content(next), reviewMetadata, signal: input.signal });
        if (result.ok) return nextRound;
        if (canResolveReceiptRace && result.errorCode === 'version_mismatch'
          && input.runs.length === 1 && execution?.kind === 'execution') {
          if (round.runs.length === 0) {
            // Start can link its Run while terminal settlement still holds the earlier revision.
            return withUpdate(input.reviewId, (currentRow, updateCurrent) => settle(currentRow, updateCurrent, false), input.signal);
          }
          if (matchesLinkedExecution(round.runs)) {
            // A concurrent settlement for this Run may already have published the outcome.
            return withUpdate(input.reviewId, async currentRow => {
              const incumbent = currentRow && openReviewArtifactV1(currentRow).rounds.find(item => item.ordinal === round.ordinal);
              if (incumbent?.state === 'cancelled'
                || (incumbent && incumbent.state !== 'running' && matchesLinkedExecution(incumbent.runs))) return incumbent;
              return refused(result.errorCode);
            }, input.signal);
          }
        }
        return refused(result.errorCode, result.failureCause);
      };
      return input.updateHandle ? settle(input.updateHandle, input.updateHandle.update ?? transport.update, false)
        : withUpdate(input.reviewId, (row, update) => settle(row, update, true), input.signal);
    },
  };
}
