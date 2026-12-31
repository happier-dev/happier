import { createExternalActionHeaderRefusalError } from '@/api/externalActionHeaderRefusal';
import type { StoredCredentials } from '@/persistence';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { configuration } from '@/configuration';
import { stopDaemonSession } from '@/daemon/controlClient';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readRegisteredMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import { keepScopedSessionStoppedByPerson, listSessionMarkers, removeSessionMarkerIfOwned } from '@/daemon/sessionRegistry';
import { createStopSession } from '@/daemon/sessions/stopSession';
import { projectSessionStopOutcomeV1, SessionStopResultSchema } from '@happier-dev/protocol/sessions/control/contract';
import { MACHINE_DELETED_SESSION_LIFECYCLE_REASON } from '@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1';
import { StopSessionResultSchema } from '@happier-dev/protocol/sessionStop';
import type { SessionStopOutcome, SessionStopResult as SessionStopCommandResult } from '@happier-dev/protocol';
import { SESSION_AGENT_TRANSITION_ACTION_ID_V1 } from '@happier-dev/protocol/actions/sessionAgentTransitionActionIdsV1';
import type {
  StopSessionResult,
} from '@/daemon/sessions/stopSessionContract';
import { waitForTrackedRunnerProcessesExit } from '@/daemon/sessions/waitForTrackedRunnerProcessesExit';
import { retireExactTerminalControlServiceability } from '@/daemon/sessions/retireTerminalControlServiceability';
import { buildTrackedSessionFromMarker } from '@/daemon/sessions/trackedSessionFromMarker';
import type { TrackedSession } from '@/daemon/types';
import { buildSpawnSessionOptionsFromRespawnDescriptorV1 } from '@/daemon/processSupervision/sessionRunnerRespawnDescriptor';
import { createDefaultTerminalHostAdapterInventory } from '@/integrations/terminal/host/defaultAdapters';
import { logger } from '@/ui/logger';
import { resolveSessionIdOrPrefix } from '@/session/query/resolveSessionId';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { fetchAccountEncryptionCurrentness } from '@/api/client/connectedServiceCredentialApi';
import { resolveSessionOwningMachineId } from './resolveSessionOwningMachine';
import { callMachineRpc, readMachineRpcRequestDisposition } from '@/session/transport/rpc/machineRpc';
import {
  resolveSessionControlStopPollIntervalMs,
  resolveSessionControlStopTimeoutMs,
} from '@/session/transport/shared/sessionTimeouts';
import { readTerminalHostAttachmentState } from '@/terminal/attachment/terminalAttachmentInfo';
import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS } from '@happier-dev/protocol/socketRpc';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { isRpcError, readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { ActionExecuteFailureSchema, projectActionFailureCauseV1, type ActionExecuteFailure, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { runTracedExternalActionStage } from '@/daemon/externalActions/externalActionPhase';
import { recordSessionStopIntent, resolveSessionExplicitControlIntent } from './sessionExplicitStopIntent';
import type { SessionStopIntent } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { randomUUID } from 'node:crypto';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { readSessionMetadataMutationFailureCodeV1, type SessionMetadataMutationFailureCodeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { isRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { readSessionStopConfirmationFailure } from '@happier-dev/protocol/actions/executor/session/stopConfirmation';

type RequestSessionStopResult = (
  | (Readonly<{ ok: true }> & SessionStopCommandResult)
  | Readonly<{ ok: false; code: 'session_not_found' | 'session_id_ambiguous' | 'session_lookup_timeout' | 'unsupported'; candidates?: string[] }>
  | (ActionExecuteFailure & Readonly<{ code: string; candidates?: string[] }>)
) & Pick<SessionStopCommandResult, 'holdRecorded' | 'holdFailure'>;

export function projectSessionStopActionCommandResult(sessionId: string, stop: unknown): RequestSessionStopResult {
  const failure = readActionFailureEnvelope(stop)
    ?? (isRecord(stop) && stop.ok === false ? readSessionStopConfirmationFailure(sessionId, stop) : null);
  if (failure) return { ...failure, code: failure.errorCode };
  return { ok: true, ...SessionStopResultSchema.parse(stop) };
}

const MACHINE_STOP_NOT_SENT = Symbol('machineStopNotSent');

type StopSessionAttemptResult = StopSessionResult | Readonly<{
  status: 'incomplete';
  reason: 'transport_ambiguous' | 'marker_fallback_failed' | 'target_daemon_unavailable';
  failureCause?: ActionFailureCauseV1;
  effectAttempted?: false;
  [MACHINE_STOP_NOT_SENT]?: true;
}>;

/**
 * The single liveness observation this owner makes: is the canonical Session
 * row INACTIVE? `null` means the row could not be read at all, which is not a
 * liveness answer.
 *
 * The post-stop read and the confirmed-absent classification below both use
 * THIS fact, so "is it running" has exactly one definition here and no caller
 * forms a second one.
 */
async function readSessionInactive(params: Readonly<{
  token: string;
  sessionId: string;
  signal?: AbortSignal;
  resolveAuthorizationHeaders?: Parameters<typeof fetchSessionByIdCompat>[0]['resolveAuthorizationHeaders'];
  serverFeaturesSnapshot?: CliServerFeaturesSnapshot;
}>): Promise<boolean | null> {
  const session = await fetchSessionByIdCompat({
    reason: 'session-control',
    token: params.token,
    sessionId: params.sessionId,
    serverFeaturesSnapshot: params.serverFeaturesSnapshot,
    ...(params.signal ? { signal: params.signal } : {}),
    ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
  }).catch((error: unknown) => {
    logger.debug('[SESSION STOP] Could not read Session inactivity', {
      failureCause: projectActionFailureCauseV1(error, 'stop.session_inactivity_read', { allowUnknownErrorCode: false }),
    });
    return null;
  });
  return session ? session.active === false : null;
}

async function stopOutcomeFromAttemptResult(params: Parameters<typeof readSessionInactive>[0] & Readonly<{
  result: Exclude<StopSessionAttemptResult, { status: 'stopped' }>;
  targetKind?: 'caller_local' | 'owning_machine';
}>): Promise<SessionStopOutcome> {
  const { result } = params;
  return projectSessionStopOutcomeV1({ result,
    sessionInactive: result.status === 'not_found' && await readSessionInactive(params) === true,
    notFoundReason: params.targetKind === 'owning_machine' ? 'target_session_not_found' : 'local_session_not_found',
  });
}

async function stopSessionOnOwningMachine(params: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  machineId: string;
  requestId: string;
  /** A person's Stop says so: the computer of a guest's Session can't read the hold. */
  stopIntent?: 'explicit_stop';
  signal?: AbortSignal;
  externalAction?: Parameters<typeof callMachineRpc>[0]['externalAction'];
  invokeMachineRpc?: typeof callMachineRpc;
}>): Promise<StopSessionAttemptResult | Readonly<{ status: 'command_result'; result: SessionStopCommandResult }> | ActionExecuteFailure> {
  try {
    const response = await (params.invokeMachineRpc ?? callMachineRpc)({
      credentials: params.credentials,
      machineId: params.machineId,
      requestId: params.requestId,
      method: RPC_METHODS.STOP_SESSION,
      // Graceful/forced exit and retirement may exceed the generic client cutoff.
      // Preserve this caller lifetime through the relay; disconnect still makes the effect uncertain.
      timeoutMs: null,
      request: { sessionId: params.sessionId, ...(params.stopIntent ? { stopIntent: params.stopIntent } : {}) },
      ...(params.externalAction ? { externalAction: params.externalAction } : {}),
      ...(params.signal ? { signal: params.signal } : {}),
      authorization: {
        kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_WRITE,
        sessionId: params.sessionId,
      },
    });
    const refusal = ActionExecuteFailureSchema.safeParse(response);
    if (refusal.success) {
      const details = refusal.data.details;
      if (refusal.data.errorCode === 'outcome_unknown' || refusal.data.errorCode === RPC_ERROR_CODES.OUTCOME_UNKNOWN
        || details !== null && typeof details === 'object' && 'kind' in details && details.kind === 'outcomeUnknown') {
        logger.infoFile('[SESSION STOP] Owning-machine acknowledgement failed', {
          sessionId: params.sessionId,
          machineId: params.machineId,
          disposition: 'outcomeUnknown',
          source: 'receiver_action',
        });
        return { status: 'incomplete', reason: 'transport_ambiguous' };
      }
      return refusal.data;
    }
    // A requester-account receiver executes the public Action with its own
    // custody. Its result already includes physical/projection confirmation;
    // it is not the raw daemon Stop result returned by a custodian receiver.
    const command = SessionStopResultSchema.safeParse(response);
    if (command.success) {
      return command.data.sessionId === params.sessionId
        ? { status: 'command_result', result: command.data }
        : { status: 'incomplete', reason: 'target_daemon_unavailable' };
    }
    const result = StopSessionResultSchema.safeParse(response);
    if (result.success) return result.data;
    const daemonRefusal = readActionFailureEnvelope(response, { treatReturnedErrorEnvelopeAsFailure: true });
    if (daemonRefusal?.failureCause?.phase === 'rpc.admission.session_action_origin') return daemonRefusal;
    return { status: 'incomplete', reason: 'target_daemon_unavailable' };
  } catch (error) {
    const failureCause = projectActionFailureCauseV1(error, 'stop.owner_rpc');
    const rpcErrorCode = readRpcErrorCode(error);
    const disposition = readMachineRpcRequestDisposition(error);
    const transportErrorCode = error && typeof error === 'object' && 'code' in error
      ? error.code
      : undefined;
    logger.infoFile('[SESSION STOP] Owning-machine acknowledgement failed', {
      sessionId: params.sessionId,
      machineId: params.machineId,
      source: 'transport_error',
      disposition,
      rpcErrorCode: Object.values(RPC_ERROR_CODES).some((code) => code === rpcErrorCode)
        ? rpcErrorCode
        : undefined,
      transportErrorCode: transportErrorCode === 'MACHINE_RPC_TIMEOUT' ? transportErrorCode : undefined,
      failureCause,
    });
    if (disposition === 'outcomeUnknown' || rpcErrorCode === RPC_ERROR_CODES.OUTCOME_UNKNOWN) {
      return { status: 'incomplete', reason: 'transport_ambiguous', failureCause };
    }
    if (rpcErrorCode === RPC_ERROR_CODES.FORBIDDEN
      && disposition === 'notSent'
      && isRpcError(error)
      && error.details && 'reason' in error.details && error.details.reason === 'machine_offline') {
      return { status: 'incomplete', reason: 'target_daemon_unavailable', failureCause,
        effectAttempted: false, [MACHINE_STOP_NOT_SENT]: true };
    }
    if (rpcErrorCode === RPC_ERROR_CODES.FORBIDDEN
      && failureCause.phase === 'rpc.admission.session_action_origin'
      && isRpcError(error)) {
      return {
        ok: false,
        errorCode: rpcErrorCode,
        error: error.message,
        failureCause,
        ...('effectAttempted' in error && error.effectAttempted === false ? { effectAttempted: false } : {}),
      };
    }
    if (rpcErrorCode === RPC_ERROR_CODES.FORBIDDEN
      || rpcErrorCode === RPC_ERROR_CODES.TEAM_AUTHENTICATION_REQUIRED
      || rpcErrorCode === RPC_ERROR_CODES.TEAM_AUTHENTICATION_UNAVAILABLE
      || rpcErrorCode === RPC_ERROR_CODES.UPDATE_REQUIRED) {
      return { ok: false, errorCode: rpcErrorCode, error: rpcErrorCode, failureCause };
    }
    return { status: 'incomplete', reason: 'target_daemon_unavailable', failureCause,
      ...(disposition === 'notSent' ? { effectAttempted: false as const, [MACHINE_STOP_NOT_SENT]: true as const } : {}),
    };
  }
}

async function stopSessionViaMarkersBestEffort(params: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  expectedTerminalAttachmentId?: string;
}>): Promise<StopSessionResult> {
  const { sessionId } = params;
  const sessionMarkers = (await listSessionMarkers()).filter((marker) => marker.happySessionId === sessionId);
  const markers = sessionMarkers.filter(marker => !marker.hostedCommandEnded);
  if (markers.length === 0) {
    // An ended hosted command leaves a Home publication obligation, and no
    // process for marker-based Stop to signal on behalf of this Session.
    return sessionMarkers.length > 0 && !params.expectedTerminalAttachmentId ? { status: 'stopped' } : { status: 'not_found' };
  }
  const deviceLocalSecretStorage = await readOrCreateDeviceLocalSecretStorage({
    path: configuration.deviceLocalSecretKeyFile,
  }).catch((error: unknown) => {
    logger.debug('[SESSION STOP] Marker recovery device storage is unavailable', {
      failureCause: projectActionFailureCauseV1(error, 'stop.marker_device_storage', { allowUnknownErrorCode: false }),
    });
    return null;
  });

  const trackedSessionsByKey = new Map<SessionTrackingKey, TrackedSession>(
    markers.map((marker) => {
      let spawnOptions: ReturnType<typeof buildSpawnSessionOptionsFromRespawnDescriptorV1> | undefined;
      if (marker.respawn) {
        try {
          const encryptionMaterial = resolveCliAccountScopedCryptoMaterial(params.credentials);
          spawnOptions = buildSpawnSessionOptionsFromRespawnDescriptorV1(marker.respawn, {
            ...(encryptionMaterial ? { encryptionMaterial } : {}),
            ...(deviceLocalSecretStorage ? { deviceLocalSecretStorage } : {}),
          });
        } catch (error) {
          logger.debug('[SESSION STOP] Marker recovery launch options are unavailable', {
            failureCause: projectActionFailureCauseV1(error, 'stop.marker_launch_options', { allowUnknownErrorCode: false }),
          });
          spawnOptions = undefined;
        }
      }
      return [
        marker.trackingKey,
        buildTrackedSessionFromMarker({
          marker,
          startedByFallback: 'terminal',
          ...(spawnOptions ? { spawnOptions } : {}),
        }),
      ];
    }),
  );
  let terminalHostAdapterInventoryPromise: ReturnType<typeof createDefaultTerminalHostAdapterInventory> | null = null;

  return await createStopSession({
    trackedSessionsByKey,
    requireTerminalTopologyProof: true,
    ...(params.expectedTerminalAttachmentId
      ? { expectedTerminalAttachmentId: params.expectedTerminalAttachmentId }
      : {}),
    logPidReuseRefusal: (message) => logger.debug(message),
    logWarning: (message, ...args) => logger.debug(message, ...args),
    loadTerminalHostAdapters: async () => {
      terminalHostAdapterInventoryPromise ??= createDefaultTerminalHostAdapterInventory({
        happyHomeDir: configuration.happyHomeDir,
        preference: process.platform === 'win32' ? 'zellij' : 'auto',
        forExistingAttachments: true,
      });
      return (await terminalHostAdapterInventoryPromise).adapters;
    },
    areTrackedRunnersExited: async ({ runners }) => await waitForTrackedRunnerProcessesExit({
      runners,
      timeoutMs: 0,
      pollIntervalMs: 0,
    }),
    waitForTrackedRunnersExit: async ({ runners }) => await waitForTrackedRunnerProcessesExit({
      runners,
      timeoutMs: resolveSessionControlStopTimeoutMs(),
      pollIntervalMs: resolveSessionControlStopPollIntervalMs(),
    }),
    retireAbsentTerminalControlServiceability: async ({ trackedSession, stoppedAt }) =>
      await retireExactTerminalControlServiceability({
        credentials: params.credentials, sessionId, terminalMode: 'plain', stoppedAt,
        expectedRunner: { pid: trackedSession.sessionRunnerPid ?? trackedSession.pid,
          startTimeMs: trackedSession.runnerProcessIdentity?.processStartTimeMs ?? trackedSession.processStartTimeMs },
      }),
    retireExactTerminalControlServiceability: async ({ attachmentInfo, terminalMode, stoppedAt }) => {
      return await retireExactTerminalControlServiceability({
        credentials: params.credentials,
        sessionId,
        attachmentId: attachmentInfo.attachmentId,
        terminalMode,
        stoppedAt,
      });
    },
  })(sessionId);
}

async function readExactTerminalAttachmentId(sessionId: string): Promise<string | null> {
  const state = await readTerminalHostAttachmentState({
    happyHomeDir: configuration.happyHomeDir,
    sessionId,
  }).catch((error: unknown) => {
    logger.debug('[SESSION STOP] Exact attachment recovery evidence is unavailable', {
      failureCause: projectActionFailureCauseV1(error, 'stop.attachment_recovery_read', { allowUnknownErrorCode: false }),
    });
    return { status: 'unreadable' as const, reason: 'io_error' as const };
  });
  return state.status === 'present' && state.info.version !== 1
    ? state.info.attachmentId
    : null;
}

async function cleanupStoppedSessionMarkersBestEffort(sessionId: string): Promise<void> {
  const markers = await listSessionMarkers();
  await Promise.all(
    markers
      .filter((marker) => marker.happySessionId === sessionId && !marker.hostedCommandEnded)
      .map((marker) => removeSessionMarkerIfOwned({ trackingKey: marker.trackingKey, happySessionId: marker.happySessionId,
        processStartTimeMs: marker.processStartTimeMs, processCommandHash: marker.processCommandHash,
      }).catch((error: unknown) => {
        logger.debug('[SESSION STOP] Stopped Session marker cleanup is incomplete', {
          failureCause: projectActionFailureCauseV1(error, 'stop.marker_cleanup', { allowUnknownErrorCode: false }),
        });
      })),
  );
}

/** Agent transition admits Stop under its own purpose for the exact source Session. */
export function resolveSessionStopEffectActionId(rootActionId: string | undefined) {
  return rootActionId === SESSION_AGENT_TRANSITION_ACTION_ID_V1 ? SESSION_AGENT_TRANSITION_ACTION_ID_V1 : 'session.stop';
}

/** The one read of the Machine that currently owns a Session's runner, for Stop. */
async function readStopOwningMachine(params: Readonly<{
  credentials: StoredCredentials;
  rawSession: NonNullable<Awaited<ReturnType<typeof fetchSessionByIdCompat>>>;
  signal?: AbortSignal;
  resolveAuthorizationHeaders?: Parameters<typeof recordSessionStopIntent>[0]['resolveAuthorizationHeaders'];
}>) {
  const { rawSession, signal } = params;
  const currentnessHeaders = rawSession.metadataLayoutVersion === 1
    ? params.resolveAuthorizationHeaders?.({ method: 'GET', path: '/v1/account/encryption/currentness' })
    : undefined;
  if (rawSession.metadataLayoutVersion === 1 && params.resolveAuthorizationHeaders && !currentnessHeaders) {
    throw createExternalActionHeaderRefusalError();
  }
  const accountCurrentness = rawSession.metadataLayoutVersion === 1
    ? await fetchAccountEncryptionCurrentness({
        credentials: params.credentials, token: params.credentials.token,
        ...(currentnessHeaders ? { authorizationHeaders: currentnessHeaders } : {}),
        ...(signal ? { signal } : {}),
      })
    : null;
  const owningMachine = resolveSessionOwningMachineId({
    credentials: params.credentials,
    rawSession,
    ...(accountCurrentness ? { accountEncryptionMode: accountCurrentness.mode } : {}),
  });
  return { accountCurrentness, owningMachine };
}

/**
 * The Machine that owns an exact Session's runner, read with the caller's own
 * credentials before any Action root is signed. Null when the Session is not
 * readable or its owner is not known; the Stop owner then decides as before.
 */
export async function readSessionStopOwningMachineId(params: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  signal?: AbortSignal;
}>): Promise<string | null> {
  const rawSession = await fetchSessionByIdCompat({ reason: 'session-control', token: params.credentials.token,
    sessionId: params.sessionId, ...(params.signal ? { signal: params.signal } : {}) });
  if (!rawSession || rawSession.id !== params.sessionId) return null;
  const { owningMachine } = await readStopOwningMachine({ credentials: params.credentials, rawSession,
    ...(params.signal ? { signal: params.signal } : {}) });
  return owningMachine.ok ? owningMachine.machineId : null;
}

export const SESSION_STOP_HOLD_FAILED_MESSAGE = 'Could not save the Stop hold until Resume. Try Stop again before sending another message.';

export async function requestSessionStop(params: Readonly<{
  /** Cleanup, handoff, and recovery stop the process without creating a person Stop hold. */
  stopIntent: SessionStopIntent;
  actionContext?: ActionExecutorContext;
  signal?: AbortSignal;
  credentials: StoredCredentials;
  idOrPrefix: string;
  /** Recovery binds this exact Session ID to its recorded Machine. */
  expectedMachineId?: string;
  serverFeaturesSnapshot?: CliServerFeaturesSnapshot;
  externalAction?: Parameters<typeof callMachineRpc>[0]['externalAction'];
  /** The Action host supplies its existing exact-Machine dispatch owner. */
  invokeMachineRpc?: typeof callMachineRpc;
  /** Private physical owner for an admitted recovery already on the Session's Machine. */
  localOwningMachineStop?: Readonly<{ machineId: string; stop: (sessionId: string) => Promise<StopSessionResult> }>;
  resolveAuthorizationHeaders?: Parameters<typeof recordSessionStopIntent>[0]['resolveAuthorizationHeaders'];
}>): Promise<RequestSessionStopResult> {
  const actionId = params.externalAction?.effectActionId ?? 'session.stop';
  const rootRequestId = params.externalAction?.context.actionRequestId;
  const stopRequestId = rootRequestId ?? randomUUID();
  // Ordinary root Actions carry their diagnostic context without a signed effect.
  // Correlate their phases without changing the Stop mutation/transport identity.
  const traceRequestId = rootRequestId ?? params.actionContext?.actionRequestId;
  const signal = params.signal ?? params.actionContext?.signal ?? params.externalAction?.context.signal;
  const resolved = await runTracedExternalActionStage(actionId, traceRequestId, 'stop.resolve_session', () => resolveSessionIdOrPrefix({
    reason: 'session-control',
    credentials: params.credentials,
    idOrPrefix: params.idOrPrefix,
    ...(params.expectedMachineId === undefined ? {} : { exact: true }),
    ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
    ...(signal ? { signal } : {}),
    ...(params.serverFeaturesSnapshot ? { serverFeaturesSnapshot: params.serverFeaturesSnapshot } : {}),
  }));
  if (!resolved.ok) {
    return {
      ok: false,
      code: resolved.code,
      ...(resolved.candidates ? { candidates: resolved.candidates } : {}),
    };
  }

  let holdFailure: SessionMetadataMutationFailureCodeV1 | undefined;
  const result = await (async (): Promise<RequestSessionStopResult> => {
  let phase = 'read_session';
  try {
    const rawSession = resolved.rawSession ?? await fetchSessionByIdCompat({
      reason: 'session-control',
      token: params.credentials.token,
      sessionId: resolved.sessionId,
      ...(signal ? { signal } : {}),
      ...(params.serverFeaturesSnapshot ? { serverFeaturesSnapshot: params.serverFeaturesSnapshot } : {}),
      ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
    });
    if (!rawSession) {
      return {
        ok: true,
        sessionId: resolved.sessionId,
        stopped: false,
        stopOutcome: {
          status: 'physical_stop_unconfirmed',
          reason: 'target_daemon_unavailable',
        },
      };
    }
    if (params.expectedMachineId !== undefined && rawSession.id !== resolved.sessionId) {
      return { ok: false, code: 'session_not_found' };
    }
    phase = 'read_account_currentness';
    const localStop = params.localOwningMachineStop;
    const stopAdmission = params.externalAction?.context.externalActionExecutionAuthorization?.binding.sessionStopAdmission;
    const admittedMachineId = stopAdmission?.sessionId === resolved.sessionId ? stopAdmission.machineId : undefined;
    // An encrypted guest's Run can't open its Session's private facts; its recovery already proved the Session is this Machine's.
    const { accountCurrentness, owningMachine } = admittedMachineId
      ? { accountCurrentness: null, owningMachine: { ok: true as const, machineId: admittedMachineId, stopRefusal: undefined } }
      : localStop && params.credentials.heldWorkflowRun
      ? { accountCurrentness: null, owningMachine: { ok: true as const, machineId: localStop.machineId, stopRefusal: undefined } }
      : await readStopOwningMachine({ credentials: params.credentials, rawSession,
        ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
        ...(signal ? { signal } : {}) });
    if (!owningMachine.ok || params.expectedMachineId !== undefined && owningMachine.machineId !== params.expectedMachineId) {
      return {
        ok: true,
        sessionId: resolved.sessionId,
        stopped: false,
        effectAttempted: false,
        stopOutcome: {
          status: 'physical_stop_unconfirmed',
          reason: 'target_daemon_unavailable',
        },
      };
    }
    const machineId = owningMachine.machineId;
    if (localStop && (params.stopIntent !== 'lifecycle_control' || localStop.machineId !== machineId)) {
      return { ok: false, code: 'unsupported' };
    }
    const controlIntent = resolveSessionExplicitControlIntent({ rawSession,
      actionContext: params.actionContext ?? params.externalAction?.context,
    });
    if (controlIntent === 'self_stop_forbidden') {
      return { ok: false, errorCode: 'unsupported_action', error: controlIntent, code: 'unsupported_action' };
    }
    if (controlIntent === 'unauthorized') {
      return { ok: false, errorCode: 'unsupported_action', error: 'target_outside_led_subtree', code: 'unsupported_action' };
    }
    if (params.stopIntent === 'explicit_stop' && owningMachine.stopRefusal) {
      return { ...owningMachine.stopRefusal, code: owningMachine.stopRefusal.errorCode };
    }
    phase = 'write_stop_intent';
    try {
      // The admitted guest's host can keep the wake hold without opening Account-private metadata.
      const stopBinding = params.externalAction?.context.externalActionExecutionAuthorization?.binding;
      const scopedHold = params.stopIntent === 'explicit_stop' && controlIntent === 'manager'
        && stopBinding?.accountEncryptionMode === 'e2ee' && stopBinding.accountId !== stopBinding.custodianAccountId
        && admittedMachineId && stopAdmission && stopAdmission.installationId === params.externalAction?.installationId;
      if (scopedHold) signal?.throwIfAborted();
      if (!scopedHold || !await keepScopedSessionStoppedByPerson(resolved.sessionId, {
        serverId: stopAdmission.homeId, accountId: stopAdmission.accountId,
        machineId: stopAdmission.machineId, installationId: stopAdmission.installationId,
      })) {
        await recordSessionStopIntent({
          credentials: params.credentials,
          sessionId: resolved.sessionId,
          rawSession,
          requestId: stopRequestId,
          actionContext: params.actionContext ?? params.externalAction?.context,
          stopIntent: params.stopIntent,
          ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
          ...(accountCurrentness ? { accountEncryptionCurrentness: accountCurrentness } : {}),
          ...(signal ? { signal } : {}),
        });
      }
    } catch (error) {
      holdFailure = readSessionMetadataMutationFailureCodeV1(error);
      logger.infoFile('[SESSION STOP] Stop hold not recorded', {
        sessionId: resolved.sessionId, phase, code: holdFailure,
        classification: classifyServerEndpointError(error),
      });
    }
    if (!rawSession.active && rawSession.lifecycleStateReason === MACHINE_DELETED_SESSION_LIFECYCLE_REASON) {
      return { ok: true, sessionId: resolved.sessionId, stopped: false,
        stopOutcome: { status: 'already_stopped', reason: 'no_runtime_session_inactive' } };
    }
    if (machineId) {
      phase = 'stop_owning_machine';
      const physicalStopResult = await runTracedExternalActionStage(actionId, traceRequestId, 'stop.owner_rpc', () => localStop
        ? localStop.stop(resolved.sessionId)
        : stopSessionOnOwningMachine({
          credentials: params.credentials,
          sessionId: resolved.sessionId,
          machineId,
          requestId: stopRequestId,
          // A signed Stop is proven for its exact operand, the Session alone.
          ...(params.stopIntent === 'explicit_stop' && controlIntent !== 'automatic' && !params.externalAction
            ? { stopIntent: params.stopIntent } : {}),
          ...(params.invokeMachineRpc ? { invokeMachineRpc: params.invokeMachineRpc } : {}),
          ...(signal ? { signal } : {}),
          ...(params.externalAction ? { externalAction: params.externalAction } : {}),
        }));
      // Only the sending transport can prove the RPC was never dispatched.
      // A receiver's effectAttempted field is diagnostic and grants no local authority.
      const serverId = configuration.activeServerId;
      const targetServerId = params.actionContext?.serverId;
      const mayStopOnThisMachine = !signal?.aborted
        && !params.externalAction
        && !params.actionContext?.externalActionExecutionAuthorization
        && MACHINE_STOP_NOT_SENT in physicalStopResult
        && (!targetServerId || await isServerProfileHomeIdentity(serverId, targetServerId))
        && await readRegisteredMachineId(serverId, readAccountIdFromToken(params.credentials.token)) === machineId;
      if (!mayStopOnThisMachine) {
        if ('ok' in physicalStopResult) {
          return { ...physicalStopResult, code: physicalStopResult.errorCode };
        }
        if (physicalStopResult.status === 'command_result') {
          return { ...physicalStopResult.result, ok: true };
        }
        if (physicalStopResult.status === 'stopped') {
          // Held startup recovery on the owning Machine has the exact runner's exit receipt.
          // Its Home projection can lag that receipt, including while the first input is still unaccepted.
          if (localStop && params.credentials.heldWorkflowRun) {
            return { ok: true, sessionId: resolved.sessionId, stopped: true };
          }
          phase = 'observe_inactive';
          const sessionInactive = await runTracedExternalActionStage(actionId, traceRequestId, 'stop.inactive_projection', () => readSessionInactive({
            token: params.credentials.token,
            sessionId: resolved.sessionId,
            serverFeaturesSnapshot: params.serverFeaturesSnapshot,
            ...(signal ? { signal } : {}),
            ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
          }));
          return sessionInactive === true
            ? { ok: true, sessionId: resolved.sessionId, stopped: true }
            : {
                ok: true,
                sessionId: resolved.sessionId,
                stopped: false,
                stopOutcome: {
                  status: 'stopped_projection_unconfirmed',
                  reason: 'relay_inactive_not_observed',
                },
              };
        }
        return {
          ok: true,
          sessionId: resolved.sessionId,
          stopped: false,
          ...('failureCause' in physicalStopResult ? { failureCause: physicalStopResult.failureCause } : {}),
          ...('effectAttempted' in physicalStopResult ? { effectAttempted: physicalStopResult.effectAttempted } : {}),
          stopOutcome: await stopOutcomeFromAttemptResult({
            result: physicalStopResult,
            token: params.credentials.token,
            sessionId: resolved.sessionId,
            serverFeaturesSnapshot: params.serverFeaturesSnapshot,
            targetKind: 'owning_machine',
            ...(signal ? { signal } : {}),
            ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
          }),
        };
      }
    }

    if (params.externalAction) {
      return { ok: true, sessionId: resolved.sessionId, stopped: false,
        stopOutcome: { status: 'physical_stop_unconfirmed', reason: 'target_daemon_unavailable' } };
    }
    phase = 'read_local_attachment';
    const exactAttachmentIdBeforeDaemonStop = await readExactTerminalAttachmentId(resolved.sessionId);
    signal?.throwIfAborted();
    let physicalStopResult: StopSessionAttemptResult;
    phase = 'stop_local_daemon';
    try {
      const daemonResult = params.stopIntent === 'lifecycle_control'
        ? await stopDaemonSession(resolved.sessionId, { stopIntent: params.stopIntent, ...(signal ? { signal } : {}) })
        : signal ? await stopDaemonSession(resolved.sessionId, { signal })
        : await stopDaemonSession(resolved.sessionId);
      physicalStopResult = daemonResult.status === 'not_sent' ? { status: 'not_found' } : daemonResult;
    } catch (error) {
      physicalStopResult = { status: 'incomplete', reason: 'transport_ambiguous',
        failureCause: projectActionFailureCauseV1(error, 'stop.local_daemon') };
    }
    // A transport failure may mean the daemon accepted Stop but the response was lost. Retry only
    // when a v2 attachment supplies immutable host identity; plain/legacy/unreadable paths retain
    // the single-actor fail-closed behavior.
    const mayRunExactAmbiguousFallback = physicalStopResult.status === 'incomplete'
      && physicalStopResult.reason === 'transport_ambiguous'
      && exactAttachmentIdBeforeDaemonStop !== null;
    if (!signal?.aborted && (physicalStopResult.status === 'not_found' || mayRunExactAmbiguousFallback)) {
      phase = 'stop_local_markers';
      physicalStopResult = await stopSessionViaMarkersBestEffort({
        credentials: params.credentials,
        sessionId: resolved.sessionId,
        ...(mayRunExactAmbiguousFallback && exactAttachmentIdBeforeDaemonStop
          ? { expectedTerminalAttachmentId: exactAttachmentIdBeforeDaemonStop }
          : {}),
      }).catch(
        (error: unknown): StopSessionAttemptResult => ({ status: 'incomplete', reason: 'marker_fallback_failed',
          failureCause: projectActionFailureCauseV1(error, 'stop.local_markers') }),
      );
    }
    if (physicalStopResult.status !== 'stopped') {
      return {
        ok: true,
        sessionId: resolved.sessionId,
        stopped: false,
        ...('failureCause' in physicalStopResult ? { failureCause: physicalStopResult.failureCause } : {}),
        ...('effectAttempted' in physicalStopResult ? { effectAttempted: physicalStopResult.effectAttempted } : {}),
        stopOutcome: await stopOutcomeFromAttemptResult({
          result: physicalStopResult,
          token: params.credentials.token,
          sessionId: resolved.sessionId,
          serverFeaturesSnapshot: params.serverFeaturesSnapshot,
          ...(signal ? { signal } : {}),
        }),
      };
    }
    phase = 'observe_inactive';
    const sessionInactive = await readSessionInactive({
      token: params.credentials.token,
      sessionId: resolved.sessionId,
      serverFeaturesSnapshot: params.serverFeaturesSnapshot,
      ...(signal ? { signal } : {}),
    });
    if (sessionInactive === true) {
      await cleanupStoppedSessionMarkersBestEffort(resolved.sessionId).catch((error: unknown) => {
        logger.debug('[SESSION STOP] Stopped Session marker inventory is unavailable', {
          failureCause: projectActionFailureCauseV1(error, 'stop.marker_inventory_cleanup', { allowUnknownErrorCode: false }),
        });
      });
      return {
        ok: true,
        sessionId: resolved.sessionId,
        stopped: true,
      };
    }
    return {
      ok: true,
      sessionId: resolved.sessionId,
      stopped: false,
      stopOutcome: {
        status: 'stopped_projection_unconfirmed',
        reason: 'relay_inactive_not_observed',
      },
    };
  } catch (error) {
    const failureCause = projectActionFailureCauseV1(error, `stop.${phase}`);
    // Keep exception messages, request payloads and credentials out of this diagnostic.
    logger.infoFile('[SESSION STOP] Stop request failed', {
      sessionId: resolved.sessionId,
      phase,
      classification: classifyServerEndpointError(error),
      failureCause,
    });
    return {
      ok: true,
      sessionId: resolved.sessionId,
      stopped: false,
      failureCause,
      stopOutcome: {
        status: 'physical_stop_unconfirmed',
        reason: 'unexpected_error',
      },
    };
  }
  })();
  if (!holdFailure) return result;
  const hold = { holdRecorded: false as const, holdFailure };
  const details = { ...result, ...hold };
  if (!result.ok) {
    if (!('errorCode' in result)) return details;
    const primaryDetails = result.details;
    return { ...result, ...hold, details: { ...(isRecord(primaryDetails) ? primaryDetails
      : primaryDetails === undefined ? {} : { primaryDetails }), ...hold } };
  }
  // The hold message only speaks for a Stop that succeeded; an unconfirmed Stop keeps its own outcome.
  if (result.stopped === false && result.stopOutcome?.status === 'physical_stop_unconfirmed') return details;
  return { ...details, ok: false, code: holdFailure, errorCode: holdFailure,
    error: SESSION_STOP_HOLD_FAILED_MESSAGE, details };
}
