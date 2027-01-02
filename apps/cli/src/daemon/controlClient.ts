import type { UsageLimitRecoveryAdmissionV1 } from '@happier-dev/protocol/teams/managedDefaults';
import type { SessionSpawnLaunchErrorV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnLaunchErrorV1';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
/**
 * HTTP client helpers for daemon communication
 * Used by CLI commands to interact with running daemon
 */

import type {
  SessionActivityChangedResult,
  SessionFollowOccurrenceNotification,
} from './sessions/sessionActivityChangedContract';
import type { PushedSessionLiveWork } from './lifecycle/sessionLiveWorkProducer';
export type { SessionActivityChangedResult } from './sessions/sessionActivityChangedContract';
import type { ActionExecuteResult } from '@happier-dev/protocol';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { MachinePoolWorkerStartV1 } from '@happier-dev/protocol/machines/pools/v1';
import type { ConnectedServiceUxDiagnosticV1 } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import type { Metadata, SessionCreationOutcome } from '@/api/types';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';
import { configuration } from '@/configuration';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import type { SpawnDaemonSessionRequest } from '@/rpc/handlers/spawnSessionOptionsContract';
import type {
  BirthResult,
  ForegroundAgentRuntimeAdmissionRequestV1,
  ForegroundAgentRuntimeJoinRequestV1,
  ForegroundAgentRuntimeJoinResponseV1,
  ForegroundAgentRuntimeAdmissionResponseV1,
  ForegroundAgentRuntimeClaimRequestV1,
  ForegroundAgentRuntimeClaimResponseV1,
  ForegroundAgentRuntimeReleaseRequestV1,
  ForegroundAgentRuntimeSessionOptionsRequestV1,
  ForegroundAgentRuntimeSessionOptionsResponseV1,
  ForegroundPendingBirthRequestV1,
} from './agentRuntime/foregroundAdmissionContract';
import type { ConnectedServiceBindingsV2, ConnectedAccountServiceKey, ConnectedServiceUsageSourceV1, ProviderAccountUsageSnapshotV1, RestartAllSessionRunnersRequestV1, RestartAllSessionRunnersResultV1, RestartSessionRunnerRequestV1, RestartSessionRunnerRequestV2, RestartSessionRunnerResultV1, SessionRunnerRestartModeV1, SessionMetadataPublisherPreconditionV1, SshTunnelEnsureRequest, SshTunnelEnsureResponse, SshTunnelListResponse, SshTunnelMutationResponse, SshTunnelProbeResponse, SessionUsageLimitRecoveryResumePromptModeV1, SpawnSessionNonceResolution } from '@happier-dev/protocol';
import type { StopSessionResult } from './sessions/stopSessionContract';
import type { SessionStopIntent } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import type { ProviderAccountUsageAdoptionV1 } from './connectedServices/accountUsage/adoption';
import type { ConnectedServiceDaemonAuthBridgeRefreshResult } from './connectedServices/daemonAuthBridgeTypes';
import type {
  ConnectedServiceTurnLifecycleRequestBody,
  ConnectedServiceTurnLifecycleResult,
} from './connectedServices/connectedServiceTurnLifecycleContract';
import type {
  ConnectedServiceAppliedParentSelectionRequest,
  ConnectedServiceRunBroughtAgents,
  ConnectedServiceRunBroughtAgentsReader,
  ConnectedServiceAppliedParentSelectionResult,
  ConnectedServiceRunRuntimeFailureRecoveryRequest,
  ConnectedServiceRunRuntimeFailureRecoveryResult,
  ConnectedServiceRunRuntimeAuthRefreshRequest,
  ConnectedServiceRunRejectedStartRequest,
  ConnectedServiceRunRejectedStartResult,
  ConnectedServiceRunMaterializeRequest,
  ConnectedServiceRunReleaseRequest,
  ConnectedServiceRunGenerationCurrentRequest,
  ConnectedServiceRunMaterializeSuccessResponse,
  ConnectedServiceRunTeamPoolResponse,
} from './connectedServices/runs/materializeContract';
import type {
  PersistedTakeoverAdmissionPhase,
  TakeoverAdmissionMode,
} from './spawn/persistedTakeoverAdmission';
import { isNetworkConnectionErrorCode } from '@/api/client/classifyServerEndpointError';
import { DAEMON_CONTROL_NOT_SENT_NO_DAEMON, daemonPost, isDaemonControlConnectionLost, resolveDaemonControlState, resolveDaemonPingTimeoutMs, type DaemonControlRequestOptions } from './controlHttp';
export type { DaemonControlRequestOptions } from './controlHttp';
import {
  createPublishedDaemonOwnerObservation,
  inspectDaemonRunningStateAndCleanupStaleState,
  type PublishedDaemonOwnerObservation,
} from './controlClientCore';
export {
  checkIfDaemonRunningAndCleanupStaleState,
  cleanupDaemonState,
  DaemonStopIncompleteError,
  forceStopKnownDaemonPid,
  inspectDaemonRunningStateAndCleanupStaleState,
  isDaemonStopIncompleteError,
  restartDaemonHttp,
  stopDaemon,
  stopDaemonHttp,
  stopPublishedDaemonWithSessions,
  type DaemonRunningInspection,
  type DaemonStopIncompleteReason,
  type DaemonStopResult,
  type PublishedDaemonOwnerObservation,
} from './controlClientCore';
import type { EnsureSkillSessionDirInput, EnsureSkillSessionDirResult } from '@/prompts/skills/store/skillStore';
import type { RecordSkillUseInput } from '@/prompts/skills/store/skillUsage';

export async function requestDaemonSignedRootActionExecution(
  ...args: Parameters<typeof import('./externalActions/signedRootActionClient').requestDaemonSignedRootActionExecution>
): ReturnType<typeof import('./externalActions/signedRootActionClient').requestDaemonSignedRootActionExecution> {
  return await (await import('./externalActions/signedRootActionClient')).requestDaemonSignedRootActionExecution(...args);
}

export async function controlDaemonPluginDevelopment(
  ...args: Parameters<typeof import('@/plugins/daemon/controlClient').controlDaemonPluginDevelopment>
): ReturnType<typeof import('@/plugins/daemon/controlClient').controlDaemonPluginDevelopment> {
  return await (await import('@/plugins/daemon/controlClient')).controlDaemonPluginDevelopment(...args);
}

export async function decideDaemonPluginChange(
  ...args: Parameters<typeof import('@/plugins/daemon/controlClient').decideDaemonPluginChange>
): ReturnType<typeof import('@/plugins/daemon/controlClient').decideDaemonPluginChange> {
  return await (await import('@/plugins/daemon/controlClient')).decideDaemonPluginChange(...args);
}

export async function listDaemonPluginChanges(
  ...args: Parameters<typeof import('@/plugins/daemon/controlClient').listDaemonPluginChanges>
): ReturnType<typeof import('@/plugins/daemon/controlClient').listDaemonPluginChanges> {
  return await (await import('@/plugins/daemon/controlClient')).listDaemonPluginChanges(...args);
}

export async function parseDaemonPluginChangeListResult(
  ...args: Parameters<typeof import('@/plugins/daemon/controlClient').parseDaemonPluginChangeListResult>
): ReturnType<typeof import('@/plugins/daemon/controlClient').parseDaemonPluginChangeListResult> {
  return await (await import('@/plugins/daemon/controlClient')).parseDaemonPluginChangeListResult(...args);
}

export async function readDaemonPluginCatalog(
  ...args: Parameters<typeof import('@/plugins/daemon/controlClient').readDaemonPluginCatalog>
): ReturnType<typeof import('@/plugins/daemon/controlClient').readDaemonPluginCatalog> {
  return await (await import('@/plugins/daemon/controlClient')).readDaemonPluginCatalog(...args);
}

export async function readDaemonPluginChangeStatus(
  ...args: Parameters<typeof import('@/plugins/daemon/controlClient').readDaemonPluginChangeStatus>
): ReturnType<typeof import('@/plugins/daemon/controlClient').readDaemonPluginChangeStatus> {
  return await (await import('@/plugins/daemon/controlClient')).readDaemonPluginChangeStatus(...args);
}

export async function requestDaemonPluginActionExecution(
  ...args: Parameters<typeof import('@/plugins/daemon/controlClient').requestDaemonPluginActionExecution>
): ReturnType<typeof import('@/plugins/daemon/controlClient').requestDaemonPluginActionExecution> {
  return await (await import('@/plugins/daemon/controlClient')).requestDaemonPluginActionExecution(...args);
}

export async function requestDaemonPluginChange(
  ...args: Parameters<typeof import('@/plugins/daemon/controlClient').requestDaemonPluginChange>
): ReturnType<typeof import('@/plugins/daemon/controlClient').requestDaemonPluginChange> {
  return await (await import('@/plugins/daemon/controlClient')).requestDaemonPluginChange(...args);
}

export async function previewDaemonPluginInstall(
  ...args: Parameters<typeof import('@/plugins/daemon/controlClient').previewDaemonPluginInstall>
): ReturnType<typeof import('@/plugins/daemon/controlClient').previewDaemonPluginInstall> {
  return await (await import('@/plugins/daemon/controlClient')).previewDaemonPluginInstall(...args);
}

export async function recordDaemonSkillUse(input: RecordSkillUseInput, options: DaemonControlRequestOptions = {}): Promise<void> {
  const {
    SKILL_USAGE_PATH,
    RecordSkillUseInputSchema,
    RecordSkillUseResultSchema,
  } = await import('@/prompts/skills/store/controlRoutes');
  const { serverId, ...account } = input.account;
  // Keep the existing request body readable by a daemon running older code.
  const response = RecordSkillUseResultSchema.safeParse(await daemonPost(SKILL_USAGE_PATH, RecordSkillUseInputSchema.parse({ ...input, account }), {
    ...options, mutation: true, homeProfileId: serverId,
  }));
  if (!response.success) throw Object.assign(new Error('Skill usage recording is unavailable'), { code: 'skills_unavailable' });
}

export async function ensureSkillSessionDirHttp(input: EnsureSkillSessionDirInput,
  options: DaemonControlRequestOptions = {}, startupIdentity?: Readonly<{ pid: number; metadata: unknown }>): Promise<EnsureSkillSessionDirResult> {
  const [
    { SKILL_SESSION_DIR_PATH, SkillSessionStartupIdentitySchema, SkillSessionDirUnavailableSchema },
    { EnsureSkillSessionDirResultSchema },
  ] = await Promise.all([
    import('@/prompts/skills/store/controlRoutes'),
    import('@/prompts/skills/store/skillStore'),
  ]);
  // The store queue belongs to this request's lifetime; the caller may still supply its own deadline.
  const raw: unknown = await daemonPost(SKILL_SESSION_DIR_PATH, {
    ...input, ...(startupIdentity ? { startupIdentity: SkillSessionStartupIdentitySchema.parse(startupIdentity) } : {}),
  }, {
    timeoutMs: null, ...options, mutation: true,
  });
  const response = EnsureSkillSessionDirResultSchema.safeParse(raw);
  if (!response.success) {
    const refusal = SkillSessionDirUnavailableSchema.safeParse(raw && typeof raw === 'object' && 'response' in raw ? raw.response : raw);
    const code = refusal.success ? refusal.data.cause
      : raw && typeof raw === 'object' && 'errorCode' in raw && typeof raw.errorCode === 'string'
        ? raw.errorCode : 'skill_materialization_response_invalid';
    throw Object.assign(new Error('Skill delivery is unavailable'), { code });
  }
  return response.data;
}

/** Release the exact detached Run's private skill folder after its native lease ends. */
export async function releaseSkillSessionDirsHttp(ownerKey: string, options: DaemonControlRequestOptions = {}): Promise<void> {
  const {
    SKILL_SESSION_DIR_RELEASE_PATH,
    ReleaseSkillSessionDirInputSchema,
    ReleaseSkillSessionDirResultSchema,
    SkillSessionDirUnavailableSchema,
  } = await import('@/prompts/skills/store/controlRoutes');
  const raw: unknown = await daemonPost(SKILL_SESSION_DIR_RELEASE_PATH,
    ReleaseSkillSessionDirInputSchema.parse({ ownerKey }), { ...options, timeoutMs: null, mutation: true });
  if (ReleaseSkillSessionDirResultSchema.safeParse(raw).success) return;
  const refusal = SkillSessionDirUnavailableSchema.safeParse(raw && typeof raw === 'object' && 'response' in raw ? raw.response : raw);
  const code = refusal.success ? refusal.data.cause
    : raw && typeof raw === 'object' && 'errorCode' in raw && typeof raw.errorCode === 'string'
      ? raw.errorCode : 'skill_release_response_invalid';
  throw Object.assign(new Error('Skill folder release is unavailable'), { code });
}

export type DaemonExecutionRunWorker = Readonly<{ runId: string; sessionId: string | null }>;

async function sendDaemonExecutionRunAdmission(
  body: import('./lifecycle/admissionDrain').ExecutionRunDaemonWorkerEvent | Record<string, never>,
  options: DaemonControlRequestOptions,
): Promise<void> {
  const { EXECUTION_RUN_ADMISSION_PATH, ExecutionRunDaemonAdmissionResponseSchema } = await import('./lifecycle/admissionDrain');
  const response = ExecutionRunDaemonAdmissionResponseSchema.safeParse(await daemonPost(EXECUTION_RUN_ADMISSION_PATH, {}, {
    ...options, authScope: 'connected-service-run-materialize',
  }));
  if (!response.success) throw Object.assign(new Error('Daemon admission is unavailable'), { code: 'daemon_admission_unavailable' });
  if (response.data.admitted) return;
  if ('wait' in response.data) {
    const { wait } = response.data;
    const reason = wait.blockers[0].reason;
    throw createActionExecuteFailureError({ ok: false, errorCode: reason, error: reason, details: { machinePoolCapacityWait: wait } });
  }
  throw Object.assign(new Error(response.data.reason), { code: response.data.reason });
}

/** Ask the daemon's current admission owner; no state is copied into the Session host. */
export async function admitDaemonExecutionRunStart(options: DaemonControlRequestOptions = {}, worker?: DaemonExecutionRunWorker & {
  poolWorkerStart?: MachinePoolWorkerStartV1;
}): Promise<void> {
  return await sendDaemonExecutionRunAdmission(worker ? { ...worker, event: 'start', runnerPid: process.pid } : {}, options);
}

export async function settleDaemonExecutionRunStart(worker: DaemonExecutionRunWorker): Promise<void> {
  return await sendDaemonExecutionRunAdmission({ ...worker, event: 'settled', runnerPid: process.pid }, {});
}
const EXECUTION_RUN_CS_MATERIALIZE_TIMEOUT_ENV_KEY = 'HAPPIER_EXECUTION_RUN_CS_MATERIALIZE_TIMEOUT_MS';

function serializeSpawnDaemonSessionRequestForLocalControl(
  request: SpawnDaemonSessionRequest,
): Record<string, unknown> {
  const backendTarget = request.backendTarget;
  if (
    backendTarget?.kind === 'backend'
    && backendTarget.sourceKind === 'built_in'
    && !backendTarget.configuredBackendId
  ) {
    return {
      ...request,
      backendTarget: {
        kind: 'builtInAgent',
        agentId: backendTarget.backendId,
      },
    };
  }
  return request as unknown as Record<string, unknown>;
}

export function resolveExecutionRunConnectedServiceMaterializeTimeoutMs(
  env: NodeJS.ProcessEnv = sessionProcessEnvironment(),
): number | null {
  // Root writers wait for their live predecessor; elapsed time does not revoke
  // their authority. Only an explicitly configured caller deadline bounds this phase.
  const raw = env[EXECUTION_RUN_CS_MATERIALIZE_TIMEOUT_ENV_KEY]?.trim();
  const parsed = raw ? Number(raw) : Number.NaN;
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export async function notifyDaemonSessionStarted(
  sessionId: string,
  metadata: Metadata,
  options: DaemonControlRequestOptions & Readonly<{
    sessionCreationOutcome?: SessionCreationOutcome;
    trackingKey?: string;
    persistedTakeoverAdmission?: Readonly<{
      mode: TakeoverAdmissionMode;
      operationId: string;
      attemptId: string;
      phase: PersistedTakeoverAdmissionPhase;
      publisherPrecondition: SessionMetadataPublisherPreconditionV1;
    }>;
  }> = {},
): Promise<Readonly<{
  status?: 'ok';
  error?: string;
  errorCode?: string;
  response?: unknown;
  httpStatus?: number;
  transportErrorCode?: string;
}>> {
  const {
    sessionCreationOutcome,
    trackingKey,
    persistedTakeoverAdmission,
    ...requestOptions
  } = options;
  return await daemonPost('/session-started', {
    sessionId,
    metadata,
    ...(sessionCreationOutcome ? { sessionCreationOutcome } : {}),
    ...(trackingKey ? { trackingKey } : {}),
    ...(persistedTakeoverAdmission ? { persistedTakeoverAdmission } : {}),
  }, { ...requestOptions, includeFailureDiagnostics: true });
}

/**
 * Reports a terminal pre-Session startup failure over the same authenticated
 * callback as a successful Session report. No Session identity or metadata is
 * available (or fabricated) on this branch.
 */
export async function notifyDaemonSessionStartupFailure(
  input: Readonly<{
    spawnNonce: string;
    errorDetail: import('@happier-dev/protocol').SessionCreationTerminalSpawnErrorDetail;
  }>,
  options: DaemonControlRequestOptions = {},
): Promise<Readonly<{
  status?: 'ok';
  error?: string;
  errorCode?: string;
  response?: unknown;
}>> {
  const spawnNonce = input.spawnNonce.trim();
  if (!spawnNonce) {
    return { error: 'Session startup failure correlation is unavailable' };
  }
  return await daemonPost('/session-started', {
    result: 'failure',
    spawnNonce,
    errorDetail: input.errorDetail,
  }, options);
}

export async function continueDaemonPrivateActionInputs(
  continuation: import('@happier-dev/protocol/approvals/privateSecretContinuationV1').PrivateActionInputContinuationV1,
  options: DaemonControlRequestOptions = {},
): Promise<ActionExecuteResult> {
  const [
    { PRIVATE_ACTION_INPUT_CONTINUE_PATH },
    { ActionExecuteResultSchema },
  ] = await Promise.all([
    import('./externalActions/signedRootActionControl'),
    import('@happier-dev/protocol/actions/actionExecutionResult'),
  ]);
  const response: unknown = await daemonPost(PRIVATE_ACTION_INPUT_CONTINUE_PATH, continuation, {
    ...options, timeoutMs: null, mutation: true, includeFailureDiagnostics: true,
  });
  const parsed = ActionExecuteResultSchema.safeParse(response);
  if (parsed.success) return parsed.data;
  const responseCode = response && typeof response === 'object' && 'errorCode' in response ? response.errorCode : null;
  const code = options.signal?.aborted ? 'cancelled' : responseCode === 'daemon_unavailable' ? 'target_unavailable'
    : 'approval_execution_outcome_unknown';
  return { ok: false, errorCode: code, error: code };
}

export async function requestDaemonSessionConnectedServiceAuthSwitch(
  body: Readonly<{
    sessionId: string;
    agentId: string;
    bindings: ConnectedServiceBindingsV2;
    rematerializeServiceId?: ConnectedAccountServiceKey;
    expectedGroupGenerationByServiceId?: Readonly<Record<string, number>>;
    accountSettingsVersionHint?: number;
    teamCredentialBindings?: import('@happier-dev/protocol/teams').SessionTeamCredentialBindingIntentListV1;
    previousTeamCredentialBindings?: import('@happier-dev/protocol/teams').SessionTeamCredentialBindingIntentListV1;
    teamVisibilityGrantConsent?: Readonly<{ teamId: string }>;
  }>,
  options: DaemonControlRequestOptions = {},
): Promise<unknown> {
  const result = await daemonPost('/connected-service-auth/session/switch', {
    sessionId: body.sessionId,
    agentId: body.agentId,
    bindings: body.bindings,
    ...(body.rematerializeServiceId === undefined
      ? {}
      : { rematerializeServiceId: body.rematerializeServiceId }),
    ...(body.expectedGroupGenerationByServiceId === undefined
      ? {}
      : { expectedGroupGenerationByServiceId: body.expectedGroupGenerationByServiceId }),
    ...(body.teamCredentialBindings === undefined
      ? {}
      : { teamCredentialBindings: body.teamCredentialBindings }),
    ...(body.previousTeamCredentialBindings === undefined
      ? {}
      : { previousTeamCredentialBindings: body.previousTeamCredentialBindings }),
    ...(body.teamVisibilityGrantConsent === undefined
      ? {}
      : { teamVisibilityGrantConsent: body.teamVisibilityGrantConsent }),
    ...(body.accountSettingsVersionHint === undefined
      ? {}
      : { accountSettingsVersionHint: body.accountSettingsVersionHint }),
  }, {
    // A queued switch settles at the real turn boundary or user cancellation.
    timeoutMs: null,
    ...options,
  });
  await throwIfDaemonAdmissionRefused(result);
  if (result?.error) {
    const message = String(result.error);
    if (typeof result.errorCode === 'string') {
      const { RpcError } = await import('@happier-dev/protocol/rpc/errors');
      throw new RpcError(message, result.errorCode);
    }
    throw new Error(message);
  }
  return (result as { result?: unknown } | null)?.result;
}

export async function requestDaemonSessionConnectedServiceRuntimeAuthRefresh(
  body: Readonly<{
    sessionId: string;
    serviceId: string;
    refreshAttemptId: string;
    selection: unknown;
    planType?: string | null;
    failingAccessTokenFingerprint?: string | null;
    expectedCredentialRevision: string;
    reason?: string | null;
  }>,
  options: DaemonControlRequestOptions = {},
): Promise<ConnectedServiceDaemonAuthBridgeRefreshResult> {
  const result = await daemonPost('/connected-service-auth/session/refresh-runtime-auth', {
    sessionId: body.sessionId,
    serviceId: body.serviceId,
    refreshAttemptId: body.refreshAttemptId,
    selection: body.selection,
    ...(body.planType === undefined ? {} : { planType: body.planType }),
    ...(body.failingAccessTokenFingerprint === undefined
      ? {}
      : { failingAccessTokenFingerprint: body.failingAccessTokenFingerprint }),
    expectedCredentialRevision: body.expectedCredentialRevision,
    ...(body.reason === undefined ? {} : { reason: body.reason }),
  }, options);
  return await normalizeDaemonRuntimeAuthRefreshResponse(result, body.refreshAttemptId);
}

async function normalizeDaemonRuntimeAuthRefreshResponse(
  value: unknown,
  refreshAttemptId: string,
): Promise<ConnectedServiceDaemonAuthBridgeRefreshResult> {
  await throwIfDaemonAdmissionRefused(value);
  const result = value && typeof value === 'object' ? value as Record<string, unknown> : null;
  if (result?.error || result?.errorCode) {
    if (result.errorCode === 'timeout' || (!result.errorCode && typeof result.error === 'string' && /abort|timed?\s*out|timeout/iu.test(result.error))) {
      return {
        status: 'pending',
        refreshAttemptId,
      };
    }
    throw new Error(String(result.errorCode ?? result.error));
  }
  const { ConnectedServiceDaemonAuthBridgeRefreshResultSchema } = await import('./connectedServices/sessionRuntimeAuthRefresh');
  const parsed = ConnectedServiceDaemonAuthBridgeRefreshResultSchema.safeParse(result?.result);
  if (!parsed.success) return { status: 'failed', reason: 'runtime_auth_refresh_invalid_bridge_result' };
  if (parsed.data.status === 'pending' && parsed.data.refreshAttemptId !== refreshAttemptId) {
    return { status: 'failed', reason: 'runtime_auth_refresh_attempt_mismatch' };
  }
  return parsed.data;
}

export type ScopedRuntimeAuthUsageLimitWaitControlRequest = Readonly<{
  operation: 'check' | 'cancel';
  sessionId: string;
  attemptId: string;
  resumePromptMode?: SessionUsageLimitRecoveryResumePromptModeV1;
}>;

export async function controlDaemonScopedRuntimeAuthUsageLimitWait(
  request: ScopedRuntimeAuthUsageLimitWaitControlRequest,
  options: DaemonControlRequestOptions = {},
): Promise<unknown> {
  const response = await daemonPost('/connected-service-usage-limit/scoped-wait-control', request, {
    timeoutMs: null, includeFailureDiagnostics: true, ...options,
  });
  if (response?.ok === true) return response.result;
  return { ok: false, errorCode: response?.errorCode ?? 'session_usage_limit_recovery_control_target_machine_unavailable' };
}

export async function notifyDaemonConnectedServiceRuntimeAuthFailure(
  body: Readonly<{
    reportId: string;
    sessionId: string;
    switchesThisTurn?: number;
    usageLimitRecoveryPreference?: UsageLimitRecoveryAdmissionV1;
    resumePromptMode?: SessionUsageLimitRecoveryResumePromptModeV1;
    classification?: unknown;
    modelSourceFailure?: Readonly<{ runtimeIssueFingerprint: string; turnId?: string }>;
    requestedSwitch?: true;
    usageLimitContinuation?: true;
    inputLocalId?: string;
    failedTurnId?: string;
  }>,
  options: DaemonControlRequestOptions = {},
): Promise<{ error?: string } | any> {
  const path = '/connected-service-runtime-auth/failure';
  const report = {
    reportId: body.reportId,
    sessionId: body.sessionId,
    switchesThisTurn: body.switchesThisTurn ?? 0,
    ...(body.usageLimitRecoveryPreference ? { usageLimitRecoveryPreference: body.usageLimitRecoveryPreference } : {}),
    ...(body.resumePromptMode ? { resumePromptMode: body.resumePromptMode } : {}),
    ...(body.requestedSwitch ? { requestedSwitch: true } : {}),
    ...(body.usageLimitContinuation ? { usageLimitContinuation: true } : {}),
    ...(body.inputLocalId ? { inputLocalId: body.inputLocalId } : {}),
    ...(body.modelSourceFailure ? { modelSourceFailure: body.modelSourceFailure } : {}),
    ...(body.failedTurnId ? { failedTurnId: body.failedTurnId } : {}),
    ...(body.classification ? { classification: body.classification } : {}),
  };
  if (body.requestedSwitch) return await daemonPost(path, report, options);
  return await postRuntimeAuthFailureFromRetainedRunner(path, report, options, body.sessionId);
}

async function postRuntimeAuthFailureFromRetainedRunner(
  path: string,
  report: unknown,
  options: NonNullable<Parameters<typeof daemonPost>[2]>,
  sessionId?: string,
  hasStreamedResult?: () => boolean,
): ReturnType<typeof daemonPost> {
  const { signal } = options;
  if (!signal || options.target) return await daemonPost(path, report, options);
  const { prepareRunnerRuntimeAuthReportReplacement } = await import('@/agent/runtime/session/process/agentRuntimeDaemonServiceAuthorityClient');
  const waitForReplacement = await prepareRunnerRuntimeAuthReportReplacement(signal, sessionId);
  if (!waitForReplacement) return await daemonPost(path, report, options);

  let target = await resolveDaemonControlState();
  let askedAgain = false;
  for (;;) {
    const result = await daemonPost(path, report, { ...options, target, includeFailureDiagnostics: true });
    const connectionLost = isDaemonControlConnectionLost(result.transportErrorCode);
    // A running daemon can also refuse a report. Only one that is going away has a successor.
    const daemonLeaving = !target || connectionLost || result.errorCode === 'daemon_shutting_down'
      || (result.httpStatus === 503 && result.response?.reason === 'runtime_recovery_unavailable')
      || (result.result?.status === 'daemon_lifecycle_unavailable' && result.result.reason === 'recovery_deferred_shutdown');
    if (!daemonLeaving || signal.aborted || hasStreamedResult?.()) return result;
    if (connectionLost && !askedAgain) {
      // One connection can drop while its daemon keeps running.
      askedAgain = true;
      continue;
    }
    const replacement = await waitForReplacement(target);
    if (!replacement) return result;
    target = replacement;
    askedAgain = false;
  }
}

export async function notifyDaemonConnectedServiceTurnLifecycle(
  body: ConnectedServiceTurnLifecycleRequestBody,
  options: DaemonControlRequestOptions = {},
): Promise<ConnectedServiceTurnLifecycleResult | { error?: string }> {
  const response = await daemonPost('/connected-service-turn-lifecycle', {
    sessionId: body.sessionId,
    ...(body.turnId ? { turnId: body.turnId } : {}),
    ...(body.inputLocalId ? { inputLocalId: body.inputLocalId } : {}),
    event: body.event,
    ...(body.stopRequestedAtMs !== undefined ? { stopRequestedAtMs: body.stopRequestedAtMs } : {}),
    ...(body.terminalStatus ? { terminalStatus: body.terminalStatus } : {}),
    ...(body.providerAnswered ? { providerAnswered: true } : {}),
    ...(body.nativeSignInRefused ? { nativeSignInRefused: true } : {}),
    ...(body.connectedServiceSelectionsEnvRaw
      ? { connectedServiceSelectionsEnvRaw: body.connectedServiceSelectionsEnvRaw }
      : {}),
    ...(body.requestedAction
      ? { requestedAction: body.requestedAction }
      : {}),
    ...(body.activeTurnId !== undefined
      ? { activeTurnId: body.activeTurnId }
      : {}),
  }, options);
  if (
    response
    && typeof response === 'object'
    && response.ok === true
    && Object.prototype.hasOwnProperty.call(response, 'result')
  ) {
    return response.result;
  }
  return response;
}

/** Records this runner's held primary Agent with the daemon (Session marker owner). */
export async function notifyDaemonSessionHolder(body: Readonly<{
  sessionId: string;
  runnerPid: number;
  heldAgentsV1: readonly Readonly<{ role: 'primary'; socketPath: string; holderPid: number; agentPid: number; relaySocketPath?: string }>[];
}>): Promise<boolean> {
  const response: unknown = await daemonPost('/session-holder', body);
  return typeof response === 'object' && response !== null && (response as { ok?: unknown }).ok === true;
}

/**
 * Activity change with the runner transport owner's optional provider-input availability fact.
 * `liveWork` carries the runner's current live work; without it the daemon rereads that runner.
 */
export async function notifyDaemonSessionFirstWorkerTurn(sessionId: string): Promise<void> {
  const response: unknown = await daemonPost('/session-activity-changed', { sessionId, firstWorkerTurnBy: process.pid });
  const { SessionActivityChangedResponseSchema } = await import('./sessions/sessionActivityChangedContract');
  if (!SessionActivityChangedResponseSchema.safeParse(response).success) {
    throw new Error('session_activity_notification_unavailable');
  }
}

export async function notifyDaemonSessionActivityChanged(sessionId: string | null, followOccurrence?: SessionFollowOccurrenceNotification,
  executionRunId?: string, providerInputAdmissionReady?: boolean, liveWork?: PushedSessionLiveWork,
  options: DaemonControlRequestOptions & Readonly<{ executionAuthorizationToken?: string }> = {}): Promise<SessionActivityChangedResult> {
  const { executionAuthorizationToken, ...requestOptions } = options;
  const response: unknown = await daemonPost('/session-activity-changed', { sessionId, ...(followOccurrence ? { followOccurrence } : {}),
    ...(executionRunId ? { executionRunId } : {}), ...(providerInputAdmissionReady === undefined ? {} : { providerInputAdmissionReady }),
    ...(liveWork ? { liveWork } : {}), ...(executionAuthorizationToken ? { executionAuthorizationToken } : {}) }, requestOptions);
  const { SessionActivityChangedResponseSchema } = await import('./sessions/sessionActivityChangedContract');
  const parsed = SessionActivityChangedResponseSchema.safeParse(response);
  if (!parsed.success || (parsed.data.personalFollow && parsed.data.personalFollow.sourceSessionId !== sessionId)) {
    throw new Error('session_activity_notification_unavailable');
  }
  return parsed.data.personalFollow ? { personalFollow: parsed.data.personalFollow } : {};
}

/** Best-effort ownership-preserving handoff over the authenticated loopback control channel. */
export async function notifyDaemonMemoryCommittedRows(body: Readonly<{
  sessionId: string; accountId: string; serverId: string; hostPid: number;
  rows: readonly import('@/session/replay/decryptTranscriptRows').DecryptedTranscriptRow[];
}>): Promise<void> {
  await daemonPost('/memory/session-committed-rows', body);
}

export async function notifyDaemonConnectedServiceQuotaRecoveryCreditConsume(
  body: Readonly<{
    serviceId: ConnectedAccountServiceKey;
    profileId: string;
    idempotencyKey: string;
    providerCreditId?: string;
  }>,
  options: DaemonControlRequestOptions = {},
): Promise<unknown> {
  return await daemonPost('/connected-service-quota-recovery-credit/consume', {
    serviceId: body.serviceId,
    profileId: body.profileId,
    idempotencyKey: body.idempotencyKey,
    ...(body.providerCreditId ? { providerCreditId: body.providerCreditId } : {}),
  }, { timeoutMs: null, ...options, mutation: true });
}

export async function notifyDaemonProviderAccountUsageSnapshot(
  body: Readonly<{
    sessionId: string;
    snapshot: ProviderAccountUsageSnapshotV1;
    source?: ConnectedServiceUsageSourceV1 | null;
    deriveCredentialFingerprintFromSource?: true;
    credentialFingerprint?: string | null;
    sourceProviderAccountId?: string;
    policyDisposition?: 'evidence_only';
    ordinaryUsageAllowed?: boolean;
  }>,
  options: DaemonControlRequestOptions = {},
): Promise<{ error?: string } | any> {
  return await daemonPost('/provider-account-usage-snapshot', {
    sessionId: body.sessionId,
    snapshot: body.snapshot,
    ...(body.source ? { source: body.source } : {}),
    ...(body.deriveCredentialFingerprintFromSource
      ? { deriveCredentialFingerprintFromSource: true as const }
      : {}),
    ...(body.credentialFingerprint !== undefined ? { credentialFingerprint: body.credentialFingerprint } : {}),
    ...(body.sourceProviderAccountId ? { sourceProviderAccountId: body.sourceProviderAccountId } : {}),
    ...(body.policyDisposition ? { policyDisposition: body.policyDisposition } : {}),
    ...(body.ordinaryUsageAllowed === undefined ? {} : { ordinaryUsageAllowed: body.ordinaryUsageAllowed }),
  }, options);
}

export async function notifyDaemonProviderAccountUsageAdoption(
  body: Readonly<{
    sessionId: string;
    adoption: ProviderAccountUsageAdoptionV1;
  }>,
  options: DaemonControlRequestOptions = {},
): Promise<{ error?: string } | any> {
  return await daemonPost('/provider-account-usage-adoption', {
    sessionId: body.sessionId,
    adoption: body.adoption,
  }, options);
}

export async function stopDaemonSession(
  sessionId: string,
  options: DaemonControlRequestOptions & { stopIntent?: SessionStopIntent; stoppedByPerson?: true } = {},
): Promise<StopSessionResult | typeof DAEMON_CONTROL_NOT_SENT_NO_DAEMON> {
  const { StopSessionResultSchema } = await import('./sessions/stopSessionContract');
  const { stopIntent, stoppedByPerson, ...requestOptions } = options;
  const result: unknown = await daemonPost('/stop-session', {
    sessionId,
    ...(stoppedByPerson && stopIntent !== 'lifecycle_control'
      ? { stoppedByPerson } : { stopIntent: 'lifecycle_control' }),
  }, {
    ...requestOptions,
    ...(stoppedByPerson && stopIntent !== 'lifecycle_control' ? { allowLocalSessionControl: true } : {}),
    reportNoDaemonBeforeDispatch: true,
  });
  if (result === DAEMON_CONTROL_NOT_SENT_NO_DAEMON) return DAEMON_CONTROL_NOT_SENT_NO_DAEMON;
  return StopSessionResultSchema.parse(result);
}

export async function spawnDaemonSession(request: SpawnDaemonSessionRequest): Promise<any>;
export async function spawnDaemonSession(directory: string, sessionId?: string): Promise<any>;
export async function spawnDaemonSession(
  requestOrDirectory: SpawnDaemonSessionRequest | string,
  sessionId?: string,
): Promise<any> {
  const request = typeof requestOrDirectory === 'string'
    ? { directory: requestOrDirectory, ...(sessionId ? { sessionId } : {}) }
    : requestOrDirectory;
  const result = await daemonPost('/spawn-session', serializeSpawnDaemonSessionRequestForLocalControl(request));
  return result;
}

export type DaemonSpawnSessionResolveStatus = SpawnSessionNonceResolution;

export async function resolveDaemonSpawnSessionByNonce(
  spawnNonce: string,
  timeoutOrOptions?: number | DaemonControlRequestOptions,
): Promise<DaemonSpawnSessionResolveStatus> {
  const normalizedSpawnNonce = spawnNonce.trim();
  if (!normalizedSpawnNonce) {
    return { status: 'not_found' };
  }
  const options = typeof timeoutOrOptions === 'number' ? { timeoutMs: timeoutOrOptions } : timeoutOrOptions;
  const timeoutMs = options?.timeoutMs;
  const result = await daemonPost('/spawn-session/resolve', {
    spawnNonce: normalizedSpawnNonce,
    ...(typeof timeoutMs === 'number' ? { timeoutMs } : {}),
  }, {
    ...options,
    // The resolve owner, and the caller's containing wait, own this deadline.
    // The generic control HTTP timeout must not shorten a valid nonce wait.
    ...(typeof timeoutMs === 'number' ? { timeoutMs: null } : {}),
  });
  if (result && typeof result === 'object' && typeof (result as { status?: unknown }).status === 'string') {
    const { normalizeSpawnSessionNonceResolution } = await import('@happier-dev/protocol/sessions/spawnSessionNonce');
    return normalizeSpawnSessionNonceResolution(result);
  }

  const errorMessage = typeof (result as { error?: unknown } | null)?.error === 'string'
    ? (result as { error: string }).error
    : '';
  if (errorMessage.includes('/spawn-session/resolve') && errorMessage.includes('HTTP 404')) {
    return { status: 'unsupported' };
  }
  if (errorMessage) throw new Error(errorMessage);

  return { status: 'not_found' };
}

export type DaemonSessionRunnerRestartMode = SessionRunnerRestartModeV1;
export type RestartAllDaemonSessionRunnersRequest = RestartAllSessionRunnersRequestV1;
export type RestartAllDaemonSessionRunnersResult = RestartAllSessionRunnersResultV1;

async function requestDaemonSessionRunnerRestartOperation(
  path: '/session-runners/restart' | '/session-runners/restart-confirmed-background' | '/session-runners/restart-v2',
  request: RestartSessionRunnerRequestV1 | RestartSessionRunnerRequestV2,
  options: DaemonControlRequestOptions,
): Promise<RestartSessionRunnerResultV1> {
  const [
    { RestartSessionRunnerRequestV1Schema, RestartSessionRunnerResultV1Schema },
    { RestartSessionRunnerRequestV2Schema, RestartSessionRunnerConfirmedBackgroundRequestSchema },
  ] = await Promise.all([
    import('@happier-dev/protocol/sessions/control/sessionRunnerRestartV1'),
    import('@happier-dev/protocol/sessions/control/sessionRunnerRestartV2'),
  ]);
  const body = path === '/session-runners/restart-confirmed-background'
    ? RestartSessionRunnerConfirmedBackgroundRequestSchema.parse(request)
    : path === '/session-runners/restart-v2'
      ? RestartSessionRunnerRequestV2Schema.parse(request)
      : RestartSessionRunnerRequestV1Schema.parse(request);
  // The canonical retirement and respawn lifecycle owns completion; caller cancellation remains live.
  const result = await daemonPost(path, body, { timeoutMs: null, ...options });
  await throwIfDaemonAdmissionRefused(result);
  if (result?.error) throw new Error(String(result.error));
  const parsed = RestartSessionRunnerResultV1Schema.safeParse(result);
  if (!parsed.success) throw new Error('Invalid daemon session runner restart response');
  return parsed.data;
}

export async function requestDaemonSessionRunnerRestart(
  request: RestartSessionRunnerRequestV1,
  options: DaemonControlRequestOptions = {},
): Promise<RestartSessionRunnerResultV1> {
  return await requestDaemonSessionRunnerRestartOperation('/session-runners/restart', request, options);
}

export async function requestDaemonSessionRunnerRestartConfirmedBackground(
  request: RestartSessionRunnerRequestV1 | RestartSessionRunnerRequestV2,
  options: DaemonControlRequestOptions = {},
): Promise<RestartSessionRunnerResultV1> {
  return await requestDaemonSessionRunnerRestartOperation('/session-runners/restart-confirmed-background', request, options);
}

export async function requestDaemonSessionRunnerRestartV2(
  request: RestartSessionRunnerRequestV2,
  options: DaemonControlRequestOptions = {},
): Promise<RestartSessionRunnerResultV1> {
  return await requestDaemonSessionRunnerRestartOperation('/session-runners/restart-v2', request, options);
}

export async function restartAllDaemonSessionRunners(
  request: RestartAllDaemonSessionRunnersRequest,
  options: DaemonControlRequestOptions = {},
): Promise<RestartAllDaemonSessionRunnersResult> {
  const {
    RestartAllSessionRunnersRequestV1Schema,
    RestartAllSessionRunnersResultV1Schema,
  } = await import('@happier-dev/protocol/sessions/control/sessionRunnerRestartV1');
  const body = RestartAllSessionRunnersRequestV1Schema.parse(request);
  const result = await daemonPost('/session-runners/restart-all', body, {
    timeoutMs: null,
    ...options,
  });
  await throwIfDaemonAdmissionRefused(result);
  if (result?.error) {
    throw new Error(String(result.error));
  }
  const parsed = RestartAllSessionRunnersResultV1Schema.safeParse(result);
  if (!parsed.success) {
    throw new Error('Invalid daemon session runner restart-all response');
  }
  return parsed.data;
}

/** Preserve daemon lifecycle refusals before parsing operation-specific responses. */
async function throwIfDaemonAdmissionRefused(result: unknown): Promise<void> {
  if (!result || typeof result !== 'object' || !('errorCode' in result)) return;
  const { DaemonAdmissionRefusalCodeSchema } = await import('./lifecycle/admissionDrain');
  const code = DaemonAdmissionRefusalCodeSchema.safeParse(result.errorCode);
  if (!code.success) return;
  const message = 'error' in result && typeof result.error === 'string' ? result.error : code.data;
  throw Object.assign(new Error(message), { code: code.data });
}

export async function waitForForegroundHomeConnection(
  request: import('./agentRuntime/foregroundAdmissionContract').ForegroundHomeConnectionRequest,
  options: DaemonControlRequestOptions,
) {
  const { FOREGROUND_HOME_CONNECTION_PATH, ForegroundHomeConnectionSchema } =
    await import('./agentRuntime/foregroundAdmissionContract');
  const result = await daemonPost(FOREGROUND_HOME_CONNECTION_PATH, request, {
    ...options, timeoutMs: null, includeFailureDiagnostics: true,
  });
  await throwIfDaemonAdmissionRefused(result);
  return ForegroundHomeConnectionSchema.parse(result?.httpStatus ? result.response : result);
}

export async function joinDaemonForegroundAgentRuntime(
  request: ForegroundAgentRuntimeJoinRequestV1,
  options: DaemonControlRequestOptions,
): Promise<ForegroundAgentRuntimeJoinResponseV1> {
  const { FOREGROUND_AGENT_RUNTIME_JOIN_PATH, ForegroundAgentRuntimeJoinResponseV1Schema } =
    await import('./agentRuntime/foregroundAdmissionContract');
  const result = await daemonPost(FOREGROUND_AGENT_RUNTIME_JOIN_PATH, request, {
    ...options, timeoutMs: null, mutation: true, includeFailureDiagnostics: true,
  });
  await throwIfDaemonAdmissionRefused(result);
  return readForegroundAdmissionAnswer(ForegroundAgentRuntimeJoinResponseV1Schema, result);
}

/** A local routing hint. A daemon without the projection returns its ordinary ping. */
export async function readDaemonForegroundSilentHome(signal?: AbortSignal): Promise<string | undefined> {
  const { FOREGROUND_ADMISSION_HOME_OBSERVATION_ACCEPT } = await import('./agentRuntime/foregroundAdmissionContract');
  const reply: unknown = await daemonPost('/ping', {}, {
    accept: FOREGROUND_ADMISSION_HOME_OBSERVATION_ACCEPT,
    timeoutMs: resolveDaemonPingTimeoutMs(),
    signal,
  });
  return reply && typeof reply === 'object' && 'status' in reply && reply.status === 'ok'
    && 'silentHome' in reply && typeof reply.silentHome === 'string' ? reply.silentHome : undefined;
}

export async function admitDaemonForegroundAgentRuntime(
  request: ForegroundAgentRuntimeAdmissionRequestV1,
  options: DaemonControlRequestOptions = {},
): Promise<ForegroundAgentRuntimeAdmissionResponseV1> {
  const {
    FOREGROUND_AGENT_RUNTIME_ADMISSION_PATH,
    FOREGROUND_ADMISSION_HOME_OBSERVATION_ACCEPT,
    ForegroundAgentRuntimeAdmissionRequestV1Schema,
    ForegroundAgentRuntimeAdmissionResponseV1Schema,
  } = await import('./agentRuntime/foregroundAdmissionContract');
  const body = ForegroundAgentRuntimeAdmissionRequestV1Schema.parse(request);
  const defaultTimeout = body.sessionBirth && options.timeoutMs === undefined
    ? { timeoutMs: (await import('@happier-dev/protocol/sessions/creation/sessionSpawnBudget')).DEFAULT_SESSION_WEBHOOK_TIMEOUT_MS }
    : {};
  const result = await daemonPost(
    FOREGROUND_AGENT_RUNTIME_ADMISSION_PATH,
    body,
    {
      ...options,
      ...defaultTimeout,
      accept: FOREGROUND_ADMISSION_HOME_OBSERVATION_ACCEPT,
      includeFailureDiagnostics: true,
    },
  );
  await throwIfDaemonAdmissionRefused(result);
  return readForegroundAdmissionAnswer(ForegroundAgentRuntimeAdmissionResponseV1Schema, result);
}

/** One reading of the daemon's answer for admission, session options and claim: a failed request is a refusal with a sentence. */
function readForegroundAdmissionAnswer<Answer>(
  schema: Readonly<{ safeParse(value: unknown): { success: true; data: Answer } | { success: false } }>,
  result: any,
): Answer | Readonly<{ ok: false; error: SessionSpawnLaunchErrorV1 }> {
  const parsed = schema.safeParse(result?.httpStatus ? result.response : result);
  if (parsed.success) return parsed.data;
  const transportFailure = result?.transportErrorCode;
  const httpStatus = result?.httpStatus;
  if (transportFailure || httpStatus || result?.errorCode === 'daemon_unavailable') {
    const detail = transportFailure ? ` (${transportFailure})` : httpStatus ? ` (HTTP ${httpStatus})` : '';
    return {
      ok: false,
      error: {
        kind: 'launch_error',
        code: 'daemon_unavailable',
        // An older daemon answers, but doesn't know this request.
        message: httpStatus === 404
          ? `The Happier daemon that is running is too old for this. Run \`${readCliToolName()} doctor repair\`, then try again.`
          : `Could not reach foreground admission on the Happier daemon${detail}.`,
      },
    };
  }
  return {
    ok: false,
    error: {
      kind: 'launch_error',
      code: 'daemon_invalid_response',
      message: 'The Happier daemon returned an invalid foreground admission response.',
    },
  };
}

export async function commitDaemonForegroundBirth(
  request: ForegroundPendingBirthRequestV1,
  options: DaemonControlRequestOptions = {},
): Promise<BirthResult> {
  const {
    FOREGROUND_AGENT_RUNTIME_COMMIT_BIRTH_PATH,
    ForegroundPendingBirthRequestV1Schema,
    ForegroundPendingBirthResultV1Schema,
  } = await import('./agentRuntime/foregroundAdmissionContract');
  const body = ForegroundPendingBirthRequestV1Schema.parse(request);
  options.signal?.throwIfAborted();
  const result = await daemonPost(FOREGROUND_AGENT_RUNTIME_COMMIT_BIRTH_PATH, body, {
    ...options,
    authTokenOverride: body.capability,
    timeoutMs: options.timeoutMs ?? null,
    includeFailureDiagnostics: true,
    mutation: true,
  });
  options.signal?.throwIfAborted();
  await throwIfDaemonAdmissionRefused(result);
  const answer = readForegroundAdmissionAnswer(ForegroundPendingBirthResultV1Schema, result);
  return 'kind' in answer ? answer : { kind: 'refused', error: answer.error };
}

export async function claimDaemonForegroundAgentRuntime(
  request: ForegroundAgentRuntimeClaimRequestV1,
  options: DaemonControlRequestOptions = {},
): Promise<ForegroundAgentRuntimeClaimResponseV1> {
  const {
    FOREGROUND_AGENT_RUNTIME_CLAIM_PATH,
    ForegroundAgentRuntimeClaimRequestV1Schema,
    ForegroundAgentRuntimeClaimResponseV1Schema,
  } = await import('./agentRuntime/foregroundAdmissionContract');
  const body = ForegroundAgentRuntimeClaimRequestV1Schema.parse(request);
  const result = await daemonPost(
    FOREGROUND_AGENT_RUNTIME_CLAIM_PATH,
    body,
    {
      ...options,
      authTokenOverride: body.capability,
      timeoutMs:
        options.timeoutMs === undefined ? 300_000 : options.timeoutMs,
      includeFailureDiagnostics: true,
    },
  );
  await throwIfDaemonAdmissionRefused(result);
  return readForegroundAdmissionAnswer(ForegroundAgentRuntimeClaimResponseV1Schema, result);
}

export async function resolveDaemonForegroundAgentRuntimeSessionOptions(
  request: ForegroundAgentRuntimeSessionOptionsRequestV1,
  options: DaemonControlRequestOptions = {},
): Promise<ForegroundAgentRuntimeSessionOptionsResponseV1> {
  const {
    FOREGROUND_AGENT_RUNTIME_SESSION_OPTIONS_PATH,
    ForegroundAgentRuntimeSessionOptionsRequestV1Schema,
    ForegroundAgentRuntimeSessionOptionsResponseV1Schema,
  } = await import('./agentRuntime/foregroundAdmissionContract');
  const body = ForegroundAgentRuntimeSessionOptionsRequestV1Schema.parse(request);
  const result = await daemonPost(
    FOREGROUND_AGENT_RUNTIME_SESSION_OPTIONS_PATH,
    body,
    { ...options, includeFailureDiagnostics: true },
  );
  await throwIfDaemonAdmissionRefused(result);
  return readForegroundAdmissionAnswer(ForegroundAgentRuntimeSessionOptionsResponseV1Schema, result);
}

export async function releaseDaemonForegroundAgentRuntime(
  request: ForegroundAgentRuntimeReleaseRequestV1,
  options: DaemonControlRequestOptions = {},
): Promise<void> {
  const {
    FOREGROUND_AGENT_RUNTIME_RELEASE_PATH,
    ForegroundAgentRuntimeReleaseRequestV1Schema,
    ForegroundAgentRuntimeReleaseResponseV1Schema,
  } = await import('./agentRuntime/foregroundAdmissionContract');
  const body = ForegroundAgentRuntimeReleaseRequestV1Schema.parse(request);
  const result = await daemonPost(
    FOREGROUND_AGENT_RUNTIME_RELEASE_PATH,
    body,
    options,
  );
  await throwIfDaemonAdmissionRefused(result);
  ForegroundAgentRuntimeReleaseResponseV1Schema.parse(result);
}

export async function ensureDaemonSshTunnel(
  request: SshTunnelEnsureRequest,
): Promise<SshTunnelEnsureResponse | { error: string; errorCode?: string }> {
  return await daemonPost('/ssh-tunnels/ensure', request);
}

export async function listDaemonSshTunnels(): Promise<SshTunnelListResponse | { error: string; errorCode?: string }> {
  return await daemonPost('/ssh-tunnels/list');
}

export async function probeDaemonSshTunnel(
  tunnelKey: string,
): Promise<SshTunnelProbeResponse | { error: string; errorCode?: string }> {
  return await daemonPost('/ssh-tunnels/probe', { tunnelKey });
}

export async function releaseDaemonSshTunnel(
  leaseId: string,
): Promise<SshTunnelMutationResponse | { error: string; errorCode?: string }> {
  return await daemonPost('/ssh-tunnels/release', { leaseId });
}

export async function stopDaemonSshTunnel(
  tunnelKey: string,
): Promise<SshTunnelMutationResponse | { error: string; errorCode?: string }> {
  return await daemonPost('/ssh-tunnels/stop', { tunnelKey });
}

/**
 * Runner → daemon: resolve + materialize connected-service auth for an execution run
 * (RUN-scoped materialization key) and register the run PID as a runtime-registry target.
 * Uses the SCOPED run-materialize capability token (never the master control token).
 * Fail closed: callers must treat any `{ error }` / non-ok result as "do not start the run
 * with this connected selection".
 */
export async function readAppliedParentConnectedServices(
  request: ConnectedServiceAppliedParentSelectionRequest,
  options: Readonly<{ signal?: AbortSignal }> = {},
): Promise<ConnectedServiceAppliedParentSelectionResult> {
  const {
    CONNECTED_SERVICE_APPLIED_PARENT_SELECTION_PATH,
    ConnectedServiceAppliedParentSelectionResultSchema,
  } = await import('./connectedServices/runs/materializeContract');
  const response = await daemonPost(CONNECTED_SERVICE_APPLIED_PARENT_SELECTION_PATH, request, {
    authScope: 'connected-service-run-materialize',
    signal: options.signal,
  });
  const parsed = ConnectedServiceAppliedParentSelectionResultSchema.safeParse(response);
  return parsed.success ? parsed.data : { status: 'unavailable' };
}

type ExecutionRunConnectedServicesRefusal = { ok?: false; error?: string; errorCode?: string; errorMessage?: string; poolName?: string; uxDiagnostic?: ConnectedServiceUxDiagnosticV1; failureCause?: SessionRuntimeIssueV1["failureCause"] };

/** Why the daemon did not give a Run what it asked for, without secrets. */
async function readExecutionRunConnectedServicesRefusal(response: unknown, fallbackMessage: string): Promise<ExecutionRunConnectedServicesRefusal> {
  const { ConnectedServiceRunRejectedStartResultSchema } = await import('./connectedServices/runs/materializeContract');
  const { sanitizeConnectedServiceDiagnosticString } = await import('./connectedServices/runtimeAuth/sanitizeConnectedServiceDiagnosticString');
  const failure = response && typeof response === 'object' ? response as Record<string, unknown> : null;
  // HTTP failures retain the domain body under response. The materialization
  // and rejected-start owners share this typed refusal envelope.
  const refusal = ConnectedServiceRunRejectedStartResultSchema.safeParse(failure?.response ?? response);
  if (refusal.success && !refusal.data.ok) {
    return { ok: false, errorCode: refusal.data.errorCode,
      ...(refusal.data.poolName ? { poolName: refusal.data.poolName } : {}),
      ...(refusal.data.uxDiagnostic ? { uxDiagnostic: refusal.data.uxDiagnostic } : {}),
      ...(refusal.data.failureCause ? { failureCause: refusal.data.failureCause } : {}),
      ...(typeof failure?.error === 'string' ? { error: sanitizeConnectedServiceDiagnosticString(failure.error) } : {}),
      errorMessage: refusal.data.errorMessage
        ? sanitizeConnectedServiceDiagnosticString(refusal.data.errorMessage)
        : fallbackMessage,
    };
  }
  return { ok: false,
    ...(typeof failure?.errorCode === 'string' ? { errorCode: sanitizeConnectedServiceDiagnosticString(failure.errorCode) } : {}),
    ...(typeof failure?.error === 'string' ? { error: sanitizeConnectedServiceDiagnosticString(failure.error) } : {}),
    errorMessage: typeof failure?.errorMessage === 'string' ? sanitizeConnectedServiceDiagnosticString(failure.errorMessage) : fallbackMessage,
  };
}

/** Runner → daemon: the own Agent a guest's device sent for this Run of their Session. Null only when the daemon says that it holds none. */
export async function readExecutionRunBroughtAgents(
  request: Parameters<ConnectedServiceRunBroughtAgentsReader>[0], signal?: AbortSignal,
): Promise<Readonly<{ brought: ConnectedServiceRunBroughtAgents }> | ExecutionRunConnectedServicesRefusal> {
  const { CONNECTED_SERVICE_RUN_BROUGHT_AGENTS_PATH, ConnectedServiceRunBroughtAgentsAnswerSchema } =
    await import('./connectedServices/runs/materializeContract');
  const response = await daemonPost(CONNECTED_SERVICE_RUN_BROUGHT_AGENTS_PATH, request, {
    authScope: 'connected-service-run-materialize', signal });
  const answer = ConnectedServiceRunBroughtAgentsAnswerSchema.safeParse(response);
  return answer.success ? answer.data : await readExecutionRunConnectedServicesRefusal(response, 'The own Agent sent for this Run could not be read');
}

export async function requestExecutionRunConnectedServicesMaterialization(
  request: Omit<ConnectedServiceRunMaterializeRequest, 'activationId'>,
  options: Readonly<{ signal?: AbortSignal }> = {},
): Promise<
  | ConnectedServiceRunMaterializeSuccessResponse
  | ConnectedServiceRunTeamPoolResponse
  | ExecutionRunConnectedServicesRefusal
> {
  options.signal?.throwIfAborted();
  // Allocate the existing activation identity before dispatch, so a lost
  // successful response cannot take exact cleanup custody away from the runner.
  const activationId = randomUUID();
  const [
    { readDaemonState },
    {
      CONNECTED_SERVICE_RUN_MATERIALIZE_PATH,
      ConnectedServiceRunMaterializeSuccessResponseSchema,
      ConnectedServiceRunTeamPoolResponseSchema,
      ConnectedServiceRunReleaseResultSchema,
    },
  ] = await Promise.all([
    import('@/persistence'),
    import('./connectedServices/runs/materializeContract'),
  ]);
  const state = await readDaemonState();
  if (!state?.httpPort) return { ok: false, error: 'No daemon running, no state file found' };
  const target = { pid: state.pid, httpPort: state.httpPort, controlToken: state.controlToken };
  options.signal?.throwIfAborted();
  const response: unknown = await daemonPost(CONNECTED_SERVICE_RUN_MATERIALIZE_PATH, { ...request, activationId }, {
    authScope: 'connected-service-run-materialize',
    timeoutMs: resolveExecutionRunConnectedServiceMaterializeTimeoutMs(),
    target,
    signal: options.signal,
  });
  const parsed = ConnectedServiceRunMaterializeSuccessResponseSchema.safeParse(response);
  const identityMatches = parsed.success && parsed.data.result.activationId === activationId
    && parsed.data.result.registration.activationId === activationId;
  if (parsed.success && identityMatches && !options.signal?.aborted) return parsed.data;
  const teamPool = ConnectedServiceRunTeamPoolResponseSchema.safeParse(response);
  if (teamPool.success && teamPool.data.activationId === activationId && !options.signal?.aborted) return teamPool.data;

  // Keep cleanup independent of the ended observation and on the issuing daemon.
  // The canonical release owner distinguishes absence from retained cleanup failure.
  const cleanup = ConnectedServiceRunReleaseResultSchema.safeParse(await releaseExecutionRunConnectedServices({
    runId: request.runId, runnerPid: request.runnerPid, activationId,
  }, { target }));
  if (!cleanup.success || !cleanup.data.ok) {
    // An unreachable daemon or malformed reply cannot prove a cleanup failure.
    // Only the release owner's validated response can establish that fact.
    // The caller still gets why the preparation itself failed.
    const errorCode = cleanup.success && !cleanup.data.ok
      ? cleanup.data.errorCode : 'connected_service_run_cleanup_unavailable';
    const { logger } = await import('@/ui/logger');
    logger.warn('[EXECUTION RUN] Abandoned materialization cleanup did not complete', {
      runId: request.runId, activationId, errorCode,
    });
  }
  if ((parsed.success && !identityMatches) || (teamPool.success && teamPool.data.activationId !== activationId)) {
    return { ok: false, errorCode: 'connected_service_run_activation_mismatch',
      errorMessage: 'Execution-run connected-services activation did not match its request' };
  }
  return await readExecutionRunConnectedServicesRefusal(response, 'Execution-run connected-services materialization failed');
}

/**
 * Runner → daemon: release an execution run's connected-services materialization (unregister the
 * run from the canonical runtime registry, run retained cleanup). Best-effort at run end.
 */
export async function releaseExecutionRunConnectedServices(
  request: ConnectedServiceRunReleaseRequest,
  options: Pick<DaemonControlRequestOptions, 'target'> = {},
): Promise<{ ok?: boolean; released?: boolean; error?: string; errorCode?: string }> {
  const { CONNECTED_SERVICE_RUN_RELEASE_PATH } = await import('./connectedServices/runs/materializeContract');
  return await daemonPost(CONNECTED_SERVICE_RUN_RELEASE_PATH, request, {
    ...options,
    authScope: 'connected-service-run-materialize',
  });
}

export async function recoverExecutionRunConnectedServicesRejectedStart(
  request: ConnectedServiceRunRejectedStartRequest,
): Promise<ConnectedServiceRunRejectedStartResult | { ok?: false; error?: string; errorCode?: string; errorMessage?: string }> {
  const { CONNECTED_SERVICE_RUN_REJECTED_START_PATH } = await import('./connectedServices/runs/materializeContract');
  return await daemonPost(CONNECTED_SERVICE_RUN_REJECTED_START_PATH, request, {
    authScope: 'connected-service-run-materialize',
    timeoutMs: resolveExecutionRunConnectedServiceMaterializeTimeoutMs(),
  });
}

export async function completeExecutionRunConnectedServiceRuntimeTurn(request: ConnectedServiceRunReleaseRequest): Promise<void> {
  const {
    CONNECTED_SERVICE_RUN_RUNTIME_TURN_COMPLETED_PATH,
    ConnectedServiceRunRuntimeTurnCompletedResultSchema,
  } = await import('./connectedServices/runs/materializeContract');
  const response = await daemonPost(CONNECTED_SERVICE_RUN_RUNTIME_TURN_COMPLETED_PATH, request, {
    authScope: 'connected-service-run-materialize',
  });
  const parsed = ConnectedServiceRunRuntimeTurnCompletedResultSchema.safeParse(response);
  if (!parsed.success || !parsed.data.accepted) throw new Error('connected_service_run_completion_unavailable');
}

export function createAttachedExecutionRunWaitRecovery(
  sessionId: string,
): import('@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge').RetainedRunWaitRecovery {
  const request = async (operation: 'wait' | 'cancel', runId: string, signal?: AbortSignal) => {
    const { CONNECTED_SERVICE_RUN_RESTORE_WAIT_PATH, ConnectedServiceRunRestoreWaitResultSchema } =
      await import('./connectedServices/runs/materializeContract');
    const body = { operation, runId, runnerPid: process.pid, sessionId };
    const response = signal
      ? await postRuntimeAuthFailureFromRetainedRunner(CONNECTED_SERVICE_RUN_RESTORE_WAIT_PATH, body,
        { authScope: 'connected-service-run-materialize', timeoutMs: null, signal }, sessionId)
      : await daemonPost(CONNECTED_SERVICE_RUN_RESTORE_WAIT_PATH, body, { authScope: 'connected-service-run-materialize' });
    const parsed = ConnectedServiceRunRestoreWaitResultSchema.safeParse(response);
    if (!parsed.success && operation === 'cancel') throw new Error('runtime_recovery_unavailable');
    return parsed.success ? parsed.data : { status: 'cancelled' as const };
  };
  return {
    wait: (record, signal) => request('wait', record.state.runId, signal),
    async cancel(runId) { await request('cancel', runId); },
  };
}

export async function recoverExecutionRunConnectedServiceRuntimeFailure(
  request: ConnectedServiceRunRuntimeFailureRecoveryRequest,
  options: Readonly<{ signal: AbortSignal; onRecoveryWaiting?: (recovery: import('@happier-dev/protocol').SessionUsageLimitRecoveryV1) => void }>,
): Promise<ConnectedServiceRunRuntimeFailureRecoveryResult | null> {
  const {
    CONNECTED_SERVICE_RUN_RECOVER_RUNTIME_FAILURE_PATH,
    ConnectedServiceRunRuntimeFailureRecoveryFrameSchema,
    ConnectedServiceRunRuntimeFailureRecoveryResultSchema,
  } = await import('./connectedServices/runs/materializeContract');
  let showedWait = false;
  const streamed: { result?: ConnectedServiceRunRuntimeFailureRecoveryResult } = {};
  const response = await postRuntimeAuthFailureFromRetainedRunner(CONNECTED_SERVICE_RUN_RECOVER_RUNTIME_FAILURE_PATH, request, {
    authScope: 'connected-service-run-materialize', timeoutMs: null, signal: options.signal, includeFailureDiagnostics: true,
    ...(options.onRecoveryWaiting ? { onJsonLine(value: unknown) {
      const frame = ConnectedServiceRunRuntimeFailureRecoveryFrameSchema.safeParse(value);
      if (!frame.success) throw new Error('Invalid runtime recovery progress');
      if (frame.data.type === 'waiting') {
        showedWait = true;
        options.onRecoveryWaiting!(frame.data.recovery);
      } else {
        streamed.result = frame.data.result;
      }
    } } : {}),
  }, undefined, () => streamed.result !== undefined);
  if (streamed.result) return streamed.result;
  const frame = ConnectedServiceRunRuntimeFailureRecoveryFrameSchema.safeParse(response);
  const parsed = ConnectedServiceRunRuntimeFailureRecoveryResultSchema.safeParse(frame.success && frame.data.type === 'result' ? frame.data.result : response);
  if (parsed.success) return parsed.data;
  if (showedWait && (frame.data?.type === 'waiting' || response.transportErrorCode === 'network'
    || isNetworkConnectionErrorCode(response.transportErrorCode))) return null;
  return { status: 'failed', reason: 'runtime_recovery_unavailable' };
}

export async function requestExecutionRunConnectedServiceRuntimeAuthRefresh(
  request: Omit<ConnectedServiceRunRuntimeAuthRefreshRequest, 'selection' | 'serviceId' | 'expectedCredentialRevision'> & Readonly<{
    serviceId: string;
    selection: unknown;
    expectedCredentialRevision: string;
  }>,
  options: DaemonControlRequestOptions = {},
): Promise<ConnectedServiceDaemonAuthBridgeRefreshResult> {
  const {
    CONNECTED_SERVICE_RUN_REFRESH_RUNTIME_AUTH_PATH,
    ConnectedServiceRunRuntimeAuthRefreshRequestSchema,
  } = await import('./connectedServices/runs/materializeContract');
  const selection = request.selection && typeof request.selection === 'object'
    ? request.selection as Record<string, unknown> : null;
  // Plugin-owned selection hints include policy/revision. Only identity crosses this closed
  // authority envelope; revision has its own explicit, daemon-validated request field.
  const parsed = ConnectedServiceRunRuntimeAuthRefreshRequestSchema.safeParse({ ...request,
    selection: selection?.kind === 'profile'
      ? { kind: selection.kind, serviceId: selection.serviceId, profileId: selection.profileId }
      : selection?.kind === 'group' ? { kind: selection.kind, serviceId: selection.serviceId,
        groupId: selection.groupId, activeProfileId: selection.activeProfileId,
        fallbackProfileId: selection.fallbackProfileId, generation: selection.generation } : null,
  });
  if (!parsed.success) return { status: 'unavailable', reason: 'connected_service_run_refresh_forbidden' };
  const result = await daemonPost(CONNECTED_SERVICE_RUN_REFRESH_RUNTIME_AUTH_PATH, parsed.data, {
    ...options, authScope: 'connected-service-run-materialize',
  });
  try {
    return await normalizeDaemonRuntimeAuthRefreshResponse(result, parsed.data.refreshAttemptId);
  } catch {
    return { status: 'unavailable', reason: 'connected_service_run_refresh_unavailable' };
  }
}

export async function checkExecutionRunConnectedServicesGenerationCurrent(
  request: ConnectedServiceRunGenerationCurrentRequest,
  options: Readonly<Pick<DaemonControlRequestOptions, 'signal' | 'timeoutMs'>> = {},
): Promise<{ ok?: boolean; current?: boolean; error?: string; failureCause?: import('@happier-dev/protocol/actions/actionExecutionResult').ActionFailureCauseV1 }> {
  const {
    CONNECTED_SERVICE_RUN_GENERATION_CURRENT_PATH,
    ConnectedServiceRunGenerationCurrentResultSchema,
  } = await import('./connectedServices/runs/materializeContract');
  const raw: unknown = await daemonPost(CONNECTED_SERVICE_RUN_GENERATION_CURRENT_PATH, request, {
    ...options,
    authScope: 'connected-service-run-materialize',
  });
  const result = ConnectedServiceRunGenerationCurrentResultSchema.safeParse(raw);
  if (result.success) return result.data;
  if (raw && typeof raw === 'object' && 'error' in raw && typeof raw.error === 'string') return { error: raw.error };
  return { error: 'Invalid connected-service generation response' };
}

/** Stop captures exact publication ownership before requesting shutdown. */
export function observePublishedDaemonOwner(
  state: Readonly<{ pid: number; httpPort: number; startedAt?: number; controlToken?: string }>,
  lockFile = configuration.daemonLockFile,
  options: Readonly<{ unobservablePidIsUnverified?: boolean }> = {},
): PublishedDaemonOwnerObservation {
  return createPublishedDaemonOwnerObservation(state, lockFile, options);
}
