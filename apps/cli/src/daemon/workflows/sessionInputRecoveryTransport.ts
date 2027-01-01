import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { isRpcMachineAdmissionUnavailableError, isRpcMethodNotFoundError, readRpcErrorCode, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import {
  SessionInputUsageLimitRecoveryCancelResultV1Schema,
  SessionInputUsageLimitRecoveryContinuationV1Schema,
  SessionInputUsageLimitRecoveryRequestV1Schema,
} from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { RpcHandlerContext } from '@/api/rpc/types';
import type { ReadSessionInputRecoveryContinuation, SessionInputRecoveryFailure } from '@/daemon/connectedServices/usageLimitRecovery/sessionInputUsageLimitRecovery';
import type { StoredCredentials } from '@/persistence';
import type { ResolvedSessionTransportTarget } from '@/session/services/resolveSessionTransportContext';
import { resolveSessionOwningMachineId } from '@/session/services/resolveSessionOwningMachine';
import { callExactMachineRpc } from '@/session/transport/rpc/machineRpc';
import { resolveWorkflowAuthorizedSession } from './authorizedSession';
import { isEnrolledRunCredentials } from './enrolledStepSession';

export type WorkflowSessionRecoveryAddress = Readonly<{ credentials: StoredCredentials; machineId: string }>;
export const WORKFLOW_SESSION_RECOVERY_UNAVAILABLE = 'session_input_recovery_unavailable';

export function readWorkflowSessionMachine(
  target: ResolvedSessionTransportTarget | undefined, credentials: StoredCredentials,
): WorkflowSessionRecoveryAddress | null | undefined {
  // Enrolled steps use their own runner and the already-admitted Run credentials.
  if (isEnrolledRunCredentials(credentials)) return undefined;
  if (!target) return null;
  const owner = resolveSessionOwningMachineId({ credentials, rawSession: target.rawSession,
    accountEncryptionMode: target.accountEncryptionCurrentness?.mode ?? target.mode });
  return owner.ok && owner.machineId ? { credentials, machineId: owner.machineId } : null;
}

export type ReadAddressedSessionRecovery = (
  query: Parameters<ReadSessionInputRecoveryContinuation>[0], owner?: WorkflowSessionRecoveryAddress | null,
) => ReturnType<ReadSessionInputRecoveryContinuation>;

type SessionRecoveryOwner = Readonly<{
  read: ReadSessionInputRecoveryContinuation;
  cancel: (input: SessionInputRecoveryFailure) => Promise<boolean>;
}>;

export function createWorkflowSessionInputRecoveryTransport(params: SessionRecoveryOwner & Readonly<{
  machineId: () => string;
  serverUrl?: string;
}>) {
  const remote = (owner: WorkflowSessionRecoveryAddress | null | undefined) =>
    owner && owner.machineId !== params.machineId() ? owner : undefined;
  const call = (owner: WorkflowSessionRecoveryAddress, request: unknown, signal?: AbortSignal, held?: true) =>
    callExactMachineRpc({ ...owner, method: RPC_METHODS.DAEMON_SESSION_INPUT_USAGE_LIMIT_RECOVERY_V1,
      request, serverUrl: params.serverUrl, signal, requireCurrentMachine: true, requireOnlineIfKnown: true,
      ...(held ? { timeoutMs: null } : {}) });
  const read: ReadAddressedSessionRecovery = async (input, owner) => {
    if (owner === null) throw new Error(WORKFLOW_SESSION_RECOVERY_UNAVAILABLE);
    const target = remote(owner);
    if (!target) return await params.read(input);
    const { sessionId, inputLocalId, issue, waitingKnown, signal } = input;
    try {
      return SessionInputUsageLimitRecoveryContinuationV1Schema.parse(await call(target, {
        operation: 'read', sessionId, inputLocalId, issue, ...(waitingKnown ? { waitingKnown } : {}),
      }, signal, waitingKnown));
    } catch (error) {
      signal.throwIfAborted();
      const code = readRpcErrorCode(error);
      if (isRpcMethodNotFoundError(error) || code === 'access_denied' || code === RPC_ERROR_CODES.MACHINE_REACH_DENIED
        || (code === RPC_ERROR_CODES.FORBIDDEN && !isRpcMachineAdmissionUnavailableError(error))) return { kind: 'none' };
      throw new Error(WORKFLOW_SESSION_RECOVERY_UNAVAILABLE, { cause: error });
    }
  };
  return {
    read,
    cancel: async (input: SessionInputRecoveryFailure, owner?: WorkflowSessionRecoveryAddress | null) => {
      if (owner === null) throw new Error(WORKFLOW_SESSION_RECOVERY_UNAVAILABLE);
      const target = remote(owner);
      if (!target) return await params.cancel(input);
      return SessionInputUsageLimitRecoveryCancelResultV1Schema.parse(
        await call(target, { operation: 'cancel', ...input })).cancelled;
    },
  };
}

export function createWorkflowSessionInputRecoveryReceiver(params: SessionRecoveryOwner & Readonly<{
  credentials: StoredCredentials;
  machineId: string;
}>) {
  return async (raw: unknown, context?: RpcHandlerContext) => {
    const admission = context?.machineAdmission;
    if (!context?.authenticatedHomeSocket || !context.signal || admission?.machineId !== params.machineId
      || admission.actorAccountId !== admission.custodianAccountId) throw new Error(WORKFLOW_SESSION_RECOVERY_UNAVAILABLE);
    const { operation, ...input } = SessionInputUsageLimitRecoveryRequestV1Schema.parse(raw);
    const { sessionId, inputLocalId, issue } = input;
    if (!await resolveWorkflowAuthorizedSession({
      credentials: params.credentials, sessionId, machineId: params.machineId, signal: context.signal,
    })) throw new Error(WORKFLOW_SESSION_RECOVERY_UNAVAILABLE);
    return operation === 'cancel'
      ? { cancelled: await params.cancel({ sessionId, inputLocalId, issue }) }
      : await params.read({ sessionId, inputLocalId, issue,
        failureOccurredAt: issue.occurredAt, signal: context.signal,
        ...('waitingKnown' in input && input.waitingKnown ? { waitingKnown: true } : {}) });
  };
}
