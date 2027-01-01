import { answerReader } from '../../json/storedReadSchema.js';
import type { ParsedActionSpec } from '../specs/definition.js';
import { normalizeSpawnSessionErrorDetail, SpawnSessionErrorCodeSchema } from '../../sessions/spawnSession.js';
import { SessionGoalControlFailureV1Schema } from '../../sessions/work/state/sessionWorkStateRpc.js';
import type { ActionExecuteFailure } from './types.js';
import { isRpcError, RpcError, RPC_ERROR_CODES } from '../../rpc/errors.js';
import { ActionExecuteFailureSchema, readActionFailureCauseV1 } from '../actionExecutionResult.js';
import { carryActionFailureDiagnostic } from './actionFailureDiagnostic.js';
import { isTeamSeatPriceConfirmationRequiredV1 } from '../../teams/errors.js';
import { readHomeDomainConfirmedRollbackV1 } from '../homeDomainHttpBinding.js';

/** Undeclared Machine transport prose and details never enter a public Action result. */
export function projectMachineActionRpcFailure(failure: ActionExecuteFailure): ActionExecuteFailure {
  const { details: _undeclaredDetails, ...diagnostics } = failure;
  return { ...diagnostics, error: failure.errorCode };
}

/** A received client refusal proves this write did not admit new work; a lost reply does not. */
export function isConfirmedActionWriteRefusal(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as Readonly<{ response?: Readonly<{ status?: unknown }>; status?: unknown }>;
  const status = record.response?.status ?? record.status;
  return typeof status === 'number' && status >= 400 && status < 500;
}

/** Preserve producer evidence; only a confirmed HTTP refusal supplies a missing no-effect fact. */
export function projectConfirmedActionHttpRefusal<T>(result: T, status: number, payload?: unknown): T {
  if (!result || typeof result !== 'object' || !('ok' in result) || result.ok !== false) return result;
  const record = result as Readonly<Record<string, unknown>>;
  const body = payload && typeof payload === 'object' ? payload as Readonly<Record<string, unknown>> : undefined;
  const priorCause = record.failureCause === undefined ? undefined : readActionFailureCauseV1(record.failureCause);
  const code = body?.error ?? priorCause?.errorCode ?? record.errorCode;
  if (status === 503 && (code === 'database_transaction_conflict_exhausted'
    || code === 'database_transaction_timeout' || code === 'database_connection_unavailable')) {
    const rollback = readHomeDomainConfirmedRollbackV1(status, payload ?? { error: code, statusCode: status });
    // A write whose rollback the Home didn't confirm may have been saved: it stays unknown and gains only the cause.
    const replaceFallback = record.errorCode === 'outcome_unknown' ? rollback !== null
      : record.errorCode === 'invalid_action_output' || record.errorCode === 'action_failed';
    return { ...result,
      ...(replaceFallback ? { errorCode: code, error: code } : {}),
      failureCause: { phase: 'home.database.transaction', errorClass: 'HttpStatusError', errorCode: code, httpStatus: status },
      ...(!('effectAttempted' in result) && rollback ? { effectAttempted: false } : {}),
    };
  }
  return !('effectAttempted' in result) && isConfirmedActionWriteRefusal({ status })
    ? { ...result, effectAttempted: false } : result;
}

/**
 * Project the received Home refusal. A seat price refusal needs a fresh approval before any purchase.
 * Other Home conflicts can report work that already started, such as an Account removal.
 */
export function projectConfirmedHomeActionRefusal<T>(result: T, status: number): T {
  if (status === 409 && result && typeof result === 'object'
    && 'errorCode' in result && 'details' in result
    && isTeamSeatPriceConfirmationRequiredV1(result.errorCode, result.details)) {
    return { ...result, error: 'Confirm the current seat price to continue. A Team owner does that under Seats in the Team\'s settings, where the price is shown.', effectAttempted: false };
  }
  return status === 409 ? result : projectConfirmedActionHttpRefusal(result, status);
}

/**
 * Admit the RpcHandlerManager's serialized exception before an Action adapter
 * parses its success payload. Explicit domain results (ok/success/status, etc.)
 * remain the domain owner's, including their strict success/failure schemas.
 */
export function readMachineActionRpcResult<T>(result: T): T {
  const failure = readMachineActionRpcFailure(result);
  if (!failure) return result;
  // Throw at this boundary so a typed adapter cannot parse the refusal as its
  // successful payload. The Action executor already preserves RpcError codes.
  throw Object.assign(new RpcError(failure.error, failure.errorCode, failure.failureCause), failure);
}

