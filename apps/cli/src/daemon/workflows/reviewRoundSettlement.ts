import { collectReviewRoundOutcomes } from '@happier-dev/protocol/actions/executor/review/settlement';
import { ReviewRoundBindingV1Schema, type ReviewRoundBindingV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import type { ReviewReviewerOutcomeV1 } from '@happier-dev/protocol/reviews/reviewPublicationEvidence';
import { ReviewPreparedRoundV1Schema, ReviewSessionInputV1Schema } from '@happier-dev/protocol/reviews/reviewRoundActionsV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { WorkflowCoordinatorInvocation } from './coordinator';

let cachedPreparedRoundSchema: ReturnType<typeof createStoredReadSchema<typeof ReviewPreparedRoundV1Schema>> | undefined;
function getPreparedRoundSchema() {
  return (cachedPreparedRoundSchema ??= createStoredReadSchema(ReviewPreparedRoundV1Schema));
}

/** Recover the same round receipts the authored settle Action consumes, plus
 * typed leaf failures that prevented that Action from being reached. */
export function collectWorkflowReviewRoundOutcomes(
  reviewRound: ReviewRoundBindingV1,
  invocations: readonly WorkflowCoordinatorInvocation[],
): ReviewReviewerOutcomeV1[] {
  const outcomes = collectReviewRoundOutcomes({ reviewRound, reviewerResults: invocations.map(invocation =>
    invocation.result ?? (invocation.execution?.kind === 'action' ? invocation.execution.output : undefined)) });
  const seenOutcomeKeys = new Set(outcomes.map(outcome => outcome.key));
  for (const invocation of invocations) {
    if (invocation.lifecycle !== 'failed' && invocation.lifecycle !== 'cancelled'
      && invocation.lifecycle !== 'needs_attention' && invocation.lifecycle !== 'outcome_uncertain') continue;
    const action = invocation.execution?.kind === 'action' && invocation.execution.actionId === 'review.start'
      ? readRecord(invocation.execution.input) : undefined;
    const values = invocation.input?.input ?? [];
    let key: string | undefined = action && typeof action.reviewReviewerId === 'string' ? action.reviewReviewerId : undefined;
    if (key === undefined) {
      for (const value of values) {
        const parsed = ReviewSessionInputV1Schema.safeParse(value);
        if (parsed.success) {
          key = parsed.data.reviewerId;
          break;
        }
      }
    }
    if (!key || seenOutcomeKeys.has(key)) continue;
    const binding = action ? ReviewRoundBindingV1Schema.safeParse(action.reviewRound) : undefined;
    let ownRound: ReviewRoundBindingV1 | undefined = binding?.success ? binding.data : undefined;
    if (ownRound === undefined) {
      const preparedSchema = getPreparedRoundSchema();
      for (const value of values) {
        const parsed = preparedSchema.safeParse(value);
        if (parsed.success) {
          ownRound = parsed.data.reviewRound;
          break;
        }
      }
    }
    if (ownRound?.reviewId !== reviewRound.reviewId || ownRound.roundOrdinal !== reviewRound.roundOrdinal) continue;
    seenOutcomeKeys.add(key);
    outcomes.push({ key, outcome: invocation.lifecycle === 'cancelled' ? 'cancelled' : 'failed',
      ...(invocation.execution?.kind === 'detached_run' ? { runId: invocation.execution.runId } : {}),
      ...(invocation.reason ? { errorCode: invocation.reason } : {}),
      ...(invocation.runtimeIssueV1 ? { runtimeIssueV1: invocation.runtimeIssueV1 } : {}),
    });
  }
  return outcomes;
}
