import { ActionFailureCauseV1Schema, type ActionFailureCauseV1 } from '../actions/actionExecutionResult.js';
import { MachineAvailabilityDiagnosticV1Schema, type MachineAvailabilityDiagnosticV1 } from '../machines/machineAccessV1.js';
import { readFiniteCommandFailureDetailsV1 } from '../actions/operations/finiteCommandFailureV1.js';
import { SocketRpcAnsweringClientCandidatesV1Schema } from './answeringClient.js';
import { MachineReachDenialDetailsV1Schema } from '../account/settings/sessionAgentSpawnPolicyV1.js';
import { MACHINE_RPC_TIMEOUT_ERROR_CODE, readRpcErrorCode, RpcError, RPC_ERROR_CODES } from './errorIdentity.js';

export {
  isRpcError,
  isRpcMethodNotAvailableError,
  isRpcMethodNotFoundError,
  MACHINE_RPC_TIMEOUT_ERROR_CODE,
  MACHINE_RPC_UNREACHABLE_ERROR_CODE,
  readRpcErrorCode,
  RpcError,
  RPC_ERROR_CODES,
  type RpcErrorCarrier,
  type RpcErrorCode,
} from './errorIdentity.js';

/**
 * The daemon RPC manager answers a failed handler with `{ error, errorCode?, failureCause, ... }`
 * and no `ok`/`type` envelope; an unknown throw carries no transport code. Decode that reply into
 * the RPC failure it reports so callers classify it instead of validating it as domain output.
 */
export function readMachineRpcFailureReply(raw: unknown): Error | undefined {
  if (!raw || typeof raw !== 'object' || !('error' in raw) || typeof raw.error !== 'string' || 'ok' in raw || 'type' in raw) {
    return undefined;
  }
  const reply = raw as Record<string, unknown>;
  return createRpcCallError({ ...reply, error: raw.error,
    errorCode: typeof reply.errorCode === 'string' ? reply.errorCode : undefined });
}

export function createRpcCallError(opts: {
  error: string; errorCode?: string | null | undefined; failureCause?: unknown; effectAttempted?: unknown;
  details?: unknown; machineAvailabilityDiagnostic?: unknown;
}): Error {
  const failureCause = ActionFailureCauseV1Schema.safeParse(opts.failureCause);
  // Home owns availability; retain only its closed diagnostic, never infer one from the code.
  const diagnostic = opts.machineAvailabilityDiagnostic ?? (opts.errorCode === 'target_unavailable' ? opts.details : undefined);
  const availability = diagnostic === undefined ? undefined : MachineAvailabilityDiagnosticV1Schema.safeParse(diagnostic);
  const finiteCommand = readFiniteCommandFailureDetailsV1(opts.errorCode, opts.details);
  const clients = (opts.errorCode === 'client_ambiguous' || opts.errorCode === RPC_ERROR_CODES.CLIENT_AMBIGUOUS)
    && opts.details && typeof opts.details === 'object'
    ? SocketRpcAnsweringClientCandidatesV1Schema.safeParse('clients' in opts.details ? opts.details.clients : undefined) : undefined;
  const failure = typeof opts.errorCode === 'string' && opts.errorCode.length > 0
    ? new RpcError(opts.error, opts.errorCode, failureCause.success ? failureCause.data : undefined)
    : Object.assign(new Error(opts.error), failureCause.success ? { failureCause: failureCause.data } : {});
  if (typeof opts.effectAttempted === 'boolean') Object.assign(failure, { effectAttempted: opts.effectAttempted });
  if (availability?.success) return Object.assign(failure, { ok: false, errorCode: opts.errorCode, error: opts.error, details: availability.data });
  if (clients?.success) return Object.assign(failure, { details: { clients: clients.data } });
  if (opts.errorCode === RPC_ERROR_CODES.MACHINE_REACH_DENIED) {
    const reach = MachineReachDenialDetailsV1Schema.safeParse(opts.details);
    if (reach.success) return Object.assign(failure, { details: reach.data });
  }
  return finiteCommand ? Object.assign(failure, { details: finiteCommand }) : failure;
}

/** Socket.IO's native ACK deadline and the portable ACK race share this error. */
export function createSocketIoAckTimeoutError(): Error { return new Error('operation has timed out'); }
export function isSocketIoAckTimeoutError(error: unknown): error is Error {
  return error instanceof Error && error.message === 'operation has timed out';
}

