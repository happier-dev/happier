import { SESSION_GOAL_PERSON_ANSWER_REQUIRES_PRESENT_PERSON } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import { readLatestUsageLimitFailureIssue } from '@/session/usageLimitRecoveryControls/readLatestUsageLimitFailureIssue';
import { DaemonSessionGoalClearRequestV1Schema, DaemonSessionGoalGetRequestV1Schema, DaemonSessionGoalSetRequestV1Schema, SessionUsageLimitCheckNowRequestV1Schema, SessionUsageLimitConsumeResetCreditRequestV1Schema, DaemonSessionSkillCatalogListRequestV1Schema, SessionUsageLimitWaitResumeCancelRequestV1Schema, SessionUsageLimitWaitResumeEnableRequestV1Schema, DaemonSessionVendorPluginCatalogListRequestV1Schema } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import type { SessionUsageLimitRecoveryV1 } from '@happier-dev/protocol';
import { SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY, SessionUsageLimitRecoveryV1Schema } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { mergeUsageLimitRecoveryFieldIntoMetadata } from '@/session/usageLimitRecoveryControls/mergeUsageLimitRecoveryFieldIntoMetadata';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { readWorkspacePathSpellingV1 } from '@happier-dev/protocol/workspaces/workspacePathSpellingV1';
import { SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionSessionAddressV1 } from '@happier-dev/protocol/actions/sessionAddressV1';
import { DaemonSessionGoalSetConditionsRequestV1Schema, DaemonSessionGoalSetRequestV2Schema } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import { ACCOUNT_CHANGE_REFUSAL_V1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { readGoalConditionOwnerSourceChangeV1 } from '@happier-dev/protocol/actions/specs/accountChangingInput';
import { admitSessionGoalEditV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateMerge';
import { readSessionWorkStatePrimaryGoalV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStatePrimary';
import { readSessionWorkStateV1FromMetadata } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { buildActionExecutorContextForRpc } from '@/rpc/handlers/_actionDispatchAdapter';

import {
  readStoredCredentials,
  type StoredCredentials,
} from '@/persistence';
import type {
  createCliActionDeps,
  CancelConnectedServiceRuntimeAuthRecovery,
  CancelInactiveSessionUsageLimitRecoveryCheck,
  ReadInactiveSessionUsageLimitRecovery,
  ResumeInactiveSessionWhenUsageLimitReady,
  RetryTemporaryThrottleNow,
  ScheduleInactiveSessionUsageLimitRecoveryCheck,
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
  reportResetLifecycleChange,
} from '@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryOperationResult';
import {
  routeSessionUsageLimitRecoveryCheckNow,
  routeSessionUsageLimitRecoveryWaitResumeCancel,
  routeSessionUsageLimitRecoveryWaitResumeEnable,
} from '@/session/usageLimitRecoveryControls/sessionUsageLimitRecoveryControlRouter';
import { hasSameUsageLimitRecoveryIdentity, isPendingUsageLimitRecoveryStatus } from '@/session/usageLimitRecoveryControls/mergeUsageLimitRecoveryIntent';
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
import { isTemporaryThrottleRecoveryFingerprint, readRuntimeAuthUsageLimitRecoveryAttemptId, type CancelTemporaryThrottleRecovery, type CheckRuntimeAuthUsageLimitRecovery } from '@/session/usageLimitRecoveryControls/runtimeAuthUsageLimitRecoveryControl';

import type { RpcHandlerContext, RpcHandlerRegistrar } from '../rpc/types';
import { logger } from '@/ui/logger';
import { cancelStoredSessionUsageLimitWait } from '@/daemon/connectedServices/usageLimitRecovery/explicitStop';
import { configuration } from '@/configuration';
import { projectRpcRequesterWorkAttribution } from '@/daemon/lifecycle/requesterWorkAttribution';
import { resolveReceivedSessionRequester } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { RequesterSessionAccountContextCustody } from '@/daemon/sessionEncryption/requesterSessionAccountContextCustody';
import type { RequesterSessionRuntimeContext } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { isPluginError } from '@happier-dev/cli-common/plugins/errors';
import { refuseActionOnSessionWithoutRequesterSignInV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';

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
  settleLostRuntimeAuthUsageLimitWait?: (sessionId: string) => Promise<void>;
  /** The runner of this Session holds only its Session key, so this daemon keeps its wait even while it runs. */
  ownsProtectedSessionUsageLimitRecovery?: (sessionId: string) => boolean;
  retryTemporaryThrottleNow?: RetryTemporaryThrottleNow;
  cancelTemporaryThrottleRecovery?: CancelTemporaryThrottleRecovery;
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
  }>) => Promise<import('@/api/session/client/transport/mutations/sessionClientDurableMutationTypes').DaemonWorkStateWriteResult | void>;
  /** Machine core's Session custody: work that outlives a guest's request runs as their Session's own Account. */
  withSessionAccountContext?: RequesterSessionAccountContextCustody['withSessionAccountContext'];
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
  requester: ReturnType<typeof resolveReceivedSessionRequester>;
  sessionAccount?: RequesterSessionRuntimeContext;
  expectedSessionAddress?: ActionSessionAddressV1;
}>): Promise<
  | Readonly<{ ok: true; credentials: StoredCredentials; accountSettings: AccountSettings | null; isGuest: boolean; projectOwnerCheckForGuest?: true;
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
  const requester = params.sessionAccount?.bootstrap ?? params.requester;
  if (requester === 'unavailable' || requester && !params.sessionAccount && !await requester.isCurrent()) return targetUnavailable();
  phase('requester_currentness');
  const credentials = requester?.credentials ?? await (params.deps?.readStoredCredentials ?? readStoredCredentials)();
  phase('credentials');
  if (!credentials) return { ok: false, result: notAuthenticated() };

  const transport = await (params.deps?.resolveSessionTransportContext ?? resolveSessionTransportContext)({
    reason: 'session-control',
    credentials,
    idOrPrefix: params.sessionId,
    ...(params.sessionAccount ? { exact: true } : {}),
    ...(params.expectedSessionAddress ? { expectedSessionAddress: params.expectedSessionAddress } : {}),
    ...(params.context ? { signal: params.context.signal } : {}),
  });
  phase('session_transport');
  if (!transport.ok) return { ok: false, result: transportError(transport) };
  const capabilities = transport.rawSession.effectiveAccess?.capabilities;
  if (params.access === 'control' && !(capabilities ? capabilities.submitAgentInput : !requester)) return targetUnavailable();
  const accountSettings = requester
    ? 'accountSettingsContext' in requester ? requester.accountSettingsContext?.settings ?? null : null
    : getActiveAccountSettingsSnapshot()?.settings ?? null;
  const isGuest = requester !== null && !('allowNativeAccountCredentials' in requester && requester.allowNativeAccountCredentials);
  return { ok: true, credentials, accountSettings, isGuest, transport };
}

