import { decodeEncryptedDataKeyEnvelopeV1Base64, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import type { StoredCredentials } from '@/persistence';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { projectSessionWakeLaunchFromMetadata } from '@happier-dev/agents/session/controls/vendorResumePolicy';
import { resolveCatalogAgentId } from '@/agent/catalog/resolution';
import { readCurrentCatalogHook } from '@/agent/catalog/runtimeEntry';
import { canonicalAbsolutePathsEqual, resolveCanonicalAbsolutePath } from '@/utils/path/expandHomeDirPath';
import { resolveLinkedExternalSessionAuthorityV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import { readPendingQueueV2ActivationEligibilityFromServer, readPendingQueueV2ActivationCandidateFromServer } from '@/api/session/pendingQueueV2Transport';
import { readSessionAccessGrants, SessionAccessGrantEnvelopeHostError } from '@/api/sessionAccessGrantEnvelopeHost';
import { SessionTeamShareStatementV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { reportPendingSessionActivationFailure } from '@/api/session/pendingActivationTransport';
import { buildInactiveSessionResumeSpawnOptions } from '@/daemon/sessions/runtimeSnapshot/buildInactiveSessionResumeSpawnOptions';
import { PersistedProviderResumeBindingError } from '@/providers/lifecycle/readPersistedResumeSelection';
import { buildProviderSpawnErrorResult } from '@/daemon/spawn/buildProviderSpawnErrorResult';
import { SPAWN_SESSION_ERROR_CODES, type SpawnSessionOptions, type SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { openSessionForRead, openSessionMessageContent, SessionMessageContentError,
  tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { readSessionMetadataLayoutVersion } from '@/session/metadata/sessionMetadataLayout';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { fetchAccountEncryptionCurrentness } from '@/api/client/connectedServiceCredentialApi';
import { admitCliReportedAccountMode, CliAccountModeDowngradeUnverifiedError } from '@/api/client/accountModeAdmission';
import { peekObservedAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { logger } from '@/ui/logger';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import type { AdmittedRequesterSessionBootstrap } from '../sessionEncryption/requesterSessionCredentials';
import { buildPendingSessionWakeBindingV1, type SessionInputMachineTargetV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { CurrentMachineExecutionOriginContext } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import { isSessionSpawnBrokerUnavailable, normalizeSpawnSessionErrorDetail } from '@happier-dev/protocol/spawnSession';
import { readSessionAutoResumeRefusalV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { readConnectedServiceUxDiagnosticFromError } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import type { SpawnFailureV1 } from '@happier-dev/protocol/machines/processes/spawnFailureV1';
import type { RequesterWorkAttributionV1 } from '../lifecycle/requesterWorkAttribution';
import type { PendingActivationAuthorizationV1, PendingActivationFailureDetailsV1 } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import { admitOwnEncryptedPendingWake } from '../sessionEncryption/ownMachineAccountKeys';
import { buildExistingSessionAttachContext } from '../sessionEncryption/resolveExistingSessionAttachContext';

type PendingInactiveSessionActivationResult =
  | Readonly<{ status: 'activated' }>
  | Readonly<{
      status: 'not-needed';
      reason:
        | 'pending-resolved'
        | 'authorization-stale'
        | 'target-mismatch'
        | 'snapshot-stale'
        | 'spawn-retryable'
        | 'spawn-ambiguous';
    }>
  | Readonly<{
      status: 'rejected';
      failureDetails?: PendingActivationFailureDetailsV1;
      reason:
        | 'ineligible'
        | 'identity-unavailable'
        | 'takeover-required'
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
export type PendingSessionResumeAdmission = Pick<PendingActivationAuthorizationV1, 'requestId' | 'requestedAt'>;
export type PendingSessionResumePort = (options: SpawnSessionOptions,
  pendingActivation?: PendingSessionResumeAdmission) => Promise<SpawnSessionResult>;

type PendingInactiveSessionActivationParams = Readonly<{
  credentials: StoredCredentials;
  machineId: string;
  sessionId: string;
  requestId: string;
  pendingVersion: number;
  spawnSessionForInternalResume: PendingSessionResumePort;
  /** Settles when the guest publishes startup isolation, or returns false if the connection retires first. */
  waitForStartupAgentIsolation?: () => Promise<boolean>;
  /** This discovery pass may revisit a broker refusal once its endpoint is acknowledged. */
  retryAfterEndpointPublication?: Promise<boolean>;
  /** Supplied only by the canonical requester runtime resolver, never a pending hint. */
  requester?: Pick<AdmittedRequesterSessionBootstrap, 'attribution' | 'serverHttpBaseUrl' | 'isCurrent'>;
  expectedTarget?: SessionInputMachineTargetV1;
  resolveCurrentMachineExecutionOriginContext?: () => Promise<CurrentMachineExecutionOriginContext | null>;
  onActivationRejected?: (event: PendingInactiveSessionActivationRejected) => Promise<void>;
}>;

export async function activatePendingInactiveSession(params: PendingInactiveSessionActivationParams): Promise<PendingInactiveSessionActivationResult> {
  return params.requester
    ? await runWithServerHttpBaseUrl(params.requester.serverHttpBaseUrl, () => activateAtAdmittedHome(params))
    : await activateAtAdmittedHome(params);
}

async function activateAtAdmittedHome(params: PendingInactiveSessionActivationParams): Promise<PendingInactiveSessionActivationResult> {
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
  const rawSession = await fetchSessionByIdCompat({
    token: params.credentials.token,
    sessionId: params.sessionId,
    reason: 'manual-recovery',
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
    if (await isCurrent()) await params.onActivationRejected?.({ sessionId: params.sessionId, reason, failureDetails,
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
  if ((rawSession.pendingCount ?? 0) < 1) {
    return { status: 'not-needed', reason: 'pending-resolved' };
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
    const pendingCandidate = ownEncrypted ? await readPendingQueueV2ActivationCandidateFromServer(requestedPending) : null;
    const finalPendingStatus = pendingCandidate?.status ?? await readPendingQueueV2ActivationEligibilityFromServer(requestedPending);
    if (finalPendingStatus !== 'eligible') {
      return { ok: false as const, reason: 'pending-resolved' as const };
    }
    const finalRawSession = await fetchSessionByIdCompat({
      token: params.credentials.token,
      sessionId: params.sessionId,
      reason: 'manual-recovery',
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
    if ((finalRawSession.pendingCount ?? 0) < 1) {
      return { ok: false as const, reason: 'pending-resolved' as const };
    }

    if (ownSelfTarget && params.credentials.encryption?.type === 'dataKey' && !params.credentials.encryption.contentRoot) {
      return { ok: false as const, reason: 'snapshot-stale' as const };
    }
    const openedSession = ownEncrypted
      ? await openSessionForRead({ credentials: params.credentials, rawSession: finalRawSession, accountEncryptionMode: mode })
      : null;
    return {
      ok: true as const,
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
  if (finalSnapshot.ok && !finalSnapshot.metadata && !params.requester && params.credentials.encryption) {
    // An own Session from before a recovery-key replacement: its write owner seals the metadata with the current key.
    await resolveSessionTransportContext({ reason: 'manual-recovery', credentials: params.credentials,
      idOrPrefix: params.sessionId, exact: true, session: finalSnapshot.finalRawSession });
    if (!await isCurrent()) return { status: 'not-needed', reason: 'authorization-stale' };
    finalSnapshot = await readAuthorizedActivationSnapshot(activationMode);
  }
  if (!finalSnapshot.ok) return { status: 'not-needed', reason: finalSnapshot.reason };
  const { finalRawSession, finalAuthorization, pendingCandidate, metadata, ownEncrypted, openedSession } = finalSnapshot;
  const rejectUnproved = () => rejectTerminal('identity-unavailable', undefined, undefined, 'encryption_material_unavailable');
  if (!metadata) return ownEncrypted ? await rejectUnproved() : await rejectTerminal('identity-unavailable');
  // Pending delivery must not spawn a hosted runtime for a Session whose
  // transcript lives with an external Agent — External Sessions takeover owns
  // that activation. An unresolved link fails closed the same way.
  const linkAuthority = resolveLinkedExternalSessionAuthorityV1(metadata);
  if (!linkAuthority.ok) {
    return await rejectTerminal('takeover-required');
  }
  if (linkAuthority.transcriptStorage === 'direct') {
    return await rejectTerminal('takeover-required');
  }
  let admittedPendingSessionAttach: SpawnSessionOptions['admittedPendingSessionAttach'];
  let nativeResume: { vendorResumeId: string; cwd: string } | undefined;
  const owner = openedSession?.rawOwnerMetadata;
  const birthMachineId = owner?.system?.sessionCreationCorrespondenceV1?.recipe.execution.machineId;
  if (ownEncrypted) {
    // Only the Session's own computer holds its local evidence, so only that computer may refuse the message.
    if ((metadata.machineId || birthMachineId) !== params.machineId) return { status: 'not-needed', reason: 'target-mismatch' };
    const metadataLayoutVersion = readSessionMetadataLayoutVersion(finalRawSession.metadataLayoutVersion);
    // Account-made Session keys only exist from layout 1 on. In layout 0 anyone holding the key could have written the metadata.
    if (!openedSession?.crypto || pendingCandidate?.status !== 'eligible' || !pendingCandidate.content
      || metadataLayoutVersion === 0 && openedSession.keyAuthorship === 'account'
      || owner?.sessionId !== undefined && owner.sessionId !== params.sessionId) return await rejectUnproved();
    const crypto = openedSession.crypto;
    let message: unknown;
    try {
      message = openSessionMessageContent({ ...crypto, content: pendingCandidate.content });
    } catch (error) {
      if (error instanceof SessionMessageContentError) return await rejectUnproved();
      throw error;
    }
    const installedAccountId = readAccountIdFromToken(params.credentials.token);
    const { authorAccountId } = pendingCandidate;
    const guestAccountId = authorAccountId && authorAccountId !== installedAccountId ? authorAccountId : null;
    // From layout 1 on, the Account seals the ids apart from the key, so they have to name this Session. Plain has no key.
    const accountMadeSessionKey = crypto.mode === 'e2ee'
      && (crypto.ctx.encryptionVariant === 'legacy' || openedSession.keyAuthorship === 'account')
      && (metadataLayoutVersion === 0 || owner?.sessionId === params.sessionId);
    const target = finalAuthorization.admittedTarget;
    const origin = target && !accountMadeSessionKey ? await params.resolveCurrentMachineExecutionOriginContext?.() : null;
    const binding = target && target.sessionId === params.sessionId && target.machineId === params.machineId
      && origin?.serverIdentityId === target.homeId && origin.machineId === target.machineId
      && installedAccountId === target.accountId
      && readInstallationIdentityIfExistsSync()?.installationId === target.installationId
      ? buildPendingSessionWakeBindingV1({ target, localId: params.requestId, launch: projectSessionWakeLaunchFromMetadata(metadata),
        sessionKey: crypto.ctx?.encryptionKey ?? null })
      : null;
    const attach = await buildExistingSessionAttachContext({
      rawSession: finalRawSession, credentials: params.credentials,
      ...(crypto.mode === 'e2ee' ? { sessionCrypto: crypto.ctx } : { accountEncryptionMode: activationMode }),
      ...(owner ? { openedOwnerMetadata: owner } : {}),
    });
    if (!attach.ok) return await rejectUnproved();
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
      // Only ids under one key with the message say something about it: not from layout 1 on, and not in a Plain Session.
      verifyLocalNativeResume: crypto.mode === 'plain' || metadataLayoutVersion !== 0 ? undefined : async () => {
        const agent = resolveCatalogAgentId(resolveAgentIdFromSessionMetadata(metadata));
        const vendorResumeId = attach.linkedVendorResumeId ?? attach.vendorResumeId;
        const cwd = typeof metadata.path === 'string' ? resolveCanonicalAbsolutePath(metadata.path)?.path : undefined;
        if (!agent || !vendorResumeId || !cwd) return null;
        const matches = await readCurrentCatalogHook(agent, entry =>
          entry.verifyLocalResumeWorkspace?.({ vendorResumeId, cwd }) ?? false);
        return matches ? { vendorResumeId, cwd } : null;
      },
    });
    if (!decision) return await rejectUnproved();
    nativeResume = decision.nativeResume;
    admittedPendingSessionAttach = { sessionId: params.sessionId, context: attach };
  }
  let result: SpawnSessionResult;
  try {
    const options = buildInactiveSessionResumeSpawnOptions({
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
    });
    if (!options) {
      return await rejectTerminal('identity-unavailable');
    }
    if (options.machineId !== params.machineId) {
      return { status: 'not-needed', reason: 'target-mismatch' };
    }

    if (nativeResume && !canonicalAbsolutePathsEqual(
      admittedPendingSessionAttach?.context.existingSessionWorkspacePath ?? options.directory, nativeResume.cwd,
    )) return await rejectUnproved();
    if (!await isCurrent()) return { status: 'not-needed', reason: 'authorization-stale' };
    result = await params.spawnSessionForInternalResume({
      ...options,
      ...(admittedPendingSessionAttach ? { admittedPendingSessionAttach } : {}),
      ...(params.requester ? { requesterWorkAttributionV1: params.requester.attribution,
        verifyRequesterMachineAdmissionCurrent: isCurrent } : {}),
    }, { requestId: finalAuthorization.requestId, requestedAt: finalAuthorization.requestedAt });
  } catch (error) {
    if (!(error instanceof PersistedProviderResumeBindingError)) throw error;
    result = buildProviderSpawnErrorResult(error.providerError);
  }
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

type PendingActivationSpawnOutcome =
  | Readonly<{ status: 'activated' }>
  | Readonly<{ status: 'not-needed'; reason: 'spawn-retryable' | 'spawn-ambiguous' }>
  | Readonly<{
      status: 'rejected';
      failure?: SpawnFailureV1;
      failureDetails: PendingActivationFailureDetailsV1 & Readonly<{ reason: 'session-directory-missing' | 'spawn-rejected' }>;
    }>;

/** What a launch for a waiting message means for that message: it runs, it keeps waiting, or its person is told why not. */
export function classifyPendingActivationSpawnResult(result: SpawnSessionResult, sessionId: string): PendingActivationSpawnOutcome {
  if (
    (result.type === 'error' && result.errorCode === SPAWN_SESSION_ERROR_CODES.SESSION_WEBHOOK_TIMEOUT)
    || (result.type === 'success' && result.sessionId !== sessionId)
  ) {
    return { status: 'not-needed', reason: 'spawn-ambiguous' };
  }
  if (result.type === 'success') return { status: 'activated' };
  if (result.type === 'error' && (
    result.errorCode === SPAWN_SESSION_ERROR_CODES.DAEMON_RPC_UNAVAILABLE
    || result.errorCode === SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED && (
      result.runtimeFailureReason === 'transport_unavailable'
      || readSessionAutoResumeRefusalV1(result.errorDetail) !== null
    )
    || isSessionSpawnBrokerUnavailable(result)
  )) {
    return { status: 'not-needed', reason: 'spawn-retryable' };
  }
  const errorDetail = result.type === 'error' ? normalizeSpawnSessionErrorDetail(result.errorDetail) : null;
  const failureDetail = errorDetail?.kind === 'spawn_failure' ? errorDetail : undefined;
  const failure = failureDetail ? { reason: failureDetail.reason, ...(failureDetail.errno ? { errno: failureDetail.errno } : {}) } : undefined;
  const credentialCause = result.type === 'error' ? readConnectedServiceUxDiagnosticFromError(result)?.code : undefined;
  const runtimeReason = errorDetail?.kind === 'provider_error' && errorDetail.providerError.code === 'provider_binding_changed'
    ? errorDetail.providerError.code
    : errorDetail?.kind === 'launch_error' && errorDetail.code === 'no_eligible_member'
    ? 'no_eligible_member'
    : credentialCause === 'connected_service_credential_reconnect_required'
      || credentialCause === 'connected_service_credential_refresh_unavailable'
      ? credentialCause : result.type === 'error' ? result.runtimeFailureReason : undefined;
  return { status: 'rejected', ...(failure ? { failure } : {}), failureDetails: {
    reason: result.type === 'error' && result.errorCode === SPAWN_SESSION_ERROR_CODES.SESSION_DIRECTORY_MISSING
      ? 'session-directory-missing' : 'spawn-rejected',
    ...(result.type === 'error' ? { spawnErrorCode: result.errorCode } : {}),
    ...(runtimeReason ? { runtimeReason } : {}),
  } };
}
