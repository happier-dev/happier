import { BROWSER_VIEWPORT_PRESETS } from '@happier-dev/protocol/browser/input/v1';
import type { ReviewReviewerSelectionV1, ReviewStepV1 } from '@happier-dev/protocol/reviews/reviewStart';

import type { TranslationKey } from '@/text/i18n';

type StartedTryItStep = Extract<ReviewStepV1, { kind: 'try' }>;
type ReviewTryItTarget = StartedTryItStep['tryIt']['targets'][number];
/** The Try it step while it is authored: the app stays out until a person chooses one, so the shown one can follow what runs. */
export type ReviewTryItStep = Omit<StartedTryItStep, 'tryIt'> & Readonly<{
  tryIt: Omit<StartedTryItStep['tryIt'], 'app'> & Partial<Pick<StartedTryItStep['tryIt'], 'app'>>;
}>;
export type ReviewDraftStep = Exclude<ReviewStepV1, { kind: 'try' }> | ReviewTryItStep;

export type ReviewTryItSizeId = keyof typeof BROWSER_VIEWPORT_PRESETS;
export const REVIEW_TRY_IT_SIZE_IDS = Object.keys(BROWSER_VIEWPORT_PRESETS) as readonly ReviewTryItSizeId[];
/** What a size is called, where it is chosen and where its result stands. */
export const REVIEW_TRY_IT_SIZE_NAMES = {
  phone: 'reviewWalkthrough.start.tryIt.phone',
  smallPhone: 'reviewWalkthrough.start.tryIt.smallPhone',
  tablet: 'reviewWalkthrough.start.tryIt.tablet',
  laptop: 'reviewWalkthrough.start.tryIt.laptop',
  desktop: 'reviewWalkthrough.start.tryIt.desktop',
} as const satisfies Readonly<Record<ReviewTryItSizeId, TranslationKey>>;
export const REVIEW_TRY_IT_DEFAULT_SIZE: ReviewTryItSizeId = 'laptop';

const isSizeId = (id: string): id is ReviewTryItSizeId => Object.hasOwn(BROWSER_VIEWPORT_PRESETS, id);

function sizeTarget(id: ReviewTryItSizeId): ReviewTryItTarget {
  const { width, height } = BROWSER_VIEWPORT_PRESETS[id];
  return { targetId: id, kind: 'browser', viewport: { width, height } };
}

export function isReviewTryItStep(step: ReviewDraftStep): step is ReviewTryItStep {
  return step.kind === 'try';
}

/** A step as a started Review holds it: a Try it step names its app by then. */
export function isStartedReviewStep(step: ReviewDraftStep): step is ReviewStepV1 {
  return !isReviewTryItStep(step) || step.tryIt.app !== undefined;
}

/** Only testers, no reviewer: what every surface calls Run QA. */
export function isRunQaReviewInput(input: Readonly<Record<string, unknown>> | undefined): boolean {
  const steps = input?.steps;
  return Array.isArray(steps) && steps.length > 0
    && steps.every((step: unknown) => step !== null && typeof step === 'object' && 'kind' in step && step.kind === 'try');
}

/** The person's words, asked of the first step unless that step already asks something. */
export function askFirstReviewStep<Step extends Readonly<{ instructions?: string | undefined }>>(steps: readonly Step[], words: string): readonly Step[] {
  const [first, ...rest] = steps;
  return !first || !words.trim() || first.instructions?.trim() ? steps : [{ ...first, instructions: words.trim() }, ...rest];
}

export function createReviewTryItStep(): ReviewTryItStep {
  return { kind: 'try', reviewers: [], instructions: '', tryIt: { targets: [sizeTarget(REVIEW_TRY_IT_DEFAULT_SIZE)] } };
}

/** A tester takes every target of its step unless it names its own. */
const targetIdsOf = (step: ReviewTryItStep, tester: ReviewReviewerSelectionV1 | undefined): readonly string[] =>
  (tester && tester.kind !== 'person' ? tester.targetIds as readonly string[] | undefined : undefined) ?? step.tryIt.targets.map(target => target.targetId);

/** The browser sizes one tester tries the app in. */
export function readReviewTesterSizes(step: ReviewTryItStep, testerIndex: number): readonly ReviewTryItSizeId[] {
  return targetIdsOf(step, step.reviewers[testerIndex]).filter(isSizeId);
}

/** The same participant without its place among a Try it step's targets. */
export function withoutReviewTesterTargets(tester: ReviewReviewerSelectionV1): ReviewReviewerSelectionV1 {
  if (!('targetIds' in tester)) return tester;
  const { targetIds: _targetIds, ...rest } = tester;
  return rest;
}

/** The step's targets are exactly what its testers take; a tester that takes them all does not list them. */
function withTesterTargets(step: ReviewTryItStep, chosen: readonly (readonly string[])[]): ReviewTryItStep {
  const known = new Map(step.tryIt.targets.map(target => [target.targetId, target]));
  const used = new Set(chosen.flat());
  const targets = [
    ...REVIEW_TRY_IT_SIZE_IDS.filter(id => used.has(id)).map(id => known.get(id) ?? sizeTarget(id)),
    ...step.tryIt.targets.filter(target => !isSizeId(target.targetId) && used.has(target.targetId)),
  ];
  return {
    ...step,
    reviewers: step.reviewers.map((tester, index) => {
      const rest = withoutReviewTesterTargets(tester);
      const own = targets.filter(target => chosen[index]?.includes(target.targetId)).map(target => target.targetId);
      return own.length === targets.length ? rest : Object.assign({}, rest, { targetIds: own });
    }),
    tryIt: { ...step.tryIt, targets },
  };
}

/** Another tester's sizes stay what they were. A tester keeps at least one size: an empty choice changes nothing. */
export function setReviewTesterSizes(
  step: ReviewTryItStep,
  testerIndex: number,
  sizes: readonly ReviewTryItSizeId[],
): ReviewTryItStep {
  if (sizes.length === 0 || !step.reviewers[testerIndex]) return step;
  return withTesterTargets(step, step.reviewers.map((tester, index) => index === testerIndex ? sizes : targetIdsOf(step, tester)));
}

/**
 * The Try it step as it starts: what the sheet shows, with the app it named and the request where nothing else is asked.
 * Without a tester there is no step.
 */
export function compileReviewTryItStep(
  step: ReviewTryItStep,
  shown: Readonly<{ appUrl: string | null; instructions: string }>,
): ReviewTryItStep | null {
  if (step.reviewers.length === 0) return null;
  const settled = withTesterTargets(step, step.reviewers.map(tester => targetIdsOf(step, tester)));
  const app = step.tryIt.app ?? (shown.appUrl ? { url: shown.appUrl } : undefined);
  return {
    ...settled,
    instructions: step.instructions.trim() || shown.instructions,
    tryIt: { ...settled.tryIt, ...(app ? { app } : {}) },
  };
}

/** The address as the sheet says it: "localhost:5173", with its path when it has one. */
export function formatReviewTryItAddress(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/\/$/, '');
}
