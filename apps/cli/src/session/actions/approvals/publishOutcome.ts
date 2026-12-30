import { resolveApprovalResultPublicationMachineIdV1 } from '@happier-dev/protocol/actions/executor/approvalOrigins';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionExecuteResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { resolveHostStampedAuthority } from '@happier-dev/protocol/actions/invocationAuthority';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { StoredCredentials } from '@/persistence';
import { callExactMachineRpc, executionRunAuthorityCeiling } from '@/session/transport/rpc/machineRpc';

/** Standalone clients rejoin the origin publisher when it can write for the requester. */
export function createOriginDaemonApprovalOutcomePublisher(input: Readonly<{
  credentials: StoredCredentials;
  serverUrl: string;
}>): NonNullable<ActionExecutorDeps['approvalRequestOutcomePublication']> {
  return async ({ artifactId, request, context }) => {
    const origin = request.executionOriginV1;
    const machineId = resolveApprovalResultPublicationMachineIdV1(origin);
    if (!machineId) return null;
    const result = await callExactMachineRpc({ credentials: input.credentials, serverUrl: input.serverUrl,
      machineId, method: RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED,
      request: { artifactId }, requireCurrentMachine: true, timeoutMs: null,
      // A CLI login reaches the computer as a person, so work without one lowers its own call.
      ...executionRunAuthorityCeiling({ authority: resolveHostStampedAuthority(context) }),
      ...(context.signal ? { signal: context.signal } : {}) });
    const parsed = ActionExecuteResultSchema.safeParse(result);
    // When the asking Session's origin is known and the daemon can't publish for the requester,
    // use the signed-in Account's Session sender, as the App does.
    if ((origin.requesterSessionMachineId || origin.externalActionExecutionAuthorization)
      && parsed.success && !parsed.data.ok && parsed.data.errorCode === 'requester_account_material_unavailable') return null;
    return parsed.success ? parsed.data : { ok: false, errorCode: 'invalid_action_transport_output', error: 'invalid_action_transport_output' };
  };
}
