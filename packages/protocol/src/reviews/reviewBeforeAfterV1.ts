import { BrowserAutomationErrorCodeV1Schema } from '../browser/automation/errors.js';
import { BrowserCheckOutcomeV1Schema } from '../browser/automation/v1.js';
import { BrowserEvidenceSessionMediaReferenceV1Schema, readBrowserRecordingChapterStillOffsetMsV1 } from '../browser/recording/v1.js';
import { BrowserHttpUrlV1Schema } from '../browser/url.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { BinaryBlobReferenceV1Schema } from '../storage/binaryBlobV1.js';
import { z } from '../zodRuntimePolicy.js';
import { WorkflowReviewCaptureReasonV1Schema } from '../workflows/workflowDiscussionCaptureV1.js';
import { WorkflowInvocationRecordIdSchema, WorkflowRunIdV1Schema } from '../workflows/workflowIdsV1.js';
import { WORKFLOW_NOT_SET_UP } from '../workflows/workflowOperationErrorCodeV1.js';
import {
  WorkflowInvocationFilmDroppedReasonV1Schema, WorkflowInvocationFilmNotKeptReasonV1Schema, type WorkflowInvocationFilmV1,
} from '../workflows/workflowProgressV1.js';
import { WorkflowRunStateV1Schema } from '../workflows/workflowRunStateV1.js';
import {
  ReviewTryItRecordingV1Schema, ReviewTryItStepRefV1Schema, normalizeReviewTryItStepAddressV1, readReviewTryItMomentV1, reviewTryItStepAddressKeyV1,
  type ReviewTryItReportV1, type ReviewTryItStepAddressV1,
} from './reviewTryItV1.js';

const MomentUnavailableV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('unavailable'),
  reason: z.union([
    z.enum(['run_not_found', 'not_run', 'saving', WORKFLOW_NOT_SET_UP]),
    BrowserAutomationErrorCodeV1Schema,
    WorkflowInvocationFilmDroppedReasonV1Schema,
    WorkflowInvocationFilmNotKeptReasonV1Schema,
    WorkflowReviewCaptureReasonV1Schema,
  ]),
}));
export type ReviewBeforeAfterUnavailableV1 = z.infer<typeof MomentUnavailableV1Schema>;

const momentTimes = () => ({
  startMs: z.number().check(z.int(), z.nonnegative()),
  atMs: z.number().check(z.int(), z.nonnegative()),
});
const HeadMomentV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('session_recording'),
  sessionId: ReviewTryItStepRefV1Schema.shape.reviewId,
  recordingId: ReviewTryItRecordingV1Schema.shape.recordingId,
  mediaRef: BrowserEvidenceSessionMediaReferenceV1Schema,
  ...momentTimes(),
}));
export type ReviewBeforeAfterHeadMomentV1 = z.infer<typeof HeadMomentV1Schema>;

const BaseMomentV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('workflow_film'),
  invocationId: WorkflowInvocationRecordIdSchema,
  download: BinaryBlobReferenceV1Schema,
  ...momentTimes(),
}));
export type ReviewBeforeAfterBaseMomentV1 = z.infer<typeof BaseMomentV1Schema>;

const BaseRunV1Schema = lazyZodSchema(() => z.strictObject({
  url: BrowserHttpUrlV1Schema,
  /** Null when the supplied app address has no established serving revision. */
  revision: z.nullable(z.string()),
  run: z.strictObject({ id: WorkflowRunIdV1Schema, state: WorkflowRunStateV1Schema }),
}));
export type ReviewBeforeAfterRunV1 = z.infer<typeof BaseRunV1Schema>;

const RunUnavailableV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('unavailable'), reason: z.literal('run_not_found'),
}));
type RunUnavailable = z.infer<typeof RunUnavailableV1Schema>;

export const ReviewBeforeAfterReadV1Schema = lazyZodSchema(() => z.strictObject({
  base: z.union([BaseRunV1Schema, RunUnavailableV1Schema]),
  steps: z.array(z.strictObject({
    address: z.omit(ReviewTryItStepRefV1Schema, { reviewId: true, roundOrdinal: true, reviewerId: true }),
    before: z.union([BaseMomentV1Schema, MomentUnavailableV1Schema]),
    beforeCheck: z.optional(z.strictObject({
      met: BrowserCheckOutcomeV1Schema.shape.met,
      observed: BrowserCheckOutcomeV1Schema.shape.observed,
    })),
    after: z.union([HeadMomentV1Schema, MomentUnavailableV1Schema]),
  })),
}));
export type ReviewBeforeAfterReadV1 = z.infer<typeof ReviewBeforeAfterReadV1Schema>;