type OpenedSession = Extract<Awaited<ReturnType<typeof openSessionAsRequester>>, { ok: true }>;
/** The Account whose custody delivers the writes, resume and later checks of one control. */
type SessionControlCustody = Pick<RegisterMachineSessionGoalRpcHandlersDeps,
  'stageUsageLimitRecoveryMutation' | 'stageWorkStateMutation' | 'resumeInactiveSessionWhenUsageLimitReady'>
  & Readonly<{ rawSession: RawSessionRecord; isSessionAccount: boolean; ownsActiveRecovery: boolean }>;

/**
 * Open the Session, then run the control while the Session's own Account custody is held. A guest's
 * control of a stopped Session is refused when that Account cannot be opened here: nothing could land later.
 */
async function withOpenedSession<T>(params: Omit<Parameters<typeof openSessionAsRequester>[0], 'requester' | 'sessionAccount'> & Readonly<{
  /** Background work has no requester: it opens a guest's Session as that Session's Account. */
  asSessionAccount?: boolean;
  usageLimitOperation?: UsageLimitOperation;
}>, run: (opened: OpenedSession, custody: SessionControlCustody) => Promise<T>, refuse: (result: unknown) => T): Promise<T> {
  const usageLimitOperation = params.usageLimitOperation;
  const changesSessionAccount = usageLimitOperation === 'switchAccountNow';
  const managesWait = usageLimitOperation === 'enable' || usageLimitOperation === 'cancel' || usageLimitOperation === 'checkNow';
  const ownsActiveRecovery = ({ rawSession, sessionId }: OpenedSession['transport']): boolean =>
    managesWait && rawSession.active === true && params.deps?.ownsProtectedSessionUsageLimitRecovery?.(sessionId) === true;
  const runAsSessionAccount = async (session: RequesterSessionRuntimeContext, opened: OpenedSession, rawSession: RawSessionRecord) => {
    const mutations = session.daemonSessionMutationCustody;
    const resume = params.deps?.resumeInactiveSessionWhenUsageLimitReady;
    return await runWithServerHttpBaseUrl(session.bootstrap.serverHttpBaseUrl, () => run(opened, { rawSession, isSessionAccount: true,
      ownsActiveRecovery: ownsActiveRecovery(opened.transport),
      stageUsageLimitRecoveryMutation: mutations.stage, stageWorkStateMutation: mutations.stageWorkState,
      ...(resume ? { resumeInactiveSessionWhenUsageLimitReady: input => resume({ ...input, rawSession, account: {
        credentials: session.bootstrap.credentials, settings: session.readAccountSettingsSnapshot().settings } }) } : {}) }));
  };
  const withAccount = params.deps?.withSessionAccountContext;
  const signal = params.context?.signal;
  const context = params.context;
  const externalActionExecutionAuthorization = context?.localActionContext?.externalActionExecutionAuthorization;
  const requester = resolveReceivedSessionRequester(context && { ...context, externalActionExecutionAuthorization });
  // An ordinary Machine call names the requester but carries no sign-in. Recover only the exact Session
  // custody attributed to that requester by the host. A signed call still needs its admitted carrier.
  const admittedCardRequester = (managesWait || changesSessionAccount) && requester === 'unavailable' && context?.machineAdmission
    && !context.callerInputAuthorization && !externalActionExecutionAuthorization
    ? projectRpcRequesterWorkAttribution(context, configuration.activeServerId) : undefined;
  try {
    if (params.asSessionAccount || admittedCardRequester) {
      return withAccount ? await withAccount(params.sessionId, async session => {
        if (!session) return refuse(targetUnavailable().result);
        const opened = await runWithServerHttpBaseUrl(session.bootstrap.serverHttpBaseUrl,
          () => openSessionAsRequester({ ...params, requester, sessionAccount: session }));
        if (!opened.ok) return refuse(opened.result);
        const rawSession = opened.transport.rawSession;
        if (admittedCardRequester && readSessionAccessProjectionRoleV1(rawSession) !== 'owner') {
          return refuse({ ok: false, errorCode: 'permission_denied', error: 'permission_denied' });
        }
        return await runAsSessionAccount(session, opened, rawSession);
      }, admittedCardRequester, signal) : refuse(targetUnavailable().result);
    }
    const opened = await openSessionAsRequester({ ...params, requester });
    if (!opened.ok) return refuse(opened.result);
    const { rawSession } = opened.transport;
    const runInstalled = (session: RawSessionRecord, source = opened) => run(source, { rawSession: session, isSessionAccount: false,
      ownsActiveRecovery: ownsActiveRecovery(source.transport),
      stageUsageLimitRecoveryMutation: params.deps?.stageUsageLimitRecoveryMutation,
      stageWorkStateMutation: params.deps?.stageWorkStateMutation,
      resumeInactiveSessionWhenUsageLimitReady: params.deps?.resumeInactiveSessionWhenUsageLimitReady });
    const ownsSession = readSessionAccessProjectionRoleV1(rawSession) === 'owner';
    if (changesSessionAccount && !ownsSession) {
      return refuse({ ok: false, errorCode: 'permission_denied', error: 'permission_denied' });
    }
    // A live Session's own runner performs the control and its writes, unless this daemon keeps its wait or moves its pool. A shared Session's read changes nothing here.
    if (!opened.isGuest || rawSession.active === true && !changesSessionAccount && !ownsActiveRecovery(opened.transport) || params.access === 'read' && !ownsSession) return await runInstalled(rawSession);
    const runInCustody = async (session: RequesterSessionRuntimeContext | null) => {
      if (session && ownsSession) return await runAsSessionAccount(session, opened, rawSession);
      // The guest edits another person's Session, or their own has no custody here. Only its owner's row can land later work.
      const owner = session ? { credentials: session.bootstrap.credentials, home: session.bootstrap.serverHttpBaseUrl }
        : { credentials: await (params.deps?.readStoredCredentials ?? readStoredCredentials)(), home: resolveServerHttpBaseUrl() };
      const credentials = owner.credentials;
      const owned = credentials && await runWithServerHttpBaseUrl(owner.home, () =>
        (params.deps?.resolveSessionTransportContext ?? resolveSessionTransportContext)({
          reason: 'session-control', credentials, idOrPrefix: opened.transport.sessionId, exact: true,
          ...(params.expectedSessionAddress ? { expectedSessionAddress: params.expectedSessionAddress } : {}),
          ...(signal ? { signal } : {}) }));
      if (!owned || !owned.ok || readSessionAccessProjectionRoleV1(owned.rawSession) !== 'owner') {
        return params.access === 'read' ? await runInstalled(rawSession) : refuse(targetUnavailable().result);
      }
      const source = usageLimitOperation === 'checkNow' ? {
        ...opened,
        credentials,
        transport: owned,
        projectOwnerCheckForGuest: true as const,
        accountSettings: session
          ? session.readAccountSettingsSnapshot().settings
          : getActiveAccountSettingsSnapshot()?.settings ?? null,
      } : opened;
      return session ? await runAsSessionAccount(session, source, owned.rawSession)
        : await runWithServerHttpBaseUrl(owner.home, () => runInstalled(owned.rawSession, source));
    };
    return withAccount ? await withAccount(opened.transport.sessionId, runInCustody, undefined, signal) : await runInCustody(null);
  } catch (error) {
    if (isPluginError(error)) {
      if (admittedCardRequester && (error.code === 'requester_session_not_current'
        || error.code === refuseActionOnSessionWithoutRequesterSignInV1().errorCode)) {
        return refuse({ ok: false, errorCode: error.code, error: error.code });
      }
      if (error.code === 'requester_session_not_current') return refuse(targetUnavailable().result);
    }
    throw error;
  }
}

