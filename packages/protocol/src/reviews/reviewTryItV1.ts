import { BrowserEvidenceSessionMediaReferenceV1Schema, BrowserRecordingActionChapterV1Schema, BrowserRecordingOutcomeReasonV1Schema, readBrowserRecordingChapterStillOffsetMsV1 } from '../browser/recording/v1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { BrowserHttpOriginV1Schema, BrowserHttpUrlV1Schema } from '../browser/url.js';
import { BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 } from '../actions/actionIdsBrowser.js';

export const REVIEW_TRY_IT_NO_READABLE_REPORT = 'The tester did not return a readable Try it report.';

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

export const ReviewTryItRoundScopeV1Schema = lazyZodSchema(() => z.enum(['failed_only', 'everything']));
export type ReviewTryItRoundScopeV1 = z.infer<typeof ReviewTryItRoundScopeV1Schema>;

const expectationFields = {
  scenarioId: Id, row: z.optional(Id), title: Id,
  /** Why the feature was chosen, for a first attempt with no previous steps. */
  reason: z.optional(Id),
  steps: z.array(z.strictObject({ stepId: Id, occurrence: Count, title: Id, expected: z.optional(z.string()) })),
};

export const ReviewTryItRetryExpectationV1Schema = lazyZodSchema(() => z.strictObject({
  ...expectationFields, targetId: Id,
}));

/** A plan is shared by the sizes before any of them get a view. */
export const ReviewTryItPlanV1Schema = lazyZodSchema(() => z.strictObject({
  expectations: z.array(z.strictObject({
    ...expectationFields,
    steps: expectationFields.steps.check(z.minLength(1), z.refine(steps =>
      new Set(steps.map(({ stepId, occurrence }) => JSON.stringify([stepId, occurrence]))).size === steps.length)),
  })).check(z.minLength(1), z.refine(expectations =>
    new Set(expectations.map(({ scenarioId, row }) => JSON.stringify([scenarioId, row]))).size === expectations.length)),
}));
export type ReviewTryItPlanV1 = z.infer<typeof ReviewTryItPlanV1Schema>;
export type ReviewTryItRetryExpectationV1 = z.infer<typeof ReviewTryItRetryExpectationV1Schema>;
export const ReviewTryItRetryV1Schema = lazyZodSchema(() => z.record(Id, z.array(ReviewTryItRetryExpectationV1Schema)));
export type ReviewTryItRetryV1 = z.infer<typeof ReviewTryItRetryV1Schema>;

/** A missed expectation is `failed`; a step that could not be carried out is `could_not_do`. */
export const ReviewTryItVerdictV1Schema = lazyZodSchema(() => z.enum(['passed', 'failed', 'could_not_do', 'not_run']));
export type ReviewTryItVerdictV1 = z.infer<typeof ReviewTryItVerdictV1Schema>;

const modelStepAddress = {
  ...stepAddressFields,
  /** Models also write an empty text for a row that isn't there. */
  row: z.optional(z.string()),
  occurrence: z.optional(Count),
  attempt: z.optional(Count),
};
export const ReviewTryItModelStepRefV1Schema = lazyZodSchema(() => z.strictObject(modelStepAddress));

export function normalizeReviewTryItStepAddressV1(
  address: z.infer<typeof ReviewTryItModelStepRefV1Schema>,
): ReviewTryItStepAddressV1 {
  const { scenarioId, stepId, targetId, row, occurrence = 1, attempt = 1 } = address;
  return { scenarioId, stepId, targetId, ...(row ? { row } : {}), occurrence, attempt };
}

export function reviewTryItStepAddressKeyV1(address: ReviewTryItStepAddressV1): string {
  return JSON.stringify([address.scenarioId, address.stepId, address.targetId, address.row, address.occurrence, address.attempt]);
}

