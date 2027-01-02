import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { readRecord } from '../inputs/inputRecords.js';
import { ReviewFindingExtensionsSchema } from './findingExtensions.js';
import { ReviewQuestionSchema } from './ReviewQuestion.js';
import { ReviewTryItReportV1Schema } from './reviewTryItV1.js';
import { ReviewAssumptionSchema } from './ReviewAssumption.js';
import { ExecutionRunStructuredRunRefSchema } from '../messages/structured/executionRunStructuredRunRef.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { SessionRuntimeIssueV1Schema } from '../sessions/control/runtimeIssueV1.js';
import { projectSessionRuntimeIssueMetadataV1 } from '../sessions/control/runtimeIssueMetadataV1.js';
import type { ExecutionRunPublicState } from '../execution/runs/responseSchemas.js';
import { ActionExecuteFailureSchema } from '../actions/actionExecutionResult.js';
import { ScmCommitOidSchema } from '../scm/commitPublication.js';

/** Compare the observed PR head with the sealed head of the round. */
export function projectReviewHeadCurrentnessV1(
  reviewedHead: string | undefined, observedHead: string | undefined,
): 'unknown' | 'current' | 'changed' {
  if (!reviewedHead || !observedHead) return 'unknown';
  if (reviewedHead === observedHead) return 'current';
  const normalized = reviewedHead.toLowerCase();
  return normalized === observedHead.toLowerCase() && ScmCommitOidSchema.safeParse(normalized).success
    ? 'current' : 'changed';
}

/** Reviewer narrative, questions, assumptions and result evidence shown by Review detail. */
export const ReviewQuestionSummaryV1Schema = lazyZodSchema(() => z.strictObject({
  runRef: z.strictObject(ExecutionRunStructuredRunRefSchema.shape),
  overviewMarkdown: z.optional(z.string()),
  extensions: z.optional(ReviewFindingExtensionsSchema),
  questions: z.array(z.strictObject(ReviewQuestionSchema.shape)),
  assumptions: z.array(z.strictObject(ReviewAssumptionSchema.shape)),
}));
export type ReviewQuestionSummaryV1 = z.infer<typeof ReviewQuestionSummaryV1Schema>;

/** Project native structured output at its existing boundary, retaining every visible question. */
export function projectReviewQuestionSummaryV1(value: unknown): ReviewQuestionSummaryV1 | undefined {
  const raw = readRecord(value);
  if (!raw) return undefined;
  const parsed = createStoredReadSchema(ReviewQuestionSummaryV1Schema).safeParse({ runRef: raw.runRef,
    ...(typeof raw.overviewMarkdown === 'string' ? { overviewMarkdown: raw.overviewMarkdown } : {}),
    questions: raw.questions ?? [], assumptions: raw.assumptions ?? [],
    ...(raw.extensions === undefined ? {} : { extensions: raw.extensions }) });
  return parsed.success ? parsed.data : undefined;
}

/** A model's short assessment of the code reviewed in this round. */
export const ReviewQualityV1Schema = lazyZodSchema(() => z.strictObject({
  score: z.number().check(z.int(), z.minimum(1), z.maximum(5)),
  rationale: z.string().check(z.trim(), z.regex(/^[^\r\n\u2028\u2029]+$/u)),
}));
export type ReviewQualityV1 = z.infer<typeof ReviewQualityV1Schema>;
export { ReviewQualityAggregationV1Schema, type ReviewQualityAggregationV1 } from './reviewQualityAggregationV1.js';

/** Host receipts from the existing review comment publication owner. */
export const ReviewPublicationMaterializationSchema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('complete') }),
  z.strictObject({ kind: z.literal('partial'), errorCode: z.string().check(z.minLength(1)) }),
  z.strictObject({ kind: z.literal('failed'), errorCode: z.string().check(z.minLength(1)) }),
]));
export type ReviewPublicationMaterialization = z.infer<typeof ReviewPublicationMaterializationSchema>;

/** Project receipts from a larger host-published result; absence is not success. */
export const ReviewPublicationEvidenceSchema = lazyZodSchema(() => z.object({
  reviewedFingerprint: z.optional(z.nullable(z.string())),
  commentIds: z.optional(z.array(z.string().check(z.minLength(1)))),
  materialization: z.optional(ReviewPublicationMaterializationSchema),
  reviewOutcome: ReviewReviewerOutcomeV1Schema.shape.reviewOutcome,
  quality: ReviewReviewerOutcomeV1Schema.shape.quality,
}));
export type ReviewPublicationEvidence = z.infer<typeof ReviewPublicationEvidenceSchema>;