type MachineActionDeps = ReturnType<NonNullable<RegisterMachineSessionGoalRpcHandlersDeps['createCliActionDeps']>>;

async function withActionDeps(params: Parameters<typeof withOpenedSession>[0],
  run: (resolved: Readonly<{ sessionId: string; actionDeps: MachineActionDeps; isOwner: boolean;
    getCurrentSessionMetadata: () => Record<string, unknown> | null }>) => Promise<unknown>): Promise<unknown> {
  return await withOpenedSession(params, async ({ credentials, transport }, custody) => {
    const stageDaemonWorkStateMutation = custody.stageWorkStateMutation;
    const admission = params.context?.machineAdmission;
    const isOwner = readSessionAccessProjectionRoleV1(transport.rawSession) === 'owner'
      && (!params.context || params.context.verifiedLocalPeer === true
        || !!admission && admission.actorAccountId === admission.custodianAccountId);
    const getCurrentSessionMetadata = () => tryDecryptSessionOwnerMetadataView({ credentials,
      accountEncryptionMode: transport.accountEncryptionCurrentness.mode, rawSession: transport.rawSession });
    const common = {
      token: credentials.token,
      credentials,
      sessionId: transport.sessionId,
      rawSession: transport.rawSession,
      initialSessionGoalTransport: transport,
      getCurrentSessionMetadata,
      ...(params.deps?.machineActionDirectTargetTransport ? { machineActionDirectTargetTransport: params.deps.machineActionDirectTargetTransport } : {}),
      ...(stageDaemonWorkStateMutation
        ? { stageWorkStateMutation: (mutation: DaemonWorkStateFieldMutation, options?: Readonly<{ signal?: AbortSignal }>) =>
            stageDaemonWorkStateMutation({ mutation, rawSession: custody.rawSession, signal: options?.signal }) }
        : {}),
    };
    const createActionDeps = params.deps?.createCliActionDeps
      ?? (await import('@/session/actions/createCliActionDeps')).createCliActionDeps;
    const actionDeps = transport.mode === 'plain'
      ? createActionDeps({
          ...common,
          mode: transport.mode,
          ctx: transport.ctx,
        })
      : createActionDeps({
          ...common,
          mode: transport.mode,
          ctx: transport.ctx,
        });
    return await run({ sessionId: transport.sessionId, actionDeps, isOwner, getCurrentSessionMetadata });
  }, result => result);
}