/** Content-free progress of the scoped socket's existing connection deadline. */
export const SCOPED_RPC_SOCKET_CONNECTION_PHASES = ['reachability-start', 'reachability-wait', 'socket-connect'] as const;
export type ScopedRpcSocketConnectionPhase = typeof SCOPED_RPC_SOCKET_CONNECTION_PHASES[number];

export function isMachineRpcTimeoutError(error: unknown): boolean {
  return Boolean(
    error
    && typeof error === 'object'
    && (error as { code?: unknown }).code === MACHINE_RPC_TIMEOUT_ERROR_CODE,
  );
}

export const RPC_ERROR_MESSAGES = {
  METHOD_NOT_AVAILABLE: 'RPC method not available',
  METHOD_NOT_FOUND: 'Method not found',
  FORBIDDEN: 'Forbidden',
  SESSION_MACHINE_CONTROL_UNAVAILABLE: 'Session machine control unavailable',
  SESSION_RUNNER_ACCESS_REVOKED: 'Access to the temporary computer was withdrawn, and we couldn’t confirm whether the program ended.',
  MACHINE_KEY_UNCONFIRMED: 'The owner of this computer needs to pair it again.',
  TEAM_AUTHENTICATION_REQUIRED: 'Team authentication required',
  TEAM_AUTHENTICATION_UNAVAILABLE: 'Team authentication unavailable',
} as const;

/**
 * The one answer for a Session request that met no ready runner: it is starting, restarting or gone,
 * and nothing ran. The code stays METHOD_NOT_AVAILABLE because released readers use it to take their
 * inactive-Session path; the cause is what separates this from a method the runner does not have.
 */
export function buildSessionRunnerUnavailableRefusal() {
  return {
    error: RPC_ERROR_MESSAGES.METHOD_NOT_AVAILABLE,
    errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
    effectAttempted: false,
    failureCause: { phase: 'rpc.session_runner', errorClass: 'RpcError', errorCode: 'session_runner_unavailable', httpStatus: null },
  } as const;
}

export function isRpcMethodNotFoundResult(value: unknown): value is { error: string; errorCode?: string } {
  if (!value || typeof value !== 'object') return false;
  const maybe = value as { error?: unknown; errorCode?: unknown };
  if (typeof maybe.errorCode === 'string') return maybe.errorCode === RPC_ERROR_CODES.METHOD_NOT_FOUND;
  return maybe.error === RPC_ERROR_MESSAGES.METHOD_NOT_FOUND;
}

export function isRpcSessionMachineControlUnavailableError(error: unknown): boolean {
  return readRpcErrorCode(error) === RPC_ERROR_CODES.SESSION_MACHINE_CONTROL_UNAVAILABLE;
}

/** Classify a refusal using the Home's decoded Machine availability diagnostic. */
export function readRpcMachineOfflineRefusal(error: unknown, code: unknown = readRpcErrorCode(error)):
  Readonly<{ details?: MachineAvailabilityDiagnosticV1 }> | null {
  if (code !== 'machine_offline' && code !== 'target_unavailable') return null;
  const details = error && typeof error === 'object' && 'details' in error ? error.details : undefined;
  const diagnostic = MachineAvailabilityDiagnosticV1Schema.safeParse(details).data;
  if (diagnostic?.reason === 'machine_offline') return { details: diagnostic };
  return code === 'machine_offline' ? {} : null;
}

/** Recognize Home's Machine availability refusal through the validated RPC cause. */
export function isRpcMachineAdmissionUnavailableError(error: unknown): boolean {
  return error instanceof RpcError && isRpcMachineAdmissionUnavailable(error.rpcErrorCode, error.failureCause);
}

export function isRpcMachineAdmissionUnavailable(code: unknown, cause: ActionFailureCauseV1 | undefined): boolean {
  return (code === RPC_ERROR_CODES.FORBIDDEN || code === 'target_unavailable')
    && isRpcMachineAdmissionUnavailableCause(cause);
}

/** Identify the same Home refusal after its outer RPC code has been projected into a stored receipt. */
export function isRpcMachineAdmissionUnavailableCause(cause: ActionFailureCauseV1 | undefined): boolean {
  return cause?.phase === 'rpc.admission.machine' && cause.errorCode === 'machine_unavailable';
}
