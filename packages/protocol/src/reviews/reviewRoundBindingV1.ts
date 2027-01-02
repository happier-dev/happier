import { EXECUTION_RUN_START_ACTION_ID_V1, isReviewNewRoundRunActionV1, REVIEW_FOLLOW_UP_ACTION_ID_V1, REVIEW_NEW_ROUND_ACTION_ID_V1, REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1, REVIEW_COMMENT_SET_DISPOSITION_ACTION_ID_V1, REVIEW_COMMENT_TRANSITION_ACTION_ID_V1 } from '../actions/actionIds.js';
import { BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1, BROWSER_VIEW_OPEN_ACTION_ID_V1, REVIEW_TRY_IT_BROWSER_ACTION_IDS_V1 } from '../actions/actionIdsBrowser.js';
import { BROWSER_RECORDING_ACTION_IDS_V1 } from '../actions/recordingActionIds.js';
import { BrowserHttpOriginV1Schema } from '../browser/url.js';
import { readRecord } from '../inputs/inputRecords.js';
import { isReviewCommentSuggestionDispositionV1, ReviewFindingCheckedVersionV1Schema } from './comments/v1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';

import { ReviewRoundBindingV1Schema, type ReviewRoundBindingV1 } from './reviewRoundAddressV1.js';

export { ReviewRoundBindingV1Schema, type ReviewRoundBindingV1 } from './reviewRoundAddressV1.js';
export const ReviewRoundBindingV1ProtocolSchema = projectZodProtocolSchema(ReviewRoundBindingV1Schema);

/**
 * A Run request that can write to a Discussion. A Review start names the Discussion. A later round or
 * follow-up names the Run, whose record on the computer identifies the Discussion.
 */
export function readReviewRunRequestV1(actionId: string, input: unknown): Readonly<
  { kind: 'start'; discussionId: string | null } | { kind: 'new_round' | 'follow_up'; runId: string | null }> | null {
  const request = readRecord(input);
  if (isReviewNewRoundRunActionV1(actionId, request.actionId)
    || actionId === REVIEW_NEW_ROUND_ACTION_ID_V1 && ('sessionId' in request || 'target' in request)) {
    return { kind: 'new_round', runId: typeof request.runId === 'string' ? request.runId : null };
  }
  if (actionId === 'execution.run.action' && request.actionId === REVIEW_FOLLOW_UP_ACTION_ID_V1) {
    return { kind: 'follow_up', runId: typeof request.runId === 'string' ? request.runId : null };
  }
  if (actionId === REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1) {
    return { kind: 'start', discussionId: typeof request.reviewId === 'string' ? request.reviewId : null };
  }
  if (actionId !== EXECUTION_RUN_START_ACTION_ID_V1 || request.intent !== 'review') return null;
  const round = ReviewRoundBindingV1Schema.safeParse(readRecord(request.intentInput).reviewRound);
  return { kind: 'start', discussionId: round.success ? round.data.reviewId : null };
}

/** The Review named by the sender selects its key and is left out of the Run input. */
export function takeNamedReviewV1(actionId: string, input: unknown): Readonly<{ input: unknown; reviewDiscussionId?: string }> {
  const kind = readReviewRunRequestV1(actionId, input)?.kind;
  if (kind !== 'follow_up' && kind !== 'new_round') return { input };
  const request = readRecord(input);
  const nativeRound = actionId === REVIEW_NEW_ROUND_ACTION_ID_V1;
  const operand = nativeRound ? request : readRecord(request.input);
  if (!Object.hasOwn(operand, 'continuedReviewId')) return { input };
  const { continuedReviewId, ...runInput } = operand;
  return { input: nativeRound ? runInput : { ...request, input: runInput },
    ...(typeof continuedReviewId === 'string' && continuedReviewId ? { reviewDiscussionId: continuedReviewId } : {}) };
}

const assignedBrowserViews = () => ({
  browserSessionId: z.string().check(z.minLength(1)),
  viewIds: z.array(z.string().check(z.minLength(1))).check(z.minLength(1)),
});