type StepReplay = Readonly<{
  address: ReviewTryItStepAddressV1;
  requestIds: readonly string[];
  /** The request whose check decided: its picture, or none. */
  decidedBy?: string | null;
  reason?: ReviewBeforeAfterUnavailableV1['reason'];
  beforeCheck?: ReviewBeforeAfterReadV1['steps'][number]['beforeCheck'];
}>;

type OpenedComparison = Readonly<{
  base: ReviewBeforeAfterRunV1;
  invocationId?: string;
  film?: WorkflowInvocationFilmV1;
  reached: readonly StepReplay[];
  setupFailure?: typeof WORKFLOW_NOT_SET_UP;
}>;

function unavailable(reason: ReviewBeforeAfterUnavailableV1['reason']): ReviewBeforeAfterUnavailableV1 {
  return { kind: 'unavailable', reason };
}

function uniqueBy<Key, Value>(entries: readonly Value[], keyOf: (value: Value) => Key): Map<Key, Value | null> {
  const index = new Map<Key, Value | null>();
  for (const value of entries) {
    const key = keyOf(value);
    index.set(key, index.has(key) ? null : value);
  }
  return index;
}

/** Projects an opened Review and, when authorized, the exact base Run's retained evidence. */
export function projectReviewBeforeAfterV1(
  report: ReviewTryItReportV1,
  comparison: OpenedComparison | RunUnavailable,
): ReviewBeforeAfterReadV1 {
  const base = 'base' in comparison ? comparison.base : comparison;
  const before = 'base' in comparison ? readBaseMoments(comparison) : () => ({ before: comparison });
  return {
    base,
    steps: report.steps.map(step => {
      const address = normalizeReviewTryItStepAddressV1(step);
      const moment = readReviewTryItMomentV1(report, step);
      const after = moment?.recording.sessionId && moment.recording.mediaRef && moment.stillAtMs !== null
        ? { kind: 'session_recording' as const, sessionId: moment.recording.sessionId, recordingId: moment.recording.recordingId,
            mediaRef: moment.recording.mediaRef,
            startMs: moment.startMs, atMs: moment.stillAtMs }
        : unavailable(step.verdict === 'not_run' ? 'not_run' : 'capture_unavailable');
      return { address, ...before(address), after };
    }),
  };
}

function readBaseMoments({ invocationId, film, reached, setupFailure }: OpenedComparison) {
  const steps = uniqueBy(reached, step => reviewTryItStepAddressKeyV1(step.address));
  const chapters = film?.status === 'kept' ? uniqueBy(film.chapters, chapter => chapter.automationRequestId) : undefined;
  const readMoment = (step: StepReplay | null | undefined): ReviewBeforeAfterBaseMomentV1 | ReviewBeforeAfterUnavailableV1 => {
    if (!step?.requestIds.length) return unavailable(step?.reason ?? (step ? setupFailure : undefined) ?? 'not_run');
    if (!film || !invocationId) return unavailable('capture_unavailable');
    if (film.status === 'saving') return unavailable('saving');
    if (film.status !== 'kept') return unavailable(film.reason);
    for (const requestId of step.decidedBy === undefined ? [...step.requestIds].reverse() : step.decidedBy === null ? [] : [step.decidedBy]) {
      const chapter = chapters?.get(requestId);
      if (chapter) return { kind: 'workflow_film', invocationId, download: film.download,
        startMs: chapter.startOffsetMs, atMs: readBrowserRecordingChapterStillOffsetMsV1(chapter) };
    }
    return unavailable(step.reason ?? 'capture_unavailable');
  };
  return (address: ReviewTryItStepAddressV1) => {
    const step = steps.get(reviewTryItStepAddressKeyV1(address));
    return { before: readMoment(step), ...(step?.beforeCheck ? { beforeCheck: step.beforeCheck } : {}) };
  };
}
