import { readLatestUsageLimitFailureIssue } from '@/session/usageLimitRecoveryControls/readLatestUsageLimitFailureIssue';
import { DaemonSessionGoalClearRequestV1Schema, DaemonSessionGoalGetRequestV1Schema, DaemonSessionGoalSetRequestV1Schema, SessionUsageLimitCheckNowRequestV1Schema, SessionUsageLimitConsumeResetCreditRequestV1Schema, DaemonSessionSkillCatalogListRequestV1Schema, SessionUsageLimitWaitResumeCancelRequestV1Schema, SessionUsageLimitWaitResumeEnableRequestV1Schema, DaemonSessionVendorPluginCatalogListRequestV1Schema } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import type { SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';
import { SessionUsageLimitRecoveryV1Schema } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { DaemonSessionGoalSetRequestV2Schema } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { buildActionExecutorContextForRpc } from '@/rpc/handlers/_actionDispatchAdapter';

import {
  readStoredCredentials,
  type StoredCredentials,
} from '@/persistence';
import {
  createCliActionDeps,
  type CancelConnectedServiceRuntimeAuthRecovery,
  type CancelInactiveSessionUsageLimitRecoveryCheck,
  type ReadInactiveSessionUsageLimitRecovery,
  type ResumeInactiveSessionWhenUsageLimitReady,
  type RetryTemporaryThrottleNow,
  type ScheduleInactiveSessionUsageLimitRecoveryCheck,
} from '@/session/actions/createCliActionDeps';
import {
  resolveSessionTransportContext,
  type ResolveSessionTransportContextResult,
} from '@/session/services/resolveSessionTransportContext';
import {
  resolveUsageLimitRecoveryEnabled,
  usageLimitRecoveryDisabledResult,
} from '@/features/usageLimitRecoveryFeatureGate';
import {
  buildUsageLimitRecoveryOperationError,
  normalizeUsageLimitRecoveryOperationResult,
} from '@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryOperationResult';
import {
  routeSessionUsageLimitRecoveryCheckNow,
  routeSessionUsageLimitRecoveryWaitResumeCancel,
  routeSessionUsageLimitRecoveryWaitResumeEnable,
} from '@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryControlRouter';
import { routeSessionUsageLimitRecoverySwitchAccountNow } from '@/session/usageLimitRecoveryControls/sessionUsageLimitRecoverySwitchAccountNow';
import type { DaemonUsageLimitRecoveryFieldMutation, DaemonWorkStateFieldMutation } from '@/api/session/client/transport/mutations/sessionClientDurableMutationTypes';
import type { AccountSettings } from '@happier-dev/protocol';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import {
  readQualifiedConnectedAccountGroupV4,
} from '@/api/client/qualifiedConnectedAccountApi';
import {
  resolveQualifiedConnectedAccountServiceForIngressServiceId,
} from '@/plugins/projection/registry/connectedAccountPurposeCompatibility';
import {
  tryDecryptSessionOwnerMetadataView,
  type SessionStoredContentCryptoContext,
} from '@/session/transport/encryption/sessionEncryptionContext';
import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { readRuntimeAuthUsageLimitRecoveryAttemptId, type CheckRuntimeAuthUsageLimitRecovery } from '@/session/usageLimitRecoveryControls/runtimeAuthUsageLimitRecoveryControl';

import type { RpcHandlerContext, RpcHandlerRegistrar } from '../rpc/types';
import { logger } from '@/ui/logger';
import { resolveReceivedSessionRequester } from '@/daemon/sessionEncryption/requesterAccountActionContext';

type RegisterMachineSessionGoalRpcHandlersDeps = Readonly<{
  readStoredCredentials?: () => Promise<StoredCredentials | null>;
  resolveSessionTransportContext?: typeof resolveSessionTransportContext;
  createCliActionDeps?: typeof createCliActionDeps;
  isUsageLimitRecoveryEnabled?: () => Promise<boolean> | boolean;
  resumeInactiveSessionWhenUsageLimitReady?: ResumeInactiveSessionWhenUsageLimitReady;
  scheduleInactiveSessionUsageLimitRecoveryCheck?: ScheduleInactiveSessionUsageLimitRecoveryCheck;
  cancelInactiveSessionUsageLimitRecoveryCheck?: CancelInactiveSessionUsageLimitRecoveryCheck;
  readInactiveSessionUsageLimitRecovery?: ReadInactiveSessionUsageLimitRecovery;
  cancelConnectedServiceRuntimeAuthRecovery?: CancelConnectedServiceRuntimeAuthRecovery;
  checkRuntimeAuthUsageLimitRecovery?: CheckRuntimeAuthUsageLimitRecovery;
  retryTemporaryThrottleNow?: RetryTemporaryThrottleNow;
  currentMachineId?: string;
  machineActionDirectTargetTransport?: Parameters<typeof createCliActionDeps>[0]['machineActionDirectTargetTransport'];
  stageUsageLimitRecoveryMutation?: (input: Readonly<{
    mutation: DaemonUsageLimitRecoveryFieldMutation;
    rawSession: RawSessionRecord;
  }>) => Promise<void>;
  stageWorkStateMutation?: (input: Readonly<{
    mutation: DaemonWorkStateFieldMutation;
    rawSession: RawSessionRecord;
    signal?: AbortSignal;
  }>) => Promise<void>;
}>;

type GoalOperation = 'get' | 'set' | 'clear';
type CatalogOperation = 'vendorPlugins' | 'skills';
type UsageLimitOperation = 'enable' | 'cancel' | 'checkNow' | 'switchAccountNow' | 'consumeResetCredit';

function invalidParameters(): Readonly<{ ok: false; errorCode: 'invalid_parameters'; error: 'invalid_parameters' }> {
  return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
}

function notAuthenticated(): Readonly<{ ok: false; errorCode: 'not_authenticated'; error: 'not_authenticated' }> {
  return { ok: false, errorCode: 'not_authenticated', error: 'not_authenticated' };
}

function transportError(transport: Extract<ResolveSessionTransportContextResult, { ok: false }>): Readonly<{
  ok: false;
  errorCode: string;
  error: string;
  candidates?: string[];
  sessionId?: string;
}> {
  return {
    ok: false,
    errorCode: transport.code,
    error: transport.code,
    ...(transport.candidates ? { candidates: transport.candidates } : {}),
    ...(transport.sessionId ? { sessionId: transport.sessionId } : {}),
  };
}

function targetUnavailable() {
  return { ok: false, result: { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable' } } as const;
}

/** Open the Session as the admitted requester. A control also needs their right to direct its Agent. */
async function openSessionAsRequester(params: Readonly<{
  sessionId: string;
  access: 'read' | 'control';
  deps?: RegisterMachineSessionGoalRpcHandlersDeps;
  context?: RpcHandlerContext;
}>): Promise<
  | Readonly<{ ok: true; credentials: StoredCredentials; accountSettings: AccountSettings | null;
      transport: Extract<ResolveSessionTransportContextResult, { ok: true }> }>
  | Readonly<{ ok: false; result: unknown }>
> {
  const startedAt = performance.now();
  let phaseStartedAt = startedAt;
  const phase = (name: 'requester_currentness' | 'credentials' | 'session_transport') => {
    const now = performance.now();
    logger.debug('[SessionGoal] Daemon preparation phase', { sessionId: params.sessionId, phase: name,
      durationMs: Math.round(now - phaseStartedAt), elapsedMs: Math.round(now - startedAt) });
    phaseStartedAt = now;
  };
  params.context?.signal.throwIfAborted();
  const requester = resolveReceivedSessionRequester(params.context && { ...params.context,
    externalActionExecutionAuthorization: params.context.localActionContext?.externalActionExecutionAuthorization });
  if (requester === 'unavailable' || requester && !await requester.isCurrent()) return targetUnavailable();
  phase('requester_currentness');
  const credentials = requester?.credentials ?? await (params.deps?.readStoredCredentials ?? readStoredCredentials)();
  phase('credentials');
  if (!credentials) return { ok: false, result: notAuthenticated() };

  const transport = await (params.deps?.resolveSessionTransportContext ?? resolveSessionTransportContext)({
    reason: 'session-control',
    credentials,
    idOrPrefix: params.sessionId,
    ...(params.context ? { signal: params.context.signal } : {}),
  });
  phase('session_transport');
  if (!transport.ok) return { ok: false, result: transportError(transport) };
  const capabilities = transport.rawSession.effectiveAccess?.capabilities;
  if (params.access === 'control' && !(capabilities ? capabilities.submitAgentInput : !requester)) return targetUnavailable();
  const accountSettings = requester
    ? 'accountSettingsContext' in requester ? requester.accountSettingsContext?.settings ?? null : null
    : getActiveAccountSettingsSnapshot()?.settings ?? null;
  return { ok: true, credentials, accountSettings, transport };
}

async function resolveActionDeps(params: Parameters<typeof openSessionAsRequester>[0]): Promise<
  | Readonly<{ ok: true; sessionId: string; actionDeps: ReturnType<NonNullable<RegisterMachineSessionGoalRpcHandlersDeps['createCliActionDeps']>> }>
  | Readonly<{ ok: false; result: unknown }>
> {
  const opened = await openSessionAsRequester(params);
  if (!opened.ok) return opened;
  const { credentials, transport } = opened;
  const stageDaemonWorkStateMutation = params.deps?.stageWorkStateMutation;
  const common = {
    token: credentials.token,
    credentials,
    sessionId: transport.sessionId,
    rawSession: transport.rawSession,
    initialSessionGoalTransport: transport,
    getCurrentSessionMetadata: () => tryDecryptSessionOwnerMetadataView({ credentials,
      accountEncryptionMode: transport.accountEncryptionCurrentness.mode, rawSession: transport.rawSession }),
    ...(params.deps?.machineActionDirectTargetTransport ? { machineActionDirectTargetTransport: params.deps.machineActionDirectTargetTransport } : {}),
    ...(stageDaemonWorkStateMutation
      ? { stageWorkStateMutation: (mutation: DaemonWorkStateFieldMutation, options?: Readonly<{ signal?: AbortSignal }>) =>
          stageDaemonWorkStateMutation({ mutation, rawSession: transport.rawSession, signal: options?.signal }) }
      : {}),
  };
  const actionDeps = transport.mode === 'plain'
    ? (params.deps?.createCliActionDeps ?? createCliActionDeps)({
        ...common,
        mode: transport.mode,
        ctx: transport.ctx,
      })
    : (params.deps?.createCliActionDeps ?? createCliActionDeps)({
        ...common,
        mode: transport.mode,
        ctx: transport.ctx,
      });
  return { ok: true, sessionId: transport.sessionId, actionDeps };
}

async function resolveLocalUsageLimitContext(params: Readonly<{
  sessionId: string;
  operation: UsageLimitOperation;
  deps?: RegisterMachineSessionGoalRpcHandlersDeps;
  context?: RpcHandlerContext;
}>): Promise<
  | Readonly<{
      ok: true;
      credentials: StoredCredentials;
      accountSettings: AccountSettings | null;
      sessionId: string;
      rawSession: RawSessionRecord;
      metadata: Record<string, unknown> | null;
    }> & SessionStoredContentCryptoContext
  | Readonly<{ ok: false; result: unknown }>
> {
  const opened = await openSessionAsRequester({ sessionId: params.sessionId, access: 'control', deps: params.deps, context: params.context });
  if (!opened.ok) return opened;
  const { credentials, accountSettings, transport } = opened;
  const metadata = tryDecryptSessionOwnerMetadataView({
    credentials,
    accountEncryptionMode: transport.accountEncryptionCurrentness.mode,
    rawSession: transport.rawSession,
  });
  const daemonOwnedCheck = params.operation === 'checkNow' && readRuntimeAuthUsageLimitRecoveryAttemptId(metadata, readLatestUsageLimitFailureIssue(transport.rawSession)) !== null;
  if (transport.rawSession.active === true && !daemonOwnedCheck) {
    return {
      ok: false,
      result: buildUsageLimitRecoveryOperationError({
        errorCode: 'session_usage_limit_recovery_control_active_runner_owned',
        status: 'session_unreachable',
        sessionId: transport.sessionId,
      }),
    };
  }
  if (!params.deps?.stageUsageLimitRecoveryMutation) {
    return {
      ok: false,
      result: buildUsageLimitRecoveryOperationError({
        errorCode: 'daemon_usage_limit_recovery_custody_unavailable',
        status: 'unsupported',
        sessionId: transport.sessionId,
      }),
    };
  }
  const base = {
    ok: true,
    credentials,
    accountSettings,
    sessionId: transport.sessionId,
    rawSession: transport.rawSession,
    metadata,
  } as const;
  return transport.mode === 'plain'
    ? { ...base, mode: transport.mode, ctx: transport.ctx }
    : { ...base, mode: transport.mode, ctx: transport.ctx };
}

async function isUsageLimitRecoveryEnabled(
  deps?: RegisterMachineSessionGoalRpcHandlersDeps,
): Promise<boolean> {
  if (typeof deps?.isUsageLimitRecoveryEnabled === 'function') {
    return await deps.isUsageLimitRecoveryEnabled();
  }
  return await resolveUsageLimitRecoveryEnabled();
}

async function executeGoalControl(params: Readonly<{
  operation: GoalOperation;
  raw: unknown;
  deps?: RegisterMachineSessionGoalRpcHandlersDeps;
  wakeEpoch?: boolean;
  context?: RpcHandlerContext;
}>): Promise<unknown> {
  if (params.operation === 'get') {
    const parsed = DaemonSessionGoalGetRequestV1Schema.safeParse(params.raw);
    if (!parsed.success) return invalidParameters();
    const resolved = await resolveActionDeps({ sessionId: parsed.data.sessionId, access: 'read', deps: params.deps, context: params.context });
    if (!resolved.ok) return resolved.result;
    return resolved.actionDeps.sessionGoalGet
      ? await resolved.actionDeps.sessionGoalGet({ sessionId: resolved.sessionId,
          ...(params.context ? { signal: params.context.signal, context: buildActionExecutorContextForRpc({ ...params.context, actionId: 'session.goal.get' }) } : {}) })
      : { ok: false, errorCode: 'action_not_supported', error: 'action_not_supported' };
  }

  if (params.operation === 'clear') {
    const parsed = DaemonSessionGoalClearRequestV1Schema.safeParse(params.raw);
    if (!parsed.success) return invalidParameters();
    const resolved = await resolveActionDeps({ sessionId: parsed.data.sessionId, access: 'control', deps: params.deps, context: params.context });
    if (!resolved.ok) return resolved.result;
    return resolved.actionDeps.sessionGoalClear
      ? await resolved.actionDeps.sessionGoalClear({ sessionId: resolved.sessionId,
          ...(params.context ? { signal: params.context.signal, context: buildActionExecutorContextForRpc({ ...params.context, actionId: 'session.goal.clear' }) } : {}) })
      : { ok: false, errorCode: 'action_not_supported', error: 'action_not_supported' };
  }

  const parsed = params.wakeEpoch
    ? DaemonSessionGoalSetRequestV2Schema.safeParse(params.raw)
    : DaemonSessionGoalSetRequestV1Schema.safeParse(params.raw);
  if (!parsed.success) return invalidParameters();
  const resolved = await resolveActionDeps({ sessionId: parsed.data.sessionId, access: 'control', deps: params.deps, context: params.context });
  if (!resolved.ok) return resolved.result;
  if (!resolved.actionDeps.sessionGoalSet) {
    return { ok: false, errorCode: 'action_not_supported', error: 'action_not_supported' };
  }
  const request = {
    sessionId: resolved.sessionId,
    ...(typeof parsed.data.objective === 'string' ? { objective: parsed.data.objective } : {}),
    ...(typeof parsed.data.status === 'string' ? { status: parsed.data.status } : {}),
    ...(Object.prototype.hasOwnProperty.call(parsed.data, 'tokenBudget') ? { tokenBudget: parsed.data.tokenBudget } : {}),
    resumeInactiveWithInitialGoal: params.wakeEpoch === true,
  };
  if (params.context) {
    const context = buildActionExecutorContextForRpc({ ...params.context, actionId: 'session.goal.set',
      defaultSessionId: resolved.sessionId,
      ...(params.context.authorization?.kind === 'session.write' ? { rpcSessionAuthorization: params.context.authorization } : {}) });
    const result = await createActionExecutor(resolved.actionDeps).execute('session.goal.set', request, context);
    return result.ok ? result.result : result;
  }
  return await resolved.actionDeps.sessionGoalSet(request);
}

async function executeCatalogControl(params: Readonly<{
  operation: CatalogOperation;
  raw: unknown;
  deps?: RegisterMachineSessionGoalRpcHandlersDeps;
  context?: RpcHandlerContext;
}>): Promise<unknown> {
  const parsed = params.operation === 'vendorPlugins'
    ? DaemonSessionVendorPluginCatalogListRequestV1Schema.safeParse(params.raw)
    : DaemonSessionSkillCatalogListRequestV1Schema.safeParse(params.raw);
  if (!parsed.success) return invalidParameters();

  const resolved = await resolveActionDeps({ sessionId: parsed.data.sessionId, access: 'read', deps: params.deps, context: params.context });
  if (!resolved.ok) return resolved.result;
  const request = {
    sessionId: resolved.sessionId,
    ...(typeof parsed.data.cwd === 'string' && parsed.data.cwd.trim().length > 0
      ? { cwd: parsed.data.cwd.trim() }
      : {}),
  };

  if (params.operation === 'vendorPlugins') {
    return resolved.actionDeps.sessionVendorPluginCatalogList
      ? await resolved.actionDeps.sessionVendorPluginCatalogList(request)
      : { unsupported: true, vendorPlugins: [], diagnostic: 'action_not_supported' };
  }
  return resolved.actionDeps.sessionSkillCatalogList
    ? await resolved.actionDeps.sessionSkillCatalogList(request)
    : { unsupported: true, skills: [], diagnostic: 'action_not_supported' };
}

async function executeUsageLimitControl(params: Readonly<{
  operation: UsageLimitOperation;
  raw: unknown;
  deps?: RegisterMachineSessionGoalRpcHandlersDeps;
  context?: RpcHandlerContext;
}>): Promise<Readonly<{
  result: ReturnType<typeof normalizeUsageLimitRecoveryOperationResult>;
  resolvedSessionId?: string;
}>> {
  const parsed = params.operation === 'enable'
    ? SessionUsageLimitWaitResumeEnableRequestV1Schema.safeParse(params.raw)
    : params.operation === 'cancel'
      ? SessionUsageLimitWaitResumeCancelRequestV1Schema.safeParse(params.raw)
      : params.operation === 'consumeResetCredit'
        ? SessionUsageLimitConsumeResetCreditRequestV1Schema.safeParse(params.raw)
        : SessionUsageLimitCheckNowRequestV1Schema.safeParse(params.raw);
  if (!parsed.success) {
    return { result: buildUsageLimitRecoveryOperationError({
      errorCode: 'invalid_parameters',
      status: 'malformed_response',
    }) };
  }
  if (!await isUsageLimitRecoveryEnabled(params.deps)) {
    return { result: normalizeUsageLimitRecoveryOperationResult(usageLimitRecoveryDisabledResult(), {
      sessionId: parsed.data.sessionId,
    }) };
  }
  const resolved = await resolveLocalUsageLimitContext({
    sessionId: parsed.data.sessionId,
    operation: params.operation === 'checkNow' && 'operation' in parsed.data && parsed.data.operation === 'switch_account_now'
      ? 'switchAccountNow' : params.operation,
    deps: params.deps,
    context: params.context,
  });
  if (!resolved.ok) {
    return { result: normalizeUsageLimitRecoveryOperationResult(resolved.result, {
      sessionId: parsed.data.sessionId,
    }) };
  }

  const stageDaemonMutation = params.deps?.stageUsageLimitRecoveryMutation;
  if (!stageDaemonMutation) {
    return { result: buildUsageLimitRecoveryOperationError({
      errorCode: 'daemon_usage_limit_recovery_custody_unavailable',
      status: 'unsupported',
      sessionId: resolved.sessionId,
    }) };
  }
  const stageUsageLimitRecoveryMutation = async (mutation: DaemonUsageLimitRecoveryFieldMutation) => {
    await stageDaemonMutation({ mutation, rawSession: resolved.rawSession });
  };
  const commonBase = {
    token: resolved.credentials.token,
    credentials: resolved.credentials,
    sessionId: resolved.sessionId,
    rawSession: resolved.rawSession,
    metadata: resolved.metadata,
    currentMachineId: params.deps?.currentMachineId ?? null,
    callLiveSessionRpc: async () => buildUsageLimitRecoveryOperationError({
      errorCode: 'session_usage_limit_recovery_control_active_runner_owned',
      status: 'session_unreachable',
      sessionId: resolved.sessionId,
    }),
    stageUsageLimitRecoveryMutation,
    ...(params.deps?.checkRuntimeAuthUsageLimitRecovery
      ? { checkRuntimeAuthUsageLimitRecovery: params.deps.checkRuntimeAuthUsageLimitRecovery }
      : {}),
    resumePromptTierSources: {
      accountSettings: resolved.accountSettings,
      loadGroupPolicy: async (selectedAuth: SessionUsageLimitRecoveryV1['selectedAuth'] | null) => {
        if (selectedAuth?.kind !== 'group') return null;
        const service =
          resolveQualifiedConnectedAccountServiceForIngressServiceId(
            selectedAuth.serviceId,
          );
        if (!service) return null;
        return (await readQualifiedConnectedAccountGroupV4({
          token: resolved.credentials.token,
          group: {
            service,
            groupId: selectedAuth.groupId,
          },
        }))?.policy ?? null;
      },
    },
    ...(params.deps?.retryTemporaryThrottleNow
      ? { retryTemporaryThrottleNow: params.deps.retryTemporaryThrottleNow }
      : {}),
    ...(params.deps?.readInactiveSessionUsageLimitRecovery
      ? { readCurrentUsageLimitRecovery: params.deps.readInactiveSessionUsageLimitRecovery }
      : {}),
  } as const;
  const common = resolved.mode === 'plain'
    ? { ...commonBase, mode: resolved.mode, ctx: resolved.ctx }
    : { ...commonBase, mode: resolved.mode, ctx: resolved.ctx };

  let result: unknown;
  if (params.operation === 'enable') {
    const request = SessionUsageLimitWaitResumeEnableRequestV1Schema.parse(params.raw);
    result = await routeSessionUsageLimitRecoveryWaitResumeEnable({ ...common, request });
  } else if (params.operation === 'cancel') {
    const request = SessionUsageLimitWaitResumeCancelRequestV1Schema.parse(params.raw);
    result = await routeSessionUsageLimitRecoveryWaitResumeCancel({ ...common, request });
    const normalized = normalizeUsageLimitRecoveryOperationResult(result, { sessionId: resolved.sessionId });
    if (
      normalized.ok
      && request.issueFingerprint
      && typeof request.armedAtMs === 'number'
    ) {
      await params.deps?.cancelInactiveSessionUsageLimitRecoveryCheck?.({
        sessionId: resolved.sessionId,
        issueFingerprint: request.issueFingerprint,
        armedAtMs: request.armedAtMs,
        ...(request.runtimeAuthRecoveryAttemptId
          ? { runtimeAuthRecoveryAttemptId: request.runtimeAuthRecoveryAttemptId }
          : {}),
      });
      if (request.runtimeAuthRecoveryAttemptId) {
        await params.deps?.cancelConnectedServiceRuntimeAuthRecovery?.({
          sessionId: resolved.sessionId,
          attemptId: request.runtimeAuthRecoveryAttemptId,
        });
      }
    }
  } else {
    const request = params.operation === 'consumeResetCredit'
      ? SessionUsageLimitConsumeResetCreditRequestV1Schema.parse(params.raw)
      : SessionUsageLimitCheckNowRequestV1Schema.parse(params.raw);
    const effectiveSwitch = params.operation === 'switchAccountNow'
      || ('operation' in request && request.operation === 'switch_account_now');
    result = effectiveSwitch
      ? await routeSessionUsageLimitRecoverySwitchAccountNow({
          sessionId: resolved.sessionId,
          rawSession: resolved.rawSession,
          request: {
            sessionId: resolved.sessionId,
            ...(request.agentId ? { provider: request.agentId } : {}),
            ...(request.resumePromptMode ? { resumePromptMode: request.resumePromptMode } : {}),
          },
        })
      : await routeSessionUsageLimitRecoveryCheckNow({
          ...common,
          request: {
            ...request,
            ...(params.operation === 'consumeResetCredit' ? { operation: 'consume_reset_credit' as const } : {}),
          },
          ...(params.deps?.resumeInactiveSessionWhenUsageLimitReady
            ? { resumeInactiveSessionWhenReady: params.deps.resumeInactiveSessionWhenUsageLimitReady }
            : {}),
        });
  }

  return {
    result: normalizeUsageLimitRecoveryOperationResult(result, { sessionId: resolved.sessionId }),
    resolvedSessionId: resolved.sessionId,
  };
}

export function registerMachineSessionGoalRpcHandlers(params: Readonly<{
  rpcHandlerManager: RpcHandlerRegistrar;
  deps?: RegisterMachineSessionGoalRpcHandlersDeps;
}>) {
  // A scheduler-owned probe returns its result for settlement of the current claim.
  const probeInactiveUsageLimitRecovery = async (
    sessionId: string,
    resumePromptMode?: SessionUsageLimitRecoveryV1['resumePromptMode'],
  ) => {
    const { result } = await executeUsageLimitControl({
      operation: 'checkNow',
      raw: { sessionId, ...(resumePromptMode ? { resumePromptMode } : {}) },
      deps: params.deps,
    });
    return result;
  };
  const invokeUsageLimitControl = async (operation: UsageLimitOperation, raw: unknown, context?: RpcHandlerContext) => {
    const { result, resolvedSessionId } = await executeUsageLimitControl({ operation, raw, deps: params.deps, context });
    const recovery = SessionUsageLimitRecoveryV1Schema.safeParse(result.metadata?.sessionUsageLimitRecoveryV1);
    if (resolvedSessionId && recovery.success && recovery.data.status === 'waiting') {
      await params.deps?.scheduleInactiveSessionUsageLimitRecoveryCheck?.({
        sessionId: resolvedSessionId,
        recovery: recovery.data,
        runCheckNow: () => probeInactiveUsageLimitRecovery(resolvedSessionId, recovery.data.resumePromptMode),
      });
    }
    return result;
  };
  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_SESSION_GOAL_GET, async (raw: unknown, context) => (
    await executeGoalControl({ operation: 'get', raw, deps: params.deps, context })
  ));
  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_SESSION_GOAL_SET, async (raw: unknown, context) => (
    await executeGoalControl({ operation: 'set', raw, deps: params.deps, context })
  ));
  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_SESSION_GOAL_SET_V2, async (raw: unknown, context) => (
    await executeGoalControl({ operation: 'set', raw, deps: params.deps, wakeEpoch: true, context })
  ));
  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_SESSION_GOAL_CLEAR, async (raw: unknown, context) => (
    await executeGoalControl({ operation: 'clear', raw, deps: params.deps, context })
  ));
  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_SESSION_VENDOR_PLUGIN_CATALOG_LIST, async (raw: unknown, context) => (
    await executeCatalogControl({ operation: 'vendorPlugins', raw, deps: params.deps, context })
  ));
  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_SESSION_SKILL_CATALOG_LIST, async (raw: unknown, context) => (
    await executeCatalogControl({ operation: 'skills', raw, deps: params.deps, context })
  ));
  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_ENABLE, async (raw: unknown, context) => (
    await invokeUsageLimitControl('enable', raw, context)
  ));
  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_WAIT_RESUME_CANCEL, async (raw: unknown, context) => (
    await invokeUsageLimitControl('cancel', raw, context)
  ));
  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CHECK_NOW, async (raw: unknown, context) => (
    await invokeUsageLimitControl('checkNow', raw, context)
  ));
  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_SESSION_USAGE_LIMIT_CONSUME_RESET_CREDIT, async (raw: unknown, context) => (
    await invokeUsageLimitControl('consumeResetCredit', raw, context)
  ));
  return { probeInactiveUsageLimitRecovery };
}
