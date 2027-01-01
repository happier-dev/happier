import { isPluginError } from '../plugins/errorPredicate.js';
import type { ActionFailureCauseV1 } from '../actions/actionExecutionResult.js';
import type { MachineAvailabilityDiagnosticV1 } from '../machines/machineAccessV1.js';
import type { FiniteCommandFailureDetailsV1 } from '../actions/operations/finiteCommandFailureV1.js';
import type { SocketRpcAnsweringClientCandidateV1 } from './answeringClient.js';
import type { MachineReachDenialDetailsV1 } from '../account/settings/sessionAgentSpawnPolicyV1.js';

export const MACHINE_RPC_TIMEOUT_ERROR_CODE = 'MACHINE_RPC_TIMEOUT';
export const MACHINE_RPC_UNREACHABLE_ERROR_CODE = 'MACHINE_RPC_UNREACHABLE';

export const RPC_ERROR_CODES = {
  CLIENT_AMBIGUOUS: 'RPC_CLIENT_AMBIGUOUS',
  CLIENT_NOT_AVAILABLE: 'RPC_CLIENT_NOT_AVAILABLE',
  UPDATE_REQUIRED: 'RPC_UPDATE_REQUIRED',
  METHOD_NOT_AVAILABLE: 'RPC_METHOD_NOT_AVAILABLE',
  METHOD_NOT_FOUND: 'RPC_METHOD_NOT_FOUND',
  /** Transport unavailable: discovery may have failed before dispatch, or a local issued read lost its socket. Consult request disposition. */
  TRANSPORT_UNAVAILABLE: 'RPC_TRANSPORT_UNAVAILABLE',
  /** Dispatch occurred, but currentness was lost before a result could be admitted. */
  OUTCOME_UNKNOWN: 'RPC_OUTCOME_UNKNOWN',
  FORBIDDEN: 'RPC_FORBIDDEN',
  MACHINE_REACH_DENIED: 'machine_reach_denied',
  /** The Machine's published key is not the one its daemon keeps; the daemon takes no remote calls until it is. */
  MACHINE_KEY_UNCONFIRMED: 'machine_key_unconfirmed',
  /** The Machine does not run the role that owns this method (its handlers are not registered). */
  MACHINE_ROLE_INACTIVE: 'machine_role_inactive',
  SESSION_MACHINE_CONTROL_UNAVAILABLE: 'RPC_SESSION_MACHINE_CONTROL_UNAVAILABLE',
  SESSION_RUNNER_ACCESS_REVOKED: 'session_runner_access_revoked',
  /**
   * The Session is reachable but the caller's Team policy is not satisfied by
   * the credential it presented. It is the socket-RPC spelling of the HTTP
   * Session routes' `team_authentication_required` (403), and it exists because
   * collapsing it into `FORBIDDEN` or `METHOD_NOT_AVAILABLE` hides the one
   * recovery the caller can perform: go and authenticate for that Team.
   */
  TEAM_AUTHENTICATION_REQUIRED: 'RPC_TEAM_AUTHENTICATION_REQUIRED',
  /** Nothing the caller could present satisfies the policy right now (HTTP 503). */
  TEAM_AUTHENTICATION_UNAVAILABLE: 'RPC_TEAM_AUTHENTICATION_UNAVAILABLE',
} as const;

export type RpcErrorCode = (typeof RPC_ERROR_CODES)[keyof typeof RPC_ERROR_CODES];

export type RpcErrorCarrier = {
  rpcErrorCode?: RpcErrorCode | string;
  message?: string;
};

export class RpcError extends Error {
  readonly rpcErrorCode: RpcErrorCode | string;
  readonly failureCause?: ActionFailureCauseV1;
  // No `declare` here: Babel-transformed loads (Metro, Playwright) reject it. Assigned after construction.
  readonly details?: MachineAvailabilityDiagnosticV1 | FiniteCommandFailureDetailsV1 | MachineReachDenialDetailsV1
    | Readonly<{ clients: readonly SocketRpcAnsweringClientCandidateV1[] }>;

  constructor(message: string, rpcErrorCode: RpcErrorCode | string, failureCause?: ActionFailureCauseV1) {
    super(message);
    this.name = 'RpcError';
    this.rpcErrorCode = rpcErrorCode;
    if (failureCause !== undefined) this.failureCause = failureCause;
  }
}

export function isRpcError(error: unknown): error is RpcError {
  if (!error || typeof error !== 'object') return false;
  if (error instanceof RpcError) return true;
  if (!(error instanceof Error)) return false;

  const carrier = error as { name?: unknown; rpcErrorCode?: unknown };
  return carrier.name === 'RpcError' && typeof carrier.rpcErrorCode === 'string' && carrier.rpcErrorCode.trim().length > 0;
}

export function readRpcErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const carrier = error as { rpcErrorCode?: unknown };
  return typeof carrier.rpcErrorCode === 'string' ? carrier.rpcErrorCode
    : isPluginError(error) ? error.code : undefined;
}

export function isSocketRpcCallerAbort(signal?: AbortSignal): boolean {
  return signal?.aborted === true && readRpcErrorCode(signal.reason) === 'SOCKET_RPC_ABORTED';
}

/** Keep forwarding host-side stops after a caller stops waiting for admitted work. */
export function continueAfterSocketRpcCallerAbort(signal?: AbortSignal): AbortSignal | undefined {
  if (!signal) return undefined;
  const work = new AbortController();
  const stop = () => { if (!isSocketRpcCallerAbort(signal)) work.abort(signal.reason); };
  if (signal.aborted) stop();
  else signal.addEventListener('abort', stop, { once: true });
  return work.signal;
}

export function isRpcMethodNotAvailableError(error: unknown): boolean {
  const code = readRpcErrorCode(error);
  return code === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE;
}

export function isRpcMethodNotFoundError(error: unknown): boolean {
  const code = readRpcErrorCode(error);
  return code === RPC_ERROR_CODES.METHOD_NOT_FOUND;
}