/** Host-admitted authority for a verification leaf's Review suggestions or a Try it attempt. */
export const ReviewBoundVerificationScopeV1Schema = lazyZodSchema(() => z.strictObject({
  reviewId: ReviewRoundBindingV1Schema.shape.reviewId,
  verify: z.literal(true),
  tryIt: z.optional(z.strictObject({
    ...assignedBrowserViews(),
    origin: BrowserHttpOriginV1Schema,
    profileId: z.optional(z.string().check(z.minLength(1))),
  })),
  /** Fix checking is limited to the exact durable comments admitted by review.apply. */
  commentIds: z.optional(z.array(z.string().check(z.minLength(1))).check(z.minLength(1))),
  /** Only the detached checker host supplies the opened comparison and finding versions. */
  checkedFindings: z.optional(z.record(z.string(), ReviewFindingCheckedVersionV1Schema)),
  /** A failed host open leaves the checker's suggestion advisory with this diagnostic. */
  comparisonUnavailableReason: z.optional(z.string().check(z.minLength(1))),
}));
export type ReviewBoundVerificationScopeV1 = z.infer<typeof ReviewBoundVerificationScopeV1Schema> & {
  /** Native host context from a resolved Review round, never part of signed Session metadata. */
  roundOrdinal?: number;
};

/** Locator repair can use its assigned Browser views with the profile retained for each view. */
const BrowserVerificationScopeV1Schema = lazyZodSchema(() => z.strictObject({
  verify: z.literal(true),
  tryIt: z.strictObject({
    ...assignedBrowserViews(),
    origin: z.optional(BrowserHttpOriginV1Schema),
    profileIdsByView: z.optional(z.record(z.string().check(z.minLength(1)), z.string().check(z.minLength(1)))),
  }),
}));
export const ReviewVerificationScopeV1Schema = lazyZodSchema(() => z.union([
  ReviewBoundVerificationScopeV1Schema, BrowserVerificationScopeV1Schema,
]));
export type ReviewVerificationScopeV1 = ReviewBoundVerificationScopeV1 | z.infer<typeof BrowserVerificationScopeV1Schema>;

export function matchesAdmittedReviewVerificationAction(
  scope: ReviewVerificationScopeV1 | undefined,
  actionId: string,
  input: unknown,
): boolean {
  return readAdmittedReviewVerificationActionRefusal(scope, actionId, input) === null;
}

