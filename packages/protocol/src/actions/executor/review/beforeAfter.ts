import {
  REVIEW_TRY_IT_COMPARE_GET_ACTION_ID_V1,
  REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1,
  WORKFLOW_RUN_START_ACTION_ID_V1,
  type ActionId,
} from '../../actionIds.js';
import type { JsonObject } from '../../../json/strictJsonValue.js';
import type { ReviewTryItComparisonAddressV1, ReviewTryItComparisonStartV1 } from '../../../reviews/reviewTryItV1.js';
import { captureReviewComparisonWorkflowV1, selectReviewComparisonScenariosV1 } from '../../../workflows/workflowReviewCaptureV1.js';
import { WorkflowRunStartResultV1Schema, type WorkflowRunStartRequestV1 } from '../../../workflows/actionsV1.js';
import { readWorkflowStartRunIdV1 } from '../../../workflows/workflowInvocationIdentityV1.js';
import { invokeHostReviewedChildV1 } from '../deploymentRoleChild.js';
import { normalizeActionExecutorThrownError } from '../normalizeActionExecutorThrownError.js';
import { isDeferredApprovalResult } from '../resultProjection.js';
import type { ActionExecuteResult, ActionExecutorContext, ActionExecutorDeps } from '../types.js';
import { readReviewBeforeAfterRunV1 } from './beforeAfterRead.js';
import { readReviewOperands } from './readReplayOperands.js';

type ExecuteChild = (id: ActionId, input: unknown, context: ActionExecutorContext) => Promise<ActionExecuteResult>;

export async function dispatchReviewBeforeAfterV1(
  actionId: typeof REVIEW_TRY_IT_COMPARE_GET_ACTION_ID_V1 | typeof REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1,
  input: ReviewTryItComparisonAddressV1 | ReviewTryItComparisonStartV1,
  deps: ActionExecutorDeps,
  context: ActionExecutorContext,
  executeChild: ExecuteChild,
): Promise<ActionExecuteResult> {
  const records = deps.reviewRecords?.(context);
  if (!records) return { ok: false, errorCode: 'unsupported_action', error: `unsupported_action:${actionId}` };
  let startInvoked = false;
  try {
    if (actionId === REVIEW_TRY_IT_COMPARE_GET_ACTION_ID_V1) {
      const review = await records.read(input.reviewId, context.signal);
      if (!review) return { ok: false, errorCode: 'artifact_not_found', error: 'artifact_not_found' };
      const report = review.rounds.find(round => round.ordinal === input.roundOrdinal)?.reviewerOutcomes
        ?.find(outcome => outcome.reviewerId === input.reviewerId)?.tryIt;
      if (!report?.comparison) return { ok: false, errorCode: 'run_not_found', error: 'run_not_found' };
      return await readReviewBeforeAfterRunV1(report, report.comparison, (id, childInput) => executeChild(id, childInput, context));
    }

    const start = input as ReviewTryItComparisonStartV1;
    const binding = context.externalActionExecutionAuthorization?.binding;
    const runId = binding?.actionId === actionId ? readWorkflowStartRunIdV1(binding) : globalThis.crypto.randomUUID();
    if (!runId) return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable', effectAttempted: false };
    const target = context.externalActionTarget;
    const machineTarget = target?.kind === 'machine' ? target : undefined;
    const machineId = machineTarget?.machineId ?? (target === undefined ? start.machineId : undefined);
    // Machine admission can bind the Machine alone. The admitted Review input supplies its folder.
    const project = machineTarget?.project ?? (machineId && start.cwd ? { machineId, directory: start.cwd } : undefined);
    const sessionId = target?.kind === 'session' ? target.sessionId
      : context.actionCaller?.kind === 'session' ? context.actionCaller.sessionId : undefined;
    const workflowContext = {
      ...context,
      ...(project ? { workflowStartProject: project } : {}),
      ...(sessionId ? { defaultSessionId: sessionId } : {}),
    };
    const result = await records.startTryItComparison(start, async (report, review) => {
      const scenarios = selectReviewComparisonScenariosV1(report);
      const recovered = await readReviewOperands({ ...start, scenarios }, review, report, context, executeChild);
      const captured = captureReviewComparisonWorkflowV1(report, recovered, start.baseUrl, scenarios);
      if (!captured) return { ok: false, errorCode: 'artifact_content_unavailable', error: 'artifact_content_unavailable' };
      const runInput: WorkflowRunStartRequestV1 = {
        runId,
        source: { kind: 'inline', definition: captured.definition },
        inputs: captured.inputs,
        keepPassedTestFilms: true,
        ...(sessionId ? { executionTarget: { kind: 'session' } } : {}),
      };
      startInvoked = true;
      const started = await invokeHostReviewedChildV1({
        parent: { actionId, input: start },
        context: workflowContext,
        child: { action: WORKFLOW_RUN_START_ACTION_ID_V1, role: WORKFLOW_RUN_START_ACTION_ID_V1, input: runInput as JsonObject },
        execute: (childInput, childContext, id) => executeChild(id, childInput, childContext),
      });
      if (!started.ok) return started;
      if (isDeferredApprovalResult(started)) {
        return { ok: false, errorCode: 'approval_required', error: 'approval_required' };
      }
      const accepted = WorkflowRunStartResultV1Schema.parse(started.result);
      return { ok: true, comparison: { runId: accepted.run.id, baseUrl: start.baseUrl } };
    }, context.signal);
    return result.ok ? { ok: true, result: result.comparison } : result;
  } catch (error) {
    return { ok: false, ...normalizeActionExecutorThrownError(error),
      ...(actionId === REVIEW_TRY_IT_COMPARE_START_ACTION_ID_V1 && !startInvoked ? { effectAttempted: false } : {}) };
  }
}