/** Read a bare serialized machine RPC failure when the caller returns an Action result. */
export function readMachineActionRpcFailure(result: unknown): ActionExecuteFailure | null {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return null;
  const record = result as Readonly<Record<string, unknown>>;
  if (typeof record.error !== 'string'
    || Object.keys(record).some(key => key !== 'error' && key !== 'errorCode' && key !== 'details'
      && key !== 'requestId' && key !== 'effectAttempted' && key !== 'failureCause')) return null;
  if ('requestId' in record && typeof record.requestId !== 'string') return null;
  if ('effectAttempted' in record && typeof record.effectAttempted !== 'boolean') return null;
  if ('errorCode' in record && (typeof record.errorCode !== 'string' || !record.errorCode.trim())) return null;
  // cli-v0.2.16 serializes untyped handler exceptions as { error } only.
  return readActionFailureEnvelope({ ...record, ok: false, errorCode: record.errorCode ?? 'action_failed' });
}

/** Use the received handler envelope or the transport's positive pre-effect disposition. */
export function readConfirmedRpcForbiddenFailure(
  value: unknown, evidence: 'handlerReply' | 'notSent',
): ActionExecuteFailure | null {
  const failure = evidence === 'handlerReply'
    ? readMachineActionRpcFailure(value)
    : isRpcError(value) && value.rpcErrorCode === RPC_ERROR_CODES.FORBIDDEN
      ? readActionFailureEnvelope({ ...value, ok: false, errorCode: value.rpcErrorCode })
      : null;
  if (failure?.errorCode !== RPC_ERROR_CODES.FORBIDDEN || failure.effectAttempted === true) return null;
  return { ...failure, error: failure.errorCode, effectAttempted: false };
}

export function readFailureEnvelopeDetails(record: Readonly<Record<string, unknown>>): unknown | undefined {
  if (Object.prototype.hasOwnProperty.call(record, 'details')) return record.details;
  const details: Record<string, unknown> = {};
  const errorDetail = normalizeSpawnSessionErrorDetail(record.errorDetail);
  if (errorDetail) details.errorDetail = errorDetail;
  for (const key of ['field', 'surface'] as const) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
    const value = record[key];
    if (value !== undefined) details[key] = value;
  }
  return Object.keys(details).length > 0 ? details : undefined;
}

/** The executor's canonical returned-failure classifier, shared by typed adapters. */
export function readActionFailureEnvelope(
  result: unknown,
  options: Readonly<{ treatReturnedErrorEnvelopeAsFailure?: boolean; declaredFailures?: ParsedActionSpec['outputFailures'] }> = {},
): ActionExecuteFailure | null {
  if (!result || typeof result !== 'object') return null;
  const record = result as Readonly<Record<string, unknown>>;
  const declared = options.declaredFailures?.find(branch => {
    const code = record[branch.codeField];
    return record[branch.discriminant] === branch.value && typeof code === 'string' && code.trim().length > 0;
  });
  // This mode is used only after validating an explicitly declared output contract.
  if (options.declaredFailures !== undefined && !declared) return null;
  const rawCode = declared ? record[declared.codeField] : record.errorCode;
  if (typeof rawCode !== 'string') return null;
  const errorCode = rawCode.trim();
  if (!errorCode) return null;
  if (!declared && record.ok !== false) {
    if (options.treatReturnedErrorEnvelopeAsFailure !== true
      && (record.type !== 'error' || !SpawnSessionErrorCodeSchema.safeParse(errorCode).success)) return null;
  }
  const rawError = typeof record.error === 'string' ? record.error.trim() : '';
  const rawFallbackMessage = typeof record.errorMessage === 'string' && record.errorMessage.trim().length > 0
    ? record.errorMessage.trim()
    : typeof record.message === 'string' && record.message.trim().length > 0 ? record.message.trim() : '';
  const error = rawError && rawError !== errorCode ? rawError : rawFallbackMessage || rawError || errorCode;
  const details = declared ? record : readFailureEnvelopeDetails(record);
  const goalControlFailure = SessionGoalControlFailureV1Schema.safeParse(record.goalControlFailure);
  const setupRetry = record.setupRetry === undefined ? undefined
    : answerReader(ActionExecuteFailureSchema.shape.setupRetry).safeParse(record.setupRetry);
  const workflowScheduleRecovery = answerReader(ActionExecuteFailureSchema.shape.workflowScheduleRecovery).safeParse(record.workflowScheduleRecovery);
  const failureCause = record.failureCause === undefined ? undefined : readActionFailureCauseV1(record.failureCause);
  return carryActionFailureDiagnostic({ ok: false as const, errorCode, error, ...(details !== undefined ? { details } : {}),
    ...(typeof record.requestId === 'string' ? { requestId: record.requestId } : {}),
    ...(failureCause === undefined ? {} : { failureCause }),
    ...(typeof record.effectAttempted === 'boolean' ? { effectAttempted: record.effectAttempted } : {}),
    ...(goalControlFailure.success ? { goalControlFailure: goalControlFailure.data } : {}),
    ...(setupRetry?.success ? { setupRetry: setupRetry.data } : {}),
    ...(workflowScheduleRecovery.success && workflowScheduleRecovery.data ? { workflowScheduleRecovery: workflowScheduleRecovery.data } : {}),
  }, result);
}