export const ReviewTryItModelReportV1Schema = lazyZodSchema(() => z.strictObject({
  howToTry: z.optional(z.string()),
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
  app: z.strictObject({ url: BrowserHttpUrlV1Schema, name: z.optional(Id) }),
  signIn: z.optional(z.strictObject({ profileId: Id, name: z.optional(Id) })),
};

export const ReviewTryItChosenFeaturesV1Schema = lazyZodSchema(() => z.array(z.strictObject({
  name: z.pipe(Id, z.transform(name => name.replace(/(?:\.md)+$/, ''))).check(
    z.refine(name => name.length > 0 && name !== '.' && name !== '..' && !/[\\/]/.test(name),
      'Use the feature name without .md')),
  title: Id,
  reason: Id,
})).check(z.refine(features => new Set(features.map(feature => feature.name)).size === features.length,
  'Feature names must be unique')));
export type ReviewTryItChosenFeaturesV1 = z.infer<typeof ReviewTryItChosenFeaturesV1Schema>;

/** The features a tester that chooses its own names on the first line of its first answer, before it tries anything. */
export function readReviewTryItChosenFeaturesV1(answer: string): ReviewTryItChosenFeaturesV1 | undefined {
  const firstLine = answer.trimStart().split('\n', 1)[0]!;
  if (!firstLine.startsWith('{"chosenFeatures":')) return undefined;
  try {
    return ReviewTryItChosenFeaturesV1Schema.safeParse((JSON.parse(firstLine) as { chosenFeatures?: unknown }).chosenFeatures).data;
  } catch {
    return undefined;
  }
}

const reviewTryItFields = {
  ...reviewTryItAppFields,
  targets: z.array(z.strictObject(reviewTryItBrowserTargetFields)).check(z.minLength(1),
    z.refine(targets => new Set(targets.map(target => target.targetId)).size === targets.length, 'Target ids must be unique')),
};

export const ReviewTryItInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...reviewTryItFields,
  chosenFeatures: z.optional(ReviewTryItChosenFeaturesV1Schema),
  /** The tester goes through the whole app and posts each feature it finds. */
  exploreApp: z.optional(z.literal(true)),
}));

export type ReviewTryItInputV1 = z.infer<typeof ReviewTryItInputV1Schema>;

/** A saved habit may omit the app address. A runnable Try it step still requires it. */
export const ReviewHabitTryItInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...reviewTryItFields,
  app: z.optional(reviewTryItAppFields.app),
}));
export type ReviewHabitTryItInputV1 = z.infer<typeof ReviewHabitTryItInputV1Schema>;

/** Media without a reference was not retained; the results it would have shown are still valid. */
export const ReviewTryItRecordingV1Schema = lazyZodSchema(() => z.strictObject({
  recordingId: Id,
  targetId: Id,
  coverage: z.enum(['complete', 'partial', 'unavailable']),
  /** Why the media is missing or stops early. Older reports did not record it. */
  outcomeReason: z.optional(BrowserRecordingOutcomeReasonV1Schema),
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
  withheldOperand: z.optional(z.discriminatedUnion('protection', [
    z.strictObject({ protection: z.literal('protected'), locator: z.optional(z.string().check(z.minLength(1))) }),
    z.strictObject({ protection: z.literal('unobserved') }),
  ])),
  status: z.enum(['succeeded', 'failed', 'canceled']),
  errorCode: z.optional(Id),
}));
export type ReviewTryItActionV1 = z.infer<typeof ReviewTryItActionV1Schema>;

export const ReviewTryItStepResultV1Schema = lazyZodSchema(() => z.strictObject({
  ...stepAddressFields,
  title: Id,
  verdict: ReviewTryItVerdictV1Schema,
  /** The Browser address at the check, with private URL values removed. */
  pageUrl: z.optional(BrowserHttpUrlV1Schema),
  /** Source of the verdict. Older reports did not record its source. */
  verification: z.optional(z.enum(['checked', 'self_reported', 'unavailable'])),
  expected: z.optional(z.string()),
  observed: z.optional(z.string()),
  /** Why the step was not carried out or not reached. */
  reason: z.optional(z.string()),
  actions: z.array(ReviewTryItActionV1Schema),
  moments: z.array(z.strictObject({ recordingId: Id, chapterId: Id })),
  /** Timeline identity of the check that decided this step. Null means the host could not establish its identity. */
  decidingChapterId: z.optional(z.nullable(Id)),
  /** Original observation when this result was carried into a later round. */
  carriedFrom: z.optional(ReviewTryItStepRefV1Schema),
}));
export type ReviewTryItStepResultV1 = z.infer<typeof ReviewTryItStepResultV1Schema>;

export const ReviewTryItComparisonAddressV1Schema = lazyZodSchema(() => z.pick(ReviewTryItStepRefV1Schema, {
  reviewId: true, roundOrdinal: true, reviewerId: true,
}));
export type ReviewTryItComparisonAddressV1 = z.infer<typeof ReviewTryItComparisonAddressV1Schema>;