/** Null admits the Action. Undefined refuses it without any scope-specific correction. */
export function readAdmittedReviewVerificationActionRefusal(
  scope: ReviewVerificationScopeV1 | undefined,
  actionId: string,
  input: unknown,
): string | null | undefined {
  if (!scope?.tryIt) return matchesAdmittedReviewVerificationSuggestion(scope, actionId, input) ? null : undefined;
  // Confidential fill may ask within this attempt. It stays outside the set
  // used to waive ordinary Browser approvals.
  const secretFill = actionId === BROWSER_AUTOMATION_SECRET_FILL_ACTION_ID_V1;
  if (!secretFill && !REVIEW_TRY_IT_BROWSER_ACTION_IDS_V1.has(actionId)) return undefined;
  const recordingStart = actionId === BROWSER_RECORDING_ACTION_IDS_V1.start;
  const recordingStop = actionId === BROWSER_RECORDING_ACTION_IDS_V1.stop;
  if (!('reviewId' in scope) && (recordingStart || recordingStop || secretFill)) return undefined;

  if (typeof input === 'string') return 'Pass input as valid JSON.';
  const attempt = scope.tryIt;
  const operand = readRecord(input);
  const address = recordingStop ? readRecord(operand.expectedView) : operand;
  const viewId = address.viewId;
  const wrongSession = address.browserSessionId !== attempt.browserSessionId;
  const wrongView = typeof viewId !== 'string' || !attempt.viewIds.includes(viewId);
  const corrections: string[] = [];
  if (wrongSession || wrongView) {
    const assignedAddress = [];
    if (wrongSession) assignedAddress.push(`browserSessionId ${JSON.stringify(attempt.browserSessionId)}`);
    if (wrongView) {
      const assignedViews = attempt.viewIds.map(id => JSON.stringify(id)).join(', ');
      assignedAddress.push(attempt.viewIds.length === 1 ? `viewId ${assignedViews}` : `viewId set to one of ${assignedViews}`);
    }
    const prefix = recordingStop ? 'Pass expectedView with ' : 'Pass ';
    corrections.push(`${prefix}${assignedAddress.join(' and ')}.`);
  }
  if (operand.viewerId !== undefined) corrections.push('Omit viewerId.');
  if (wrongSession || wrongView) return corrections.join(' ');

  if (secretFill && operand.origin !== attempt.origin) {
    corrections.push(`Pass origin ${JSON.stringify(attempt.origin)}.`);
  }
  if (actionId === BROWSER_VIEW_OPEN_ACTION_ID_V1) {
    const target = readRecord(operand.target);
    const profileId = 'reviewId' in scope ? scope.tryIt.profileId
      : scope.tryIt.profileIdsByView && Object.hasOwn(scope.tryIt.profileIdsByView, viewId)
        ? scope.tryIt.profileIdsByView[viewId] : undefined;
    if (operand.engineOverride !== 'managed') corrections.push('Pass engineOverride "managed".');
    if (operand.openerViewId !== undefined) corrections.push('Omit openerViewId.');
    if (operand.profileId !== profileId) {
      corrections.push(profileId === undefined ? 'Omit profileId.' : `Pass profileId ${JSON.stringify(profileId)}.`);
    }
    const allowedLocation = attempt.origin ?? 'an HTTP or HTTPS origin';
    if (target.kind !== 'externalUrl' || !isAtTryItOrigin(target.url, attempt.origin)) {
      corrections.push(`Open only ${allowedLocation}. Pass target.kind "externalUrl" and target.url at that origin.`);
    }
    if (operand.currentUrl !== undefined && !isAtTryItOrigin(operand.currentUrl, attempt.origin)) {
      corrections.push(`Omit currentUrl or set it to a URL at ${allowedLocation}.`);
    }
  }
  if (recordingStart) {
    if (operand.captureKind !== 'cdpScreencast') corrections.push('Pass captureKind "cdpScreencast".');
    if (operand.captureSource !== undefined) corrections.push('Omit captureSource.');
    if (operand.recordingId !== undefined) corrections.push('Omit recordingId.');
    if (operand.mediaTarget !== undefined && readRecord(operand.mediaTarget).sessionId !== attempt.browserSessionId) {
      corrections.push(`Omit mediaTarget or pass mediaTarget.sessionId ${JSON.stringify(attempt.browserSessionId)}.`);
    }
  }
  return corrections.length === 0 ? null : corrections.join(' ');
}

function isAtTryItOrigin(value: unknown, origin: string | undefined): boolean {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && (origin === undefined || url.origin === origin);
  } catch {
    return false;
  }
}

export function matchesAdmittedReviewVerificationSuggestion(
  scope: ReviewVerificationScopeV1 | undefined,
  actionId: string,
  input: unknown,
): boolean {
  if (scope?.verify !== true || !('reviewId' in scope) || scope.tryIt) return false;
  const operand = readRecord(input);
  if (operand.reviewId !== scope.reviewId || (scope.commentIds !== undefined
    && (typeof operand.commentId !== 'string' || !scope.commentIds.includes(operand.commentId)))) return false;
  if (actionId === REVIEW_COMMENT_SET_DISPOSITION_ACTION_ID_V1) return isReviewCommentSuggestionDispositionV1(operand.disposition);
  return actionId === REVIEW_COMMENT_TRANSITION_ACTION_ID_V1 && scope.commentIds !== undefined
    && operand.expectedState === 'resolved' && operand.toState === 'open' && operand.reviewTriageStatus === undefined
    && typeof operand.reason === 'string' && operand.reason.trim().length > 0;
}
