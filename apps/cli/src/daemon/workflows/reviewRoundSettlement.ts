import type { ActionExecutorContext, WorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol';
import { REVIEW_PREPARE_ROUND_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { collectReviewRoundOutcomes, readWorkflowReviewExecutionPlacement, type ReviewRoundWorkflowRow } from '@happier-dev/protocol/actions/executor/review/settlement';
import { ReviewRoundBindingV1Schema, type ReviewRoundBindingV1, type ReviewRunReferenceV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import type { ReviewReviewerOutcomeV1 } from '@happier-dev/protocol/reviews/reviewPublicationEvidence';
import { ReviewPreparedRoundV1Schema } from '@happier-dev/protocol/reviews/reviewRoundActionsV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { CliReviewServices } from '@/session/actions/createCliActionExecutor';
import type { RequesterWorkAttributionV1 } from '../lifecycle/requesterWorkAttribution';
import type { WorkflowCoordinatorInvocation } from './coordinator';
import { logger } from '@/ui/logger';
import { readStoppedWorkflowExplorationEvidence, readWorkflowSessionReviewStep } from './reviewSessionStep';
import { buildWorkflowActionContext } from './workflowActionContext';

let cachedPreparedRoundSchema: ReturnType<typeof createStoredReadSchema<typeof ReviewPreparedRoundV1Schema>> | undefined;
function getPreparedRoundSchema() {
  return (cachedPreparedRoundSchema ??= createStoredReadSchema(ReviewPreparedRoundV1Schema));
}

export type WorkflowReviewSettlementFailure = Readonly<{ error: unknown }>;

export function readWorkflowReviewEndOutcome(state: string): 'cancelled' | 'failed' | undefined {
  if (state === 'cancelled') return 'cancelled';
  if (state === 'failed' || state === 'interrupted' || state === 'outcome_uncertain') return 'failed';
  return undefined;
}

/** Close the admitted Review when execution ends before its authored settle Action. */
export async function settleWorkflowReviewRound(input: Readonly<{
  runId: string;
  accepted: WorkflowAcceptedSnapshotV1;
  outcome: 'cancelled' | 'failed';
  readInvocations: () => Promise<readonly WorkflowCoordinatorInvocation[]>;
  resolveReviewServices?: (context?: ActionExecutorContext) => Promise<CliReviewServices>;
  reviewAuthorization?: ActionExecutorContext['externalActionExecutionAuthorization'];
  requesterWorkAttributionV1?: RequesterWorkAttributionV1;
  signal?: AbortSignal;
  sessionReview?: Pick<Parameters<typeof readStoppedWorkflowExplorationEvidence>[0], 'credentials' | 'readTryItView'>;
}>): Promise<WorkflowReviewSettlementFailure | undefined> {
  const { accepted, runId } = input;
  const original = ReviewRoundBindingV1Schema.safeParse(accepted.inputs.reviewRound);
  if (!original.success && !accepted.materializedLeaves.some(leaf => leaf.kind === 'action' && leaf.actionId === REVIEW_PREPARE_ROUND_ACTION_ID_V1)) return;

  try {
    const invocations = await input.readInvocations();
    let binding = original.success ? original.data : undefined;
    let preparedSequence = -1n;
    for (const invocation of invocations) {
      if (invocation.lifecycle !== 'completed' || invocation.execution?.kind !== 'action'
        || invocation.execution.actionId !== REVIEW_PREPARE_ROUND_ACTION_ID_V1) continue;
      const prepared = getPreparedRoundSchema().safeParse(invocation.result);
      const sequence = BigInt(invocation.sequence ?? '0');
      if (prepared.success && sequence > preparedSequence) {
        binding = prepared.data.reviewRound;
        preparedSequence = sequence;
      }
    }
    if (!binding) return;

    const context = buildWorkflowActionContext({ ...accepted, runId, signal: input.signal }, input.requesterWorkAttributionV1);
    const runs: ReviewRunReferenceV1[] = [{ kind: 'workflow', runId }];
    const nativeRuns = new Set<string>();
    for (const invocation of invocations) {
      const placement = readWorkflowReviewExecutionPlacement(invocation);
      if (!placement) continue;
      for (const nativeRunId of placement.runIds) {
        if (nativeRuns.has(nativeRunId)) continue;
        nativeRuns.add(nativeRunId);
        runs.push({ kind: 'execution', runId: nativeRunId, machineId: placement.machineId });
      }
    }
    const services = await input.resolveReviewServices?.(input.reviewAuthorization
      ? { ...context, externalActionExecutionAuthorization: input.reviewAuthorization } : context);
    if (!services?.records) throw Object.assign(new Error('review_record_unavailable'), { code: 'review_record_unavailable' });
    let reviewerOutcomes: ReviewReviewerOutcomeV1[] | undefined;
    // A step that failed after it made its round never answered with it; the round names this Run itself.
    // Improve makes several rounds, so an earlier answer doesn't name the last one.
    const review = await services.records.read(binding.reviewId, input.signal);
    const made = review?.rounds.findLast(round => round.state === 'running' && round.runs.some(run => run.kind === 'workflow' && run.runId === runId));
    if (made && (preparedSequence < 0n || made.ordinal !== binding.roundOrdinal)) {
      binding = { reviewId: binding.reviewId, roundOrdinal: made.ordinal };
      const failure = invocations.findLast(invocation => invocation.lifecycle === 'failed' && invocation.reason
        && invocation.execution?.kind === 'action' && invocation.execution.actionId === REVIEW_PREPARE_ROUND_ACTION_ID_V1);
      if (failure?.reason) {
        const errorCode = failure.reason;
        reviewerOutcomes = made.reviewerIds.map(key => ({ key, outcome: 'launch_failed', errorCode }));
      }
    }
    reviewerOutcomes ??= collectWorkflowReviewRoundOutcomes(binding, invocations);
    if (input.outcome === 'cancelled' && input.sessionReview
      && review?.rounds.some(round => round.ordinal === binding.roundOrdinal && round.state === 'running')) {
      for (const invocation of invocations) {
        const { execution } = invocation;
        // The live coordinator already joined the native Stop when it could. An unresolved input keeps its own custody.
        if (execution?.kind !== 'session' || invocation.lifecycle !== 'cancelled') continue;
        const step = readWorkflowSessionReviewStep({ values: invocation.input?.input ?? [] });
        if (!step?.tryIt?.exploreApp || step.prepared.reviewRound.reviewId !== binding.reviewId
          || step.prepared.reviewRound.roundOrdinal !== binding.roundOrdinal) continue;
        const index = reviewerOutcomes.findIndex(outcome => outcome.key === step.reviewerId && outcome.targetId === step.targetId
          && (outcome.outcome === 'cancelled' || (step.targetId !== undefined && outcome.outcome === 'failed'))
          && (step.targetId !== undefined || !outcome.tryIt));
        if (index < 0) continue;
        try {
          const tryIt = await readStoppedWorkflowExplorationEvidence({ ...input.sessionReview, step,
            sessionId: execution.sessionId, localInputId: execution.localInputId, invocationRecordId: invocation.recordId,
            machineId: invocation.workspace?.descriptor?.machineId, signal: input.signal });
          if (tryIt) reviewerOutcomes[index] = { ...reviewerOutcomes[index], tryIt };
        } catch {
          input.signal?.throwIfAborted();
          logger.warnLocalFile('[WORKFLOW] Stopped Review exploration posts unavailable', { runId, invocationRecordId: invocation.recordId });
        }
      }
    }
    input.signal?.throwIfAborted();
    await services.records.settle({ ...binding, outcome: input.outcome, signal: input.signal,
      reviewerOutcomes, finishedAt: Date.now(), runs });
  } catch (error) {
    input.signal?.throwIfAborted();
    // A deleted Review has no round left to close, and it never comes back: the Run may end.
    if (error instanceof Error && 'code' in error && error.code === 'artifact_not_found') return undefined;
    return { error };
  }
  return undefined;
}

export function projectWorkflowReviewRoundRow(invocation: WorkflowCoordinatorInvocation): ReviewRoundWorkflowRow {
  const { blockId, lifecycle, input, result, reason, failureCause, runtimeIssueV1 } = invocation;
  return { blockId, lifecycle, values: input?.input ?? [], result,
    ...(reason ? { reason: { code: reason, failureCause, runtimeIssueV1 } } : {}),
  };
}

/** Recover the same round receipts the authored settle Action consumes, plus
 * typed leaf failures that prevented that Action from being reached. */
export function collectWorkflowReviewRoundOutcomes(
  reviewRound: ReviewRoundBindingV1,
  invocations: readonly WorkflowCoordinatorInvocation[],
): ReviewReviewerOutcomeV1[] {
  const current = invocations.filter(invocation => invocation.lifecycle !== 'superseded');
  const outcomes = collectReviewRoundOutcomes({ reviewRound, reviewerResults: current.map(invocation =>
    invocation.result ?? (invocation.execution?.kind === 'action' ? invocation.execution.output : undefined)),
    reviewerRows: current.map(projectWorkflowReviewRoundRow), workflowEnded: true,
  });
  const leafKey = (key: string, targetId?: string) => JSON.stringify([key, targetId]);
  const seenOutcomeKeys = new Set(outcomes.map(outcome => leafKey(outcome.key, outcome.targetId)));
  for (const invocation of current) {
    if (invocation.lifecycle !== 'failed' && invocation.lifecycle !== 'cancelled'
      && invocation.lifecycle !== 'needs_attention' && invocation.lifecycle !== 'outcome_uncertain') continue;
    const action = invocation.execution?.kind === 'action' && invocation.execution.actionId === REVIEW_START_ACTION_ID_V1
      ? readRecord(invocation.execution.input) : undefined;
    const values = invocation.input?.input ?? [];
    const session = readWorkflowSessionReviewStep({ values });
    if (session?.targetId || session?.planTryIt) continue;
    const key = action && typeof action.reviewReviewerId === 'string' ? action.reviewReviewerId : session?.reviewerId;
    if (!key || seenOutcomeKeys.has(leafKey(key, session?.targetId))) continue;
    const binding = action ? ReviewRoundBindingV1Schema.safeParse(action.reviewRound) : undefined;
    const ownRound = binding?.data ?? session?.prepared.reviewRound
      ?? values.map(value => getPreparedRoundSchema().safeParse(value)).find(value => value.success)?.data?.reviewRound;
    if (ownRound?.reviewId !== reviewRound.reviewId || ownRound.roundOrdinal !== reviewRound.roundOrdinal) continue;
    seenOutcomeKeys.add(leafKey(key, session?.targetId));
    outcomes.push({ key, outcome: invocation.lifecycle === 'cancelled' ? 'cancelled' : 'failed',
      ...(invocation.execution?.kind === 'detached_run' ? { runId: invocation.execution.runId } : {}),
      ...(invocation.reason ? { errorCode: invocation.reason } : {}),
      ...(invocation.runtimeIssueV1 ? { runtimeIssueV1: invocation.runtimeIssueV1 } : {}),
    });
  }
  return outcomes;
}
