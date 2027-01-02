import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { ReviewTryItInputV1Schema, ReviewTryItPlanV1Schema, ReviewTryItRetryV1Schema, ReviewTryItRoundScopeV1Schema } from './reviewTryItV1.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { ScmComparisonSchema } from '../scm/comparison.js';
import { ScmComparisonCaptureInputSchema } from '../scm/diffSummary.js';
import { ReviewRoundBindingV1Schema } from './reviewRoundAddressV1.js';
import { ReviewScmScopeV1Schema } from './scope.js';
import { ReviewReviewerChangeV1Schema, ReviewStartInputSchema, ReviewWorkflowReviewerUpdateV1Schema } from './reviewStart.js';
import { ReviewFindingSeveritySchema } from './reviewFindingClassification.js';
import { ReviewFindingSchema } from './ReviewFinding.js';
import { ExecutionRunStartResponseSchema, type ExecutionRunPublicState } from '../execution/runs/responseSchemas.js';
import { WorkflowRunStartResultV1Schema } from '../workflows/actionsV1.js';
import { ExecutionRunActionResponseSchema } from '../execution/runs/runPrimitives.js';
import { ReviewDocumentSubjectV1Schema } from './reviewKindsV1.js';
import { ReviewNewRoundScopeV1Schema } from './reviewNewRoundScopeV1.js';
/** The Review round and reviewer an input was prepared for, when it is a reviewer's. */
export function readWorkflowSessionReviewStep(input: Readonly<{ values: readonly unknown[] }>) {
  const selection = input.values.map(value => ReviewSessionInputV1Schema.safeParse(value)).find(value => value.success);
  const prepared = input.values.map(value => ReviewPreparedRoundV1Schema.safeParse(value)).find(value => value.success);
  if (!selection?.success) return null;
  const { reviewerId, tryIt, planTryIt, targetId } = selection.data;
  const binding = planTryIt
    ? input.values.map(value => ReviewRoundBindingV1Schema.safeParse(value)).find(value => value.success)?.data : undefined;
  const round: z.infer<typeof ReviewPreparedRoundV1Schema> | undefined = prepared?.data ?? (binding ? { reviewRound: binding } : undefined);
  if (!round) return null;
  const retry = prepared?.data.tryItRetry?.[reviewerId];
  const tryItRetry = targetId ? retry?.filter(expectation => expectation.targetId === targetId) : retry;
  const targetIds = tryItRetry && new Set(tryItRetry.map(expectation => expectation.targetId));
  const plan = targetId && !tryItRetry
    ? input.values.map(value => ReviewTryItPlanV1Schema.safeParse(value)).find(value => value.success)?.data : undefined;
  const expectations = targetId && !tryItRetry ? (plan?.expectations ?? tryIt?.chosenFeatures?.map(({ name, title, reason }) => ({
    scenarioId: name, title, reason, steps: [{ stepId: 'check', occurrence: 1, title }],
  })))?.map(expectation => ({ ...expectation, targetId })) : undefined;
  return { ...selection.data, prepared: round, tryItRetry, expectations,
    tryIt: tryIt && targetIds ? { ...tryIt, targets: tryIt.targets.filter(target => targetIds.has(target.targetId)) } : tryIt };
}

export { ReviewNewRoundRefusalV1Schema, type ReviewNewRoundRefusalV1, type ReviewNewRoundScopeV1 } from './reviewNewRoundScopeV1.js';

const SkippedReviewersV1Schema = lazyZodSchema(() => z.record(z.string().check(z.minLength(1)), z.literal(true)));

/** The first workflow stage consumes initial admission or prepares the next pass. */
export const ReviewPrepareRoundInputV1Schema: z.ZodMiniObject<{
    reviewRound: typeof ReviewRoundBindingV1Schema;
    reviewInput: typeof ReviewStartInputSchema;
    initialSkippedReviewers: z.ZodMiniOptional<typeof SkippedReviewersV1Schema>;
    comparison: z.ZodMiniOptional<typeof ScmComparisonSchema>;
    comparisonCapture: z.ZodMiniOptional<typeof ScmComparisonCaptureInputSchema>;
    previousRoundContext: z.ZodMiniOptional<typeof StrictJsonValueSchema>;
    afterCorrection: z.ZodMiniOptional<z.ZodMiniLiteral<true>>;
    previousCorrection: z.ZodMiniOptional<typeof ReviewRoundBindingV1Schema>;
}, z.core.$strict> = lazyZodSchema(() => z.strictObject({
  reviewRound: ReviewRoundBindingV1Schema,
  reviewInput: ReviewStartInputSchema,
  initialSkippedReviewers: z.optional(SkippedReviewersV1Schema),
  comparison: z.optional(ScmComparisonSchema),
  comparisonCapture: z.optional(ScmComparisonCaptureInputSchema),
  previousRoundContext: z.optional(StrictJsonValueSchema),
  afterCorrection: z.optional(z.literal(true)),
  previousCorrection: z.optional(ReviewRoundBindingV1Schema),
}));
export type ReviewPrepareRoundInputV1 = z.infer<typeof ReviewPrepareRoundInputV1Schema>;

