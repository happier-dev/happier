import { isSessionModelRefSourceBound } from '@happier-dev/protocol/providers/selection/v2';
import { normalizeSpawnSessionNonceResolution } from '@happier-dev/protocol/sessions/spawnSessionNonce';
import { isExternalSessionTakeoverRequiredV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import { SPAWN_SESSION_ERROR_CODES, SpawnSessionExecutionAuthorizationSchema, normalizeSpawnSessionErrorDetail, readSpawnSessionRefusalCode, SpawnSessionErrorCodeSchema, type SpawnSessionErrorDetail, type SpawnSessionErrorCode } from '@happier-dev/protocol/spawnSession';
import { PendingActivationRuntimeFailureReasonV1Schema } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { isRpcMethodNotAvailableError, isRpcMethodNotFoundError, readRpcErrorCode, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { ProviderBrokerAdmissionFailureCodeV1Schema } from '@happier-dev/protocol/providers/brokerRouteGrantV1';
import { readSessionPreparationFailureCode, readSessionRuntimeIssueCode } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { ProviderErrorCodeV1Schema } from '@happier-dev/protocol/providers/errors';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { parseActionExecuteFailure, projectActionFailureCauseV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

import { buildInactiveSessionResumeSpawnOptions, type InactiveSessionResumeRuntimeOptions } from '@/daemon/sessions/runtimeSnapshot/buildInactiveSessionResumeSpawnOptions';
import type { AccountEncryptionMode } from '@happier-dev/protocol/features/payload/capabilities/encryptionCapabilities';
import { readProtectedSessionDataKeyScope } from '@/api/client/openSessionDataEncryptionKey';
import { describeUnattendedSessionStartRefusal, prepareUnattendedOwnSessionStart } from '@/daemon/sessions/ownSessionWakeEvidence';
import type { StoredCredentials } from '@/persistence';
import type { SpawnSessionOptions, SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { createStableSpawnNonce } from '@/session/shared/spawnNonce';
import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { callMachineRpc, executionRunAuthorityCeiling, MachineRpcTargetNotCurrentError } from '@/session/transport/rpc/machineRpc';
import { readRpcRequestDisposition, type RpcRequestDisposition } from '@happier-dev/sync-client';
import { awaitSpawnedSessionId } from './awaitSpawnedSessionId';
import type { ActionExecutorContext, SessionInitialGoalRequestV1 } from '@happier-dev/protocol';
import { randomUUID } from 'node:crypto';
import { logger } from '@/ui/logger';
import { readRequesterSessionCustodyRefusalCode } from '@/daemon/sessionEncryption/requesterCurrentness';
import { resolveSessionStartupTimeoutMs } from '@/daemon/spawn/waitForSessionWebhook';
import { resolveSessionResumeControlIntent } from './sessionExplicitStopIntent';
import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import { PersistedProviderResumeBindingError } from '@/providers/lifecycle/readPersistedResumeSelection';
import { buildProviderSpawnErrorResult } from '@/daemon/spawn/buildProviderSpawnErrorResult';

const resumeDiagnosticCauseCodes = new Set<string>([
  ...Object.values(SPAWN_SESSION_ERROR_CODES),
  'MACHINE_RPC_TIMEOUT',
  'machine_target_not_current',
  RPC_ERROR_CODES.FORBIDDEN,
  'session_identity_mismatch',
]);

/**
 * `unsupported` is a statement about CAPABILITY — this Session cannot be resumed
 * this way, or the machine's daemon does not carry the operation at all — and it
 * shapes the recovery a caller offers. A machine that ACCEPTED the request and
 * then failed at it is a different fact, and collapsing the two reported a
 * transient `ENOTEMPTY` from the machine's own resume work as a permanent
 * incapability. `resume_failed` is that attempt failing; retrying it is sound.
 */
export type InactiveSessionResumeResult =
  | Readonly<{ ok: true }>
  | Readonly<{
      ok: false;
      code: string;
      message: string;
      /** The text came from the launch and may quote the Agent; a record others read keeps the code instead. */
      messageFromLaunch?: true;
      failureCause?: ActionFailureCauseV1;
      details?: unknown;
      effectAttempted?: boolean;
      requestDisposition?: RpcRequestDisposition;
      errorDetail?: SpawnSessionErrorDetail;
      spawnErrorCode?: SpawnSessionErrorCode;
      spawnRefusalReason?: string;
      runtimeFailureReason?: Extract<SpawnSessionResult, { type: 'error' }>['runtimeFailureReason'];
    }>;

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/** Preserve the spawn owner's closed refusal facts at the transport boundary. */
function readResumeSpawnFailureFacts(response: unknown, requestId: string): Pick<
  Extract<InactiveSessionResumeResult, { ok: false }>, 'errorDetail' | 'spawnErrorCode' | 'spawnRefusalReason' | 'runtimeFailureReason' | 'failureCause' | 'effectAttempted'
> {
  if (!response || typeof response !== 'object') return {};
  const code = Reflect.get(response, 'errorCode');
  const spawnErrorCode = SpawnSessionErrorCodeSchema.safeParse(code);
  const runtimeFailureReason = PendingActivationRuntimeFailureReasonV1Schema.safeParse(Reflect.get(response, 'runtimeFailureReason'));
  let errorDetail = normalizeSpawnSessionErrorDetail(Reflect.get(response, 'errorDetail'));
  if (!errorDetail && code === SPAWN_SESSION_ERROR_CODES.SESSION_DIRECTORY_MISSING) {
    errorDetail = { kind: 'launch_error', code, message: 'The Session folder is missing.' };
  }
  if (!errorDetail && code === SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT) {
    const failure = projectSessionSpawnFailure({ errorCode: code,
      errorMessage: Reflect.get(response, 'errorMessage'), agentId: Reflect.get(response, 'agentId'), requestId });
    if (failure.code === SPAWN_SESSION_ERROR_CODES.AGENT_SIGNED_OUT) errorDetail = failure.launchError;
  }
  const custodyRefusal = errorDetail?.kind === 'launch_error' && errorDetail.code === 'requester_session_custody_unavailable'
    ? readRequesterSessionCustodyRefusalCode(errorDetail.failureCause?.code) : undefined;
  let validationRefusal: string | undefined;
  if (code === SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED) {
    if (errorDetail) validationRefusal = readSpawnSessionRefusalCode(errorDetail) ?? errorDetail.kind;
    else {
      // Older daemons put these closed codes in the message.
      const message = Reflect.get(response, 'errorMessage');
      if (message === 'team_credential_provider_selection_not_current'
        || ProviderBrokerAdmissionFailureCodeV1Schema.safeParse(message).success
        || ProviderErrorCodeV1Schema.safeParse(message).success) validationRefusal = message;
    }
  }
  const preparationRefusal = errorDetail?.kind === 'launch_error' && code === SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED
    ? readSessionPreparationFailureCode(errorDetail.code) : null;
  const spawnRefusalReason = custodyRefusal ?? validationRefusal ?? preparationRefusal
    ?? (code === SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE
      ? readSessionRuntimeIssueCode(errorDetail?.kind === 'launch_error' ? errorDetail.code : errorDetail?.kind)
      : null);
  const actionFailure = readActionFailureEnvelope(response);
  const failureCause = actionFailure?.failureCause
    ?? (errorDetail?.kind === 'launch_error' ? errorDetail.failureCause?.actionCause : undefined);
  return {
    ...(errorDetail ? { errorDetail } : {}),
    ...(failureCause ? { failureCause } : {}),
    ...(actionFailure?.effectAttempted === undefined ? {} : { effectAttempted: actionFailure.effectAttempted }),
    ...(spawnRefusalReason ? { spawnRefusalReason } : {}),
    ...(spawnErrorCode.success ? { spawnErrorCode: spawnErrorCode.data } : {}),
    ...(runtimeFailureReason.success ? { runtimeFailureReason: runtimeFailureReason.data } : {}),
  };
}

export function buildMachineResumeRequest(
  options: SpawnSessionOptions,
  sessionId: string,
  spawnNonce?: string,
) {
  return {
    type: 'resume-session' as const,
    sessionId,
    directory: options.directory,
    ...(options.directoryKind ? { directoryKind: options.directoryKind } : {}),
    ...(options.agentTarget ? { agentTarget: options.agentTarget } : {}),
    ...(options.backendTarget ? { backendTarget: options.backendTarget } : {}),
    ...(spawnNonce ? { spawnNonce } : {}),
    ...(options.resume ? { resume: options.resume } : {}),
    ...(options.handoffStateTransfer ? { handoffStateTransfer: options.handoffStateTransfer } : {}),
    ...(options.runtimeDescriptorV1 ? { runtimeDescriptorV1: options.runtimeDescriptorV1 } : {}),
    ...(options.sessionCreationTag ? { sessionCreationTag: options.sessionCreationTag } : {}),
    ...(options.sessionCreationCorrespondence
      ? { sessionCreationCorrespondence: options.sessionCreationCorrespondence }
      : {}),
    ...(options.environmentVariables ? { environmentVariables: options.environmentVariables } : {}),
    ...(options.profileId ? { profileId: options.profileId } : {}),
    ...(options.secretReferenceOverlay
      ? { secretReferenceOverlay: options.secretReferenceOverlay }
      : {}),
    ...(options.terminal ? { terminal: options.terminal } : {}),
    ...(options.connectedServices ? { connectedServices: options.connectedServices } : {}),
    ...(typeof options.connectedServicesUpdatedAt === 'number'
      ? { connectedServicesUpdatedAt: options.connectedServicesUpdatedAt }
      : {}),
    ...(options.transcriptStorage ? { transcriptStorage: options.transcriptStorage } : {}),
    ...(options.sessionEncryptionMode ? { sessionEncryptionMode: options.sessionEncryptionMode } : {}),
    ...(options.attachMetadataIdentityPolicy
      ? { attachMetadataIdentityPolicy: options.attachMetadataIdentityPolicy }
      : {}),
    ...(options.permissionMode ? { permissionMode: options.permissionMode } : {}),
    ...(typeof options.permissionModeUpdatedAt === 'number'
      ? { permissionModeUpdatedAt: options.permissionModeUpdatedAt }
      : {}),
    ...(options.agentModeId ? { agentModeId: options.agentModeId } : {}),
    ...(typeof options.agentModeUpdatedAt === 'number' ? { agentModeUpdatedAt: options.agentModeUpdatedAt } : {}),
    ...(options.modelSelection ? { modelSelection: options.modelSelection } : {}),
    ...(typeof options.accountSettingsVersionHint === 'number'
      ? { accountSettingsVersionHint: options.accountSettingsVersionHint }
      : {}),
    ...(options.sessionConfigOptionOverrides
      ? { sessionConfigOptionOverrides: options.sessionConfigOptionOverrides }
      : {}),
    ...(options.capabilitySelection ? { capabilitySelection: options.capabilitySelection } : {}),
    ...(options.windowsRemoteSessionLaunchMode
      ? { windowsRemoteSessionLaunchMode: options.windowsRemoteSessionLaunchMode }
      : {}),
    ...(options.windowsRemoteSessionConsole
      ? { windowsRemoteSessionConsole: options.windowsRemoteSessionConsole }
      : {}),
    ...(options.windowsTerminalWindowName
      ? { windowsTerminalWindowName: options.windowsTerminalWindowName }
      : {}),
    ...(typeof options.initialTranscriptAfterSeq === 'number'
      ? { initialTranscriptAfterSeq: options.initialTranscriptAfterSeq }
      : {}),
    ...(options.executionAuthorization ? { executionAuthorization: options.executionAuthorization } : {}),
    ...(options.initialGoal ? { initialGoal: options.initialGoal } : {}),
    ...(typeof options.approvedNewDirectoryCreation === 'boolean'
      ? { approvedNewDirectoryCreation: options.approvedNewDirectoryCreation } : {}),
  };
}

/**
 * The only thrown failure that is a capability statement is a daemon that does
 * not carry the spawn method at all. A timeout is its own outcome; everything
 * else is transport or machine work that failed after the request went out.
 */
function resolveThrownResumeFailureCode(
  error: unknown,
  code: unknown,
): 'unsupported' | 'resume_failed' | 'timeout' | 'machine_target_not_current' | 'machine_offline' | 'authority_unavailable' {
  if (code === RPC_ERROR_CODES.FORBIDDEN) return 'authority_unavailable';
  if (code === 'MACHINE_RPC_TIMEOUT') return 'timeout';
  if (code === 'machine_target_not_current') return 'machine_target_not_current';
  if (code === 'machine_offline') return 'machine_offline';
  if (isRpcMethodNotAvailableError(error) || isRpcMethodNotFoundError(error)) return 'unsupported';
  return 'resume_failed';
}

export function projectResumeActionFailure(value: unknown): Extract<InactiveSessionResumeResult, { ok: false }> | null {
  const failure = parseActionExecuteFailure(value);
  if (!failure) return null;
  return {
    ok: false,
    code: failure.failureCause?.phase === 'execution_authorization'
      ? failure.failureCause.errorCode ?? failure.errorCode : failure.errorCode,
    message: failure.error,
    ...(failure.failureCause ? { failureCause: failure.failureCause } : {}),
    ...(failure.details === undefined ? {} : { details: failure.details }),
    ...(failure.effectAttempted === undefined ? {} : { effectAttempted: failure.effectAttempted }),
  };
}

export type AdmittedResumeReplacement = Extract<NonNullable<RawSessionRecord['replacementContinuation']>, { status: 'resume' }>;

/** Canonical inactive resume; automatic delivery retains explicit Stop custody. */
export async function requestInactiveSessionResume(params: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  rawSession: RawSessionRecord;
  metadata: Record<string, unknown>;
  /** Existing Stop recorded by the computer holding this requester's Session. */
  localPersonStopAt?: number;
  sessionEncryptionMode?: SpawnSessionOptions['sessionEncryptionMode'];
  incomingOptions?: InactiveSessionResumeRuntimeOptions;
  selectedWorkspaceDirectory?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  waitForReady?: boolean;
  transitionLaunchNonce?: string;
  approvedNewDirectoryCreation?: boolean;
  initialGoal?: SessionInitialGoalRequestV1;
  executionAuthority?: ActionExecutorContext['authority'];
  /** An admitted held original can precede a later Stop. */
  explicitResumeRequestedAt?: number;
  /** An explicit message send resumes a stopped Session; automatic wake never sets this. */
  crossesStopHold?: boolean;
  /** Only the Home reported a reason to start, as for Follow: an encrypted Account's own Session needs its own evidence. */
  unattendedStart?: Readonly<{ accountEncryptionMode: AccountEncryptionMode }>;
  /** Existing admitted Action context; the native Session owner retains launch custody. */
  actionContext?: ActionExecutorContext;
  admittedReplacement?: AdmittedResumeReplacement;
  externalAction?: Parameters<typeof callMachineRpc>[0]['externalAction'];
  /** The hosting daemon reuses its existing exact-machine launch owner. */
  spawnSession?: (options: SpawnSessionOptions) => Promise<SpawnSessionResult>;
  machineRpcTransport?: (
    method: string,
    request: unknown,
    options?: Readonly<Pick<Parameters<typeof callMachineRpc>[0], 'signal' | 'timeoutMs' | 'reattachOnReconnect' | 'requestId' | 'authorityCeiling'>>,
  ) => Promise<unknown>;
  /**
   * The Machine `machineRpcTransport` is installed on, when it can only reach that
   * Machine. A Session hosted elsewhere is resumed through its own Machine's RPC.
   */
  machineRpcTransportMachineId?: string;
}> & (Readonly<{ localId: string; requestId?: never }> | Readonly<{ requestId: string; localId?: never }>)): Promise<InactiveSessionResumeResult> {
  const requestId = params.requestId ?? params.localId;
  const resumeIntent = resolveSessionResumeControlIntent(params);
  if (resumeIntent === 'session_archived') {
    return {
      ok: false,
      code: 'session_archived',
      message: 'Archived sessions must be unarchived before resume',
    };
  }
  if (resumeIntent === 'other_persons_session') {
    return { ok: false, code: 'authority_unavailable', message: 'This Session belongs to somebody else, so an Agent can\'t resume it' };
  }
  if (resumeIntent === 'held_by_person') {
    if (params.crossesStopHold !== true) return { ok: false, code: 'held_by_person', message: 'Session is held after explicit Stop' };
  } else if (resumeIntent !== 'person' && resumeIntent !== 'manager' && resumeIntent !== 'automatic') {
    // Only these go on; any other answer refuses.
    return { ok: false, code: 'authority_unavailable', message: 'Could not check who may resume this Session' };
  }
  const rawSessionId = readNonEmptyString(params.rawSession.id);
  if (!rawSessionId || rawSessionId !== params.sessionId) {
    return { ok: false, code: 'unsupported', message: 'Inactive session identity is inconsistent' };
  }
  const rawMachineId = readNonEmptyString(params.rawSession.machineId);
  const metadataMachineId = readNonEmptyString(params.metadata.machineId);
  if (rawMachineId && metadataMachineId && rawMachineId !== metadataMachineId) {
    return { ok: false, code: 'unsupported', message: 'Inactive session machine identity is inconsistent' };
  }
  const machineId = rawMachineId ?? metadataMachineId;
  if (!machineId) {
    return { ok: false, code: 'unsupported', message: 'Inactive session has no recorded machine target' };
  }

  // The runtime of a conversation begun outside Happier is owned by the takeover
  // operation, not by automatic resume. An unresolved link must refuse before an
  // effect rather than fall through to "hosted here". A Session Happier ran
  // keeps the canonical auto-resume behavior.
  if (isExternalSessionTakeoverRequiredV1(params.metadata)) {
    return {
      ok: false,
      code: 'takeover_required',
      message: 'This session is linked to an external agent; complete External Sessions takeover before resuming it',
    };
  }

  const executionAuthorization = resumeIntent === 'person' || (resumeIntent === 'held_by_person' && params.crossesStopHold === true)
    ? SpawnSessionExecutionAuthorizationSchema.parse({
    provenance: 'user_request',
    requestId,
    ...(params.explicitResumeRequestedAt !== undefined ? { requestedAt: params.explicitResumeRequestedAt } : {}),
  }) : undefined;
  // The Session's Machine owns its launch; an installed transport serves only its own Machine.
  const receiverMachineId = params.admittedReplacement?.machineId ?? machineId;
  const machineRpcTransport = params.machineRpcTransportMachineId === undefined
    || params.machineRpcTransportMachineId === receiverMachineId ? params.machineRpcTransport : undefined;
  const followsHistoricalSession = params.executionAuthority === 'present_user' && !params.spawnSession
    && !params.machineRpcTransportMachineId && !params.externalAction
    && !params.actionContext?.externalActionExecutionAuthorization && !params.actionContext?.externalActionCredential;
  const continuation = followsHistoricalSession ? params.rawSession.replacementContinuation : undefined;
  if (continuation && continuation.status !== 'resume') return continuation.status === 'restricted'
    ? { ok: false, code: 'requester_session_custody_unavailable', message: 'This replacement cannot open the original Session.', effectAttempted: false }
    : { ok: false, code: 'authority_unavailable', message: 'Home has no available replacement for this Session.', effectAttempted: false };
  const replacement = continuation?.status === 'resume' ? continuation : undefined;
  let readinessTarget: { machineId: string; expectedInstallationId?: string } = {
    machineId: receiverMachineId,
    ...(params.admittedReplacement ? { expectedInstallationId: params.admittedReplacement.installationId } : {}),
  };
  const startedAtMs = Date.now();
  const readinessSpawnNonce = params.waitForReady === true
    ? createStableSpawnNonce('inactive-session.resume', {
        sessionId: params.sessionId,
        requestId,
      })
    : undefined;
  const spawnRpcRequestId = randomUUID();
  const authorityCeiling = executionRunAuthorityCeiling({ authority: params.executionAuthority });
  let phase: 'spawn_rpc' | 'nonce_readiness' = 'spawn_rpc';
  const refuse = (failure: Extract<InactiveSessionResumeResult, { ok: false }>, cause: unknown, error?: unknown) => {
    logger.infoFile('[SessionResume] Readiness refused', {
      requestId, sessionId: params.sessionId, machineId, spawnRpcRequestId, phase,
      cause: failure.failureCause?.errorCode
        ?? (typeof cause === 'string' && resumeDiagnosticCauseCodes.has(cause) ? cause : 'unclassified'),
      ...(failure.spawnRefusalReason ? { spawnRefusalReason: failure.spawnRefusalReason } : {}),
      ...(failure.runtimeFailureReason ? { runtimeReason: failure.runtimeFailureReason } : {}),
      outcomeCode: failure.code, elapsedMs: Date.now() - startedAtMs,
      cancelled: params.signal?.aborted === true,
      transport: machineRpcTransport && !params.externalAction ? 'direct' : 'machine_rpc',
    });
    const requestDisposition = readRpcRequestDisposition(error);
    return { ...failure,
      ...(failure.code === 'timeout' && !failure.failureCause
        ? { failureCause: projectActionFailureCauseV1(error ?? { code: cause }, `session.resume.${phase}`) } : {}),
      ...(requestDisposition ? { requestDisposition } : {}) };
  };
  const refuseSpawn = (response: unknown, fallbackMessage: string, error?: unknown) => {
    const rawCode = response && typeof response === 'object' ? Reflect.get(response, 'errorCode') : undefined;
    const facts = readResumeSpawnFailureFacts(response, requestId);
    const detail = facts.errorDetail;
    const code = readSpawnSessionRefusalCode(detail) ?? (detail ? undefined : facts.spawnRefusalReason)
      ?? (rawCode === SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT ? 'timeout' : facts.spawnErrorCode)
      ?? resolveThrownResumeFailureCode(error, rawCode);
    const message = detail?.kind === 'launch_error' ? detail.message
      : response && typeof response === 'object' ? readNonEmptyString(Reflect.get(response, 'errorMessage')) : null;
    return refuse({ ok: false, code, message: message ?? fallbackMessage, messageFromLaunch: true, ...facts }, rawCode, error);
  };

  try {
    const sessionEncryptionMode = params.sessionEncryptionMode === 'e2ee' ? 'e2ee'
      : params.incomingOptions?.sessionEncryptionMode ?? params.sessionEncryptionMode;
    const buildOptions = (source: Pick<Parameters<typeof buildInactiveSessionResumeSpawnOptions>[0],
      'rawSession' | 'metadata' | 'fallbackMachineId' | 'incomingOptions'>) => buildInactiveSessionResumeSpawnOptions({
      sessionId: params.sessionId,
      ...source,
      ...(sessionEncryptionMode ? { incomingOptions: { ...source.incomingOptions, sessionEncryptionMode } } : {}),
      ...(params.selectedWorkspaceDirectory ? { selectedWorkspaceDirectory: params.selectedWorkspaceDirectory } : {}),
      ...(typeof params.rawSession.seq === 'number' ? { initialTranscriptAfterSeq: params.rawSession.seq } : {}),
      executionAuthorization,
    });
    // A guest's Session on this computer has its own admission and key custody.
    const unattended = params.unattendedStart?.accountEncryptionMode === 'e2ee' && !readProtectedSessionDataKeyScope(params.credentials)
      ? await prepareUnattendedOwnSessionStart({ credentials: params.credentials, sessionId: params.sessionId, rawSession: params.rawSession,
        accountEncryptionMode: 'e2ee', buildOptions: ({ metadata, fallbackMachineId, resume }) => buildOptions({
          rawSession: { runtimeActivityRevision: params.rawSession.runtimeActivityRevision }, metadata, fallbackMachineId,
          incomingOptions: { ...params.incomingOptions, ...(resume ? { resume } : {}) },
        }) })
      : null;
    if (unattended && !unattended.admitted) {
      return refuse({ ok: false, code: 'resume_failed', runtimeFailureReason: 'encryption_material_unavailable',
        message: describeUnattendedSessionStartRefusal(params.rawSession) }, 'encryption_material_unavailable');
    }
    const options = unattended ? unattended.options : buildOptions({ rawSession: params.rawSession, metadata: params.metadata,
      ...(params.incomingOptions ? { incomingOptions: params.incomingOptions } : {}) });
    if (!options || options.machineId !== machineId || (!options.agentTarget && !options.backendTarget)) {
      return { ok: false, code: 'unsupported', message: 'Inactive session resume identity is incomplete' };
    }
    if (params.approvedNewDirectoryCreation === true && !params.selectedWorkspaceDirectory) {
      options.approvedNewDirectoryCreation = true;
    }
    if (params.initialGoal) options.initialGoal = params.initialGoal;

    const method = options.modelSelection && isSessionModelRefSourceBound(options.modelSelection.ref)
      ? RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE
      : RPC_METHODS.SPAWN_HAPPY_SESSION;
    const spawnNonce = readinessSpawnNonce ?? params.transitionLaunchNonce;
    const request = buildMachineResumeRequest(options, params.sessionId, spawnNonce);
    const response = params.spawnSession && !params.externalAction && !replacement
      ? await params.spawnSession({ ...options, ...(spawnNonce ? { spawnNonce } : {}) })
      : machineRpcTransport && !params.externalAction && !replacement
      ? await machineRpcTransport(
          method,
          request,
          { requestId: spawnRpcRequestId, timeoutMs: resolveSessionStartupTimeoutMs(params.timeoutMs),
            ...authorityCeiling,
            ...(params.signal ? { signal: params.signal } : {}) },
        )
      : await callMachineRpc({
          credentials: params.credentials,
          machineId: replacement?.predecessorMachineId ?? receiverMachineId,
          method,
          requestId: spawnRpcRequestId,
          request,
          ...authorityCeiling,
          // Spawn belongs to startup, which can outlive the generic RPC cutoff.
          timeoutMs: resolveSessionStartupTimeoutMs(params.timeoutMs),
          ...(params.signal ? { signal: params.signal } : {}),
          ...(params.externalAction ? { externalAction: params.externalAction } : {}),
          historicalSession: { replacement, onFollow: successor => {
            readinessTarget = { machineId: successor.machineId, expectedInstallationId: successor.installationId };
          } },
        });
    const actionFailure = projectResumeActionFailure(response);
    if (actionFailure) return refuse(actionFailure, undefined);
    const responseSessionId = response && typeof response === 'object'
      ? readNonEmptyString((response as { sessionId?: unknown }).sessionId)
      : null;
    if (responseSessionId !== null && responseSessionId !== params.sessionId) {
      return refuse({
        ok: false,
        code: 'unsupported',
        message: 'Inactive session resume answered for a different session',
      }, 'session_identity_mismatch');
    }
    if (
      !response
      || typeof response !== 'object'
      || (response as { type?: unknown }).type !== 'success'
    ) {
      return refuseSpawn(response, 'Inactive session resume was rejected');
    }
    // The daemon reuses an existing runner without admitting this request's
    // launch nonce. Only a nonce-bearing accepted launch needs the existing
    // readiness observation; bare success is not a pending nonce receipt.
    if (!readinessSpawnNonce || (responseSessionId === params.sessionId
      && readNonEmptyString(Reflect.get(response, 'spawnNonce')) === null)) {
      return { ok: true };
    }

    phase = 'nonce_readiness';
    const remainingTimeoutMs = typeof params.timeoutMs === 'number'
      ? Math.max(0, params.timeoutMs - (Date.now() - startedAtMs))
      : undefined;
    if (remainingTimeoutMs === 0) {
      return refuse({
        ok: false,
        code: 'timeout',
        message: 'Timed out waiting for the inactive session to become ready',
      }, SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT);
    }
    const ready = await awaitSpawnedSessionId({
      result: {
        type: 'success',
        spawnNonce: readinessSpawnNonce,
        sessionIdStatus: 'pending',
      },
      spawnNonce: readinessSpawnNonce,
      resolveSpawnSessionByNonce: async (spawnNonce, resolverTimeoutMs, observation) => {
        const request = { spawnNonce, ...(resolverTimeoutMs !== undefined ? { timeoutMs: resolverTimeoutMs } : {}) };
        const options = {
          timeoutMs: null,
          ...authorityCeiling,
          reattachOnReconnect: {
            readRequest: () => ({ spawnNonce,
              timeoutMs: observation?.readRemainingTimeoutMs() ?? resolverTimeoutMs }),
          },
          ...(observation ? { signal: observation.signal } : {}),
        };
        return normalizeSpawnSessionNonceResolution(machineRpcTransport && !params.externalAction && !replacement
          ? await machineRpcTransport(RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE, request, options)
          : await callMachineRpc({ credentials: params.credentials, ...readinessTarget,
            method: RPC_METHODS.DAEMON_SPAWN_SESSION_RESOLVE, request, ...options }));
      },
      ...(typeof remainingTimeoutMs === 'number' ? { timeoutMs: remainingTimeoutMs } : {}),
      ...(params.signal ? { signal: params.signal } : {}),
    });
    if (ready.type === 'error') return refuseSpawn(ready, ready.errorMessage);
    if (ready.sessionId !== params.sessionId) {
      return refuse({ ok: false, code: 'resume_failed',
        message: 'Inactive session readiness resolved to a different session' }, 'session_identity_mismatch');
    }
    return { ok: true };
  } catch (error) {
    if (error instanceof PersistedProviderResumeBindingError) {
      return refuseSpawn(buildProviderSpawnErrorResult(error.providerError), error.providerError.code);
    }
    if (error instanceof MachineRpcTargetNotCurrentError) {
      return refuse({
        ok: false, code: error.code, message: error.message, messageFromLaunch: true, details: { reason: error.reason },
      }, error.code, error);
    }
    const actionFailure = projectResumeActionFailure(error);
    if (actionFailure) return refuse(actionFailure, undefined, error);
    const code = readRpcErrorCode(error) ?? (error && typeof error === 'object' ? Reflect.get(error, 'code') : null);
    const details = error && typeof error === 'object' ? Reflect.get(error, 'details') : undefined;
    return refuseSpawn({ errorCode: code,
      errorMessage: error instanceof Error ? error.message : undefined,
      ...(details && typeof details === 'object' ? {
        errorDetail: Reflect.get(details, 'errorDetail'), runtimeFailureReason: Reflect.get(details, 'runtimeFailureReason'),
      } : {}),
    }, 'Inactive session resume failed', error);
  }
}
