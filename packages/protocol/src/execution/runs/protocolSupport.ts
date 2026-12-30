import type { ActionExecuteFailure } from '../../actions/actionExecutionResult.js';
import type { ExecutionRunProtocolV2Requirement } from '../../actions/executor/types.js';
import { parseCapabilityProtocol } from '../../capabilities/index.js';
import { MachineAvailabilityDiagnosticV1Schema } from '../../machines/machineAccessV1.js';
import { isRpcMachineAdmissionUnavailable, isRpcMethodNotFoundError, isRpcMethodNotFoundResult, RPC_ERROR_CODES } from '../../rpc/errors.js';

/** Project Home's Machine admission result into the Run command's public failure. */
export function projectExecutionRunMachineAdmissionFailure<T extends ActionExecuteFailure>(
  failure: T,
): Omit<T, 'errorCode' | 'error'> & Pick<ActionExecuteFailure, 'errorCode' | 'error'> {
  const unavailableAtHome = failure.errorCode === 'target_unavailable'
    && MachineAvailabilityDiagnosticV1Schema.safeParse(failure.details).data?.reason === 'machine_offline';
  if (!unavailableAtHome && !isRpcMachineAdmissionUnavailable(failure.errorCode, failure.failureCause)) return failure;
  return { ...failure, errorCode: 'execution_run_target_unavailable', error: 'Machine offline' };
}

export const EXECUTION_RUN_CAPABILITY_ID: 'tool.executionRuns' = 'tool.executionRuns';

/** Transport adapters retain observation facts; this owner decides Run support. */
export type ExecutionRunCapabilityObservation =
  | Readonly<{ supported: true; response: unknown }>
  | Readonly<{ supported: false; reason: 'not-supported' | 'error' | 'server-switch-abort'; error?: unknown }>;

function record(value: unknown): Readonly<Record<string, unknown>> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>> : {};
}

function failure(errorCode: 'cancelled' | 'execution_run_not_allowed' | 'execution_run_protocol_unsupported' | 'execution_run_target_unavailable') {
  return { ok: false, errorCode, error: errorCode } as const;
}

/** A positive missing-method reply from the exact receiver witnesses an older protocol. */
export function readExecutionRunMissingMethodRefusal(reply: unknown): ReturnType<typeof failure> | null {
  return isRpcMethodNotFoundError(reply) || isRpcMethodNotFoundResult(reply)
    ? failure('execution_run_protocol_unsupported') : null;
}

export function readExecutionRunProtocolV2Support(
  observation: ExecutionRunCapabilityObservation,
  requirement: ExecutionRunProtocolV2Requirement,
  signal?: AbortSignal,
): Readonly<{ ok: true }> | ReturnType<typeof failure> {
  if (signal?.aborted || !observation.supported && (
    observation.reason === 'server-switch-abort' || record(observation.error).name === 'AbortError'
  )) return failure('cancelled');
  if (!observation.supported) {
    return readExecutionRunMissingMethodRefusal(observation.error)
      ?? failure(observation.reason === 'not-supported'
        ? 'execution_run_protocol_unsupported' : 'execution_run_target_unavailable');
  }
  const response = record(observation.response);
  if (response.errorCode === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE) {
    return failure('execution_run_target_unavailable');
  }
  const missingMethod = readExecutionRunMissingMethodRefusal(response);
  if (missingMethod) return missingMethod;
  const descriptor = response.protocolVersion === 1 && Array.isArray(response.capabilities)
    ? response.capabilities.map(record).find(capability => capability.id === EXECUTION_RUN_CAPABILITY_ID) : undefined;
  const protocol = parseCapabilityProtocol(descriptor?.protocol);
  if (protocol?.version === 2 && !protocol.available) return failure('execution_run_not_allowed');
  if (!protocol || protocol.available !== true || protocol.version !== 2
    || Object.entries(requirement).some(([feature, required]) => required && protocol.features[feature] !== true)) {
    return failure('execution_run_protocol_unsupported');
  }
  return { ok: true };
}
