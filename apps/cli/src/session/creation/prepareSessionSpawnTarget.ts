import type { ActionExecutorContext, SessionSpawnNewResultV1 } from '@happier-dev/protocol';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createTargetedActionRpcRequestV1 } from '@happier-dev/protocol/actions/actionRpcTransport';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { isMachineRpcTimeoutError, MACHINE_RPC_TIMEOUT_ERROR_CODE, RPC_ERROR_CODES, readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import {
  buildSessionCreationDirectoryPreflightRequestV1,
  needsSessionCreationDirectoryApprovalPreflightV1,
  projectSessionCreationTargetPreparationRpcFailureV1,
  readSessionCreationTargetPreparationResultV1,
  type SessionCreationTargetPreparationRequestV1,
  type SessionCreationTargetPreparationResultV1,
} from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';
import type { SessionExecutionTargetV1 } from '@happier-dev/protocol/sessions/creation/sessionExecutionTargetV1';

import type { CliMachineActionCall } from '@/session/actions/cliActionDeps/machineTransport';
import type { CliActionDepsParams } from '@/session/actions/cliActionDeps/types';

function readSessionCreationTargetRpcCause(error: unknown): Readonly<{
  code: string;
  message: string;
  rpcErrorCode?: typeof MACHINE_RPC_TIMEOUT_ERROR_CODE | typeof RPC_ERROR_CODES.OUTCOME_UNKNOWN | typeof RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE;
}> | null {
  const code = isMachineRpcTimeoutError(error) ? MACHINE_RPC_TIMEOUT_ERROR_CODE : readRpcErrorCode(error);
  if (!code) return null;
  const rpcErrorCode = code === MACHINE_RPC_TIMEOUT_ERROR_CODE || code === RPC_ERROR_CODES.OUTCOME_UNKNOWN
    || code === RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE ? code : undefined;
  const message = rpcErrorCode === MACHINE_RPC_TIMEOUT_ERROR_CODE ? 'Target Machine RPC timed out.'
    : rpcErrorCode === RPC_ERROR_CODES.OUTCOME_UNKNOWN ? 'Target Machine RPC outcome is unknown.'
      : rpcErrorCode === RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE ? 'Target Machine transport is unavailable.'
        : 'Session target preparation was refused.';
  return rpcErrorCode ? { code, message, rpcErrorCode } : { code, message };
}

export type SessionSpawnTargetPreparation =
  | Readonly<{
      ok: true;
      preparedTarget: Extract<
        SessionCreationTargetPreparationResultV1,
        Readonly<{ ok: true }>
      >;
    }>
  | Readonly<{
      ok: false;
      result: Extract<SessionSpawnNewResultV1, Readonly<{ type: 'error' }>>;
    }>;

export type PrepareSessionSpawnTarget = (input: Readonly<{
  executionTarget: SessionExecutionTargetV1;
  directory: SessionCreationTargetPreparationRequestV1['directory'];
  sessionCreationTag?: SessionCreationTargetPreparationRequestV1['sessionCreationTag'];
  checkoutCreationDraft?: SessionCreationTargetPreparationRequestV1['checkoutCreationDraft'];
  context?: ActionExecutorContext;
  signal?: AbortSignal;
}>) => Promise<SessionSpawnTargetPreparation>;

/** Ask the selected daemon for the directory, checkout, or approval needed for Session creation. */
export function createPrepareSessionSpawnTarget(
  params: Pick<CliActionDepsParams, 'credentials' | 'sessionSpawnDirectTargetTransport'>,
  callMachineAction: CliMachineActionCall,
): PrepareSessionSpawnTarget {
  return async input => {
    if (!params.credentials) {
      return {
        ok: false,
        result: { type: 'error', code: 'permission_denied', retryable: false },
      };
    }
    if (input.signal?.aborted) {
      return {
        ok: false,
        result: { type: 'error', code: 'cancelled', retryable: true },
      };
    }

    const directTargetTransport = params.sessionSpawnDirectTargetTransport?.machineId === input.executionTarget.machineId
      ? params.sessionSpawnDirectTargetTransport : undefined;

    const directoryPreflight = needsSessionCreationDirectoryApprovalPreflightV1(input);
    let rawPreparedTarget: unknown;
    try {
      const launch = input.context?.reservedDiscussionParticipantLaunch;
      const directoryRequest = directoryPreflight ? buildSessionCreationDirectoryPreflightRequestV1(input.directory) : { directory: input.directory };
      const targetPreparation = {
        ...directoryRequest,
        ...(input.sessionCreationTag ? { sessionCreationTag: input.sessionCreationTag } : {}),
        ...(input.checkoutCreationDraft !== undefined ? { checkoutCreationDraft: input.checkoutCreationDraft } : {}),
      };
      rawPreparedTarget = directTargetTransport && !directoryPreflight
        ? await directTargetTransport.prepare(
          {
            directory: input.directory,
            ...(input.sessionCreationTag ? { sessionCreationTag: input.sessionCreationTag } : {}),
            ...(input.checkoutCreationDraft !== undefined
              ? { checkoutCreationDraft: input.checkoutCreationDraft }
              : {}),
          },
          input.signal ? { signal: input.signal } : undefined,
        )
        : await callMachineAction({
            machineId: input.executionTarget.machineId,
            exactMachine: true,
            ...(input.context ? { context: input.context, effectActionId: SESSION_SPAWN_NEW_ACTION_ID_V1 } : {}),
            method: directoryPreflight
              ? RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT : RPC_METHODS.DAEMON_SESSION_CREATION_PREPARE,
            request: directoryPreflight && launch && 'reserved' in launch
              && input.context?.externalActionExecutionAuthorization?.binding.actionId === 'discussion.second_opinion.start'
              ? createTargetedActionRpcRequestV1(targetPreparation, { kind: 'machine', machineId: input.executionTarget.machineId },
                { reservedDiscussionParticipantLaunch: launch })
              : targetPreparation,
            ...(input.signal ? { signal: input.signal } : {}),
            // A person's first start can ask for the administrator password. Their answer ends that wait.
            ...(directoryPreflight ? { timeoutMs: null } : {}),
            // Only the read can reattach, and only while the admitted Workflow start is live.
            ...(directoryPreflight && input.signal && input.context?.admittedWorkflowStepStart === SESSION_SPAWN_NEW_ACTION_ID_V1
              ? { reattachOnReconnect: true as const }
              : {}),
          });
    } catch (error) {
      if (input.signal?.aborted) {
        return {
          ok: false,
          result: { type: 'error', code: 'cancelled', retryable: true },
        };
      }
      const refusal = projectSessionCreationTargetPreparationRpcFailureV1(error);
      if (refusal) return { ok: false, result: refusal };
      const [{ MachineRpcTargetNotCurrentError }, { projectSessionSpawnFailure }] = await Promise.all([
        import('@/session/transport/rpc/machineRpc'), import('./projectSessionSpawnFailure'),
      ]);
      const targetRefusal = error instanceof MachineRpcTargetNotCurrentError ? error : null;
      const targetRpcCause = readSessionCreationTargetRpcCause(error);
      const failureCause = projectActionFailureCauseV1(error, 'session.target_preparation');
      const failure = projectSessionSpawnFailure({
        errorCode: targetRefusal?.code ?? targetRpcCause?.code ?? failureCause.errorCode ?? 'SPAWN_FAILED',
        errorMessage: targetRefusal?.reason ?? targetRpcCause?.message ?? 'Session target preparation failed',
        ...(targetRpcCause ? { errorDetail: {
          kind: 'launch_error', code: targetRpcCause.code, message: targetRpcCause.message,
          ...(targetRpcCause.rpcErrorCode ? { rpcErrorCode: targetRpcCause.rpcErrorCode } : {}),
        } } : {}),
      });
      return {
        ok: false,
        // These strict refusals carry no lower-layer cause.
        result: failure.code === 'update_required' || failure.code === 'session_team_credential_binding_rejected'
          || failure.code === 'waiting_for_capacity' ? failure
          : { ...failure, failureCause },
      };
    }

    return readSessionCreationTargetPreparationResultV1(rawPreparedTarget);
  };
}
