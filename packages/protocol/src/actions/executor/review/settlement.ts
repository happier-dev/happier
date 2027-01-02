import { createStoredReadSchema } from '../../../json/storedReadSchema.js';
import { readRecord } from '../../../inputs/inputRecords.js';
import { readWorkflowSessionReviewStep, ReviewSettleRoundInputV1Schema } from '../../../reviews/reviewRoundActionsV1.js';
import { selectReviewReviewerFailureReceiptV1, type ReviewRoundBindingV1 } from '../../../reviews/reviewArtifactV1.js';
import type { ReviewReviewerOutcomeV1 } from '../../../reviews/reviewPublicationEvidence.js';
import { ReviewStartTerminalValueV1Schema } from '../../specs/executionRunCompletion.js';
import type { ActionExecuteResult, ActionExecutorContext, ActionExecutorDeps } from '../types.js';
import { parseActionExecuteFailure } from '../../actionExecutionResult.js';
import { REVIEW_START_ACTION_ID_V1 } from '../../actionIds.js';
import { isTerminalWorkflowInvocationLifecycleV1, type WorkflowInvocationLifecycleV1, type WorkflowProgressEnvelopeV1 } from '../../../workflows/workflowProgressV1.js';
import { REVIEW_TRY_IT_NO_READABLE_REPORT, normalizeReviewTryItStepAddressV1, ReviewTryItPlanV1Schema, type ReviewTryItReportV1, type ReviewTryItRetryExpectationV1 } from '../../../reviews/reviewTryItV1.js';
import { readReviewTryItStepPlacementV1 } from '../../../reviews/reviewStart.js';

/** The admitted leaf owns placement, including when a Session refused to start. */
export function readWorkflowReviewExecutionPlacement(invocation: Pick<WorkflowProgressEnvelopeV1, 'execution' | 'workspace'>) {
  const machineId = invocation.workspace?.descriptor?.machineId;
  if (!machineId) return null;
  const execution = invocation.execution;
  const runIds = execution?.kind === 'detached_run' ? [execution.runId]
    : execution?.kind === 'action' && execution.actionId === REVIEW_START_ACTION_ID_V1
      ? execution.awaitedRuns?.map(run => run.runId) ?? [] : [];
  return { machineId, runIds };
}

export type ReviewRoundWorkflowRow = Readonly<{
  blockId: string;
  lifecycle: WorkflowInvocationLifecycleV1;
  values: readonly unknown[];
  result?: unknown;
  reason?: WorkflowProgressEnvelopeV1['reason'];
}>;

/** Join retained receipts and admitted split steps that ended without one. */
export function collectReviewRoundOutcomes(input: Readonly<{
  reviewRound: ReviewRoundBindingV1;
  reviewerResults: readonly unknown[];
  reviewerRows?: readonly ReviewRoundWorkflowRow[];
  workflowEnded?: true;
}>): ReviewReviewerOutcomeV1[] {
  const outcomes: ReviewReviewerOutcomeV1[] = [];
  const pending = [...input.reviewerResults];
  const terminalSchema = createStoredReadSchema(ReviewStartTerminalValueV1Schema);
  for (let index = 0; index < pending.length; index++) {
    const value = pending[index];
    if (Array.isArray(value)) { pending.push(...value); continue; }
    const terminal = terminalSchema.safeParse(value);
    if (terminal.success) {
      const binding = terminal.data.reviewRound;
      if (binding?.reviewId === input.reviewRound.reviewId && binding.roundOrdinal === input.reviewRound.roundOrdinal) {
        outcomes.push(...terminal.data.perEngineOutcome);
      }
      continue;
    }
    const results = readRecord(readRecord(value)?.results);
    if (results) pending.push(...Object.values(results));
  }
  const missing = input.reviewerRows
    ? collectMissingReviewRoundOutcomes(input.reviewRound, outcomes, input.reviewerRows, input.workflowEnded) : [];
  return outcomes.concat(missing);
}

