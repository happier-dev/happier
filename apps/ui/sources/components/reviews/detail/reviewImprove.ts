import { REVIEW_IMPROVE_STOP_REASON_V1, readReviewImproveStopReasonV1, type ReviewImproveStopReasonV1 } from '@happier-dev/protocol/reviews/reviewApplyV1';
import { ReviewStartInputSchema, decodeLegacyReviewStartInput } from '@happier-dev/protocol/reviews/reviewStart';
import type { WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { formatReviewImproveEnd, readWorkflowFinalLoopOutcome } from '@/components/workflows/presentation/workflowTriggerRunFoldPresentation';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';
import { hasReviewRunEnded } from './reviewContinuation';
import type { ReviewOpenCounts } from '../finding/reviewFindingRoots';
import type { ReviewDetailGlance } from './ReviewDetailView';

/** What a Review that fixes and reviews again is doing between its rounds, or why it ended: its own words, or the recorded reason. */
export type ReviewImproveState = 'working' | 'limit' | 'stopped' | 'failed'
  | Exclude<ReviewImproveStopReasonV1, 'no_confirmed_findings' | 'reviewer_retry'>;

/** It ended with something left to do, so handing it over is the way on. */
export function reviewImproveLeftWork(state: ReviewImproveState): boolean {
  return state !== 'working' && state !== REVIEW_IMPROVE_STOP_REASON_V1.nothingConfirmed
    && state !== REVIEW_IMPROVE_STOP_REASON_V1.confirmedFindingsFixed;
}

export function isReviewImproveRun(detail: Pick<WorkflowRunGetResultV1, 'acceptedContext'>): boolean {
  return ReviewStartInputSchema.safeParse(decodeLegacyReviewStartInput(detail.acceptedContext.inputs.reviewInput)).data?.then === 'improve';
}

/**
 * Its Workflow's own accepted start, state and final outcome decide this once. A round at work, an end recorded
 * without a reason of its own and every other Review are the round's own to say, so they answer null.
 */
export function projectReviewImproveState(input: Readonly<{
  detail: Pick<WorkflowRunGetResultV1, 'acceptedContext' | 'result' | 'run'> | undefined;
  summary: Pick<WorkflowRunSummaryV1, 'state'> | null | undefined;
  /** The latest round and what it found: nothing found is never being fixed. */
  round: Readonly<{ state: string }> | undefined;
  hasFindings: boolean;
}>): ReviewImproveState | null {
  const { detail, round } = input;
  if (!detail || !round || round.state === 'running') return null;
  if (!isReviewImproveRun(detail)) return null;
  const state = input.summary?.state ?? detail.run.state;
  if (!hasReviewRunEnded(state)) return input.hasFindings && state !== 'paused' ? 'working' : null;
  if (state === 'cancelled') return 'stopped';
  if (state !== 'succeeded') return round.state === 'completed' || round.state === 'partial' ? 'failed' : null;
  // The summary settles before the body is read again; until then the outcome is not known.
  const outcome = readWorkflowFinalLoopOutcome(detail.result);
  if (outcome?.kind === 'exhausted') return 'limit';
  const reason = readReviewImproveStopReasonV1(outcome);
  return reason === 'no_confirmed_findings' || reason === 'reviewer_retry' ? null : reason;
}

/** The page's verdict in these states: what is true of the change, what is still open, which round last checked it. */
export function projectReviewImproveGlance(state: ReviewImproveState, input: Readonly<{
  worker: string; roundOrdinal: number;
  /** Null until every finding of the round is read. */
  openCounts: ReviewOpenCounts | null;
  /** Reviewers of that round that did not finish: what they would have said is not in the verdict. */
  unfinishedNames: readonly string[];
}>): ReviewDetailGlance {
  if (state === 'working') return { sentence: t('reviewImprove.working', { name: input.worker }), tone: 'quiet', live: true,
    facts: [t('reviewImprove.nextRound', { round: input.roundOrdinal + 1 }), t('reviewImprove.earlierResult')] };
  const openCount = input.openCounts?.open ?? null;
  const { foundAgain, stillFixed } = input.openCounts ?? { foundAgain: 0, stillFixed: 0 };
  // The Run ended without what a person had marked fixed. Its round found that again, so nothing here says all is well.
  const leadsFoundAgain = foundAgain > 0 && (state === 'limit' ? stillFixed === openCount : !reviewImproveLeftWork(state));
  const sentence = leadsFoundAgain ? t('reviewImprove.fixedFoundAgain', { count: foundAgain })
    : state === 'limit' ? openCount === null ? t('reviewImprove.limit') : openCount === 0 ? t('reviewImprove.nothingOpen')
    : t('reviewImprove.openAfterRounds', { count: openCount, rounds: input.roundOrdinal }) : state === 'stopped' ? t('reviewImprove.stopped')
    : state === 'failed' ? t('reviewImprove.fixFailed') : formatReviewImproveEnd({ kind: 'decision', value: state })!;
  return { sentence, tone: state === 'failed' ? 'failed' : leadsFoundAgain || reviewImproveLeftWork(state) && state !== 'stopped' && !(state === 'limit' && openCount === 0) ? 'attention' : 'quiet',
    facts: [...(openCount && state !== 'limit' && !(leadsFoundAgain && openCount === foundAgain) ? [t('reviewImprove.stillOpen', { count: openCount })] : []),
      t('reviewImprove.lastChecked', { round: input.roundOrdinal }),
      ...(input.unfinishedNames.length ? [t('reviewWalkthrough.detail.reviewersDidntFinish', {
        names: joinList(input.unfinishedNames), count: input.unfinishedNames.length })] : [])] };
}