const ReviewTryItComparisonBaseUrlV1Schema = lazyZodSchema(() => z.string().check(z.url(), z.refine(value => {
  const url = URL.canParse(value) ? new URL(value) : null;
  return url !== null && (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password;
})));

export const ReviewTryItComparisonLinkV1Schema = lazyZodSchema(() => z.strictObject({
  runId: Id, baseUrl: z.pipe(ReviewTryItComparisonBaseUrlV1Schema, z.transform(value => {
    const url = new URL(value);
    url.search = '';
    url.hash = '';
    return url.href;
  })),
}));
export type ReviewTryItComparisonLinkV1 = z.infer<typeof ReviewTryItComparisonLinkV1Schema>;

export const ReviewTryItComparisonStartV1Schema = lazyZodSchema(() => z.extend(ReviewTryItComparisonAddressV1Schema, {
  baseUrl: ReviewTryItComparisonBaseUrlV1Schema,
  machineId: z.optional(Id),
  cwd: z.optional(Id),
}));
export type ReviewTryItComparisonStartV1 = z.infer<typeof ReviewTryItComparisonStartV1Schema>;

const ReviewTryItSourceTurnV1Schema = z.strictObject({
  sessionId: Id, invocationRecordId: Id,
  startSeqInclusive: z.number().check(z.int(), z.nonnegative()),
  endSeqInclusive: z.number().check(z.int(), z.nonnegative()),
}).check(z.refine(turn => turn.startSeqInclusive <= turn.endSeqInclusive));

/** One tester's result in one round, kept with that reviewer's outcome. */
export const ReviewTryItReportV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  /** Setup instructions from this tester, cleared by the report writer before storage. */
  howToTry: z.optional(Id),
  /** Names captured for this run, independent of later renames or removals. */
  appName: z.optional(Id),
  signInName: z.optional(Id),
  machineName: z.optional(Id),
  targets: z.array(ReviewTryItTargetV1Schema),
  scenarios: z.array(z.strictObject({ scenarioId: Id, title: Id, reason: z.optional(Id) })),
  steps: z.array(ReviewTryItStepResultV1Schema),
  recordings: z.array(ReviewTryItRecordingV1Schema),
  comparison: z.optional(ReviewTryItComparisonLinkV1Schema),
  /** The admitted app origin, used when a withheld navigation is replayed. */
  appOrigin: z.optional(BrowserHttpOriginV1Schema),
  /** Transcript address for this tester's exact admitted turn. Contains no message content. */
  sourceTurn: z.optional(ReviewTryItSourceTurnV1Schema),
  /** A split tester keeps the turn that did each size, including when a sibling stopped. */
  sourceTurnsByTarget: z.optional(z.record(Id, ReviewTryItSourceTurnV1Schema)),
  /** What this check couldn't see, in the tester's words. */
  notCovered: z.array(Id),
}));
export type ReviewTryItReportV1 = z.infer<typeof ReviewTryItReportV1Schema>;

type ReviewTryItSourceTurnsV1 = Pick<ReviewTryItReportV1, 'sourceTurn' | 'sourceTurnsByTarget'>;

export function readReviewTryItTargetTurnV1(report: ReviewTryItSourceTurnsV1, targetId: string) {
  if (!report.sourceTurnsByTarget) return report.sourceTurn;
  return Object.hasOwn(report.sourceTurnsByTarget, targetId) ? report.sourceTurnsByTarget[targetId] : null;
}

export function readReviewTryItTurnsV1(report: ReviewTryItSourceTurnsV1) {
  return report.sourceTurnsByTarget ? Object.values(report.sourceTurnsByTarget) : report.sourceTurn ? [report.sourceTurn] : [];
}

/** The same expectation across a round's tester reports. */
export function reviewTryItRoundExpectationKeyV1(
  { targetId, scenarioId, title, row }: Pick<ReviewTryItStepAddressV1, 'scenarioId' | 'targetId' | 'row'> & Readonly<{ title: string }>,
): string {
  return JSON.stringify([targetId, scenarioId, title, row ?? null]);
}

export function reviewTryItRoundExpectationIdV1(
  roundOrdinal: number,
  expectation: Parameters<typeof reviewTryItRoundExpectationKeyV1>[0],
): string {
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify([roundOrdinal, reviewTryItRoundExpectationKeyV1(expectation)]))));
}

export const REVIEW_TRY_IT_VERDICT_ORDER_V1: readonly ReviewTryItVerdictV1[] = ['failed', 'could_not_do', 'not_run', 'passed'];

