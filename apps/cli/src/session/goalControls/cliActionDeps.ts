import { isUnapprovedWorkForAnotherPersonV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { isPresentUserHostInvocation } from '@happier-dev/protocol/actions/invocationAuthority';
import type { CliActionDepsParams, CurrentMachineControlIdentity } from '../actions/cliActionDeps/types';
import type { logger } from '@/ui/logger';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecutorDeps, ActionExecutorContext, SessionGoalSetRequestV1 } from '@happier-dev/protocol';
import type { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import type { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { hasSessionGoalConditionMutationV1, requestsSessionGoalStartV1, SESSION_GOAL_PERSON_ANSWER_REQUIRES_PRESENT_PERSON } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import type { routeSessionGoalControl } from '@/session/goalControls/sessionGoalControlRouter';
import type { normalizeUsageLimitRecoveryOperationResult } from '@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryOperationResult';
import type { createCliSessionActionTransport } from '@/session/transport/cliActionTransport';
import { executionRunAuthorityCeiling } from '@/session/transport/rpc/machineRpc';
import type { CliMachineActionCall } from '@/session/actions/cliActionDeps/machineTransport';

type ResolvedSessionTransport = Extract<Awaited<ReturnType<typeof resolveSessionTransportContext>>, Readonly<{ ok: true }>>;
type GoalActionDeps = Pick<ActionExecutorDeps, 'sessionGoalGet' | 'sessionGoalSet' | 'sessionGoalClear'>;

export function createCliGoalActionDeps(
  params: CliActionDepsParams,
  { callMachineAction, callSessionRpcForTransport, callSessionActionRpc, readSessionActionRpcOrigin, normalizeStringValue, readCurrentMachineControlIdentity, readTransportSessionOwnerMetadata, resolveTransportForSession }: Readonly<{
    callMachineAction: CliMachineActionCall;
    normalizeStringValue: (value: unknown) => string | null;
    readCurrentMachineControlIdentity: () => Promise<CurrentMachineControlIdentity>;
    readTransportSessionOwnerMetadata: (transport: ResolvedSessionTransport) => ReturnType<typeof tryDecryptSessionOwnerMetadataView>;
    resolveTransportForSession: (idOrPrefix: string, signal?: AbortSignal, caller?: Readonly<{ context: ActionExecutorContext; actionId: ActionId }>, expectedSessionAddress?: ActionExecutorContext['expectedSessionAddress']) => Promise<ResolvedSessionTransport | Readonly<{
    ok: false;
    code: string;
    candidates?: string[];
  }>>;
  }> & Pick<ReturnType<typeof createCliSessionActionTransport>, 'callSessionActionRpc' | 'callSessionRpcForTransport' | 'readSessionActionRpcOrigin'>,
): GoalActionDeps {

  let initialSessionGoalTransport = params.initialSessionGoalTransport;
  const callRoutedSessionGoalControl = async (
    sessionId: string,
    operation: 'get' | 'set' | 'clear',
    request: SessionGoalSetRequestV1,
    options?: Readonly<{ resumeInactiveWithInitialGoal?: boolean; context?: RpcActionExecutorContext; signal?: AbortSignal; actionRequestId?: string; serverId?: string | null }>,
  ): Promise<unknown> => {
    const preparationStartedAt = performance.now();
    const signal = options?.signal ?? options?.context?.signal;
    const context = options?.context;
    if (request.conditionAnswer && (!context || context.sessionActionOrigin
      || (!isPresentUserHostInvocation(context) && !(initialSessionGoalTransport
        && context.actingAccountId && context.authority === 'present_user'
        && (!context.actionCaller || context.actionCaller.kind === 'host')
        && !context.externalActionExecutionAuthorization)))) {
      return { ok: false, errorCode: SESSION_GOAL_PERSON_ANSWER_REQUIRES_PRESENT_PERSON,
        error: SESSION_GOAL_PERSON_ANSWER_REQUIRES_PRESENT_PERSON };
    }
    const authority = options?.context ? options.context.authority ?? 'account_automation' : undefined;
    signal?.throwIfAborted();
    if (!params.credentials) {
      const { normalizeUsageLimitRecoveryOperationResult } = await import("@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryOperationResult");
      return normalizeUsageLimitRecoveryOperationResult(
        { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' },
        { sessionId },
      );
    }

    // Received work for another person already runs as their Account. Without it, the installed Account cannot stand in.
    const { resolveReceivedSessionRequester } = await import('@/daemon/sessionEncryption/requesterAccountActionContext');
    if (resolveReceivedSessionRequester(options?.context) === 'unavailable') {
      const { normalizeUsageLimitRecoveryOperationResult } = await import("@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryOperationResult");
      return normalizeUsageLimitRecoveryOperationResult(
        { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' }, { sessionId });
    }

    // Whoever admitted this call named its Account. A call that names nobody reads no Review: the reader refuses it.
    const actorAccountId = context?.runtimeAccountId ?? context?.machineAdmission?.actorAccountId ?? context?.actingAccountId;
    const credentials = params.credentials;
    const readReviewRound: Parameters<typeof routeSessionGoalControl>[0]['readReviewRound'] = async round => {
      const [{ readCliReviewRoundEvidence }, { openGoalReviewHost }] = await Promise.all([
        import('@/agent/reviews/readReviewRoundEvidence'), import('./goalReviewCompletion')]);
      return await readCliReviewRoundEvidence(round, {
        ...await openGoalReviewHost({ credentials, serverId: params.serverId, serverHttpBaseUrl: params.serverHttpBaseUrl,
          serverIdentityId: params.serverIdentityId }),
        context: { serverIdentityId: params.serverIdentityId, ...context, ...(signal ? { signal } : {}),
          ...(actorAccountId ? { runtimeAccountId: actorAccountId } : {}) },
      });
    };
    const relayGoal: NonNullable<Parameters<typeof routeSessionGoalControl>[0]['callMachineGoalRpc']> = async ({ machineId,
      operation: machineOperation, request: goalRequest, resumeInactiveWithInitialGoal }) => await callMachineAction({
        machineId, timeoutMs: null,
        ...(options?.serverId ? { serverId: options.serverId } : {}),
        method: machineOperation === 'get' ? RPC_METHODS.DAEMON_SESSION_GOAL_GET
          : machineOperation === 'clear' ? RPC_METHODS.DAEMON_SESSION_GOAL_CLEAR
            : goalRequest && hasSessionGoalConditionMutationV1(goalRequest) ? RPC_METHODS.DAEMON_SESSION_GOAL_SET_CONDITIONS
              : goalRequest?.expectedRevision !== undefined ? RPC_METHODS.DAEMON_SESSION_GOAL_SET_IF_CURRENT
              : resumeInactiveWithInitialGoal ? RPC_METHODS.DAEMON_SESSION_GOAL_SET_V2 : RPC_METHODS.DAEMON_SESSION_GOAL_SET,
        request: { sessionId, ...goalRequest, ...(resumeInactiveWithInitialGoal ? { resumeInactiveWithInitialGoal: true } : {}) },
        ...(options?.context ? { context: options.context, authority, authorization: options.context.rpcSessionAuthorization } : {}),
        ...(signal ? { signal } : {}), effectActionId: `session.goal.${machineOperation}`,
      });
    const agentGoalContext = operation === 'set' && options?.context?.actionCaller?.kind === 'session'
      ? options.context : undefined;
    const actsForAnotherPerson = isUnapprovedWorkForAnotherPersonV1({ ...context, runtimeAccountId: actorAccountId });
    const actsForNobody = authority !== 'present_user' && (!actorAccountId || agentGoalContext !== undefined
      && !agentGoalContext.actionRequestAttributionV1?.requester && agentGoalContext.presentUserApproval?.decidingAccountId !== actorAccountId);
    const method = operation === 'get' ? SESSION_RPC_METHODS.SESSION_GOAL_GET
      : operation === 'clear' ? SESSION_RPC_METHODS.SESSION_GOAL_CLEAR
        : request && hasSessionGoalConditionMutationV1(request) ? SESSION_RPC_METHODS.SESSION_GOAL_SET_CONDITIONS
          : request?.expectedRevision !== undefined ? SESSION_RPC_METHODS.SESSION_GOAL_SET_IF_CURRENT : SESSION_RPC_METHODS.SESSION_GOAL_SET;
    const liveAuthority = operation === 'set' ? executionRunAuthorityCeiling({ authority }) : undefined;
    const invokeBoundSessionRpc = params.invokeBoundSessionRpc;
    if (sessionId === params.sessionId && invokeBoundSessionRpc) {
      const metadata = params.getCurrentSessionMetadata?.() ?? null;
      const { routeSessionGoalControl } = await import("@/session/goalControls/sessionGoalControlRouter");
      return await routeSessionGoalControl({
        token: params.credentials.token,
        credentials: params.credentials,
        sessionId,
        rawSession: { ...(params.rawSession ?? {}), active: true },
        metadata,
        currentMachineId: normalizeStringValue(params.rawSession?.machineId)
          ?? normalizeStringValue(metadata?.machineId),
        operation,
        ...(operation === 'set' ? { request, readReviewRound, actsForAnotherPerson, actsForNobody } : {}),
        signal,
        ...(authority ? { executionAuthority: authority } : {}),
        stageWorkStateMutation: params.stageWorkStateMutation,
        callMachineGoalRpc: relayGoal,
        callLiveSessionRpc: async () => agentGoalContext
          ? await invokeBoundSessionRpc(method, request, signal, readSessionActionRpcOrigin(method, agentGoalContext))
          : liveAuthority?.authorityCeiling
            ? await invokeBoundSessionRpc(method, request, signal, undefined, liveAuthority.authorityCeiling)
            : await invokeBoundSessionRpc(method, request, signal),
      });
    }

    const admittedTransport = initialSessionGoalTransport;
    initialSessionGoalTransport = undefined;
    const transport = admittedTransport?.sessionId === sessionId
      ? admittedTransport
      : await resolveTransportForSession(sessionId, signal);
    const transportResolvedAt = performance.now();
    const [{ logger }, { routeSessionGoalControl }] = await Promise.all([import("@/ui/logger"), import("@/session/goalControls/sessionGoalControlRouter")]);
    logger.debug('[SessionGoal] Action transport resolution', { sessionId, operation,
      durationMs: Math.round(transportResolvedAt - preparationStartedAt) });
    if (!transport.ok) {
      const { normalizeUsageLimitRecoveryOperationResult } = await import("@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryOperationResult");
      return normalizeUsageLimitRecoveryOperationResult(
        {
          ok: false,
          errorCode: transport.code,
          error: transport.code,
        },
        { sessionId },
      );
    }

    const metadata = readTransportSessionOwnerMetadata(transport);
    const currentMachineIdentity = await readCurrentMachineControlIdentity();
    logger.debug('[SessionGoal] Machine identity resolution', { sessionId, operation,
      durationMs: Math.round(performance.now() - transportResolvedAt) });
    const actionRequestId = options?.actionRequestId ?? options?.context?.actionRequestId;
    return await routeSessionGoalControl({
      ...transport,
      token: params.credentials.token,
      credentials: params.credentials,
      sessionId: transport.sessionId,
      rawSession: transport.rawSession,
      sessionEncryptionMode: transport.mode,
      metadata,
      currentMachineId: currentMachineIdentity.machineId,
      currentMachineHost: currentMachineIdentity.host,
      currentMachineHomeDir: currentMachineIdentity.homeDir,
      operation,
      ...(signal ? { signal } : {}),
      ...(authority ? { executionAuthority: authority } : {}),
      ...(admittedTransport && options?.context?.actingAccountId ? { conditionAnswerAccountId: options.context.actingAccountId } : {}),
      ...(actionRequestId ? { actionRequestId } : {}),
      resumeInactiveWithInitialGoal: operation === 'set' && requestsSessionGoalStartV1({
        objective: request.objective, resumeInactiveWithInitialGoal: options?.resumeInactiveWithInitialGoal,
      }),
      stageWorkStateMutation: params.stageWorkStateMutation,
      ...(operation === 'set' ? { request, readReviewRound, actsForAnotherPerson, actsForNobody } : {}),
      // Goal preparation, native confirmation and inactive resume share the
      // admitted caller's lifetime; transport setup keeps its own existing bound.
      callLiveSessionRpc: async () => agentGoalContext
        ? await callSessionActionRpc(transport, method, request, agentGoalContext)
        : await callSessionRpcForTransport(transport, method, request, signal, null, liveAuthority),
      // The registered daemon Goal handler already admitted this transport.
      // Missing custody there is a wiring failure, never a relay back to itself.
      ...(admittedTransport ? {} : { callMachineGoalRpc: relayGoal }),
      machineResumeTransport: async (method, resumeRequest, resumeOptions) => await callMachineAction({
        machineId: currentMachineIdentity.machineId!, method, request: resumeRequest, timeoutMs: null,
        ...(options?.serverId ? { serverId: options.serverId } : {}),
        ...(options?.context ? { context: options.context, authority,
          authorization: options.context.rpcSessionAuthorization } : {}),
        ...(resumeOptions?.signal ? { signal: resumeOptions.signal } : {}), effectActionId: 'session.goal.set',
      }),
    });
  };
  return {

    sessionGoalGet: async ({ sessionId, ...options }) => {
      return await callRoutedSessionGoalControl(sessionId, 'get', {}, options);
    },

    sessionGoalSet: async ({ sessionId, objective, status, tokenBudget, expectedRevision,
      conditions, conditionAnswer, conditionChangeReason, ...options }) => {
      return await callRoutedSessionGoalControl(sessionId, 'set', {
        ...(typeof objective === 'string' ? { objective } : {}),
        ...(status ? { status } : {}),
        ...(expectedRevision !== undefined ? { expectedRevision } : {}),
        ...(conditions === undefined ? {} : { conditions }),
        ...(conditionAnswer === undefined ? {} : { conditionAnswer }),
        ...(conditionChangeReason === undefined ? {} : { conditionChangeReason }),
        ...(typeof tokenBudget !== 'undefined' ? { tokenBudget: tokenBudget ?? null } : {}),
      }, options);
    },

    sessionGoalClear: async ({ sessionId, ...options }) => {
      return await callRoutedSessionGoalControl(sessionId, 'clear', {}, options);
    },
  };
}
