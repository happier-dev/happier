import { ACTION_INVOKE_ACTION_ID_V1, REPORTS_BOARD_DIGEST_ACTION_ID_V1,
  WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readInitiatingActionCallerV1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEWS_PLUGIN_ID } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { DatabaseOperationResultV1Schema, DatabaseStatementCostV1ProtocolSchema } from '@happier-dev/plugin-sdk/database';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1, DatabaseStatementReadSavedQueryInputV1Schema } from '@happier-dev/database-protocol/v1';
import type { ActionExecutorContext, WorkflowAcceptedSnapshotV1, WorkflowRunSummaryV1 } from '@happier-dev/protocol';
import type { PluginInvocationCaller } from '@happier-dev/plugin-sdk';
import { isPluginErrorData } from '@happier-dev/protocol/plugins/errors';
import type { createActionExecutor } from '@happier-dev/protocol/actions';
import { WorkflowPaidWorkSourceOutputV1Schema, type WorkflowInvocationLifecycleV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowPaidWorkObservationV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import type { WorkflowRunStorageOperation } from './workflowRunStorageClient';
import type { WorkflowCoordinatorInvocation } from './coordinator';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';

import { readWorkflowActionInvocationEffect } from './workflowActionAdmission';
import { isWorkflowJsonObject } from './workflowValues';

const workflowPaidViewReadActionId = formatQualifiedPluginActionId({
  pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.read,
});
const viewSeriesActionId = formatQualifiedPluginActionId(WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1);

/** Uses the admitted contribution for a wrapper, just as Action dispatch does. */
export function readWorkflowPaidWorkAction(actionId: string | undefined, input: unknown) {
  const effect = readWorkflowActionInvocationEffect({ kind: 'action', actionId, input });
  if (!effect) return actionId === ACTION_INVOKE_ACTION_ID_V1 ? { kind: 'unresolved' } as const : undefined;
  const { actionId: targetId, input: sourceInput } = effect;
  const wrapper = actionId === ACTION_INVOKE_ACTION_ID_V1 && isWorkflowJsonObject(input) ? input : undefined;
  if (targetId === DATABASE_STATEMENT_RUN_ACTION_ID_V1) {
    return { kind: 'statement', targetId, input: sourceInput, wrapper } as const;
  }
  if (targetId === workflowPaidViewReadActionId) {
    return { kind: 'view', targetId, input: sourceInput, wrapper } as const;
  }
  if (targetId === viewSeriesActionId) {
    return { kind: 'view_series', targetId, input: sourceInput, wrapper } as const;
  }
  if (targetId === REPORTS_BOARD_DIGEST_ACTION_ID_V1) {
    return { kind: 'board', targetId, input: sourceInput, wrapper } as const;
  }
  return undefined;
}

/** A SQL read can incur an external charge before its handler acknowledges Stop. */
export function retainAutomaticPaidActionResultAfterStop(
  actionId: string, input: unknown, context: ActionExecutorContext | undefined, caller?: PluginInvocationCaller,
): boolean {
  const root = readInitiatingActionCallerV1(context?.actionCaller);
  const cause = context?.workflowAutomationCause ?? (root?.kind === 'workflowRun' && 'automation' in root ? root.automation?.cause
    : root?.kind === 'automationRun' ? root.cause : caller?.kind === 'automationRun' ? caller.cause : undefined);
  // Workflow binds the Board receipt observer only for automatic paid work. A Widget's Resource
  // caller names no Run, so the observer identifies its nested source reads.
  if (!context?.retainBoardDigestSourceUsage && (!cause || cause.kind === 'manual')) return false;
  const effect = readWorkflowPaidWorkAction(actionId, input);
  if (effect?.kind !== 'statement' && effect?.kind !== 'view' && effect?.kind !== 'view_series') return false;
  const pricing = isWorkflowJsonObject(effect.input) ? effect.input.pricing : undefined;
  return !isWorkflowJsonObject(pricing) || pricing.kind === 'execute';
}

/** Convert an accepted provider receipt to its existing private Workflow observation. */
export function readWorkflowPaidWorkSourceUsage(cost: unknown, statementInput: unknown) {
  const parsed = DatabaseStatementCostV1ProtocolSchema.safeParse(cost);
  if (!parsed.success) return undefined;
  const { billingPending, billingObservation, billedUsd } = parsed.data;
  if (billingPending) return { ...billingPending,
    ...(isWorkflowJsonObject(statementInput) ? { statementInput } : {}) };
  if (billingObservation && billedUsd !== undefined) return { ...billingObservation, reportedCostUsd: billedUsd };
  return undefined;
}

/** Retain privately before a paid result or typed failure enters the public Workflow fact. */
export function projectWorkflowPaidWorkResult(actionId: string | undefined, input: unknown, result: unknown) {
  if (!isWorkflowJsonObject(result)) return undefined;
  const effect = readWorkflowPaidWorkAction(actionId, input);
  if (effect?.kind !== 'statement' && effect?.kind !== 'view' && effect?.kind !== 'view_series') return undefined;
  const { details } = result;
  const authorDetails = isPluginErrorData(result) && isWorkflowJsonObject(details) ? details : undefined;
  const { sourceBillingOperand, ...projected } = authorDetails ?? result;
  if (projected.ok === false) {
    const { cost, ...publicFailure } = projected;
    const failure = DatabaseOperationResultV1Schema.safeParse(publicFailure);
    if (!failure.success || failure.data.ok) return undefined;
    const billing = readWorkflowPaidWorkSourceUsage(cost, effect.kind === 'statement' ? effect.input : sourceBillingOperand);
    const publicDetails = authorDetails ? { ...result, details: failure.data } : failure.data;
    return cost === undefined ? undefined : { kind: 'failure' as const, failure: failure.data, publicDetails, billing };
  }
  const nestedStatement = isWorkflowJsonObject(projected.result) ? projected.result : undefined;
  const cost = effect.kind === 'statement' ? projected.cost : projected.sourceCost ?? nestedStatement?.cost;
  if (!isWorkflowJsonObject(cost) || cost.billingPending === undefined) {
    return sourceBillingOperand === undefined ? undefined : { kind: 'result' as const, projected, billing: undefined };
  }
  const billing = readWorkflowPaidWorkSourceUsage(cost, effect.kind === 'statement' ? effect.input : sourceBillingOperand);
  const { billingPending: _pending, ...publicCost } = cost;
  const publicProjection = effect.kind === 'statement' ? { ...projected, cost: publicCost }
    : projected.sourceCost !== undefined ? { ...projected, sourceCost: publicCost }
    : nestedStatement ? { ...projected, result: { ...nestedStatement, cost: publicCost } } : projected;
  return { kind: 'result' as const, projected: publicProjection, billing };
}

export const WORKFLOW_PAID_WORK_RETAINED_LIFECYCLES = ['completed', 'waiting_for_review', 'failed',
  'cancelled', 'outcome_uncertain', 'needs_attention'] as const satisfies readonly WorkflowInvocationLifecycleV1[];

export function readAutomaticPaidWorkOrigin(origin: WorkflowRunSummaryV1['origin']) {
  if (origin.kind !== 'automation' || !origin.cause || origin.cause.kind === 'manual') return undefined;
  return { automationId: origin.automationId, cause: origin.cause };
}

export function workflowMayHaveRetainedPaidWork(accepted: WorkflowAcceptedSnapshotV1): boolean {
  return accepted.materializedLeaves.some(leaf => readWorkflowPaidWorkAction(leaf.actionId, leaf.actionInput) !== undefined);
}

function readStatementCost(output: unknown) {
  const statement = DatabaseOperationResultV1Schema.safeParse(output);
  return statement.success && statement.data.ok && statement.data.operation === 'statement.run'
    ? statement.data.cost : undefined;
}

/** Deliver only the original paid observation. A missing bill can only read its existing provider job. */
export function createWorkflowPaidWorkSettlement(params: Readonly<{
  runId: string;
  parentAttempt: number;
  machineId: string;
  storage: { execute: (operation: WorkflowRunStorageOperation, options?: Readonly<{ signal?: AbortSignal }>) => Promise<unknown> };
  actionExecutor?: Pick<ReturnType<typeof createActionExecutor>, 'execute'>;
  resolveActionContext: () => ActionExecutorContext | Promise<ActionExecutorContext>;
  signal?: AbortSignal;
}>) {
  const options = params.signal ? { signal: params.signal } : {};
  let inFlightActionContext: Promise<ActionExecutorContext> | undefined;
  const readActionContext = (): Promise<ActionExecutorContext> => {
    if (!inFlightActionContext) {
      inFlightActionContext = Promise.resolve()
        .then(() => params.resolveActionContext())
        .finally(() => { inFlightActionContext = undefined; });
    }
    return inFlightActionContext;
  };
  const settlePaidWork = async (observation: WorkflowPaidWorkObservationV1) => await params.storage.execute({
    operation: 'usage.settle', runId: params.runId, parentAttempt: params.parentAttempt, observation,
  }, options);
  const settleRetainedBill = async (input: unknown, cost: unknown) => {
    const parsed = DatabaseStatementCostV1ProtocolSchema.safeParse(cost);
    if (!parsed.success) return;
    const { billingPending, billingObservation, billedUsd } = parsed.data;
    if (!billingPending) {
      if (billingObservation && billedUsd !== undefined) {
        await settlePaidWork({ ...billingObservation, reportedCostUsd: billedUsd });
      }
      return;
    }
    const target = parseQualifiedPluginActionId(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
    const statement = DatabaseStatementReadSavedQueryInputV1Schema.safeParse(input);
    if (!target || !statement.success || !params.actionExecutor) throw new Error('database_target_unavailable');
    const context = await readActionContext();
    const reply = await params.actionExecutor.execute(ACTION_INVOKE_ACTION_ID_V1, {
      action: target, input: { ...statement.data, pricing: { kind: 'billing', cursor: billingPending.cursor } },
    }, { ...context, executionRunTargetMachineId: params.machineId,
      externalActionTarget: { kind: 'machine', machineId: params.machineId }, ...options });
    if (!reply.ok) throw new Error(reply.failureCause?.errorCode ?? reply.errorCode);
    const receipt = readStatementCost(reply.result);
    if (!receipt || receipt.billingPending) throw new Error('database_target_unavailable');
    if (receipt.billingObservation?.id === billingPending.id
      && receipt.billingObservation.observedAt === billingPending.observedAt && receipt.billedUsd !== undefined) {
      await settlePaidWork({ ...receipt.billingObservation, reportedCostUsd: receipt.billedUsd });
    } else if (receipt.billingObservation || receipt.billedUsd !== undefined) {
      throw new Error('invalid_action_output');
    }
  };
  return async ({ actionId, input, output: privateOutput }: Extract<NonNullable<WorkflowCoordinatorInvocation['execution']>,
    { kind: 'action' }>, output: unknown): Promise<void> => {
    const retained = WorkflowPaidWorkSourceOutputV1Schema.safeParse(privateOutput);
    if (retained.success) {
      const settled = await Promise.allSettled(retained.data.paidWorkSourceUsage.map((observation) => {
        if ('cursor' in observation) {
          const { statementInput, ...billingPending } = observation;
          return settleRetainedBill(statementInput, { billingPending });
        }
        return settlePaidWork(observation);
      }));
      const firstRejected = settled.find((entry): entry is PromiseRejectedResult => entry.status === 'rejected');
      if (firstRejected) throw firstRejected.reason;
      return;
    }
    const paid = readWorkflowPaidWorkAction(actionId, input);
    if (paid && paid.kind !== 'unresolved' && paid.kind !== 'board' && isWorkflowJsonObject(paid.input)) {
      const cost = paid.kind === 'statement' ? readStatementCost(output)
        : isWorkflowJsonObject(output) ? output.sourceCost ?? (paid.kind === 'view' ? readStatementCost(output.result) : undefined)
          : undefined;
      await settleRetainedBill(paid.kind === 'statement' ? paid.input : undefined, cost);
    }
  };
}