export function worstReviewTryItVerdictV1(verdicts: readonly ReviewTryItVerdictV1[]): ReviewTryItVerdictV1 {
  return REVIEW_TRY_IT_VERDICT_ORDER_V1.find(verdict => verdicts.includes(verdict)) ?? 'not_run';
}

export function reviewTryItExpectationKeyV1(step: Pick<ReviewTryItStepAddressV1, 'scenarioId' | 'targetId' | 'row'>): string {
  return JSON.stringify([step.scenarioId, step.targetId, step.row]);
}

/** A target and data row can have their own result for the same scenario. Its latest attempt decides. */
export function projectReviewTryItExpectationsV1(report: ReviewTryItReportV1) {
  const titles = new Map(report.scenarios.map(scenario => [scenario.scenarioId, scenario.title]));
  const groups = new Map<string, ReviewTryItStepResultV1[]>();
  for (const step of report.steps) {
    const key = reviewTryItExpectationKeyV1(step);
    const group = groups.get(key);
    if (group) group.push(step);
    else groups.set(key, [step]);
  }
  return [...groups].map(([key, all]) => {
    const first = all[0]!;
    const attempts = [...new Set(all.map(step => step.attempt))].sort((a, b) => a - b);
    const steps = all.filter(step => step.attempt === attempts.at(-1));
    return { key, scenarioId: first.scenarioId, targetId: first.targetId, row: first.row,
      title: titles.get(first.scenarioId) ?? first.title, attempts, all, steps,
      verdict: worstReviewTryItVerdictV1(steps.map(step => step.verdict)) };
  });
}

export type ReviewTryItFeatureV1 = Readonly<{
  scenarioId: string;
  title: string;
  reason: string;
  reached: boolean;
  reachedTargets: readonly ReviewTryItTargetV1[];
  notReachedTargets: readonly ReviewTryItTargetV1[];
}>;

/** The chosen features of the round, with the targets assigned to each feature by its testers. */
export function projectReviewTryItFeaturesV1(reports: readonly ReviewTryItReportV1[]): readonly ReviewTryItFeatureV1[] {
  type Feature = { title: string; reason: string; targets: Map<string, ReviewTryItTargetV1>; reached: Set<string> };
  const features = new Map<string, Feature>();
  for (const { scenarios, targets, steps } of reports) {
    const chosen = new Map<string, Feature>();
    for (const { scenarioId, title, reason } of scenarios) {
      if (reason === undefined) continue;
      const feature = features.get(scenarioId) ?? { title, reason, targets: new Map(), reached: new Set<string>() };
      features.set(scenarioId, feature);
      chosen.set(scenarioId, feature);
      for (const target of targets) feature.targets.set(target.targetId, target);
    }
    for (const { scenarioId, targetId, verdict, verification } of steps) {
      if (verdict !== 'not_run' && verification !== 'unavailable') chosen.get(scenarioId)?.reached.add(targetId);
    }
  }
  return [...features].map(([scenarioId, { title, reason, targets, reached }]) => {
    const reachedTargets: ReviewTryItTargetV1[] = [];
    const notReachedTargets: ReviewTryItTargetV1[] = [];
    for (const target of targets.values()) (reached.has(target.targetId) ? reachedTargets : notReachedTargets).push(target);
    return { scenarioId, title, reason, reached: reachedTargets.length > 0, reachedTargets, notReachedTargets };
  });
}

/** What "Failed only" tries again: everything that ended failed or couldn't be done. The rest is carried over. */
export function retriedReviewTryItExpectationsV1(report: ReviewTryItReportV1) {
  return projectReviewTryItExpectationsV1(report).filter(({ verdict }) => verdict === 'failed' || verdict === 'could_not_do');
}

/** The next round retries failed expectations and starts chosen features no tester reached. */
export function projectReviewTryItRetryV1(
  reports: readonly ReviewTryItReportV1[],
): ReadonlyMap<ReviewTryItReportV1, readonly ReviewTryItRetryExpectationV1[]> {
  const unreached = new Set(projectReviewTryItFeaturesV1(reports).filter(feature => !feature.reached).map(feature => feature.scenarioId));
  return new Map(reports.map(report => {
    const expectations: ReviewTryItRetryExpectationV1[] = retriedReviewTryItExpectationsV1(report)
      .map(({ scenarioId, targetId, row, title, steps }) => ({
        scenarioId, targetId, ...(row === undefined ? {} : { row }), title,
        steps: steps.map(({ stepId, occurrence, title, expected }) => ({
          stepId, occurrence, title, ...(expected === undefined ? {} : { expected }),
        })),
      }));
    const retryTargets = new Set(expectations.map(({ scenarioId, targetId }) => reviewTryItExpectationKeyV1({ scenarioId, targetId })));
    for (const { scenarioId, title, reason } of report.scenarios) {
      if (reason === undefined || !unreached.has(scenarioId)) continue;
      for (const { targetId } of report.targets) {
        if (!retryTargets.has(reviewTryItExpectationKeyV1({ scenarioId, targetId }))) {
          expectations.push({ scenarioId, targetId, title, reason, steps: [] });
        }
      }
    }
    return [report, expectations];
  }));
}

