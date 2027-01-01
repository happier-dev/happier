import type { RpcHandlerRegistrar } from '@/api/rpc/types';
import { isSignedSideQuestionSessionRpc } from '@happier-dev/protocol/rpc/socketSessionAuthorization';
import { SIDE_QUESTION_PROMOTE_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { isRecord, readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionStartFolderMissingDetailsSchema } from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';
import type { RpcActionExecutor } from '../_actionDispatchAdapter';
import { EXECUTION_RUN_RPC_SCOPES } from '../actionSpecRpcRegistration';
import { registerActionSpecRpcHandlers } from '../registerActionSpecRpcHandlers';

export function invalidExecutionRunRpcParams(): Readonly<{ ok: false; error: string; errorCode: string }> {
  return { ok: false, error: 'Invalid params', errorCode: 'execution_run_invalid_action_input' };
}

/** A host that predates a request field answers the whole request this way. */
export function isInvalidExecutionRunRpcParams(answer: unknown): boolean {
  return Boolean(answer && typeof answer === 'object' && 'errorCode' in answer
    && answer.errorCode === invalidExecutionRunRpcParams().errorCode);
}

/** Bind Run Actions and live host consent to their original Session authority. */
export function registerExecutionRunActionRpcHandlers(rpc: RpcHandlerRegistrar, params: Readonly<{
  executor: RpcActionExecutor;
  defaultSessionId: string | null;
  machineId?: string;
  serverId?: string;
  runtimeAccountId?: string;
}>): void {
  const actionExecutor: RpcActionExecutor = {
    execute: async (actionId, input, context) => {
      const defaultSessionId = context?.defaultSessionId ?? params.defaultSessionId;
      // The machine route already selected detached scope. The caller's Session
      // can supply origin and authority without becoming the Run's host Session.
      const request = params.defaultSessionId === null && isRecord(input) && input.sessionId === undefined
        ? { ...input, sessionId: null } : input;
      const result = await params.executor.execute(actionId, request, {
        ...context,
        ...(defaultSessionId ? { defaultSessionId } : {}),
        ...(params.machineId ? { defaultSessionMachineId: params.machineId } : {}),
        ...(params.serverId ? { serverId: params.serverId } : {}),
        ...(context?.runtimeAccountId == null && params.runtimeAccountId
          ? { runtimeAccountId: params.runtimeAccountId } : {}),
        sessionListAccess: defaultSessionId && params.runtimeAccountId ? 'current_session' : 'unavailable',
      });
      // Keep the compatibility code for malformed requests. A missing folder is an admitted start refusal.
      return !result.ok && result.errorCode === 'invalid_parameters'
        && !SessionStartFolderMissingDetailsSchema.safeParse(result.details).success
        ? { ...result, ...invalidExecutionRunRpcParams() } : result;
    },
  };
  registerActionSpecRpcHandlers({ rpcHandlerManager: rpc, actionExecutor,
    ...(params.defaultSessionId ? { hostSessionId: params.defaultSessionId } : {}),
    mapRequestForMethod: ({ method, input }) => {
      if (!isSignedSideQuestionSessionRpc(method)) return { accepted: true, input, actionRequestId: undefined };
      const request = readRecord(input);
      if (!params.defaultSessionId || (request.sessionId !== undefined && request.sessionId !== params.defaultSessionId)) {
        return { accepted: false, response: invalidExecutionRunRpcParams() };
      }
      if (method === SESSION_RPC_METHODS.SIDE_QUESTION_START_V1 && request.intent !== 'side_question'
        || method === SESSION_RPC_METHODS.SIDE_QUESTION_PROMOTE_V1 && request.actionId !== SIDE_QUESTION_PROMOTE_ACTION_ID) {
        return { accepted: false, response: invalidExecutionRunRpcParams() };
      }
      return { accepted: true, input: method === SESSION_RPC_METHODS.SIDE_QUESTION_STOP_V1
        ? { ...request, sideQuestion: true } : request, actionRequestId: undefined };
    },
    scopes: [...EXECUTION_RUN_RPC_SCOPES,
      // Detached machine scopes already have the canonical approval registrar.
      ...(params.defaultSessionId ? [{ id: 'executionRun.approval', methods: [RPC_METHODS.APPROVAL_REQUEST_DECIDE] }] : []),
    ],
  });
}