/** One finding of an earlier round: the id its Review keeps it under, and enough to recognize it. */
export const ReviewEarlierFindingV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)),
  ...z.pick(ReviewFindingSchema, { title: true, filePath: true, startLine: true }).shape,
}));
export type ReviewEarlierFindingV1 = z.infer<typeof ReviewEarlierFindingV1Schema>;

/** Actual admitted binding and captured evidence, shared by every leaf in this pass. */
export const ReviewPreparedRoundV1Schema: z.ZodMiniObject<{
    reviewRound: typeof ReviewRoundBindingV1Schema;
    newRoundCostConsent: z.ZodMiniOptional<z.ZodMiniNullable<z.ZodMiniBoolean<boolean>>>;
    inlineThreshold: z.ZodMiniOptional<typeof ReviewFindingSeveritySchema>;
    comparisonId: z.ZodMiniOptional<z.ZodMiniString<string>>;
    comparison: z.ZodMiniOptional<typeof ScmComparisonSchema>;
    unchanged: z.ZodMiniOptional<z.ZodMiniLiteral<true>>;
    scmReviewScope: z.ZodMiniOptional<typeof ReviewScmScopeV1Schema>;
    earlierFindings: z.ZodMiniOptional<z.ZodMiniArray<typeof ReviewEarlierFindingV1Schema>>;
    skippedReviewers: z.ZodMiniOptional<typeof SkippedReviewersV1Schema>;
    tryItRetry: z.ZodMiniOptional<typeof ReviewTryItRetryV1Schema>;
    retryFromRuns: z.ZodMiniOptional<z.ZodMiniRecord<z.ZodMiniString<string>, z.ZodMiniNullable<z.ZodMiniString<string>>>>;
}, z.core.$strict> = lazyZodSchema(() => z.strictObject({
  reviewRound: ReviewRoundBindingV1Schema,
  newRoundCostConsent: z.optional(z.nullable(z.boolean())),
  inlineThreshold: z.optional(ReviewFindingSeveritySchema),
  comparisonId: z.optional(z.string().check(z.minLength(1))),
  comparison: z.optional(ScmComparisonSchema),
  unchanged: z.optional(z.literal(true)),
  scmReviewScope: z.optional(ReviewScmScopeV1Schema),
  /** What this Review's earlier rounds reported, for a reviewer to name when it finds the same problem again. */
  earlierFindings: z.optional(z.array(ReviewEarlierFindingV1Schema)),
  /** Roster slots left out of this round; their leaves do not run. */
  skippedReviewers: z.optional(SkippedReviewersV1Schema),
  tryItRetry: z.optional(ReviewTryItRetryV1Schema),
  retryFromRuns: z.optional(z.record(z.string().check(z.minLength(1)), z.nullable(z.string().check(z.minLength(1))))),
}));
export type ReviewPreparedRoundV1 = z.infer<typeof ReviewPreparedRoundV1Schema>;

/** Paired with the prepared-round value in a Session leaf's retained input. */
export const ReviewSessionInputV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('review_session.v1'),
  reviewerId: z.string().check(z.minLength(1)),
  tryIt: z.optional(ReviewTryItInputV1Schema),
  chooseFeatures: z.optional(z.literal(true)),
  planTryIt: z.optional(z.literal(true)),
  targetId: z.optional(z.string().check(z.minLength(1))),
}));

export const ReviewSettleRoundInputV1Schema = lazyZodSchema(() => z.strictObject({
  reviewRound: ReviewRoundBindingV1Schema,
  reviewerResults: z.array(StrictJsonValueSchema),
}));
export type ReviewSettleRoundInputV1 = z.infer<typeof ReviewSettleRoundInputV1Schema>;

/** The settled round, with the reviewer Runs a walkthrough of it reads. */
export const ReviewSettledRoundV1Schema = lazyZodSchema(() => z.strictObject({
  ...ReviewRoundBindingV1Schema.shape,
  reviewRunIds: z.optional(z.array(z.string().check(z.minLength(1))).check(z.minLength(1))),
}));

export type ReviewRunContinuityV1 =
  | Readonly<{ ok: true; continuity: 'continues'; savedWork?: true }>
  | Readonly<{ ok: true; continuity: 'fresh'; savedWork?: never }>
  | Readonly<{ ok: false; errorCode: 'review_follow_up_ended' | 'review_follow_up_not_resumable'
    | 'review_follow_up_resume_unavailable'; error: string }>;

/**
 * Continuity from exact host facts; ordinary active-run admission remains with the Run owner.
 * A new round starts a reviewer that cannot continue fresh; a follow-up question needs the reviewer that was asked.
 */
