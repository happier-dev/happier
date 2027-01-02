import type { ResolvedSessionTransport } from '../actions/cliActionDeps/types';
import type { CliActionDepsParams } from '../actions/cliActionDeps/types';
import type { autonomousExchangePath, readAutonomousExchangeStatus, mutateAutonomousExchangeControl } from '@/api/sessionAutonomousExchangeTransport';
import { ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, SESSION_CONFIG_OPTION_SET_ACTION_ID_V1, SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import type { ActionExecutorDeps, ActionExecutorContext } from '@happier-dev/protocol';
import { configuration } from '@/configuration';
import { readAccountChangeRefusalV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { readProvenLimitedApiToken } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { requestSessionStop } from '@/session/services/requestSessionStop';
import type { setSessionMode } from '@/session/services/setSessionMode';
import { buildSessionRunnerRuntimeRefreshRequestV1, projectSessionRunnerReadFailureV1, RestartSessionRunnerResultV1Schema } from '@happier-dev/protocol/sessions/control/sessionRunnerRestartV1';
import { buildSessionRunnerProviderBindingRestartRequestV2, buildSessionRunnerRuntimeRefreshRequestV2 } from '@happier-dev/protocol/sessions/control/sessionRunnerRestartV2';
import { SessionRunnerRuntimeStatusV2Schema } from '@happier-dev/protocol/sessions/control/sessionRunnerRuntimeV2';
import { readSessionRunnerRuntimeStateForRestartV1, SessionRunnerRuntimeStateV1AnswerSchema, type SessionRunnerRuntimeStateV1 } from '@happier-dev/protocol/sessions/control/sessionRunnerRuntimeV1';
import type { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { callSessionRpc } from '@/session/transport/rpc/sessionRpc';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS } from '@happier-dev/protocol/rpc';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import type { CliMachineActionCall } from '@/session/actions/cliActionDeps/machineTransport';
type FamilyActionDeps = Pick<ActionExecutorDeps, 'sessionExchangePrepare' | 'sessionExchangeControl' | 'sessionTurnCancel' | 'sessionCompact' | 'sessionRuntimeRefresh' | 'sessionStop' | 'sessionControlSwitch' | 'sessionModeSet' | 'sessionConnectedServicesAuthSet' | 'sessionConnectedServicesAuthOptions' | 'sessionConfigOptionSet' | 'sessionConfigOptionChoices'>;

export function createCliControlActionDeps(
  params: CliActionDepsParams,
  { callMachineAction, readServerFeaturesSnapshot, resolveServerRequestHeaders, resolveTransportForSession, withProjectHome }: Readonly<{

    callMachineAction: CliMachineActionCall;
    readServerFeaturesSnapshot: () => Promise<CliServerFeaturesSnapshot | undefined>;
    resolveServerRequestHeaders: (context: ActionExecutorContext | undefined, effectActionId: string, request: Readonly<{ method: string; path: string; body?: unknown }>) => Readonly<Record<string, string>> | null;
    resolveTransportForSession: (idOrPrefix: string, signal?: AbortSignal, caller?: Readonly<{ context: ActionExecutorContext; actionId: ActionId }>, expectedSessionAddress?: ActionExecutorContext['expectedSessionAddress']) => Promise<ResolvedSessionTransport | Readonly<{
    ok: false;
    code: string;
    candidates?: string[];
  }>>;
    withProjectHome: <T>(operation: () => Promise<T>) => Promise<T>;
  }>,
): FamilyActionDeps {
  return {
    sessionConfigOptionSet: async ({ machineId, serverId, ...request }, context) => {
      const { isSessionModeConfigOptionId } = await import('@happier-dev/agents');
      // Only the option that decides the mode is the owner's; the Action itself stays open for effort and the rest.
      const refusal = isSessionModeConfigOptionId(request.configId) ? readAccountChangeRefusalV1(context) : null;
      return refusal ?? await callMachineAction({
        machineId, ...(serverId ? { serverId } : {}), request, context, authority: context.authority,
        method: RPC_METHODS.DAEMON_SESSION_CONFIG_OPTION_SET, effectActionId: SESSION_CONFIG_OPTION_SET_ACTION_ID_V1,
        exactMachine: true, signal: context.signal, authorization: { kind: 'session.write', sessionId: request.sessionId },
      });
    },
    sessionConfigOptionChoices: async ({ machineId, serverId, sessionId }, context) => callMachineAction({
      machineId, ...(serverId ? { serverId } : {}), request: { sessionId }, context, authority: context.authority,
      method: RPC_METHODS.DAEMON_SESSION_CONFIG_OPTION_CHOICES, effectActionId: ACTION_OPTIONS_RESOLVE_ACTION_ID_V1,
      exactMachine: true, signal: context.signal, authorization: { kind: 'session.read', sessionId },
    }),
    sessionConnectedServicesAuthSet: async ({ machineId, serverId, ...request }, context) => callMachineAction({
      machineId, ...(serverId ? { serverId } : {}),
      method: RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_SWITCH,
      // The daemon settles the switch at the Session's turn boundary. Keep caller cancellation.
      timeoutMs: null,
      request, context, authority: context.authority, effectActionId: SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1,
      exactMachine: true, ...(context.signal ? { signal: context.signal } : {}),
      authorization: { kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_WRITE, sessionId: request.sessionId },
    }),
    sessionConnectedServicesAuthOptions: async ({ machineId, serverId, sessionId }, context) => callMachineAction({
      machineId, ...(serverId ? { serverId } : {}),
      method: RPC_METHODS.DAEMON_SESSION_CONNECTED_SERVICE_AUTH_OPTIONS,
      request: { sessionId, ...((context.surface === 'agent' || context.surface === 'mcp')
        && context.actionCaller?.kind !== 'plugin' ? { conversationLabels: true } : {}) },
      context, authority: context.authority, effectActionId: ACTION_OPTIONS_RESOLVE_ACTION_ID_V1, exactMachine: true,
      ...(context.signal ? { signal: context.signal } : {}),
      authorization: { kind: 'session.read', sessionId },
    }),

    sessionExchangePrepare: async ({ sessionId, originInputLocalId, context, serverId, signal }) => {
      const homeServerId = params.serverId ?? configuration.activeServerId;
      const [{ isServerProfileHomeIdentity }, { autonomousExchangePath, readAutonomousExchangeStatus }] = await Promise.all([import("@/server/serverProfiles"), import("@/api/sessionAutonomousExchangeTransport")]);
      if ((serverId && !await isServerProfileHomeIdentity(homeServerId, serverId))
        || (context.serverId && !await isServerProfileHomeIdentity(homeServerId, context.serverId))) return null;
      const path = autonomousExchangePath(sessionId, originInputLocalId);
      const headers = resolveServerRequestHeaders(context, 'session.exchange.control', { method: 'GET', path });
      if (!headers) return null;
      const status = await readAutonomousExchangeStatus({
        serverHttpBaseUrl: params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(), path, headers,
        ...(signal ? { signal } : {}),
      });
      return status?.observedRevision ?? null;
    },

    sessionExchangeControl: async ({ sessionId, originInputLocalId, request, context, serverId, signal }) => {
      const homeServerId = params.serverId ?? configuration.activeServerId;
      const [{ isServerProfileHomeIdentity }, { autonomousExchangePath, mutateAutonomousExchangeControl }] = await Promise.all([import("@/server/serverProfiles"), import("@/api/sessionAutonomousExchangeTransport")]);
      if ((serverId && !await isServerProfileHomeIdentity(homeServerId, serverId))
        || (context.serverId && !await isServerProfileHomeIdentity(homeServerId, context.serverId))) {
        return { ok: false, errorCode: 'server_scope_mismatch', error: 'server_scope_mismatch' };
      }
      const path = autonomousExchangePath(sessionId, originInputLocalId);
      const headers = resolveServerRequestHeaders(context, 'session.exchange.control', {
        method: 'POST', path, body: request,
      });
      if (!headers) return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      const response = await mutateAutonomousExchangeControl({
        serverHttpBaseUrl: params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl(), path, headers, request,
        ...(signal ? { signal } : {}),
      });
      if (response.status < 200 || response.status >= 300) {
        const code = response.status === 409 ? 'exchange_revision_conflict'
          : response.status === 403 ? 'forbidden' : response.status === 404 ? 'not_found' : 'exchange_unavailable';
        return { ok: false, errorCode: code, error: code };
      }
      return response.result
        ? response.result
        : { ok: false, errorCode: 'exchange_unavailable', error: 'exchange_unavailable' };
    },

    sessionCompact: async ({ sessionId, serverId, instructions, context, signal: callerSignal }) => withProjectHome(async () => {
      if (!params.credentials) return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      const signal = callerSignal ?? context.signal;
      const homeServerId = params.serverId ?? configuration.activeServerId;
      const { isServerProfileHomeIdentity } = await import('@/server/serverProfiles');
      if ((serverId && !await isServerProfileHomeIdentity(homeServerId, serverId))
        || (context.serverId && !await isServerProfileHomeIdentity(homeServerId, context.serverId))) {
        return { ok: false, errorCode: 'server_scope_mismatch', error: 'server_scope_mismatch' };
      }
      const externalRequest = context.externalActionCredential !== undefined
        || context.externalActionExecutionAuthorization !== undefined;
      if (externalRequest && (!params.externalActionMachineRequestPrivateKey
        || !params.externalActionMachineInstallationId
        || !resolveServerRequestHeaders(context, 'session.compact', { method: 'GET', path: '/v1/account/encryption/currentness' }))) {
        return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      }
      const transport = await resolveTransportForSession(sessionId, signal,
        externalRequest ? { context, actionId: 'session.compact' } : undefined);
      if (!transport.ok) return { ok: false, errorCode: transport.code, error: transport.code,
        ...(transport.candidates ? { candidates: transport.candidates } : {}) };
      try {
        const { callSessionRpc } = await import('@/session/transport/rpc/sessionRpc');
        return await callSessionRpc({ ...transport, token: params.credentials.token, sessionId: transport.sessionId,
          method: `${transport.sessionId}:${SESSION_RPC_METHODS.SESSION_COMPACT}`,
          request: { ...(instructions !== undefined ? { instructions } : {}) },
          ...(context.authority !== 'present_user' ? { authorityCeiling: 'account_automation' as const } : {}),
          ...((context.externalActionCredential || context.externalActionExecutionAuthorization)
            && params.externalActionMachineRequestPrivateKey && params.externalActionMachineInstallationId
            ? { externalAction: { context, effectActionId: 'session.compact',
              installationId: params.externalActionMachineInstallationId, privateKey: params.externalActionMachineRequestPrivateKey } } : {}),
          ...(signal ? { signal } : {}),
        });
      } catch (error) {
        const errorCode = readRpcErrorCode(error) ?? 'session_rpc_failed';
        return { ok: false, errorCode, error: errorCode };
      }
    }),

    sessionTurnCancel: async ({ sessionId, serverId, context, signal: callerSignal }) => {
      if (!params.credentials) {
        return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      }
      const credentials = params.credentials;
      const signal = callerSignal ?? context.signal;
      signal?.throwIfAborted();
      const homeServerId = params.serverId ?? configuration.activeServerId;
      const homeServerHttpBaseUrl = params.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
      const { isServerProfileHomeIdentity } = await import("@/server/serverProfiles");
      if ((serverId && !await isServerProfileHomeIdentity(homeServerId, serverId))
        || (context.serverId && !await isServerProfileHomeIdentity(homeServerId, context.serverId))) {
        return { ok: false, errorCode: 'server_scope_mismatch', error: 'server_scope_mismatch' };
      }
      const externalRequest = context.externalActionCredential !== undefined
        || context.externalActionExecutionAuthorization !== undefined;
      const resolveAuthorizationHeaders = externalRequest
        ? (request: Readonly<{ method: string; path: string; body?: unknown }>) =>
            resolveServerRequestHeaders(context, 'session.turn.cancel', request)
        : undefined;
      if (externalRequest && (!params.externalActionMachineRequestPrivateKey
        || !params.externalActionMachineInstallationId
        || !resolveAuthorizationHeaders?.({ method: 'GET', path: '/v1/account/encryption/currentness' }))) {
        return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      }
      return await runWithServerHttpBaseUrl(homeServerHttpBaseUrl, async () => {
        const serverFeaturesSnapshot = await readServerFeaturesSnapshot();
        const { resolveSessionTransportContext } = await import("@/session/services/resolveSessionTransportContext");
        const transport = await resolveSessionTransportContext({
          reason: 'session-action',
          credentials, idOrPrefix: sessionId,
          ...(resolveAuthorizationHeaders ? { resolveAuthorizationHeaders } : {}),
          ...(serverFeaturesSnapshot ? { serverFeaturesSnapshot } : {}),
          ...(signal ? { signal } : {}),
        });
        if (!transport.ok) {
          return { ok: false, errorCode: transport.code, error: transport.code,
            ...(transport.candidates ? { candidates: transport.candidates } : {}) };
        }
        try {
          const { callSessionRpc } = await import("@/session/transport/rpc/sessionRpc");
          return await callSessionRpc({
            ...transport, token: credentials.token, sessionId: transport.sessionId,
            method: `${transport.sessionId}:abort`,
            request: { reason: `The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.` },
            ...(context.authority !== 'present_user' ? { authorityCeiling: 'account_automation' as const } : {}),
            ...(externalRequest && params.externalActionMachineRequestPrivateKey
              && params.externalActionMachineInstallationId ? { externalAction: {
                context, effectActionId: 'session.turn.cancel',
                installationId: params.externalActionMachineInstallationId,
                privateKey: params.externalActionMachineRequestPrivateKey,
              } } : {}),
            ...(signal ? { signal } : {}),
          });
        } catch (error) {
          const errorCode = readRpcErrorCode(error) ?? 'session_rpc_failed';
          return { ok: false, errorCode, error: errorCode,
            errorMessage: error instanceof Error ? error.message : errorCode, sessionId: transport.sessionId };
        }
      });
    },

    sessionRuntimeRefresh: async actionInput => {
      if (actionInput.connectedAccountModel) {
        return await params.restartSessionWithConnectedAccount?.(actionInput)
          ?? { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      }
      const { sessionId, machineId, serverId, mode, context, signal } = actionInput;
      if (!params.credentials) return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      const target = { machineId, serverId: serverId ?? context.serverId ?? params.serverId,
        context, effectActionId: 'session.runtime.refresh', exactMachine: true as const,
        ...(context.authority ? { authority: context.authority } : {}), ...(signal ? { signal } : {}) };
      const readStatus = async (method: typeof RPC_METHODS.DAEMON_SESSION_RUNNER_STATUS_V2_GET | typeof RPC_METHODS.DAEMON_SESSION_RUNNER_STATUS_GET) => {
        try {
          return await callMachineAction({ ...target, method, request: { sessionId } });
        } catch (error) {
          signal?.throwIfAborted();
          return error;
        }
      };
      const rawStatus = await readStatus(RPC_METHODS.DAEMON_SESSION_RUNNER_STATUS_V2_GET);
      const status = SessionRunnerRuntimeStatusV2Schema.safeParse(rawStatus);
      let runtimeState: SessionRunnerRuntimeStateV1;
      if (status.success) {
        runtimeState = status.data.state;
      } else {
        const refusal = projectSessionRunnerReadFailureV1(sessionId, rawStatus);
        if (mode === 'force_current_cli' || refusal.status !== 'unsupported_daemon') return refusal;
        const rawLegacyStatus = await readStatus(RPC_METHODS.DAEMON_SESSION_RUNNER_STATUS_GET);
        const legacyStatus = SessionRunnerRuntimeStateV1AnswerSchema.safeParse(rawLegacyStatus);
        if (!legacyStatus.success) return projectSessionRunnerReadFailureV1(sessionId, rawLegacyStatus);
        runtimeState = legacyStatus.data;
      }
      const state = readSessionRunnerRuntimeStateForRestartV1(runtimeState, { sessionId, machineId });
      if ('ok' in state) return state;
      const request = status.success
        ? (mode === 'force_current_cli' ? buildSessionRunnerProviderBindingRestartRequestV2({ runtimeState: state,
          runnerProcessIdentity: status.data.runnerProcessIdentity })
          : buildSessionRunnerRuntimeRefreshRequestV2({ runtimeState: state, runnerProcessIdentity: status.data.runnerProcessIdentity }))
        : buildSessionRunnerRuntimeRefreshRequestV1(state);
      if ('ok' in request) return request;
      // The daemon's existing planned-restart lifecycle owns completion and deferral.
      const result = RestartSessionRunnerResultV1Schema.safeParse(await callMachineAction({ ...target,
        method: 'v' in request ? RPC_METHODS.DAEMON_SESSION_RUNNER_RESTART_V2
          : RPC_METHODS.DAEMON_SESSION_RUNNER_RESTART, request, timeoutMs: null,
        authorization: { kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_WRITE, sessionId },
      }));
      return result.success && result.data.sessionId === sessionId ? result.data
        : { ok: false, status: 'partial_failure', sessionId, diagnostics: { errorCode: 'invalid_response' } };
    },

    sessionStop: async request => {
      // Replay installs the original private requester ports on the effect context
      // after the deciding Account's executor has been constructed.
      const { sessionId, stopIntent, context, signal } = request;
      const nativeStop = readRequesterAccountActionContext(context?.externalActionExecutionAuthorization)?.sessionStop;
      if (nativeStop) return await nativeStop(request);
      if (!params.credentials) {
        return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      }
      const { requestSessionStop, resolveSessionStopEffectActionId } = await import("@/session/services/requestSessionStop");
      const effectActionId = resolveSessionStopEffectActionId(context?.externalActionExecutionAuthorization?.binding.actionId);
      // A limited token's proven call has no Account keys, so it can't read which computer runs the Session.
      // The owner allowed this Stop; this computer carries it out with its own sign-in, as it does the token's starts.
      if (params.installedCredentials && readProvenLimitedApiToken(context?.externalActionExecutionAuthorization)) {
        return await requestSessionStop({ credentials: params.installedCredentials, idOrPrefix: sessionId, stopIntent,
          serverFeaturesSnapshot: await readServerFeaturesSnapshot(),
          ...(signal ? { signal } : {}),
          ...(context ? { actionContext: context } : {}),
        });
      }
      return await requestSessionStop({ credentials: params.credentials, idOrPrefix: sessionId, stopIntent,
        serverFeaturesSnapshot: await readServerFeaturesSnapshot(),
        invokeMachineRpc: request => callMachineAction({ machineId: request.machineId, method: request.method,
          request: request.request, requestId: request.requestId, timeoutMs: request.timeoutMs,
          ...(request.authorization ? { authorization: request.authorization } : {}),
          ...(request.signal ? { signal: request.signal } : {}),
          ...(context ? { context, authority: context.authority, serverId: context.serverId ?? undefined } : {}),
          effectActionId,
        }),
        ...(signal ? { signal } : {}),
        ...(context ? { actionContext: context } : {}),
        resolveAuthorizationHeaders: request => resolveServerRequestHeaders(context, effectActionId, request),
        ...(context?.externalActionExecutionAuthorization && params.externalActionMachineRequestPrivateKey
          && params.externalActionMachineInstallationId ? { externalAction: { context, effectActionId,
            privateKey: params.externalActionMachineRequestPrivateKey, installationId: params.externalActionMachineInstallationId } } : {}),
      });
    },
    sessionControlSwitch: async ({ sessionId, to, context, signal }) => withProjectHome(async () => {
      if (!params.credentials) return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      const transport = await resolveTransportForSession(sessionId, signal, { context, actionId: 'session.control.switch' });
      if (!transport.ok) return { ok: false, errorCode: transport.code, error: transport.code };
      try {
        const { callSessionRpc } = await import("@/session/transport/rpc/sessionRpc");
        const switched = await callSessionRpc({ ...transport, token: params.credentials.token,
          sessionId: transport.sessionId, method: `${transport.sessionId}:switch`, request: { to },
          ...(context.authority !== 'present_user' ? { authorityCeiling: 'account_automation' as const } : {}),
          ...(context.externalActionExecutionAuthorization && params.externalActionMachineRequestPrivateKey
            && params.externalActionMachineInstallationId ? { externalAction: {
              context, effectActionId: 'session.control.switch', installationId: params.externalActionMachineInstallationId,
              privateKey: params.externalActionMachineRequestPrivateKey,
            } } : {}),
          ...(signal ? { signal } : {}),
        });
        if (switched === true) return { switched: true };
        if (switched && typeof switched === 'object' && 'ok' in switched && switched.ok === false) return switched;
        return { ok: false, errorCode: 'session_control_unavailable', error: 'session_control_unavailable' };
      } catch (error) {
        const errorCode = readRpcErrorCode(error) ?? 'session_control_unavailable';
        return { ok: false, errorCode, error: errorCode };
      }
    }),

    sessionModeSet: async ({ sessionId, modeId, context }) => {
      if (params.enterCurrentSessionPlan && context?.surface === 'agent'
        && context.actionCaller?.kind === 'session' && context.actionCaller.sessionId === params.sessionId
        && sessionId === params.sessionId) {
        const result = await params.enterCurrentSessionPlan(modeId);
        if (result !== undefined) return result;
      }
      if (!params.credentials) {
        return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
      }

      const normalizedModeId = String(modeId ?? '').trim();
      const updatedAt = Date.now();
      const { setSessionMode } = await import("@/session/services/setSessionMode");
      const res = await setSessionMode({
        credentials: params.credentials,
        idOrPrefix: sessionId,
        modeId: normalizedModeId,
        updatedAt,
      });
      if (!res.ok) {
        return { ok: false, errorCode: res.code, error: res.error ?? res.code, ...(res.candidates ? { candidates: res.candidates } : {}) };
      }
      return { ok: true, sessionId: res.sessionId, modeId: normalizedModeId, updatedAt };
    },
  };
}