function resolveLocalUsageLimitContext(params: Readonly<{
  operation: UsageLimitOperation;
  opened: OpenedSession;
  custody: SessionControlCustody;
}>):
  | Readonly<{
      ok: true;
      credentials: StoredCredentials;
      accountSettings: AccountSettings | null;
      sessionId: string;
      rawSession: RawSessionRecord;
      metadata: Record<string, unknown> | null;
    }> & SessionStoredContentCryptoContext
  | Readonly<{ ok: false; result: unknown }> {
  const { credentials, accountSettings, transport } = params.opened;
  const metadata = tryDecryptSessionOwnerMetadataView({
    credentials,
    accountEncryptionMode: transport.accountEncryptionCurrentness.mode,
    rawSession: transport.rawSession,
  });
  const daemonOwnedCheck = params.operation === 'checkNow' && readRuntimeAuthUsageLimitRecoveryAttemptId(metadata, readLatestUsageLimitFailureIssue(transport.rawSession)) !== null;
  // The wait routers pick the owner for enable and cancel. Only this daemon can move the pool.
  if (transport.rawSession.active === true && params.operation !== 'enable' && params.operation !== 'cancel'
    && params.operation !== 'switchAccountNow' && !daemonOwnedCheck
    && !params.custody.ownsActiveRecovery) {
    return {
      ok: false,
      result: buildUsageLimitRecoveryOperationError({
        errorCode: 'session_usage_limit_recovery_control_active_runner_owned',
        status: 'session_unreachable',
        sessionId: transport.sessionId,
      }),
    };
  }
  if (!params.custody.stageUsageLimitRecoveryMutation) {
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
  conditionsEpoch?: boolean;
  guarded?: boolean;
  context?: RpcHandlerContext;
}>): Promise<unknown> {
  if (params.operation === 'get') {
    const parsed = DaemonSessionGoalGetRequestV1Schema.safeParse(params.raw);
    if (!parsed.success) return invalidParameters();
    return await withActionDeps({ sessionId: parsed.data.sessionId, access: 'read', deps: params.deps, context: params.context }, async resolved => resolved.actionDeps.sessionGoalGet
      ? await resolved.actionDeps.sessionGoalGet({ sessionId: resolved.sessionId,
          ...(params.context ? { signal: params.context.signal, context: buildActionExecutorContextForRpc({ ...params.context, actionId: 'session.goal.get' }) } : {}) })
      : { ok: false, errorCode: 'action_not_supported', error: 'action_not_supported' });
  }

  if (params.operation === 'clear') {
    const parsed = DaemonSessionGoalClearRequestV1Schema.safeParse(params.raw);
    if (!parsed.success) return invalidParameters();
    return await withActionDeps({ sessionId: parsed.data.sessionId, access: 'control', deps: params.deps, context: params.context }, async resolved => resolved.actionDeps.sessionGoalClear
      ? await resolved.actionDeps.sessionGoalClear({ sessionId: resolved.sessionId,
          ...(params.context ? { signal: params.context.signal, context: buildActionExecutorContextForRpc({ ...params.context, actionId: 'session.goal.clear' }) } : {}) })
      : { ok: false, errorCode: 'action_not_supported', error: 'action_not_supported' });
  }

  const parsedConditions = params.conditionsEpoch ? DaemonSessionGoalSetConditionsRequestV1Schema.safeParse(params.raw) : null;
  const parsed = parsedConditions ?? (params.wakeEpoch ? DaemonSessionGoalSetRequestV2Schema.safeParse(params.raw)
    : DaemonSessionGoalSetRequestV1Schema.safeParse(params.raw));
  if (!parsed.success) return invalidParameters();
  const conditionRequest = parsedConditions?.success ? parsedConditions.data : undefined;
  if (conditionRequest?.conditionAnswer && (params.context?.callerAuthority !== 'present_user' || !params.context.actingAccountId)) {
    return { ok: false, errorCode: SESSION_GOAL_PERSON_ANSWER_REQUIRES_PRESENT_PERSON,
      error: SESSION_GOAL_PERSON_ANSWER_REQUIRES_PRESENT_PERSON };
  }
  const expectedRevision = 'expectedRevision' in parsed.data ? parsed.data.expectedRevision : undefined;
  if (params.guarded && expectedRevision === undefined) return invalidParameters();
  return await withActionDeps({ sessionId: parsed.data.sessionId, access: 'control', deps: params.deps, context: params.context }, async resolved => {
    if (!resolved.actionDeps.sessionGoalSet) {
      return { ok: false, errorCode: 'action_not_supported', error: 'action_not_supported' };
    }
    const workState = !resolved.isOwner && conditionRequest?.conditions !== undefined
      ? readSessionWorkStateV1FromMetadata(resolved.getCurrentSessionMetadata()) : null;
    const ownerSource = resolved.isOwner ? 'none' : readGoalConditionOwnerSourceChangeV1(
      readSessionWorkStatePrimaryGoalV1(workState)?.conditions, conditionRequest?.conditions,
    );
    if (ownerSource === 'introduced') return ACCOUNT_CHANGE_REFUSAL_V1;
    const revision = ownerSource === 'retained' && conditionRequest
      ? admitSessionGoalEditV1(workState, conditionRequest)?.expectedRevision : expectedRevision;
    const request = {
      sessionId: resolved.sessionId,
      ...(typeof parsed.data.objective === 'string' ? { objective: parsed.data.objective } : {}),
      ...(typeof parsed.data.status === 'string' ? { status: parsed.data.status } : {}),
      ...(revision === undefined ? {} : { expectedRevision: revision }),
      ...(Object.prototype.hasOwnProperty.call(parsed.data, 'tokenBudget') ? { tokenBudget: parsed.data.tokenBudget } : {}),
      ...(conditionRequest?.conditions === undefined ? {} : { conditions: conditionRequest.conditions }),
      ...(conditionRequest?.conditionAnswer === undefined ? {} : { conditionAnswer: conditionRequest.conditionAnswer }),
      ...(conditionRequest?.conditionChangeReason === undefined ? {} : { conditionChangeReason: conditionRequest.conditionChangeReason }),
      resumeInactiveWithInitialGoal: params.wakeEpoch === true || conditionRequest?.resumeInactiveWithInitialGoal === true,
    };
    if (params.context) {
      const context = buildActionExecutorContextForRpc({ ...params.context, actionId: 'session.goal.set',
        defaultSessionId: resolved.sessionId,
        ...(params.context.authorization?.kind === 'session.write' ? { rpcSessionAuthorization: params.context.authorization } : {}) });
      // This condition edit has already been compared with the admitted Goal revision.
      if (ownerSource === 'retained' && params.context.callerAuthority === 'present_user') {
        return await resolved.actionDeps.sessionGoalSet({ ...request, context, signal: params.context.signal });
      }
      const result = await createActionExecutor(resolved.actionDeps).execute('session.goal.set', request, context);
      return result.ok ? result.result : result;
    }
    return await resolved.actionDeps.sessionGoalSet(request);
  });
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

  return await withActionDeps({ sessionId: parsed.data.sessionId, access: 'read', deps: params.deps, context: params.context }, async resolved => {
    const cwd = readWorkspacePathSpellingV1(parsed.data.cwd);
    const request = {
      sessionId: resolved.sessionId,
      ...(cwd ? { cwd } : {}),
    };

    if (params.operation === 'vendorPlugins') {
      return resolved.actionDeps.sessionVendorPluginCatalogList
        ? await resolved.actionDeps.sessionVendorPluginCatalogList(request)
        : { unsupported: true, vendorPlugins: [], diagnostic: 'action_not_supported' };
    }
    return resolved.actionDeps.sessionSkillCatalogList
      ? await resolved.actionDeps.sessionSkillCatalogList(request)
      : { unsupported: true, skills: [], diagnostic: 'action_not_supported' };
  });
}