export function collectMissingReviewRoundOutcomes(
  binding: ReviewRoundBindingV1, receipts: readonly ReviewReviewerOutcomeV1[], rows: readonly ReviewRoundWorkflowRow[],
  workflowEnded?: true,
): ReviewReviewerOutcomeV1[] {
  const missing: ReviewReviewerOutcomeV1[] = [];
  const keyOf = (key: string, targetId?: string) => JSON.stringify([key, targetId]);
  const retained = new Set(receipts.map(outcome => keyOf(outcome.key, outcome.targetId)));
  for (const row of rows) {
    if (row.lifecycle === 'skipped' || row.lifecycle === 'superseded') continue;
    const endedWithAttention = workflowEnded && row.lifecycle === 'needs_attention';
    if (!endedWithAttention && !isTerminalWorkflowInvocationLifecycleV1(row.lifecycle)) continue;
    const placement = readReviewTryItStepPlacementV1(row.blockId);
    if (!placement) continue;
    const step = readWorkflowSessionReviewStep({ values: row.values });
    if (!step || step.reviewerId !== placement.reviewerId || placement.planner !== Boolean(step.planTryIt)
      || (!step.targetId && !step.planTryIt)) continue;
    const { reviewId, roundOrdinal } = step.prepared.reviewRound;
    if (reviewId !== binding.reviewId || roundOrdinal !== binding.roundOrdinal) continue;
    if (step.planTryIt && row.lifecycle === 'completed' && ReviewTryItPlanV1Schema.safeParse(row.result).success) continue;
    const key = keyOf(step.reviewerId, step.targetId);
    if (retained.has(key)) continue;
    retained.add(key);
    const errorCode = row.reason?.code ?? 'review_output_unavailable';
    const tryIt = step.targetId ? projectMissingSizeReport(step) : undefined;
    missing.push({ key: step.reviewerId, outcome: row.lifecycle === 'cancelled' ? 'cancelled' : 'failed', errorCode,
      ...(row.reason?.runtimeIssueV1 ? { runtimeIssueV1: row.reason.runtimeIssueV1 } : {}),
      ...(row.reason?.failureCause ? { failureCause: row.reason.failureCause } : {}),
      ...(step.targetId ? { targetId: step.targetId } : {}), ...(tryIt ? { tryIt } : {}),
    });
  }
  return missing;
}

function projectMissingSizeReport(step: NonNullable<ReturnType<typeof readWorkflowSessionReviewStep>>): ReviewTryItReportV1 | undefined {
  if (!step.tryIt) return undefined;
  const expectations: readonly ReviewTryItRetryExpectationV1[] = step.tryItRetry ?? step.expectations ?? [];
  const scenarios = new Map(expectations.map(({ scenarioId, title, reason }) =>
    [scenarioId, { scenarioId, title, ...(reason ? { reason } : {}) }] as const));
  return { v: 1, targets: step.tryIt.targets, recordings: [], scenarios: [...scenarios.values()],
    notCovered: [REVIEW_TRY_IT_NO_READABLE_REPORT],
    steps: expectations.flatMap(({ scenarioId, targetId, title, row, steps }) =>
      (steps.length ? steps : [{ stepId: 'check', occurrence: 1, title }]).map(expected => ({
        ...normalizeReviewTryItStepAddressV1({ ...expected, scenarioId, targetId, row }), title: expected.title,
        verdict: 'could_not_do', verification: 'unavailable', actions: [], moments: [],
      }))),
  };
}

export async function dispatchReviewSettlementAction(input: Readonly<{
  deps: ActionExecutorDeps; ctx: ActionExecutorContext; data: unknown;
}>): Promise<ActionExecuteResult> {
  const parsed = ReviewSettleRoundInputV1Schema.parse(input.data);
  const records = input.deps.reviewRecords?.(input.ctx);
  if (!records) return { ok: false, errorCode: 'review_record_unavailable', error: 'review_record_unavailable' };
  const caller = input.ctx.actionCaller;
  if (caller?.kind !== 'workflowRun') {
    return { ok: false, errorCode: 'invalid_parameters', error: 'workflow_run_required' };
  }
  const reviewerOutcomes = collectReviewRoundOutcomes(parsed);
  const round = await records.settle({ ...parsed.reviewRound, outcome: 'completed',
    reviewerOutcomes, finishedAt: Date.now(),
    runs: [{ kind: 'workflow', runId: caller.runId }], signal: input.ctx.signal });
  // The settled round owns coverage. Zero usable results must stop the Workflow even
  // when a native Run was acknowledged, or when the reviewer provided no typed cause.
  if (round.state === 'failed') {
    const reviewer = round.reviewerOutcomes?.find(outcome => outcome.reason?.errorCode);
    const reason = reviewer?.reason;
    const errorCode = reason?.errorCode ?? 'review_output_unavailable';
    const receipt = reason?.runtimeIssue && selectReviewReviewerFailureReceiptV1(
      reviewerOutcomes.filter(outcome => outcome.key === reviewer?.reviewerId));
    const runtimeIssueV1 = receipt && receipt.errorCode === errorCode
      && receipt.runtimeIssueV1?.source === reason?.runtimeIssue?.source
      && receipt.runtimeIssueV1?.code === reason?.runtimeIssue?.code ? receipt.runtimeIssueV1 : undefined;
    return parseActionExecuteFailure({ ...reason, ok: false, errorCode, error: reason?.error ?? errorCode,
      ...(runtimeIssueV1 ? { details: { runtimeIssueV1, ...(reason?.details === undefined ? {} : { details: reason.details }) } } : {}) })!;
  }
  const reviewRunIds = [...new Set(reviewerOutcomes.flatMap(outcome => outcome.runId ? [outcome.runId] : []))];
  return { ok: true, result: { ...parsed.reviewRound, ...(reviewRunIds.length > 0 ? { reviewRunIds } : {}) } };
}
