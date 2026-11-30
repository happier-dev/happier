import type { core } from 'zod/mini';
import { readRecord, hasOwn, isRecord } from '../../inputs/inputRecords.js';
import { ActionOperationAcceptedResultSchema, readActionAutomationNoticesV1, withActionAutomationNoticesV1,
  projectActionExecuteFailure } from '../actionExecutionResult.js';
import { getActionSpec } from '../actionSpecs.js';
import { OpenProjectResultV1Schema } from '../../projects/openProjectV1.js';
import { ExecutionRunSendResponseSchema, ExecutionRunStopResponseSchema } from '../../execution/runs/responseSchemas.js';
import type { ActionExecuteResult } from './types.js';
import { readActionFailureEnvelope, readFailureEnvelopeDetails, readMachineActionRpcResult } from './actionFailureEnvelope.js';
import { type ActionId } from '../actionIds.js';
import { ExecutionRunActionResponseSchema, ExecutionRunEnsureOrStartResponseSchema, ExecutionRunEnsureResponseSchema } from '../../execution/runs/index.js';
import { ExecutionRunTurnStreamCancelResponseSchema, ExecutionRunTurnStreamReadResponseSchema, ExecutionRunTurnStreamStartResponseSchema } from '../../execution/runs/streaming.js';
import { ExecutionRunCancelTurnResponseSchema } from '../../execution/runs/cancelTurn.js';
import { SessionSpawnNewResultV1Schema, projectSessionSpawnNewActionResultV1, projectSessionSpawnNewRefusalFailureV1 } from '../../sessions/creation/sessionSpawnNewResultV1.js';

import { readActionOutputDiagnostic, invalidActionOutputFailure } from './actionFailureDiagnostic.js';
import type { ActionOutputDiagnostic } from './actionFailureDiagnostic.js';
import { readCarriedActionFailureCause } from './normalizeActionExecutorThrownError.js';
export { normalizeActionExecutorThrownError } from './normalizeActionExecutorThrownError.js';
export { readActionOutputDiagnostic, invalidActionOutputFailure, withActionFailureDiagnostic, carryActionFailureDiagnostic } from './actionFailureDiagnostic.js';
export type { ActionOutputDiagnostic, ActionFailureDiagnosticInput } from './actionFailureDiagnostic.js';

export function isDeferredApprovalResult(result: ActionExecuteResult): boolean {
  return result.ok && isRecord(result.result) && result.result.kind === 'approval_request_created';
}

/** A lost or unrepresentable Open receipt cannot authorize another materialization. */
function completeUnknownProjectOpenResult(details?: unknown): ActionExecuteResult {
  const operationId = readRecord(details).operationId;
  const unknown = OpenProjectResultV1Schema.safeParse({ kind: 'outcomeUnknown',
    ...(operationId === undefined ? {} : { operationId }) });
  return { ok: true, result: unknown.success ? unknown.data : { kind: 'outcomeUnknown' } };
}

/**
 * The one terminal Action boundary: public failures lose bridge-private
 * metadata and successful built-in Actions project through their declared
 * output schema. Approval admission is deliberately not an action output.
 */
export function settleActionOutput(actionId: ActionId, result: ActionExecuteResult, requestId?: string,
  publicOutputSchema?: Readonly<{ safeParse(value: unknown):
    Readonly<{ success: true; data: unknown }> | Readonly<{ success: false; error?: core.$ZodError }> }>,
  recordDiagnostic?: (diagnostic: ActionOutputDiagnostic) => void,
): ActionExecuteResult {
  const withCredentialUses = (settled: ActionExecuteResult): ActionExecuteResult => {
    const diagnostic = readActionOutputDiagnostic(settled) ?? readActionOutputDiagnostic(result);
    if (diagnostic) {
      try { recordDiagnostic?.({ ...diagnostic,
        source: diagnostic.source === 'action.output' ? `action.output:${actionId}` : diagnostic.source,
        ...(requestId ? { requestId } : {}) }); } catch { /* Diagnostics cannot replace settlement. */ }
    }
    if (!settled.ok && actionId === 'projects.open' && (settled.errorCode === 'outcome_unknown'
      || settled.errorCode === 'invalid_action_output' || settled.errorCode === 'result_too_large')) {
      settled = completeUnknownProjectOpenResult(settled.details);
    }
    const carriedCause = settled.ok ? undefined : readCarriedActionFailureCause(settled) ?? diagnostic?.failureCause;
    const projected = settled.ok ? settled : projectActionExecuteFailure({ ...settled,
      ...(carriedCause ? { failureCause: carriedCause } : {}) }, requestId);
    const annotated = withActionAutomationNoticesV1(projected, readActionAutomationNoticesV1(result.automationNotices));
    return result.operationCredentialUses?.length ? { ...annotated, operationCredentialUses: result.operationCredentialUses } : annotated;
  };
  if (!result.ok) return withCredentialUses(result);
  if (isDeferredApprovalResult(result)) return result;
  const spec = getActionSpec(actionId);
  if (spec.operation) {
    const accepted = ActionOperationAcceptedResultSchema.safeParse(result.result);
    if (accepted.success) return withCredentialUses({ ok: true, result: accepted.data });
  }
  const outputSchema = publicOutputSchema ?? spec.outputSchema;
  if (!outputSchema) return result;
  const invalidOutput = (error?: core.$ZodError, thrown?: unknown): ActionExecuteResult =>
    invalidActionOutputFailure(error, `action.output:${actionId}`, thrown);
  try {
    const output = outputSchema.safeParse(result.result);
    return withCredentialUses(output.success
      ? (spec.outputFailures ? readActionFailureEnvelope(output.data, { declaredFailures: spec.outputFailures }) : null)
        ?? { ok: true, result: output.data }
      : invalidOutput(output.error));
  } catch (error) {
    return withCredentialUses(invalidOutput(undefined, error));
  }
}