export function resolveReviewRunContinuityV1(
  run: Pick<ExecutionRunPublicState, 'status' | 'retentionPolicy' | 'lifecycle' | 'reviewSavedWorkAvailable'>,
  input: Readonly<{ kind: 'new_round'; fresh?: boolean } | { kind: 'follow_up' }>,
): ReviewRunContinuityV1 {
  if (input.kind === 'new_round') {
    if (input.fresh) return { ok: true, continuity: 'fresh' };
    if (run.reviewSavedWorkAvailable) return { ok: true, continuity: 'continues', savedWork: true };
    if (run.status === 'cancelled' && run.retentionPolicy === 'resumable'
      && (run.lifecycle?.state === 'recoverable' || run.lifecycle?.state === 'recoverable_with_input')) {
      return { ok: true, continuity: 'continues' };
    }
    const retained = resolveReviewRunContinuityV1(run, { kind: 'follow_up' });
    return retained.ok ? retained : { ok: true, continuity: 'fresh' };
  }
  if (run.status === 'cancelled' || run.status === 'failed' || run.status === 'timeout') {
    return { ok: false, errorCode: 'review_follow_up_ended', error: 'The review ended without a resumable result' };
  }
  if (run.retentionPolicy !== 'resumable') {
    return { ok: false, errorCode: 'review_follow_up_not_resumable', error: 'The review was not retained for follow-up' };
  }
  const state = run.lifecycle?.state;
  if (state !== 'current' && state !== 'recoverable' && state !== 'recoverable_with_input') {
    return { ok: false, errorCode: 'review_follow_up_resume_unavailable', error: 'The retained reviewer session is unavailable' };
  }
  return { ok: true, continuity: 'continues' };
}

/** `fresh` asks for a new reviewer although the previous one could continue; one that cannot starts fresh anyway. */
export const ReviewNativeNewRoundInputV1Schema = lazyZodSchema(() => z.strictObject({
  fresh: z.optional(z.boolean()),
  /** Another Agent or model reads this round, starting fresh. Omission repeats the Run's own reviewer. */
  reviewer: z.optional(ReviewReviewerChangeV1Schema),
  scope: z.optional(ReviewNewRoundScopeV1Schema),
  subject: z.optional(ReviewDocumentSubjectV1Schema),
  /** Legacy input retained for older clients and saved approvals. */
  costConsent: z.optional(z.boolean()),
  /** The Review the person continues. Only the device that sends the request reads it, to pick that Discussion's key. */
  continuedReviewId: z.optional(z.string().check(z.minLength(1))),
}));

/** Person-only records and explicit native routing share the existing Workflow replay Action. */
export const ReviewNewRoundInputV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ reviewId: z.string().check(z.minLength(1)), scope: z.optional(ReviewNewRoundScopeV1Schema),
    subject: ReviewNativeNewRoundInputV1Schema.shape.subject }),
  z.strictObject({ runId: z.string().check(z.minLength(1)), costConsent: z.optional(z.boolean()),
    continuedReviewId: ReviewNativeNewRoundInputV1Schema.shape.continuedReviewId,
    scope: z.optional(ReviewNewRoundScopeV1Schema),
    subject: z.optional(ReviewDocumentSubjectV1Schema),
    tryItScope: z.optional(ReviewTryItRoundScopeV1Schema),
    /** Retry only these admitted reviewers in a new round; earlier findings carry over by identity. */
    reviewerIds: z.optional(z.array(z.string().check(z.minLength(1))).check(z.minLength(1))),
    /** New options or another Agent per reviewer id; the others run as before. */
    reviewers: z.optional(z.record(z.string().check(z.minLength(1)), ReviewWorkflowReviewerUpdateV1Schema)) })
    .check(z.refine(input => (input.scope !== 'new_commits' || input.reviewerIds === undefined)
      && (input.tryItScope !== 'failed_only' || (input.scope !== 'new_commits' && !input.reviewerIds && !input.reviewers && !input.subject)))),
  z.strictObject({ runId: z.string().check(z.minLength(1)), sessionId: z.string().check(z.minLength(1)),
    ...ReviewNativeNewRoundInputV1Schema.shape }),
  z.strictObject({ runId: z.string().check(z.minLength(1)), target: z.strictObject({ kind: z.literal('detached') }),
    ...ReviewNativeNewRoundInputV1Schema.shape,
    reviewChoicesReceipt: z.optional(z.base64()),
  }),
]));

export const ReviewNativeNewRoundResultV1Schema = lazyZodSchema(() => z.looseObject({
  ...ExecutionRunStartResponseSchema.shape,
  reviewRound: ReviewRoundBindingV1Schema,
  comparisonId: z.optional(z.string().check(z.minLength(1))),
  narration: z.optional(ExecutionRunActionResponseSchema),
}));

export const ReviewNewRoundResultV1Schema: z.ZodMiniUnion<readonly [
    typeof ReviewPreparedRoundV1Schema,
    typeof WorkflowRunStartResultV1Schema,
    typeof ReviewNativeNewRoundResultV1Schema,
]> = lazyZodSchema(() => z.union([
  ReviewPreparedRoundV1Schema,
  WorkflowRunStartResultV1Schema,
  ReviewNativeNewRoundResultV1Schema,
]));