type ReviewTryItRoundV1 = Pick<ReviewTryItStepRefV1, 'reviewId' | 'roundOrdinal'>;
export type ReviewTryItAddedExpectationV1 = Readonly<{ scenarioId: string; title: string }>;

const addedExpectationPrefix = (round: ReviewTryItRoundV1) => `try-it-add:${round.reviewId}:${round.roundOrdinal}:`;
const addedScenarioId = (id: string) => `added-${id}`;

/**
 * An expectation a person adds while the testers of a round work: an ordinary message to each tester's Session. Its
 * local ID names the round and the expectation, so those Sessions keep what was added and no other record is needed.
 */
export function createReviewTryItAddedExpectationV1(round: ReviewTryItRoundV1, id: string, title: string) {
  const expectation: ReviewTryItAddedExpectationV1 = { scenarioId: addedScenarioId(id), title };
  return { expectation, localId: `${addedExpectationPrefix(round)}${id}`, messageMeta: { displayText: title },
    message: `${title}

The sentence above is one more expectation for your Try it report. Try it last, on every target you were given, before you stop the recording. Report it as its own scenario with the scenarioId ${JSON.stringify(expectation.scenarioId)} and that sentence as its title. Go on with what you are doing: this message needs no answer of its own, and your final answer stays the one report.` };
}

/** The expectation a tester's user message added to this round; null for every other message. */
export function readReviewTryItAddedExpectationV1(
  round: ReviewTryItRoundV1, message: Readonly<{ localId?: unknown; displayText?: unknown }>,
): ReviewTryItAddedExpectationV1 | null {
  const prefix = addedExpectationPrefix(round);
  const { displayText, localId } = message;
  if (typeof localId !== 'string' || !localId.startsWith(prefix) || localId.length === prefix.length) return null;
  return typeof displayText === 'string' && displayText.trim()
    ? { scenarioId: addedScenarioId(localId.slice(prefix.length)), title: displayText } : null;
}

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

export type ReviewTryItMomentV1 = Readonly<{
  recording: ReviewTryItRecordingV1;
  startMs: number;
  atMs: number;
  /** Where the step's picture is in the recording. */
  stillAtMs: number | null;
}>;

/** The deciding Check's chapter, or the latest retained moment for an unchecked step. */
export function readReviewTryItMomentV1(report: ReviewTryItReportV1, step: ReviewTryItStepResultV1): ReviewTryItMomentV1 | null {
  const checked = step.verification === 'checked';
  const deciding = step.decidingChapterId;
  if (checked && deciding === null) return null;
  if (checked && deciding === undefined) {
    // Older reports could omit other successful check actions from failed steps, even when their chapters remained.
    if (step.verdict !== 'passed') return null;
    const checks = step.actions.filter(action => action.actionId === BROWSER_AUTOMATION_CHECK_ACTION_ID_V1);
    if (checks.length !== 1 || checks[0]?.status !== 'succeeded') return null;
  }
  let exact: ReviewTryItMomentV1 | null = null;
  for (const moment of [...step.moments].reverse()) {
    if (checked && deciding !== undefined && moment.chapterId !== deciding) continue;
    const recording = report.recordings.find(item => item.recordingId === moment.recordingId && item.targetId === step.targetId);
    const chapter = recording?.mediaRef && recording.chapters.find(item => item.chapterId === moment.chapterId);
    if (!recording || !chapter || (checked && (chapter.actionKind !== 'check' || chapter.status !== 'succeeded'))) continue;
    const result = { recording, startMs: chapter.startOffsetMs, atMs: chapter.endOffsetMs,
      stillAtMs: readBrowserRecordingChapterStillOffsetMsV1(chapter) };
    if (!checked) return result;
    if (exact) return null;
    exact = result;
  }
  return exact;
}
