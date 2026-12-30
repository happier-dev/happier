import { BrowserEvidenceSessionMediaReferenceV1Schema, BrowserRecordingActionChapterV1Schema } from '../browser/recording/v1.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { BrowserHttpUrlV1Schema } from '../browser/url.js';

const Id = z.string().check(z.minLength(1));
const Count = z.number().check(z.int(), z.minimum(1));

/**
 * One tried step. Two testers may disagree about the same step on the same target, so the tester (the round's reviewer
 * id), row, occurrence and attempt stay on every reference to it.
 */
const stepAddressFields = {
  scenarioId: Id,
  stepId: Id,
  targetId: Id,
  /** The data row this step ran for, when its scenario runs once per row. */
  row: z.optional(Id),
  /** Which time the step was reached within one attempt, from 1. */
  occurrence: Count,
  /** Which try of the scenario, from 1. An earlier result stays beside a later one. */
  attempt: Count,
};

export const ReviewTryItStepRefV1Schema = lazyZodSchema(() => z.strictObject({
  reviewId: Id,
  roundOrdinal: Count,
  reviewerId: Id,
  ...stepAddressFields,
}));
export type ReviewTryItStepRefV1 = z.infer<typeof ReviewTryItStepRefV1Schema>;
export type ReviewTryItStepAddressV1 = Omit<ReviewTryItStepRefV1, 'reviewId' | 'roundOrdinal' | 'reviewerId'>;

/** A missed expectation is `failed`; a step that could not be carried out is `could_not_do`. */
export const ReviewTryItVerdictV1Schema = lazyZodSchema(() => z.enum(['passed', 'failed', 'could_not_do', 'not_run']));
export type ReviewTryItVerdictV1 = z.infer<typeof ReviewTryItVerdictV1Schema>;

const modelStepAddress = {
  ...stepAddressFields,
  occurrence: z.optional(Count),
  attempt: z.optional(Count),
};
export const ReviewTryItModelStepRefV1Schema = lazyZodSchema(() => z.strictObject(modelStepAddress));

export function normalizeReviewTryItStepAddressV1(
  address: z.infer<typeof ReviewTryItModelStepRefV1Schema>,
): ReviewTryItStepAddressV1 {
  const { scenarioId, stepId, targetId, row, occurrence = 1, attempt = 1 } = address;
  return { scenarioId, stepId, targetId, ...(row === undefined ? {} : { row }), occurrence, attempt };
}

export function reviewTryItStepAddressKeyV1(address: ReviewTryItStepAddressV1): string {
  return JSON.stringify([address.scenarioId, address.stepId, address.targetId, address.row, address.occurrence, address.attempt]);
}

export const ReviewTryItModelReportV1Schema = lazyZodSchema(() => z.strictObject({
  scenarios: z.array(z.strictObject({
    scenarioId: Id, title: Id,
    steps: z.array(z.strictObject({
      stepId: modelStepAddress.stepId, targetId: modelStepAddress.targetId,
      row: modelStepAddress.row, occurrence: modelStepAddress.occurrence, attempt: modelStepAddress.attempt,
      title: Id, verdict: ReviewTryItVerdictV1Schema,
      expected: z.optional(z.string()), observed: z.optional(z.string()), reason: z.optional(z.string()),
      requestIds: z.array(Id),
    })),
  })),
  notCovered: z.array(Id),
}));
export type ReviewTryItModelReportV1 = z.infer<typeof ReviewTryItModelReportV1Schema>;

export const ReviewTryItTargetV1Schema = lazyZodSchema(() => z.strictObject({
  targetId: Id,
  kind: z.enum(['browser', 'simulator', 'computer']),
  label: z.optional(Id),
  machineId: z.optional(Id),
  viewport: z.optional(z.strictObject({ width: Count, height: Count })),
}));
export type ReviewTryItTargetV1 = z.infer<typeof ReviewTryItTargetV1Schema>;

const reviewTryItBrowserTargetFields = {
  targetId: Id,
  kind: z.literal('browser'),
  label: z.optional(Id),
  viewport: ReviewTryItTargetV1Schema.shape.viewport,
};

const reviewTryItAppFields = {
  app: z.strictObject({ url: BrowserHttpUrlV1Schema }),
  signIn: z.optional(z.strictObject({ profileId: Id })),
};

