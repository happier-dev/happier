import { ACCOUNT_SETTING_ARTIFACTS } from '../../../account/settings/accountSettings.js';
import { ReviewCommentListResponseV1Schema, buildReviewPublicationSummaryV1 } from '../../../reviews/comments/actions.js';
import { projectReviewRoundQualityV1, readReviewRoundRangeV1, type ReviewRoundComparisonCaptureV1, type ReviewRoundQualityV1 } from '../../../reviews/reviewArtifactV1.js';
import { ReviewQualityAggregationV1Schema } from '../../../reviews/reviewQualityAggregationV1.js';
import {
  isReviewPublicationCommentForEntryV1, readReviewPublicationVerdictKindsV1, REVIEW_PUBLICATION_COMMENT_STATES_V1,
  ReviewPublicationPreviewInputV1Schema, selectReviewPublicationRoundV1,
} from '../../../reviews/reviewPublicationPreviewV1.js';
import {
  matchesScmDiffSummarySavedComparison, readScmDiffSummaryCapturedWalkthrough,
  ScmDiffSummaryResultListResponseSchema, ScmDiffSummaryResultResponseSchema,
} from '../../../scm/diffSummaryResult.js';
import { SETTINGS_GET_ACTION_ID_V1 } from '../../settingsDeclarationActionIdsV1.js';
import type { ActionId } from '../../actionIds.js';
import { SettingsDeclarationActionOutputSchemasV1 } from '../../settingsDeclarationActionFamily.js';
import type { ActionExecuteResult, ActionExecutorContext, ActionExecutorDeps } from '../types.js';

type ReadChild = (id: ActionId, input: unknown, context: ActionExecutorContext) => Promise<ActionExecuteResult>;

function refusal(errorCode: string) {
  return { ok: false as const, errorCode, error: errorCode };
}

/** The saved walkthrough of the captured comparison, from the computer that made it. While that computer can't answer, the Review publishes without it. */
async function readSavedWalkthrough(capture: ReviewRoundComparisonCaptureV1, context: ActionExecutorContext, execute: ReadChild) {
  const { cwd, source, comparisonId, sessionId } = capture.input;
  const captureContext = { ...context, externalActionTarget: capture.target };
  const listed = await execute('scm.diffSummary.result.list', {
    query: { cwd, sessionId: sessionId ?? null, comparisons: [{ source, comparisonId, outputs: ['walkthrough'] }] },
  }, captureContext);
  if (!listed.ok) return undefined;
  const inventory = ScmDiffSummaryResultListResponseSchema.parse(listed.result);
  if (!inventory.success) return undefined;
  for (const candidate of inventory.results) {
    if (!matchesScmDiffSummarySavedComparison(capture.input, candidate)) continue;
    const response = await execute('scm.diffSummary.result.read', { cwd, resultId: candidate.resultId }, captureContext);
    if (!response.ok) return undefined;
    const opened = ScmDiffSummaryResultResponseSchema.parse(response.result);
    if (!opened.success) return undefined;
    const stops = readScmDiffSummaryCapturedWalkthrough(capture.input, opened.result)?.stops;
    if (stops?.length) return stops.map(({ title, explanationMarkdown }) => ({ title, explanationMarkdown }));
  }
  return undefined;
}

/** Read exact persisted Review evidence under the caller's existing Account and Machine authority. */
export async function dispatchReviewPublicationPreviewV1(inv: Readonly<{
  data: unknown; deps: ActionExecutorDeps; ctx: ActionExecutorContext; executeHostChild: ReadChild;
}>): Promise<ActionExecuteResult> {
  const { deps, ctx, executeHostChild } = inv;
  const input = ReviewPublicationPreviewInputV1Schema.parse(inv.data);
  const records = deps.reviewRecords?.(ctx);
  if (!records) return refusal('review_record_unavailable');
  const review = await records.read(input.reviewId, ctx.signal);
  if (!review) return refusal('review_record_unavailable');
  const round = selectReviewPublicationRoundV1(review.rounds, input.roundOrdinal, input.headRevision);
  if (!round) {
    const boundHead = review.rounds.find(item => item.ordinal === input.roundOrdinal)?.reviewedHead;
    return refusal(boundHead ? 'review_publication_head_moved' : 'review_publication_round_unavailable');
  }
  // A stopped or failed round keeps the findings it saved; only a running one is still changing them.
  if (round.state === 'running') return refusal('review_publication_round_unavailable');
  const range = readReviewRoundRangeV1(round);
  const supportedVerdicts = readReviewPublicationVerdictKindsV1(range);
  if (input.verdict && !supportedVerdicts.includes(input.verdict.kind)) return refusal('review_publication_verdict_unavailable');

  const commentIds = [...new Set(input.commentIds)];
  const listed = commentIds.length ? await executeHostChild('reviews.comments.list', {
    reviewId: input.reviewId, commentIds, allPages: true, states: [...REVIEW_PUBLICATION_COMMENT_STATES_V1],
  }, ctx) : undefined;
  if (listed && !listed.ok) return listed;
  const comments = listed ? ReviewCommentListResponseV1Schema.parse(listed.result).items : [];
  const byId = new Map(comments.filter(comment => comment.reviewId === input.reviewId
    && isReviewPublicationCommentForEntryV1(comment, { kind: 'pullRequest', url: input.pullRequestUrl }))
    .map(comment => [comment.id, comment] as const));
  const selected = commentIds.flatMap(id => {
    const comment = byId.get(id);
    return comment ? [comment] : [];
  });
  if (selected.length !== commentIds.length) return refusal('review_publication_selection_unavailable');

  let quality: ReviewRoundQualityV1 | null = null;
  if (round.state === 'completed' && round.reviewerQuality?.length) {
    const setting = await executeHostChild(SETTINGS_GET_ACTION_ID_V1, { anchor: 'sourceControl.reviewQualityAggregation' }, ctx);
    // Without the person's way of combining the scores the Review publishes without a score.
    if (setting.ok) {
      const value = SettingsDeclarationActionOutputSchemasV1['settings.get'].parse(setting.result);
      quality = projectReviewRoundQualityV1(round, 'value' in value ? ReviewQualityAggregationV1Schema.parse(value.value) : ACCOUNT_SETTING_ARTIFACTS.defaults.reviewQualityAggregation);
    }
  }
  const walkthrough = input.includeWalkthrough && round.comparisonCapture
    ? await readSavedWalkthrough(round.comparisonCapture, ctx, executeHostChild) : undefined;
  const findings = selected.flatMap(({ id, finding }) => finding
    ? [{ title: finding.title, severity: finding.severity, happierCommentId: id }] : []);
  const summary = input.verdict ? buildReviewPublicationSummaryV1({
    verdict: input.verdict, headRevision: input.headRevision, reviewId: input.reviewId, range, quality, walkthrough,
    findings,
  }) : undefined;
  return { ok: true, result: { status: 'current', roundOrdinal: round.ordinal, reviewedHead: input.headRevision,
    supportedVerdicts: [...supportedVerdicts], commentIds, findings, ...(range ? { range } : {}),
    ...(quality ? { quality: { aggregation: quality.aggregation, score: quality.score,
      reviewers: quality.reviewers.map(({ displayName, score }) => ({ ...(displayName ? { displayName } : {}), score })) } } : {}),
    ...(walkthrough ? { walkthrough } : {}), ...(summary ? { summary } : {}),
  } };
}