async function executeUsageLimitControl(params: Readonly<{
  operation: UsageLimitOperation;
  raw: unknown;
  deps?: RegisterMachineSessionGoalRpcHandlersDeps;
  context?: RpcHandlerContext;
  asSessionAccount?: boolean;
}>): Promise<Readonly<{
  result: ReturnType<typeof normalizeUsageLimitRecoveryOperationResult>;
  resolvedSessionId?: string;
  isSessionAccount?: boolean;
  previousFingerprint?: string;
  ownerCheckForGuest?: boolean;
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
  const { sessionId } = parsed.data;
  const operation: UsageLimitOperation = params.operation === 'checkNow' && 'operation' in parsed.data
    && parsed.data.operation === 'switch_account_now' ? 'switchAccountNow' : params.operation;
  const authorization = params.operation === 'consumeResetCredit'
    ? params.context?.callerInputAuthorization ?? params.context?.localActionContext?.externalActionExecutionAuthorization
    : undefined;
  const root = authorization?.binding;
  // Running an approved request keeps the decision as its root. The approval owner admitted this exact credit use.
  const binding = root?.actionId === 'approval.request.decide' && root.approvalDecisionAdmission?.decision === 'approve'
    ? undefined : root;
  if (binding && (binding.actionId !== SESSION_USAGE_LIMIT_RECOVERY_ACTION_IDS_V1.consumeResetCredit
    || binding.target.kind !== 'session' || binding.target.sessionId !== sessionId)) {
    return { result: buildUsageLimitRecoveryOperationError({
      errorCode: 'session_usage_limit_recovery_control_target_unavailable',
      status: 'not_found',
    }) };
  }
  // Home already admitted the Machine and installation. Open the approved Session
  // exactly, including when custody needs to reopen it under the Session Account.
  const expectedSessionAddress = binding?.target.kind === 'session'
    ? { serverId: binding.serverIdentityId, sessionId: binding.target.sessionId } : undefined;
  return await withOpenedSession({ sessionId: expectedSessionAddress?.sessionId ?? sessionId,
    access: 'control', deps: params.deps, context: params.context,
    ...(expectedSessionAddress ? { expectedSessionAddress } : {}),
    asSessionAccount: params.asSessionAccount,
    usageLimitOperation: operation }, async (opened, custody) => {
    const resolved = resolveLocalUsageLimitContext({
      operation,
      opened,
      custody,
    });
    if (!resolved.ok) {
      return { result: normalizeUsageLimitRecoveryOperationResult(resolved.result, {
        sessionId: parsed.data.sessionId,
      }) };
    }

    const stageDaemonMutation = custody.stageUsageLimitRecoveryMutation;
    if (!stageDaemonMutation) {
      return { result: buildUsageLimitRecoveryOperationError({
        errorCode: 'daemon_usage_limit_recovery_custody_unavailable',
        status: 'unsupported',
        sessionId: resolved.sessionId,
      }) };
    }
    let previousFingerprint: string | undefined;
    const stageUsageLimitRecoveryMutation = async (mutation: DaemonUsageLimitRecoveryFieldMutation) => {
      await stageDaemonMutation({ mutation, rawSession: custody.rawSession });
      if (params.operation === 'checkNow' && mutation.op.kind === 'set') previousFingerprint = mutation.op.previousFingerprint;
    };
    const acceptedRecovery = params.deps?.readInactiveSessionUsageLimitRecovery?.({ sessionId: resolved.sessionId });
    const metadata = resolved.metadata && acceptedRecovery
      ? mergeUsageLimitRecoveryFieldIntoMetadata({
          latestMetadata: resolved.metadata,
          candidateMetadata: { [SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY]: acceptedRecovery },
        })
      : resolved.metadata;
    const commonBase = {
      token: resolved.credentials.token,
      credentials: resolved.credentials,
      sessionId: resolved.sessionId,
      rawSession: resolved.rawSession,
      metadata,
      currentMachineId: params.deps?.currentMachineId ?? null,
      callLiveSessionRpc: async () => custody.ownsActiveRecovery
        ? { ok: false, errorCode: 'unsupported_session_runtime_method' }
        : buildUsageLimitRecoveryOperationError({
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
      ...(params.deps?.cancelTemporaryThrottleRecovery
        ? { cancelTemporaryThrottleRecovery: params.deps.cancelTemporaryThrottleRecovery }
        : {}),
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
      const accepted = normalized.ok
        ? SessionUsageLimitRecoveryV1Schema.safeParse(normalized.metadata?.[SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY])
        : null;
      const acceptedCancellation = accepted?.success && accepted.data.status === 'cancelled' ? accepted.data : undefined;
      const identity = acceptedCancellation ?? request;
      if (
        normalized.ok
        && identity.issueFingerprint
        && !isTemporaryThrottleRecoveryFingerprint(identity.issueFingerprint)
        && typeof identity.armedAtMs === 'number'
      ) {
        await params.deps?.cancelInactiveSessionUsageLimitRecoveryCheck?.({
          sessionId: resolved.sessionId,
          issueFingerprint: identity.issueFingerprint,
          armedAtMs: identity.armedAtMs,
          ...(acceptedCancellation ? { acceptedCancellation } : {}),
          ...(identity.runtimeAuthRecoveryAttemptId
            ? { runtimeAuthRecoveryAttemptId: identity.runtimeAuthRecoveryAttemptId }
            : {}),
        });
        if (identity.runtimeAuthRecoveryAttemptId) {
          await params.deps?.cancelConnectedServiceRuntimeAuthRecovery?.({
            sessionId: resolved.sessionId,
            attemptId: identity.runtimeAuthRecoveryAttemptId,
          });
        }
      }
    } else {
      const request = params.operation === 'consumeResetCredit'
        ? SessionUsageLimitConsumeResetCreditRequestV1Schema.parse(params.raw)
        : SessionUsageLimitCheckNowRequestV1Schema.parse(params.raw);
      result = operation === 'switchAccountNow'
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
            request: opened.projectOwnerCheckForGuest
              ? { sessionId: resolved.sessionId }
              : {
                ...request,
                ...(params.operation === 'consumeResetCredit' ? { operation: 'consume_reset_credit' as const } : {}),
              },
            ...(custody.resumeInactiveSessionWhenUsageLimitReady
              ? { resumeInactiveSessionWhenReady: custody.resumeInactiveSessionWhenUsageLimitReady }
              : {}),
          });
    }

    return {
      result: normalizeUsageLimitRecoveryOperationResult(result, { sessionId: resolved.sessionId }),
      resolvedSessionId: resolved.sessionId,
      isSessionAccount: custody.isSessionAccount,
      previousFingerprint,
      ownerCheckForGuest: opened.projectOwnerCheckForGuest,
    };
  }, result => ({ result: normalizeUsageLimitRecoveryOperationResult(result, { sessionId }) }));
}

