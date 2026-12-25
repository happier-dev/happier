import { resolveApprovalResultPublicationMachineIdV1 } from '@happier-dev/protocol/actions/executor/approvalOrigins';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionExecuteResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { resolveHostStampedAuthority } from '@happier-dev/protocol/actions/invocationAuthority';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { StoredCredentials } from '@/persistence';
import { callExactMachineRpc, executionRunAuthorityCeiling } from '@/session/transport/rpc/machineRpc';

/** Standalone clients rejoin the origin publisher; they never mint another attributed input. */
export function createOriginDaemonApprovalOutcomePublisher(input: Readonly<{
  credentials: StoredCredentials;
  serverUrl: string;
}>): NonNullable<ActionExecutorDeps['approvalRequestOutcomePublication']> {
  return async ({ artifactId, request, context }) => {
    const machineId = resolveApprovalResultPublicationMachineIdV1(request.executionOriginV1);
    if (!machineId) return null;
    const result = await callExactMachineRpc({ credentials: input.credentials, serverUrl: input.serverUrl,
      machineId, method: RPC_METHODS.APPROVAL_REQUEST_REPLAY_APPROVED,
      request: { artifactId }, requireCurrentMachine: true, timeoutMs: null,
      // A CLI login reaches the computer as a person, so work without one lowers its own call.
      ...executionRunAuthorityCeiling({ authority: resolveHostStampedAuthority(context) }),
      ...(context.signal ? { signal: context.signal } : {}) });
    const parsed = ActionExecuteResultSchema.safeParse(result);
    // Another person's computer ran it and can't write in this person's name, so this device sends the answer, as the App does.
    if (request.executionOriginV1.externalActionExecutionAuthorization && parsed.success && !parsed.data.ok && parsed.data.errorCode === 'requester_account_material_unavailable') return null;
    return parsed.success ? parsed.data : { ok: false, errorCode: 'invalid_action_transport_output', error: 'invalid_action_transport_output' };
  };
}