/** Host-observed execution and publication evidence for one admitted selection. */
export const ReviewReviewerOutcomeV1Schema = lazyZodSchema(() => z.strictObject({
  questionSummary: z.optional(ReviewQuestionSummaryV1Schema),
  key: z.string().check(z.minLength(1)), runId: z.optional(z.string().check(z.minLength(1))),
  outcome: z.enum(['completed', 'failed', 'cancelled', 'launch_failed']),
  reviewOutcome: z.optional(z.enum(['complete', 'partial', 'failed', 'unavailable'])),
  quality: z.optional(ReviewQualityV1Schema),
  /** What this reviewer tried in the running app, when it was a tester. */
  tryIt: z.optional(ReviewTryItReportV1Schema),
  /** The size assigned to this Workflow Session leaf, supplied by its host. */
  targetId: z.optional(z.string().check(z.minLength(1))),
  runtimeIssueV1: z.optional(SessionRuntimeIssueV1Schema),
  error: z.optional(ActionExecuteFailureSchema.shape.error),
  requestId: ActionExecuteFailureSchema.shape.requestId,
  failureCause: ActionExecuteFailureSchema.shape.failureCause,
  details: ActionExecuteFailureSchema.shape.details,
  effectAttempted: ActionExecuteFailureSchema.shape.effectAttempted,
  errorCode: z.optional(z.string().check(z.minLength(1))), materialization: z.optional(ReviewPublicationMaterializationSchema),
  /** This reviewer's own run or Session leaf timing, in epoch ms, when its host observed it. */
  startedAt: z.optional(z.number().check(z.int(), z.nonnegative())),
  finishedAt: z.optional(z.number().check(z.int(), z.nonnegative())),
}));
export type ReviewReviewerOutcomeV1 = z.infer<typeof ReviewReviewerOutcomeV1Schema>;

/** A successful Run can publish a partial review with its native reason for stopping. */
export function projectReviewRunReasonV1(
  run: Pick<ExecutionRunPublicState, 'status' | 'error'>,
  reviewOutcome: ReviewPublicationEvidence['reviewOutcome'],
): Pick<ReviewReviewerOutcomeV1, 'errorCode' | 'error' | 'failureCause' | 'runtimeIssueV1'> | undefined {
  const { status, error } = run;
  if (!error || (status !== 'failed' && status !== 'timeout' && (status !== 'succeeded' || reviewOutcome !== 'partial'))) {
    return undefined;
  }
  return {
    errorCode: error.code,
    ...(error.message?.trim() ? { error: error.message } : {}),
    ...(error.failureCause === undefined ? {} : { failureCause: error.failureCause }),
    ...(error.runtimeIssueV1 ? { runtimeIssueV1: projectSessionRuntimeIssueMetadataV1(error.runtimeIssueV1) } : {}),
  };
}

/** Empty findings are complete only when every admitted executable reviewer published successfully. */
export function projectReviewRoundOutcomeV1(
  reviewerIds: readonly string[], outcomes: readonly ReviewReviewerOutcomeV1[],
): 'completed' | 'partial' | 'failed' {
  const byReviewer = new Map<string, ReviewReviewerOutcomeV1[]>();
  for (const outcome of outcomes) {
    const selected = byReviewer.get(outcome.key);
    if (selected) selected.push(outcome);
    else byReviewer.set(outcome.key, [outcome]);
  }
  const coverage = reviewerIds.map(key => projectReviewReviewerOutcomeV1(byReviewer.get(key) ?? []));
  return coverage.every(state => state === 'completed') ? 'completed'
    : coverage.some(state => state !== 'failed') ? 'partial' : 'failed';
}

/** One admitted reviewer's coverage from its own receipts; no receipt is a failed reviewer. */
export function projectReviewReviewerOutcomeV1(outcomes: readonly ReviewReviewerOutcomeV1[]): 'completed' | 'partial' | 'failed' {
  if (outcomes.length === 0) return 'failed';
  const states = outcomes.map(outcome => {
    if (outcome.outcome !== 'completed' || outcome.reviewOutcome === 'failed' || outcome.reviewOutcome === 'unavailable'
      || !outcome.materialization || outcome.materialization.kind === 'failed') return 'failed';
    return outcome.reviewOutcome === 'partial' || outcome.materialization.kind === 'partial' ? 'partial' : 'completed';
  });
  return states.every(state => state === 'completed') ? 'completed'
    : states.some(state => state !== 'failed') ? 'partial' : 'failed';
}