export function completeActionResult(
  result: unknown,
  options: Readonly<{ treatReturnedErrorEnvelopeAsFailure?: boolean }> = {},
): ActionExecuteResult {
  const failure = readActionFailureEnvelope(result, options);
  return failure ?? { ok: true, result };
}

/** Keep coordinator/RPC success envelopes internal to their host adapter. */
export function completeSessionHandoffActionResult(result: unknown): ActionExecuteResult {
  const failure = readActionFailureEnvelope(result);
  if (failure) return failure;

  const record = readRecord(result);
  if (record.ok === true && Object.prototype.hasOwnProperty.call(record, 'result')) {
    return completeActionResult(record.result);
  }
  if (record.ok === true) {
    const { ok: _ok, ...terminalResult } = record;
    return completeActionResult(terminalResult);
  }
  return completeActionResult(result);
}

/**
 * Execution-run services keep their RPC compatibility envelope internal. The
 * public Action boundary projects its payload or failure into the canonical
 * Action result shape; raw Action-shaped values still pass through unchanged.
 */
export function completeExecutionRunServiceActionResult(actionId: ActionId, result: unknown): ActionExecuteResult {
  readMachineActionRpcResult(result);
  const record = readRecord(result);
  if (record.ok === true && hasOwn(record, 'data')) {
    const data = record.data;
    switch (actionId) {
      case 'execution.run.send':
        return completeActionResult(ExecutionRunSendResponseSchema.parse({ ok: true, ...readRecord(data) }));
      case 'execution.run.ensure':
        return completeActionResult(ExecutionRunEnsureResponseSchema.parse({ ok: true, ...readRecord(data) }));
      case 'execution.run.ensure_or_start':
        return completeActionResult(ExecutionRunEnsureOrStartResponseSchema.parse({ ok: true, ...readRecord(data) }));
      case 'execution.run.stream.start':
        return completeActionResult(ExecutionRunTurnStreamStartResponseSchema.parse(data));
      case 'execution.run.stream.read':
        return completeActionResult(ExecutionRunTurnStreamReadResponseSchema.parse(data));
      case 'execution.run.stream.cancel':
        return completeActionResult(ExecutionRunTurnStreamCancelResponseSchema.parse({ ok: true, ...readRecord(data) }));
      case 'execution.run.stop':
        return completeActionResult(ExecutionRunStopResponseSchema.parse({ ok: true, ...readRecord(data) }));
      case 'execution.run.cancel_turn':
        return completeActionResult(ExecutionRunCancelTurnResponseSchema.parse({ ok: true, ...readRecord(data) }));
      case 'execution.run.action':
        return completeActionResult(ExecutionRunActionResponseSchema.parse({ ok: true, ...readRecord(data) }));
      default:
        return completeActionResult(data);
    }
  }

  if (record.ok === false && typeof record.code === 'string' && record.code.trim().length > 0) {
    const errorCode = record.code.trim();
    const message = typeof record.message === 'string' ? record.message.trim() : '';
    return readActionFailureEnvelope({ ...record, errorCode, error: message || errorCode })!;
  }

  return completeActionResult(result);
}

export function completeSpawnActionResult(result: unknown): ActionExecuteResult {
  const spawn = SessionSpawnNewResultV1Schema.safeParse(result);
  if (spawn.success && spawn.data.type === 'error') {
    return projectSessionSpawnNewRefusalFailureV1(spawn.data);
  }
  return completeActionResult(spawn.success ? projectSessionSpawnNewActionResultV1(spawn.data) : result,
    { treatReturnedErrorEnvelopeAsFailure: true });
}