export const ReviewTryItInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...reviewTryItAppFields,
  targets: z.array(z.strictObject(reviewTryItBrowserTargetFields)).check(z.minLength(1),
    z.refine(targets => new Set(targets.map(target => target.targetId)).size === targets.length, 'Target ids must be unique')),
}));

export type ReviewTryItInputV1 = z.infer<typeof ReviewTryItInputV1Schema>;

/** A saved habit may omit the app address. A runnable Try it step still requires it. */
export const ReviewHabitTryItInputV1Schema = lazyZodSchema(() => z.extend(ReviewTryItInputV1Schema, {
  app: z.optional(ReviewTryItInputV1Schema.shape.app),
}));
export type ReviewHabitTryItInputV1 = z.infer<typeof ReviewHabitTryItInputV1Schema>;

/** Media without a reference was not retained; the results it would have shown are still valid. */
export const ReviewTryItRecordingV1Schema = lazyZodSchema(() => z.strictObject({
  recordingId: Id,
  targetId: Id,
  coverage: z.enum(['complete', 'partial', 'unavailable']),
  /** The Session that keeps the media. */
  sessionId: z.optional(Id),
  mediaRef: z.optional(BrowserEvidenceSessionMediaReferenceV1Schema),
  durationMs: z.optional(z.number().check(z.int(), z.nonnegative())),
  chapters: z.array(BrowserRecordingActionChapterV1Schema),
}));
export type ReviewTryItRecordingV1 = z.infer<typeof ReviewTryItRecordingV1Schema>;

/** What the host carried out for a step. A test kept from this evidence replays these, without the tester's model. */
export const ReviewTryItActionV1Schema = lazyZodSchema(() => z.strictObject({
  requestId: Id,
  actionId: Id,
  /** Review-safe projection of the request. */
  input: z.optional(StrictJsonValueSchema),
  /** The Review omits this request operand. An unobserved field has no confirmed protection status. */
  withheldOperand: z.optional(z.strictObject({ protection: z.enum(['protected', 'unobserved']) })),
  status: z.enum(['succeeded', 'failed', 'canceled']),
  errorCode: z.optional(Id),
}));
export type ReviewTryItActionV1 = z.infer<typeof ReviewTryItActionV1Schema>;

export const ReviewTryItStepResultV1Schema = lazyZodSchema(() => z.strictObject({
  ...stepAddressFields,
  title: Id,
  verdict: ReviewTryItVerdictV1Schema,
  /** Source of the verdict. Older reports did not record its source. */
  verification: z.optional(z.enum(['checked', 'self_reported', 'unavailable'])),
  expected: z.optional(z.string()),
  observed: z.optional(z.string()),
  /** Why the step was not carried out or not reached. */
  reason: z.optional(z.string()),
  actions: z.array(ReviewTryItActionV1Schema),
  moments: z.array(z.strictObject({ recordingId: Id, chapterId: Id })),
}));
export type ReviewTryItStepResultV1 = z.infer<typeof ReviewTryItStepResultV1Schema>;

/** One tester's result in one round, kept with that reviewer's outcome. */
export const ReviewTryItReportV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  targets: z.array(ReviewTryItTargetV1Schema),
  scenarios: z.array(z.strictObject({ scenarioId: Id, title: Id })),
  steps: z.array(ReviewTryItStepResultV1Schema),
  recordings: z.array(ReviewTryItRecordingV1Schema),
  /** Transcript address for this tester's exact admitted turn. Contains no message content. */
  sourceTurn: z.optional(z.strictObject({
    sessionId: Id, invocationRecordId: Id,
    startSeqInclusive: z.number().check(z.int(), z.nonnegative()),
    endSeqInclusive: z.number().check(z.int(), z.nonnegative()),
  }).check(z.refine(turn => turn.startSeqInclusive <= turn.endSeqInclusive))),
  /** What this check couldn't see, in the tester's words. */
  notCovered: z.array(Id),
}));
export type ReviewTryItReportV1 = z.infer<typeof ReviewTryItReportV1Schema>;

/** The step a finding or a saved test points to. Another attempt, row or target never stands in for it. */
export function findReviewTryItStepV1(report: ReviewTryItReportV1, address: ReviewTryItStepAddressV1): ReviewTryItStepResultV1 | null {
  const key = reviewTryItStepAddressKeyV1(address);
  let match: ReviewTryItStepResultV1 | null = null;
  for (const step of report.steps) {
    if (reviewTryItStepAddressKeyV1(step) !== key) continue;
    if (match) return null;
    match = step;
  }
  return match;
}
