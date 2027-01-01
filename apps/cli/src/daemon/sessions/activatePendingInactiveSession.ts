import { decodeEncryptedDataKeyEnvelopeV1Base64, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import { startedWithoutAccountKey, type StoredCredentials } from '@/persistence';
import { projectSessionWakeLaunchFromMetadata } from '@happier-dev/agents/session/controls/vendorResumePolicy';
import { isExternalSessionTakeoverRequiredV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import { readPendingQueueV2ActivationEligibilityFromServer, readPendingQueueV2ActivationCandidateFromServer, updatePendingQueueV2RequestedAction } from '@/api/session/pendingQueueV2Transport';
import { readSessionAccessGrants, SessionAccessGrantEnvelopeHostError } from '@/api/sessionAccessGrantEnvelopeHost';
import { SESSION_METADATA_LAYOUT_VERSION_V1, SessionTeamShareStatementV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { reportPendingSessionActivationFailure } from '@/api/session/pendingActivationTransport';
import { buildInactiveSessionResumeSpawnOptions, type BuildInactiveSessionResumeSpawnOptionsParams } from '@/daemon/sessions/runtimeSnapshot/buildInactiveSessionResumeSpawnOptions';
import { recoverLegacyResumeAgentAdmission } from '@/daemon/spawn/recoverLegacyResumeAgentAdmission';
import { isPluginCensusHomeUnreachable } from '@/plugins/projection/registry/builtIn/enablement';
import { resolveBackendTargetFromSessionMetadata } from '@/session/backendTargets/resolveBackendTargetFromSessionMetadata';
import { PersistedProviderResumeBindingError } from '@/providers/lifecycle/readPersistedResumeSelection';
import { buildProviderSpawnErrorResult } from '@/daemon/spawn/buildProviderSpawnErrorResult';
import { SPAWN_SESSION_ERROR_CODES, type SpawnSessionOptions, type SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { withCliReadRecoveryHistory } from '@/api/client/accountKvJsonTransport';
import { refreshOwnSessionOwnerMetadata } from '@/session/metadata/updateSessionMetadataWithRetry';
import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { hasRetiredSessionOwnerMetadata, openSessionForRead, openSessionMessageContent, SessionMessageContentError,
  tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionByIdCompat, type RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { fetchAccountEncryptionCurrentness } from '@/api/client/connectedServiceCredentialApi';
import { admitCliReportedAccountMode, CliAccountModeDowngradeUnverifiedError } from '@/api/client/accountModeAdmission';
import { peekObservedAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { logger } from '@/ui/logger';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import type { AdmittedSessionOwnerRead } from '../agentIsolation/agentIsolationAccountCustody';
import type { AdmittedRequesterSessionBootstrap } from '../sessionEncryption/requesterSessionCredentials';
import { buildPendingSessionWakeBindingV1, type SessionInputMachineTargetV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { CurrentMachineExecutionOriginContext } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import { isSessionSpawnBrokerUnavailable, normalizeSpawnSessionErrorDetail, readSpawnSessionRefusalCode } from '@happier-dev/protocol/spawnSession';
import { isSpawnSessionWebhookTimeout } from '@happier-dev/protocol/sessions/creation/spawnSessionErrorCode';
import { readSessionAutoResumeRefusalV1, readSessionStopHoldCauseV1, resolveGuestSessionAutoResumeAdmissionV1, resolveSessionAutoResumeAdmissionV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { isSessionOpenRequestV1 } from '@happier-dev/protocol/sessions/pending/sessionOpenRequestV1';
import { readConnectedServiceUxDiagnosticFromError } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import type { SpawnFailureV1 } from '@happier-dev/protocol/machines/processes/spawnFailureV1';
import type { RequesterWorkAttributionV1 } from '../lifecycle/requesterWorkAttribution';
import { PendingActivationRuntimeFailureReasonV1Schema, type PendingActivationAuthorizationV1, type PendingActivationFailureDetailsV1 } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import { admitOwnEncryptedPendingWake, type OwnSessionLocalConversation } from '../sessionEncryption/ownMachineAccountKeys';
import { confirmOwnSessionWakeLaunch, readOwnSessionWakeEvidence } from './ownSessionWakeEvidence';
import type { ExternalSessionOperationExclusionOwner } from '@/session/external/operationExclusion';

export type AwaitSourceHandoff = (sessionId: string) => ReturnType<ExternalSessionOperationExclusionOwner['waitForSourceHandoff']>;

export type PendingInactiveSessionActivationResult =
  | Readonly<{ status: 'activated' }>
  | Readonly<{
      status: 'not-needed';
      reason:
        | 'pending-resolved'
        | 'already-running'
        | 'authorization-stale'
        | 'target-mismatch'
        | 'held'
        | 'snapshot-stale'
        | 'account-key-pending'
        | 'spawn-retryable'
        | 'spawn-ambiguous';
    }>
  | Readonly<{
      status: 'rejected';
      failureDetails?: PendingActivationFailureDetailsV1;
      reason:
        | 'ineligible'
        | 'identity-unavailable'
        | 'session-directory-missing'
        | 'spawn-rejected';
    }>;

export function assertPendingActivationReceiptApplied(result: PendingInactiveSessionActivationResult): void {
  if (result.status === 'not-needed'
    && (result.reason === 'snapshot-stale' || result.reason === 'spawn-retryable' || result.reason === 'spawn-ambiguous')) {
    throw new Error(`pending_activation_${result.reason}`);
  }
}

export type PendingInactiveSessionActivationRejected = Readonly<{
  sessionId: string;
  reason: Extract<PendingInactiveSessionActivationResult, { status: 'rejected' }>['reason'];
  requester?: RequesterWorkAttributionV1;
  failure?: SpawnFailureV1;
  failureDetails?: PendingActivationFailureDetailsV1;
}>;

/** Host-private current input demand, supplied only after the Pending owner's reads. */
export type PendingSessionResumeAdmission = Pick<PendingActivationAuthorizationV1, 'requestId' | 'requestedAt'> & Readonly<{
  personMessageAt?: number;
  admittedSessionOwnerRead?: AdmittedSessionOwnerRead;
}>;
export type PendingSessionResumePort = (options: SpawnSessionOptions,
  pendingActivation?: PendingSessionResumeAdmission, signal?: AbortSignal) => Promise<SpawnSessionResult>;

type PendingInactiveSessionActivationParams = Readonly<{
  credentials: StoredCredentials;
  machineId: string;
  sessionId: string;
  requestId: string;
  pendingVersion: number;
  spawnSessionForInternalResume: PendingSessionResumePort;
  signal?: AbortSignal;
  awaitSourceHandoff?: AwaitSourceHandoff;
  /** Waits for a start of the Session that is under way here, then says whether its process runs. */
  isSessionStartedHere?: (sessionId: string) => Promise<boolean>;
  /** Settles when the guest publishes startup isolation, or returns false if the connection retires first. */
  waitForStartupAgentIsolation?: () => Promise<boolean>;
  /** This discovery pass may revisit a broker refusal once its endpoint is acknowledged. */
  retryAfterEndpointPublication?: Promise<boolean>;
  /** Supplied only by the canonical requester runtime resolver, never a pending hint. */
  requester?: Pick<AdmittedRequesterSessionBootstrap, 'attribution' | 'serverHttpBaseUrl' | 'isCurrent'>;
  expectedTarget?: SessionInputMachineTargetV1;
  activateWithRequesterCustody?: (authorization: PendingActivationAuthorizationV1) => Promise<PendingInactiveSessionActivationResult | null>;
  resolveCurrentMachineExecutionOriginContext?: () => Promise<CurrentMachineExecutionOriginContext | null>;
  onActivationRejected?: (event: PendingInactiveSessionActivationRejected) => Promise<void>;
}>;

export async function activatePendingInactiveSession(
  params: PendingInactiveSessionActivationParams,
  requesterSnapshotAfterSourceHandoff?: RawSessionRecord,
): Promise<PendingInactiveSessionActivationResult> {
  return params.requester
    ? await runWithServerHttpBaseUrl(params.requester.serverHttpBaseUrl, () =>
      activateAtAdmittedHome(params, requesterSnapshotAfterSourceHandoff))
    : await activateAtAdmittedHome(params);
}

async function activateAtAdmittedHome(
  params: PendingInactiveSessionActivationParams,
  requesterSnapshotAfterSourceHandoff?: RawSessionRecord,
): Promise<PendingInactiveSessionActivationResult> {
  // Account reconnect scans see every owned Session. Only its admitted Machine
  // may terminalize activation, including when resume metadata cannot be opened.
  const matchesMachine = (authorization: PendingActivationAuthorizationV1) =>
    [authorization.admittedTarget?.machineId, authorization.managedWakeTargetV1?.enrolledMachineId]
      .every(machineId => machineId === undefined || machineId === params.machineId);
  const matchesTarget = (actual: SessionInputMachineTargetV1 | undefined) => !params.expectedTarget || actual !== undefined
    && actual.homeId === params.expectedTarget.homeId && actual.accountId === params.expectedTarget.accountId
    && actual.sessionId === params.expectedTarget.sessionId && actual.machineId === params.expectedTarget.machineId
    && actual.installationId === params.expectedTarget.installationId;
  let ownSelfTarget: SessionInputMachineTargetV1 | undefined;
  const bindOwnSelfTarget = (dataEncryptionKey: string | null | undefined, target: SessionInputMachineTargetV1 | undefined) => {
    if (params.requester || !dataEncryptionKey) return true;
    const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(dataEncryptionKey);
    if (!envelope || readEncryptedDataKeyEnvelopeV1Tag(envelope) !== ENCRYPTED_DATA_KEY_SELF_TAG) return true;
    if (!target?.installationId || target.sessionId !== params.sessionId || target.machineId !== params.machineId) return false;
    ownSelfTarget = target;
    return true;
  };
  const isCurrent = async () => {
    try {
      const target = params.expectedTarget ?? ownSelfTarget;
      if (target) {
        const origin = await params.resolveCurrentMachineExecutionOriginContext?.();
        if (origin?.serverIdentityId !== target.homeId || origin.machineId !== target.machineId) return false;
      }
      if (ownSelfTarget && (readAccountIdFromToken(params.credentials.token) !== ownSelfTarget.accountId
        || readInstallationIdentityIfExistsSync()?.installationId !== ownSelfTarget.installationId)) return false;
      return params.requester ? await params.requester.isCurrent() : true;
    }
    catch { return false; }
  };
  if (params.requester && params.requester.attribution.machineId !== params.machineId) {
    return { status: 'not-needed', reason: 'target-mismatch' };
  }
  if (!await isCurrent()) return { status: 'not-needed', reason: 'authorization-stale' };
  const handoff = await params.awaitSourceHandoff?.(params.sessionId);
  if (handoff === 'aborted' || handoff === 'unavailable') return { status: 'not-needed', reason: 'spawn-retryable' };
  // Only the requester read from this activation can cross this boundary.
  // A local handoff wait or a retry takes a new row from Home.
  const rawSession = (params.awaitSourceHandoff ? undefined : requesterSnapshotAfterSourceHandoff) ?? await fetchSessionByIdCompat({
    token: params.credentials.token,
    sessionId: params.sessionId,
    reason: 'manual-recovery',
    waitForRateLimit: params.signal,
  });
  if (!rawSession || rawSession.id !== params.sessionId || !await isCurrent()
    || params.requester && readSessionAccessProjectionRoleV1(rawSession) !== 'owner') {
    return { status: 'not-needed', reason: 'authorization-stale' };
  }
  const authorization = rawSession.pendingActivationAuthorization;
  if (authorization && !matchesMachine(authorization)) return { status: 'not-needed', reason: 'target-mismatch' };
  if (
    !authorization
    || authorization.requestId !== params.requestId
    || authorization.status !== 'waiting'
    || !matchesTarget(authorization.admittedTarget)
    || !bindOwnSelfTarget(rawSession.dataEncryptionKey, authorization.admittedTarget)
    || ownSelfTarget && !await isCurrent()
  ) {
    return { status: 'not-needed', reason: 'authorization-stale' };
  }
  const requesterActivation = await params.activateWithRequesterCustody?.(authorization);
  if (requesterActivation) return requesterActivation;
  // `active` is a relay projection, not runner liveness. After a daemon restart it can remain
  // true while this machine tracks no consumer. The spawn owner below is the single authority:
  // it adopts a serviceable runner and spawns only after proving one absent.
  const rejectTerminal = async (
    reason: Extract<PendingInactiveSessionActivationResult, { status: 'rejected' }>['reason'],
    failure?: SpawnFailureV1,
    spawnErrorCode?: PendingActivationFailureDetailsV1['spawnErrorCode'],
    runtimeReason?: PendingActivationFailureDetailsV1['runtimeReason'],
  ): Promise<PendingInactiveSessionActivationResult> => {
    if (!await isCurrent()) return { status: 'not-needed', reason: 'authorization-stale' };
    const failureDetails: PendingActivationFailureDetailsV1 = { reason, ...(spawnErrorCode ? { spawnErrorCode } : {}),
      ...(runtimeReason ? { runtimeReason } : {}) };
    const report = await reportPendingSessionActivationFailure({
      token: params.credentials.token,
      sessionId: params.sessionId,
      requestId: params.requestId,
      requestedAt: authorization.requestedAt,
      failureCode: 'runtime_start_failed',
      failureDetails,
    });
    if (!report.didFail) return { status: 'not-needed', reason: 'authorization-stale' };
    if (runtimeReason !== 'held_by_person' && await isCurrent()) await params.onActivationRejected?.({ sessionId: params.sessionId, reason, failureDetails,
      ...(params.requester ? { requester: params.requester.attribution } : {}), ...(failure ? { failure } : {}) });
    return { status: 'rejected', reason, failureDetails };
  };
  if (rawSession.archivedAt !== null && rawSession.archivedAt !== undefined) {
    return await rejectTerminal('ineligible');
  }
  if (
    typeof rawSession.pendingVersion === 'number'
    && rawSession.pendingVersion < params.pendingVersion
  ) {
    return { status: 'not-needed', reason: 'snapshot-stale' };
  }
  if (authorization.managedWakeTargetV1 && params.waitForStartupAgentIsolation
    && !await params.waitForStartupAgentIsolation()) {
    return { status: 'not-needed', reason: 'spawn-retryable' };
  }

  const pendingEligibility = await readPendingQueueV2ActivationEligibilityFromServer({
    token: params.credentials.token,
    sessionId: params.sessionId,
    requestId: params.requestId,
  });
  if (!await isCurrent()) return { status: 'not-needed', reason: 'authorization-stale' };
  if (pendingEligibility === 'missing' || pendingEligibility === 'claimed') {
    return { status: 'not-needed', reason: 'pending-resolved' };
  }
  if (pendingEligibility === 'ineligible') return await rejectTerminal('ineligible');

  const accountModeRead = { token: params.credentials.token, credentials: params.credentials };
  // This read opens stored owner metadata. Only a scoped, admitted observation
  // can avoid Home. Writes that consume an Account cursor keep their own fresh fence.
  let observedMode = peekObservedAccountEncryptionCurrentness({
    token: params.credentials.token, serverBaseUrl: resolveServerHttpBaseUrl(),
  })?.mode;
  if (observedMode) {
    try {
      await admitCliReportedAccountMode(observedMode, params.credentials);
    } catch (error) {
      if (!(error instanceof CliAccountModeDowngradeUnverifiedError)) throw error;
      // The in-hand credential can advance before the matching Account update.
      observedMode = undefined;
    }
  }
  const accountEncryptionMode = observedMode ?? (await fetchAccountEncryptionCurrentness(accountModeRead)).mode;
  if (!await isCurrent()) return { status: 'not-needed', reason: 'authorization-stale' };

  const readAuthorizedActivationSnapshot = async (mode: 'plain' | 'e2ee') => {
    // Linearize against Pending mutation transactions without introducing a
    // second claim owner: read the exact row first, then the Session authorization
    // and state. The exact message still has to open before authorizing a start.
    const requestedPending = { token: params.credentials.token, sessionId: params.sessionId, requestId: params.requestId };
    const ownEncrypted = !params.requester && mode === 'e2ee';
    const pendingCandidate = await readPendingQueueV2ActivationCandidateFromServer(requestedPending);
    if (pendingCandidate.status !== 'eligible') {
      return { ok: false as const, reason: 'pending-resolved' as const };
    }
    const serverHttpBaseUrl = resolveServerHttpBaseUrl();
    const finalRawSession = await fetchSessionByIdCompat({
      token: params.credentials.token,
      serverUrl: serverHttpBaseUrl,
      sessionId: params.sessionId,
      reason: 'manual-recovery',
      waitForRateLimit: params.signal,
    });
    const finalAuthorization = finalRawSession?.pendingActivationAuthorization;
    if (
      !finalRawSession
      || finalRawSession.id !== params.sessionId
      || !finalAuthorization
      || finalAuthorization.requestId !== params.requestId
      || finalAuthorization.requestedAt !== authorization.requestedAt
      || finalAuthorization.status !== 'waiting'
      || !matchesMachine(finalAuthorization)
      || !matchesTarget(finalAuthorization.admittedTarget)
      || !bindOwnSelfTarget(finalRawSession.dataEncryptionKey, finalAuthorization.admittedTarget)
      || !await isCurrent()
      || params.requester && readSessionAccessProjectionRoleV1(finalRawSession) !== 'owner'
    ) {
      return { ok: false as const, reason: 'authorization-stale' as const };
    }
    if (finalRawSession.archivedAt !== null && finalRawSession.archivedAt !== undefined) {
      return { ok: false as const, reason: 'authorization-stale' as const };
    }

    // This daemon is replaced as soon as the Account key arrives, and a Session started before then loses its
    // sign-in. The next daemon looks again and starts it with the key.
    if (ownEncrypted && startedWithoutAccountKey(params.credentials)) {
      return { ok: false as const, reason: 'account-key-pending' as const };
    }
    const openedSession = ownEncrypted
      ? await openSessionForRead({ credentials: params.credentials, rawSession: finalRawSession, accountEncryptionMode: mode })
      : null;
    return {
      ok: true as const,
      admittedSessionOwnerRead: { token: params.credentials.token, serverHttpBaseUrl, session: finalRawSession },
      finalRawSession,
      finalAuthorization,
      pendingCandidate,
      ownEncrypted,
      openedSession,
      metadata: ownEncrypted ? openedSession?.ownerMetadata ?? null
        : tryDecryptSessionOwnerMetadataView({ credentials: params.credentials, rawSession: finalRawSession, accountEncryptionMode: mode }),
    };
  };

  let activationMode = accountEncryptionMode;
  let finalSnapshot = await readAuthorizedActivationSnapshot(activationMode);
  if (finalSnapshot.ok && observedMode && (!finalSnapshot.metadata
    || finalSnapshot.ownEncrypted && finalSnapshot.finalRawSession.encryptionMode === 'plain')) {
    logger.infoFile('[pendingQueue] refreshing Account encryption mode to open activation metadata', { sessionId: params.sessionId });
    activationMode = (await fetchAccountEncryptionCurrentness(accountModeRead)).mode;
    if (!await isCurrent()) return { status: 'not-needed', reason: 'authorization-stale' };
    // The fallback crossed Home after the preceding fence. Revalidate exact Pending
    // and Session authority before allowing the refreshed metadata to authorize spawn.
    finalSnapshot = await readAuthorizedActivationSnapshot(activationMode);
  }
  if (finalSnapshot.ok && !params.requester && params.credentials.encryption && (!finalSnapshot.metadata
    || finalSnapshot.openedSession?.keyCustody === 'predecessor'
    || finalSnapshot.ownEncrypted && hasRetiredSessionOwnerMetadata({
      credentials: params.credentials, rawSession: finalSnapshot.finalRawSession, accountEncryptionMode: activationMode,
    }))) {
    // An own Session from before a recovery-key replacement: its write owner refreshes the envelopes for current custody.
    const { finalRawSession: rawSession, openedSession } = finalSnapshot;
    const cryptoContext = openedSession?.crypto;
    if (cryptoContext?.mode === 'plain') {
      const accountEncryptionCurrentness = await fetchAccountEncryptionCurrentness(accountModeRead);
      await withCliReadRecoveryHistory({ credentials: params.credentials, admittedCurrentness: accountEncryptionCurrentness,
        signal: params.signal }, history => refreshOwnSessionOwnerMetadata({ credentials: params.credentials,
        sessionId: params.sessionId, rawSession, accountEncryptionCurrentness, cryptoContext, history, signal: params.signal }));
    } else {
      await resolveSessionTransportContext({ reason: 'manual-recovery', credentials: params.credentials,
        idOrPrefix: params.sessionId, exact: true, session: rawSession });
    }
    if (!await isCurrent()) return { status: 'not-needed', reason: 'authorization-stale' };
    finalSnapshot = await readAuthorizedActivationSnapshot(activationMode);
  }
  if (!finalSnapshot.ok) return { status: 'not-needed', reason: finalSnapshot.reason };
  const { finalRawSession, finalAuthorization, pendingCandidate, metadata, ownEncrypted, openedSession } = finalSnapshot;
  // A start moves the Session to the new metadata layout, which ends the proof that admitted it. The running Session takes its message itself.
  const rejectUnproved = async (): Promise<PendingInactiveSessionActivationResult> => {
    if (await params.isSessionStartedHere?.(params.sessionId)) return { status: 'not-needed', reason: 'already-running' };
    return await rejectTerminal('identity-unavailable', undefined, undefined, 'encryption_material_unavailable');
  };
  /** The message stays queued and asks for no start any more. */
  const holdWithoutStart = async (runtimeReason?: 'held_by_person'): Promise<PendingInactiveSessionActivationResult> => {
    if (await params.isSessionStartedHere?.(params.sessionId)) return { status: 'not-needed', reason: 'already-running' };
    if (!await isCurrent()) return { status: 'not-needed', reason: 'authorization-stale' };
    if (pendingCandidate.targetsExecutionRun || runtimeReason) return await rejectTerminal('ineligible', undefined, undefined, runtimeReason);
    await updatePendingQueueV2RequestedAction({ token: params.credentials.token, sessionId: params.sessionId, localId: params.requestId,
      requestedAction: pendingCandidate.requestedAction, resumeWhenAvailable: false,
      resolveAuthorizationHeaders: () => ({ Authorization: `Bearer ${params.credentials.token}` }) });
    return { status: 'not-needed', reason: 'held' };
  };
  if (!metadata) return ownEncrypted ? await rejectUnproved() : await rejectTerminal('identity-unavailable');
  // Pending delivery must not spawn a runtime for a conversation begun outside
  // Happier — External Sessions takeover owns that activation, and the Session
  // takes the message once it runs. An unresolved link waits the same way.
  if (isExternalSessionTakeoverRequiredV1(metadata)) return await holdWithoutStart();
  if (pendingCandidate.targetsExecutionRun && !isSessionFreeOfStop(metadata)) return await holdWithoutStart();
  const ownerAccountId = finalAuthorization.admittedTarget?.accountId ?? readAccountIdFromToken(params.credentials.token);
  const guestAccountId = pendingCandidate.authorAccountId !== ownerAccountId ? pendingCandidate.authorAccountId : null;
  // The owner's message or press ends a Stop. A message of a guest, an Embed's visitor or a token with its own models or
  // permission modes doesn't: it stays queued and asks for no start any more.
  if (!pendingCandidate.startAskedByOwner) {
    if (guestAccountId) {
      const admission = resolveGuestSessionAutoResumeAdmissionV1({ metadata, machineAvailable: true, authorityAvailable: true,
        managedWakeAdmitted: finalAuthorization.managedWakeTargetV1 !== undefined });
      if (admission !== 'eligible') {
        // Only the private owner metadata proves a manual Stop. Normal messages keep their existing queued hold.
        if (admission === 'held_by_person'
          && finalRawSession.metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1
          && readSessionStopHoldCauseV1(metadata) === 'held_by_person'
          && pendingCandidate.content) {
          const crypto = openedSession?.crypto ?? (finalRawSession.encryptionMode === 'plain' ? { mode: 'plain' as const, ctx: null } : null);
          if (crypto) {
            let message: unknown;
            try {
              message = openSessionMessageContent({ ...crypto, content: pendingCandidate.content });
            } catch (error) {
              if (!(error instanceof SessionMessageContentError)) throw error;
            }
            if (isSessionOpenRequestV1(message)) return await holdWithoutStart(admission);
          }
        }
        return await holdWithoutStart();
      }
    } else if (pendingCandidate.sentWithLimitedAccess && !isSessionFreeOfStop(metadata)) {
      return await holdWithoutStart();
    }
  }
  let admittedPendingSessionAttach: SpawnSessionOptions['admittedPendingSessionAttach'];
  let nativeResume: OwnSessionLocalConversation | undefined;
  const owner = openedSession?.rawOwnerMetadata;
  const birthMachineId = owner?.system?.sessionCreationCorrespondenceV1?.recipe.execution.machineId;
  if (ownEncrypted) {
    // Only the Session's own computer holds its local evidence, so only that computer may refuse the message.
    if ((metadata.machineId || birthMachineId) !== params.machineId) return { status: 'not-needed', reason: 'target-mismatch' };
    if (!openedSession?.crypto || !pendingCandidate.content) return await rejectUnproved();
    const crypto = openedSession.crypto;
    let message: unknown;
    try {
      message = openSessionMessageContent({ ...crypto, content: pendingCandidate.content });
    } catch (error) {
      if (error instanceof SessionMessageContentError) return await rejectUnproved();
      throw error;
    }
    const installedAccountId = readAccountIdFromToken(params.credentials.token);
    const evidence = await readOwnSessionWakeEvidence({
      credentials: params.credentials, sessionId: params.sessionId, rawSession: finalRawSession, opened: openedSession,
      accountEncryptionMode: activationMode,
    });
    if (!evidence) return await rejectUnproved();
    const { accountMadeSessionKey } = evidence;
    const target = finalAuthorization.admittedTarget;
    const origin = target && !accountMadeSessionKey ? await params.resolveCurrentMachineExecutionOriginContext?.() : null;
    const binding = target && target.sessionId === params.sessionId && target.machineId === params.machineId
      && origin?.serverIdentityId === target.homeId && origin.machineId === target.machineId
      && installedAccountId === target.accountId
      && readInstallationIdentityIfExistsSync()?.installationId === target.installationId
      ? buildPendingSessionWakeBindingV1({ target, localId: params.requestId, launch: projectSessionWakeLaunchFromMetadata(metadata),
        sessionKey: crypto.ctx?.encryptionKey ?? null })
      : null;
    const decision = await admitOwnEncryptedPendingWake({
      installed: params.credentials, message, accountMadeSessionKey, binding,
      guest: guestAccountId ? {
        accountId: guestAccountId,
        statement: SessionTeamShareStatementV1Schema.safeParse(metadata.teamShareStatementV1).data,
        readCurrentAccess: async () => {
          try {
            const access = await readSessionAccessGrants({ token: params.credentials.token,
              serverHttpBaseUrl: resolveServerHttpBaseUrl(), sessionId: params.sessionId, recipientAccountId: guestAccountId });
            return access.visibility === 'complete' && access.recipientAccess?.accountId === guestAccountId
              ? access.recipientAccess.effectiveAccess : null;
          } catch (error) {
            if (error instanceof SessionAccessGrantEnvelopeHostError && (error.status === 403 || error.status === 404)) return null;
            throw error;
          }
        },
      } : undefined,
      verifyLocalNativeResume: evidence.verifyLocalNativeResume,
    });
    if (!decision) {
      if (finalRawSession.encryptionMode === 'plain' && !guestAccountId && !pendingCandidate.sentWithLimitedAccess) {
        return await holdWithoutStart();
      }
      return await rejectUnproved();
    }
    nativeResume = decision.nativeResume;
    admittedPendingSessionAttach = { sessionId: params.sessionId, context: evidence.attach };
  }
  let result: SpawnSessionResult | undefined;
  try {
    const resumeOptionsInput: BuildInactiveSessionResumeSpawnOptionsParams = {
      sessionId: params.sessionId,
      rawSession: ownEncrypted
        ? { runtimeActivityRevision: finalRawSession.runtimeActivityRevision }
        : finalRawSession,
      ...(ownEncrypted ? { fallbackMachineId: birthMachineId } : {}),
      metadata,
      ...(nativeResume ? { incomingOptions: { resume: nativeResume.vendorResumeId } } : {}),
      initialTranscriptAfterSeq: finalRawSession.seq,
      executionAuthorization: {
        provenance: 'user_request',
        requestId: params.requestId,
        requestedAt: authorization.requestedAt,
      },
    };
    let options = buildInactiveSessionResumeSpawnOptions(resumeOptionsInput);
    if (!options) {
      const admission = await recoverLegacyResumeAgentAdmission(resolveBackendTargetFromSessionMetadata(metadata), params.signal);
      if (admission.kind === 'refused') result = admission.error;
      if (admission.kind === 'refreshed') options = buildInactiveSessionResumeSpawnOptions(resumeOptionsInput);
    }
    if (options) {
      if (options.machineId !== params.machineId) {
        return { status: 'not-needed', reason: 'target-mismatch' };
      }

      if (openedSession && admittedPendingSessionAttach && !await confirmOwnSessionWakeLaunch({
        credentials: params.credentials, sessionId: params.sessionId, rawSession: finalRawSession, opened: openedSession,
        accountEncryptionMode: activationMode, attach: admittedPendingSessionAttach.context, nativeResume, options,
      })) return await rejectUnproved();
      if (!await isCurrent()) return { status: 'not-needed', reason: 'authorization-stale' };
      result = await params.spawnSessionForInternalResume({
        ...options,
        ...(admittedPendingSessionAttach ? { admittedPendingSessionAttach } : {}),
        ...(params.requester ? { requesterWorkAttributionV1: params.requester.attribution,
          verifyRequesterMachineAdmissionCurrent: isCurrent } : {}),
      }, { requestId: finalAuthorization.requestId, requestedAt: finalAuthorization.requestedAt,
        ...(!params.requester ? { admittedSessionOwnerRead: finalSnapshot.admittedSessionOwnerRead } : {}),
        ...(pendingCandidate.personMessageAt === undefined ? {} : { personMessageAt: pendingCandidate.personMessageAt }) });
    }
  } catch (error) {
    if (!(error instanceof PersistedProviderResumeBindingError)) throw error;
    result = buildProviderSpawnErrorResult(error.providerError);
  }
  if (!result) return await rejectTerminal('identity-unavailable');
  const outcome = classifyPendingActivationSpawnResult(result, params.sessionId);
  if (outcome.status === 'not-needed' && result.type === 'error' && isSessionSpawnBrokerUnavailable(result)
    && await params.retryAfterEndpointPublication) {
    // Re-enter the existing activation owner for this exact demand, without
    // repeating discovery or waiting for other Sessions' recovery to settle.
    return activatePendingInactiveSession({ ...params, retryAfterEndpointPublication: undefined });
  }
  if (outcome.status !== 'rejected') return outcome;
  const { reason, spawnErrorCode, runtimeReason } = outcome.failureDetails;
  return await rejectTerminal(reason, outcome.failure, spawnErrorCode, runtimeReason);
}

function isSessionFreeOfStop(metadata: Record<string, unknown>): boolean {
  return resolveSessionAutoResumeAdmissionV1({ metadata, machineAvailable: true, authorityAvailable: true }) === 'eligible';
}

type PendingActivationSpawnOutcome =
  | Readonly<{ status: 'activated' }>
  | Readonly<{ status: 'not-needed'; reason: 'held' | 'spawn-retryable' | 'spawn-ambiguous' }>
  | Readonly<{
      status: 'rejected';
      failure?: SpawnFailureV1;
      failureDetails: PendingActivationFailureDetailsV1 & Readonly<{ reason: 'session-directory-missing' | 'spawn-rejected' }>;
    }>;

/** What a launch for a waiting message means for that message: it runs, it keeps waiting, or its person is told why not. */
export function classifyPendingActivationSpawnResult(result: SpawnSessionResult, sessionId: string): PendingActivationSpawnOutcome {
  if (
    (result.type === 'error' && isSpawnSessionWebhookTimeout(result.errorCode))
    || (result.type === 'success' && result.sessionId !== sessionId)
  ) {
    return { status: 'not-needed', reason: 'spawn-ambiguous' };
  }
  if (result.type === 'success') return { status: 'activated' };
  const refusal = result.type === 'error' ? readSessionAutoResumeRefusalV1(result.errorDetail) : null;
  // Only a person ends a Stop or an archive. Asking again would keep the change feed at this message.
  if (refusal === 'held_by_person' || refusal === 'archived') return { status: 'not-needed', reason: 'held' };
  // A direct transport refusal at plugin admission happens before the Agent can take the message.
  const launchError = result.type === 'error' && result.errorDetail?.kind === 'launch_error' ? result.errorDetail : undefined;
  if (result.type === 'error' && (
    launchError?.code === 'plugin_account_census_failed' && isPluginCensusHomeUnreachable({
      code: launchError.code, unavailableCause: launchError.failureCause?.actionCause,
    })
    || result.errorCode === SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE
    || result.errorCode === SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED && (
      result.runtimeFailureReason === 'transport_unavailable'
      || refusal !== null
    )
    || isSessionSpawnBrokerUnavailable(result)
  )) {
    return { status: 'not-needed', reason: 'spawn-retryable' };
  }
  const errorDetail = result.type === 'error' ? normalizeSpawnSessionErrorDetail(result.errorDetail) : null;
  const failureDetail = errorDetail?.kind === 'spawn_failure' ? errorDetail : undefined;
  const failure = failureDetail ? { reason: failureDetail.reason, ...(failureDetail.errno ? { errno: failureDetail.errno } : {}) } : undefined;
  const credentialCause = result.type === 'error' ? readConnectedServiceUxDiagnosticFromError(result)?.code : undefined;
  // The refusal's own typed cause, whichever detail carries it; the wire's closed list decides what may be told.
  const runtimeReason = [
    errorDetail?.kind === 'connected_service_resume_unreachable' ? errorDetail.reason : undefined,
    readSpawnSessionRefusalCode(errorDetail ?? undefined),
    credentialCause,
    result.type === 'error' ? result.runtimeFailureReason : undefined,
  ].map((cause) => PendingActivationRuntimeFailureReasonV1Schema.safeParse(cause).data).find((cause) => cause !== undefined);
  return { status: 'rejected', ...(failure ? { failure } : {}), failureDetails: {
    reason: result.type === 'error' && result.errorCode === SPAWN_SESSION_ERROR_CODES.SESSION_DIRECTORY_MISSING
      ? 'session-directory-missing' : 'spawn-rejected',
    ...(result.type === 'error' ? { spawnErrorCode: result.errorCode } : {}),
    ...(runtimeReason ? { runtimeReason } : {}),
  } };
}