export function registerMachineSessionGoalRpcHandlers(params: Readonly<{
  rpcHandlerManager: RpcHandlerRegistrar;
  deps?: RegisterMachineSessionGoalRpcHandlersDeps;
}>) {
  // A scheduler-owned probe returns its result for settlement of the current claim.
  const probeInactiveUsageLimitRecovery = async (
    sessionId: string,
    resumePromptMode?: SessionUsageLimitRecoveryV1['resumePromptMode'],
    asSessionAccount?: boolean,
  ) => {
    const { result } = await executeUsageLimitControl({
      operation: 'checkNow',
      raw: { sessionId, ...(resumePromptMode ? { resumePromptMode } : {}) },
      deps: params.deps,
      asSessionAccount,
    });
    return result;
  };
  const invokeUsageLimitControl = async (operation: UsageLimitOperation, raw: unknown, context?: RpcHandlerContext) => {
    const { result, resolvedSessionId, isSessionAccount, previousFingerprint, ownerCheckForGuest } = await executeUsageLimitControl({ operation, raw, deps: params.deps, context });
    const recovery = SessionUsageLimitRecoveryV1Schema.safeParse(result.metadata?.sessionUsageLimitRecoveryV1);
    if (resolvedSessionId && recovery.success && recovery.data.status === 'waiting') {
      try {
        await params.deps?.scheduleInactiveSessionUsageLimitRecoveryCheck?.({
          sessionId: resolvedSessionId,
          recovery: recovery.data,
          previousFingerprint,
          runCheckNow: () => probeInactiveUsageLimitRecovery(resolvedSessionId, recovery.data.resumePromptMode, isSessionAccount),
        });
      } catch (error) {
        if (operation !== 'consumeResetCredit') throw error;
        return reportResetLifecycleChange(result, 'session_usage_limit_recovery_schedule_failed', error);
      }
    }
    if (ownerCheckForGuest) {
      // Recovery stays with the Session Account. An Editor receives the result and retry timing.
      const { uxDiagnostic: _accountDiagnostic, multiProviderPoolRecoveryV1: _pool, diagnostics: _diagnostics, ...shared } = result;
      return shared;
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
  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_SESSION_GOAL_SET_CONDITIONS, async (raw: unknown, context) => (
    await executeGoalControl({ operation: 'set', raw, deps: params.deps, conditionsEpoch: true, context })
  ));
  params.rpcHandlerManager.registerHandler(RPC_METHODS.DAEMON_SESSION_GOAL_SET_IF_CURRENT, async (raw: unknown, context) => (
    await executeGoalControl({ operation: 'set', raw, deps: params.deps, guarded: true, context })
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
  const isFinishedTurn = ({ latestTurnStatus }: RawSessionRecord) => latestTurnStatus === 'completed' || latestTurnStatus === 'cancelled';
  /** A daemon start forgets the runner of a guest Session's wait, and only that Session's Account can read it. */
  const restoreSessionAccountUsageLimitRecovery = async (sessionId: string): Promise<void> => {
    await withOpenedSession({ sessionId, access: 'control', deps: params.deps, asSessionAccount: true,
      usageLimitOperation: 'checkNow' }, async ({ credentials, transport }, custody) => {
      const { rawSession } = transport;
      if (rawSession.archivedAt != null) return;
      const metadata = tryDecryptSessionOwnerMetadataView({ credentials, rawSession,
        accountEncryptionMode: transport.accountEncryptionCurrentness.mode });
      const recovery = SessionUsageLimitRecoveryV1Schema.safeParse(metadata?.sessionUsageLimitRecoveryV1);
      if (!recovery.success || !isPendingUsageLimitRecoveryStatus(recovery.data.status)) return;
      if (recovery.data.runtimeAuthRecoveryAttemptId) {
        await params.deps?.settleLostRuntimeAuthUsageLimitWait?.(transport.sessionId);
        return;
      }
      if (rawSession.active === true && !custody.ownsActiveRecovery) return;
      const stage = custody.stageUsageLimitRecoveryMutation;
      if (stage && isFinishedTurn(rawSession)) {
        // The Session went on without this wait, and nothing else would end it.
        await cancelStoredSessionUsageLimitWait({ credentials, sessionId: transport.sessionId, mutationCustody: { stage },
          shouldCancel: async stored => isFinishedTurn(stored.rawSession)
            && hasSameUsageLimitRecoveryIdentity(stored.recovery, recovery.data) });
      }
      if (rawSession.latestTurnStatus != null && rawSession.latestTurnStatus !== 'failed') return;
      await params.deps?.scheduleInactiveSessionUsageLimitRecoveryCheck?.({ sessionId: transport.sessionId, recovery: recovery.data,
        probeIfUnscheduled: custody.ownsActiveRecovery,
        runCheckNow: () => probeInactiveUsageLimitRecovery(transport.sessionId, recovery.data.resumePromptMode, true) });
    }, () => undefined);
  };
  return { probeInactiveUsageLimitRecovery, restoreSessionAccountUsageLimitRecovery };
}
