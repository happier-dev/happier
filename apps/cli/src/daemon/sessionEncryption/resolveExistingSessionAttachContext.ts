import { readSessionProjectKeyProjection } from '@/session/metadata/readSessionProjectKeyProjection';
import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { SESSION_METADATA_LAYOUT_VERSION_V1, SessionOwnerMetadataEnvelopeV1Schema, SessionSharedMetadataV1Schema, projectSessionOwnerCompatibilityViewV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { readAcpConfiguredBackendV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/acpConfiguredBackendV1';
import { readLegacyConfiguredAcpBackendId } from '@happier-dev/protocol/backends/targets/compat/customAcp';
import { resolveLinkedExternalSessionMetadataV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import type { BackendTargetRefV1, SessionOwnerMetadataEnvelopeV1, SessionOwnerMetadataV1, AccountEncryptionCurrentnessResponse, SessionManagerV1, SessionAwarenessOriginV1 } from '@happier-dev/protocol';
import type { SessionAttachFilePayload } from '@/agent/runtime/sessionAttachPayload';
import type { RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import type { AgentState, Metadata, OpenedSessionBirth } from '@/api/types';
import type { StoredCredentials } from '@/persistence';
import { encodeBase64 } from '@/api/encryption';
import type { ResourceDataKeyHistory } from '@/api/encryption/resourceDataKey';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { readConfirmedRestrictedMachineInstallation } from '@/daemon/machineIdentity/pairedInstallationBinding';
import { openInstallationSealedDataKey } from '@/api/machine/openMachineInstallationDataKey';
import { resolveCurrentExternalSessionAgentIdentity } from '@/api/session/external/linking/qualifiedLinkIdentityRegistry';
import { resolveVendorResumeIdForExistingSession } from '@/daemon/spawn/resolveVendorResumeIdForExistingSession';
import {
  decryptStoredSessionPayload,
  openSessionEncryptionContextFromCredentials,
  readSessionRowsPredecessorHistory,
  resolveSessionStoredContentEncryptionMode,
  resolveSessionTransportContextFromMaterial,
  type SessionEncryptionContext,
  tryDecryptSessionOwnerMetadata,
} from '@/session/transport/encryption/sessionEncryptionContext';
import { readSessionMetadataLayoutVersion, tryReadSessionMetadataRecordForLayout } from '@/session/metadata/sessionMetadataLayout';
import { fetchRestrictedSessionAttachDetail, fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { SessionDetailInvalidResponseError } from '@/session/transport/http/sessionDetailInvalidResponse';
import { tryParseJsonRecord } from '@/utils/tryParseJsonRecord';
import { AccountEncryptionCurrentnessUnavailableError, fetchAccountEncryptionCurrentnessFromServer } from '@/api/client/accountEncryptionCurrentness';
import { readAuthenticationStatus } from '@/api/client/httpStatusError';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readPendingExecutionRunIds } from '@/api/session/pendingQueueState';
import { isSessionEncryptionModeAllowedByEffectiveClientRequirement } from '@/settings/accountSettings/resolveEffectiveClientEncryptionRequirement';
import { readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { logger } from '@/ui/logger';

const EXISTING_SESSION_ATTACH_DETAIL_CONCURRENCY = 4;
let activeExistingSessionAttachDetailReads = 0;
const pendingExistingSessionAttachDetailReadSlots: Array<() => void> = [];
type RawExistingSessionAttachDetail = Awaited<ReturnType<typeof fetchSessionByIdCompat>>;
const inFlightExistingSessionAttachDetailReads = new Map<string, Promise<RawExistingSessionAttachDetail>>();

export type ExistingSessionAttachContext = Readonly<{
  ok: true;
  archivedAt?: number | null;
  workspaceId?: string | null;
  attachPayload: SessionAttachFilePayload;
  metadata: Metadata | null;
  vendorResumeId: string | null;
  linkedVendorResumeId?: string;
  backendTarget: BackendTargetRefV1 | null;
  ownerMetadata?: SessionOwnerMetadataV1;
  existingSessionWorkspacePath?: string;
}>;

export type ExistingSessionAttachContextFailureReason =
  | 'missingSessionId'
  | 'missingToken'
  | 'fetchFailed'
  | 'sessionNotFound'
  | 'missingCredentials'
  | 'credential_scope_denied'
  | 'restricted_machine_session_requires_trusted_fork'
  | 'invalidEncryptionKey'
  | 'invalidOwnerMetadata'
  | 'linkedResumeIdentityUnavailable'
  | 'clientE2eeRequired';

export type ExistingSessionAttachContextFailure = Readonly<{
  ok: false;
  reason: ExistingSessionAttachContextFailureReason;
  diagnostic?: ReturnType<typeof readUnexpectedActionErrorDiagnosticV1> & Readonly<{
    sessionDetailValidation?: Pick<SessionDetailInvalidResponseError, 'schema' | 'issues'>;
  }>;
}>;

function normalizeString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function releaseExistingSessionAttachDetailReadSlot(): void {
  activeExistingSessionAttachDetailReads = Math.max(0, activeExistingSessionAttachDetailReads - 1);
  const next = pendingExistingSessionAttachDetailReadSlots.shift();
  if (!next) return;
  activeExistingSessionAttachDetailReads += 1;
  next();
}

async function withExistingSessionAttachDetailReadSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeExistingSessionAttachDetailReads < EXISTING_SESSION_ATTACH_DETAIL_CONCURRENCY) {
    activeExistingSessionAttachDetailReads += 1;
  } else {
    await new Promise<void>((resolve) => {
      pendingExistingSessionAttachDetailReadSlots.push(resolve);
    });
  }

  try {
    return await fn();
  } finally {
    releaseExistingSessionAttachDetailReadSlot();
  }
}

function resolveLastObservedMessageSeq(rawSession: Readonly<{ seq?: unknown }>): number | undefined {
  const seq = rawSession.seq;
  return typeof seq === 'number' && Number.isInteger(seq) && seq >= 0 ? seq : undefined;
}

function readNonNegativeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

function tryReadExistingSessionMetadataRecord(params: Readonly<{
  rawSession: Readonly<{ metadata?: unknown; encryptionMode?: unknown; metadataLayoutVersion?: unknown }>;
  sessionCrypto?: SessionEncryptionContext;
}>): Record<string, unknown> | null {
  const rawMetadata = typeof params.rawSession.metadata === 'string' ? params.rawSession.metadata.trim() : '';
  if (!rawMetadata) return null;
  if (params.rawSession.encryptionMode === 'plain') return tryParseJsonRecord(rawMetadata);
  if (!params.sessionCrypto) return null;
  try {
    return tryReadSessionMetadataRecordForLayout(
      decryptStoredSessionPayload({ mode: 'e2ee', ctx: params.sessionCrypto, value: rawMetadata }),
      params.rawSession.metadataLayoutVersion,
    );
  } catch {
    return null;
  }
}

function tryReadExistingSessionAgentState(params: Readonly<{
  rawSession: Readonly<{ agentState?: unknown; encryptionMode?: unknown }>;
  sessionCrypto?: SessionEncryptionContext;
}>): AgentState | null | undefined {
  const rawAgentState = typeof params.rawSession.agentState === 'string' ? params.rawSession.agentState.trim() : '';
  if (!rawAgentState) return null;

  const mode = resolveSessionStoredContentEncryptionMode(params.rawSession);
  const ctx = params.sessionCrypto;
  if (mode === 'e2ee' && !ctx) return undefined;
  try {
    return readAttachAgentState(decryptStoredSessionPayload({
      ...(ctx && mode === 'e2ee' ? { mode, ctx } : { mode: 'plain', ctx: null }), value: rawAgentState }));
  } catch {
    return undefined;
  }
}

function readAttachAgentState(value: unknown): AgentState | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as AgentState : undefined;
}

function buildAttachSnapshot(params: Readonly<{
  rawSession: Readonly<{
    projectKey?: string | null;
    projectKeyNone?: true;
    acceptedTeamCredentialBinding?: import('@happier-dev/protocol/teams/credentials/sessionBindingIntentV1').SessionTeamCredentialBindingIntentV1 | null;
    manager?: SessionManagerV1;
    origin?: SessionAwarenessOriginV1;
    workDepth?: number;
    metadata?: unknown;
    metadataVersion?: unknown;
    agentState?: unknown;
    agentStateVersion?: unknown;
    dataEncryptionKey?: unknown;
    encryptionMode?: unknown;
    metadataLayoutVersion?: unknown;
    pendingExecutionRunIds?: unknown;
  }>;
  metadataRecord: Record<string, unknown> | null;
  sessionCrypto?: SessionEncryptionContext;
  openedBirth?: OpenedSessionBirth;
  ownerMetadata?: SessionOwnerMetadataV1;
  ownerMetadataEnvelope?: SessionOwnerMetadataEnvelopeV1;
  restrictedRuntimeAdmission?: boolean;
}>): SessionAttachFilePayload['snapshot'] | undefined {
  const metadataVersion = readNonNegativeInteger(params.rawSession.metadataVersion);
  const agentStateVersion = readNonNegativeInteger(params.rawSession.agentStateVersion);
  if (!params.metadataRecord || metadataVersion === null || agentStateVersion === null) {
    return undefined;
  }

  const agentState = params.openedBirth
    ? (params.rawSession.agentState ? readAttachAgentState(params.openedBirth.agentState) : null)
    : tryReadExistingSessionAgentState({
        rawSession: params.rawSession,
        sessionCrypto: params.sessionCrypto,
      });
  if (agentState === undefined) return undefined;
  const pendingExecutionRunIds = readPendingExecutionRunIds(params.rawSession);
  const projectKey = readSessionProjectKeyProjection(params.rawSession);

  return {
    ...(params.rawSession.acceptedTeamCredentialBinding !== undefined
      ? { acceptedTeamCredentialBinding: params.rawSession.acceptedTeamCredentialBinding } : {}),
    ...(projectKey !== undefined ? { projectKey } : {}),
    ...(params.rawSession.manager ? { manager: params.rawSession.manager } : {}),
    ...(params.rawSession.origin ? { origin: params.rawSession.origin } : {}),
    ...(params.rawSession.workDepth !== undefined ? { workDepth: params.rawSession.workDepth } : {}),
    metadata: params.metadataRecord as Metadata,
    metadataVersion,
    agentState,
    agentStateVersion,
    ...(pendingExecutionRunIds ? { pendingExecutionRunIds } : {}),
    ...(params.ownerMetadata && params.ownerMetadataEnvelope
      ? {
        metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
        ownerMetadata: params.ownerMetadata,
        ownerMetadataEnvelope: params.ownerMetadataEnvelope,
      }
      : params.restrictedRuntimeAdmission && params.rawSession.metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1
        ? { metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1 } : {}),
  };
}

function resolveExistingSessionBackendTarget(metadataRecord: Record<string, unknown> | null): BackendTargetRefV1 | null {
  if (!metadataRecord) return null;

  const configuredBackendId = readAcpConfiguredBackendV1FromMetadata(metadataRecord)?.backendId
    ?? readLegacyConfiguredAcpBackendId(metadataRecord.flavor);
  if (configuredBackendId) {
    return {
      kind: 'configuredAcpBackend',
      backendId: configuredBackendId,
    };
  }

  const agentId = resolveAgentIdFromSessionMetadata(metadataRecord);
  if (!agentId) {
    return null;
  }

  return {
    kind: 'builtInAgent',
    agentId,
  };
}

export async function buildExistingSessionAttachContext(params: Readonly<{
  rawSession: Readonly<{
    metadata?: unknown;
    metadataVersion?: unknown;
    agentState?: unknown;
    agentStateVersion?: unknown;
    dataEncryptionKey?: unknown;
    encryptionMode?: unknown;
    metadataLayoutVersion?: unknown;
    ownerMetadata?: unknown;
    archivedAt?: number | null;
    workspaceId?: string | null;
    seq?: unknown;
    pendingExecutionRunIds?: unknown;
  }>;
  credentials: StoredCredentials | null;
  openedBirth?: OpenedSessionBirth;
  /** Existing owner metadata already opened for this exact Session detail by Pending admission. */
  openedOwnerMetadata?: SessionOwnerMetadataV1;
  /** Home has admitted this exact installed runtime to the shared Session tuple. */
  restrictedRuntimeAdmission?: true;
  /**
   * Only a read that never hands the opened Session to a writer passes its operation's recovery-history lease, for a
   * Session written before a recovery-key replacement. It is read only when current custody cannot open the content.
   */
  history?: ResourceDataKeyHistory;
}> & (
  | Readonly<{ accountEncryptionMode: AccountEncryptionCurrentnessResponse['mode']; sessionCrypto?: never }>
  | Readonly<{ sessionCrypto: SessionEncryptionContext; accountEncryptionMode?: never }>
)): Promise<ExistingSessionAttachContext | ExistingSessionAttachContextFailure> {
  const mode = resolveSessionStoredContentEncryptionMode(params.rawSession);
  if (!isSessionEncryptionModeAllowedByEffectiveClientRequirement(mode)) {
    return { ok: false, reason: 'clientE2eeRequired' };
  }
  const metadataLayoutVersion = readSessionMetadataLayoutVersion(
    params.rawSession.metadataLayoutVersion,
  );
  const sessionCrypto = params.sessionCrypto ?? params.openedBirth?.crypto
    ?? (mode === 'e2ee' && params.credentials
      ? await openSessionEncryptionContextFromCredentials(params.credentials, params.rawSession, undefined, params.history)
        ?? undefined
      : undefined);
  const metadataRecord = params.openedBirth
    ? tryReadSessionMetadataRecordForLayout(params.openedBirth.metadata, metadataLayoutVersion)
    : tryReadExistingSessionMetadataRecord({ rawSession: params.rawSession, sessionCrypto });
  const parsedOwnerMetadataEnvelope =
    metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1
      ? SessionOwnerMetadataEnvelopeV1Schema.safeParse(
          params.rawSession.ownerMetadata,
        )
      : null;
  const ownerMetadataEnvelope = parsedOwnerMetadataEnvelope?.success
    ? parsedOwnerMetadataEnvelope.data
    : null;
  const readOwnerMetadata = (predecessorHistory?: RecoverySelectedResealHistory) =>
    params.credentials && params.accountEncryptionMode && tryDecryptSessionOwnerMetadata({
      credentials: params.credentials,
      rawSession: params.rawSession,
      accountEncryptionMode: params.accountEncryptionMode,
      ...(predecessorHistory ? { predecessorHistory } : {}),
    });
  let ownerMetadata = metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1
    ? (params.openedBirth ? params.openedBirth.ownerMetadata : params.openedOwnerMetadata ?? readOwnerMetadata())
    : null;
  // Current custody first: the history is read only for owner metadata it could not open.
  if (!ownerMetadata && !params.openedBirth && params.history && ownerMetadataEnvelope && metadataRecord) {
    const predecessorHistory = params.credentials && params.accountEncryptionMode ? await readSessionRowsPredecessorHistory({
      credentials: params.credentials, accountEncryptionMode: params.accountEncryptionMode, rows: [params.rawSession],
      history: params.history }) : undefined;
    if (predecessorHistory) ownerMetadata = readOwnerMetadata(predecessorHistory);
  }
  if (
    metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1
    && (!ownerMetadataEnvelope || (!ownerMetadata && !params.restrictedRuntimeAdmission) || !metadataRecord)
  ) {
    return { ok: false, reason: 'invalidOwnerMetadata' };
  }
  if (params.sessionCrypto && !metadataRecord) return { ok: false, reason: 'invalidEncryptionKey' };
  const ownerLocalRuntimeMetadata = ownerMetadata && metadataRecord
    ? projectSessionOwnerCompatibilityViewV1({
      sharedMetadata: SessionSharedMetadataV1Schema.parse(metadataRecord),
      ownerMetadata,
    })
    : null;
  const authorityMetadataRecord = ownerLocalRuntimeMetadata ?? metadataRecord;
  const backendTarget = resolveExistingSessionBackendTarget(authorityMetadataRecord);
  const linkedSessionResolution = resolveLinkedExternalSessionMetadataV1(
    authorityMetadataRecord,
    'stored',
  );
  if (
    !linkedSessionResolution.ok
    && linkedSessionResolution.error !== 'linked_session_not_found'
  ) {
    return { ok: false, reason: 'linkedResumeIdentityUnavailable' };
  }
  const hasLinkedExternalSession = linkedSessionResolution.ok;
  const needsCurrentLinkedAgentIdentity = hasLinkedExternalSession
    && linkedSessionResolution.source !== 'released';
  const linkedExternalSession = linkedSessionResolution.ok
    ? linkedSessionResolution.linkedSession
    : null;
  const linkedSessionCurrentAgent = needsCurrentLinkedAgentIdentity && linkedExternalSession
    ? await resolveCurrentExternalSessionAgentIdentity(linkedExternalSession.agentId).catch(() => null)
    : null;
  const vendorResumeId = resolveVendorResumeIdForExistingSession({
    agent: undefined,
    credentials: params.credentials,
    metadataRecord: authorityMetadataRecord,
    rawSession: params.rawSession,
    linkedSessionCurrentAgent,
  });
  if (hasLinkedExternalSession && !vendorResumeId) {
    return { ok: false, reason: 'linkedResumeIdentityUnavailable' };
  }
  const linkedVendorResumeId = hasLinkedExternalSession
    ? vendorResumeId ?? undefined
    : undefined;
  const existingSessionWorkspacePath = ownerMetadata?.workspace?.path?.trim() || null;
  const lastObservedMessageSeq = resolveLastObservedMessageSeq(params.rawSession);
  const snapshot = buildAttachSnapshot({
    rawSession: params.rawSession,
    metadataRecord,
    sessionCrypto,
    restrictedRuntimeAdmission: params.restrictedRuntimeAdmission,
    ...(params.openedBirth ? { openedBirth: params.openedBirth } : {}),
    ...(ownerMetadata && ownerMetadataEnvelope
      ? { ownerMetadata, ownerMetadataEnvelope }
      : {}),
  });
  if (mode === 'plain') {
    return {
      ok: true,
      ...(params.rawSession.archivedAt !== undefined ? { archivedAt: params.rawSession.archivedAt } : {}),
      ...(params.rawSession.workspaceId !== undefined ? { workspaceId: params.rawSession.workspaceId } : {}),
      metadata: authorityMetadataRecord as Metadata | null,
      attachPayload: {
        v: 2,
        encryptionMode: 'plain',
        ...(lastObservedMessageSeq !== undefined ? { lastObservedMessageSeq } : {}),
        ...(snapshot ? { snapshot } : {}),
      },
      backendTarget,
      vendorResumeId,
      ...(linkedVendorResumeId ? { linkedVendorResumeId } : {}),
      ...(ownerMetadata ? { ownerMetadata } : {}),
      ...(existingSessionWorkspacePath
        ? { existingSessionWorkspacePath }
        : {}),
    };
  }

  if (!params.sessionCrypto && !params.openedBirth && !params.credentials?.encryption) {
    return { ok: false, reason: 'missingCredentials' };
  }

  if (!sessionCrypto || sessionCrypto.encryptionKey.length !== 32) return { ok: false, reason: 'invalidEncryptionKey' };

  return {
    ok: true,
    ...(params.rawSession.archivedAt !== undefined ? { archivedAt: params.rawSession.archivedAt } : {}),
    ...(params.rawSession.workspaceId !== undefined ? { workspaceId: params.rawSession.workspaceId } : {}),
    metadata: authorityMetadataRecord as Metadata | null,
    attachPayload: {
      v: 2,
      encryptionMode: 'e2ee',
      encryptionKeyBase64: encodeBase64(sessionCrypto.encryptionKey, 'base64'),
      encryptionVariant: sessionCrypto.encryptionVariant,
      ...(lastObservedMessageSeq !== undefined ? { lastObservedMessageSeq } : {}),
      ...(snapshot ? { snapshot } : {}),
    },
    backendTarget,
    vendorResumeId,
    ...(linkedVendorResumeId ? { linkedVendorResumeId } : {}),
    ...(ownerMetadata ? { ownerMetadata } : {}),
    ...(existingSessionWorkspacePath
      ? { existingSessionWorkspacePath }
      : {}),
  };
}

export async function resolveExistingSessionAttachContext(_params: Readonly<{
  token: string;
  sessionId: string;
  credentials: StoredCredentials | null;
  /** Already-fetched exact Session record from the same caller operation; skips a duplicate detail GET. */
  rawSession?: Parameters<typeof buildExistingSessionAttachContext>[0]['rawSession'];
  /** Already-observed Account encryption mode from the same caller operation; skips a duplicate currentness read. */
  accountEncryptionMode?: AccountEncryptionCurrentnessResponse['mode'];
  openedBirth?: OpenedSessionBirth;
  /** A read-only caller's recovery-history lease (see `buildExistingSessionAttachContext`). */
  history?: ResourceDataKeyHistory;
}>): Promise<ExistingSessionAttachContext | ExistingSessionAttachContextFailure> {
  const token = normalizeString(_params.token);
  const sessionId = normalizeString(_params.sessionId);
  if (!sessionId) return { ok: false, reason: 'missingSessionId' };
  if (!token) return { ok: false, reason: 'missingToken' };

  // Spawn's session_commit phase is mostly this read; separate the shared slot wait from server time.
  const startedAt = performance.now();
  const marks: { slotAcquired?: number; detailRead?: number; currentness?: number } = {};
  const elapsed = (at: number | undefined) => at === undefined ? null : Math.round(at - startedAt);
  const restrictedScope = readRestrictedMachineCredentialScope(token);
  try {
    if (restrictedScope !== undefined) {
      const credentials = _params.credentials;
      if (!restrictedScope || credentials?.token !== token || credentials.encryption !== null
        || credentials.requesterSessionCredentialScope) {
        return { ok: false, reason: 'missingCredentials' };
      }

      const [detail, currentnessRefused, recipientResult] = await Promise.all([
        withExistingSessionAttachDetailReadSlot(async () => {
          marks.slotAcquired = performance.now();
          try {
            return await fetchRestrictedSessionAttachDetail({ token, sessionId, reason: 'manual-recovery' });
          } finally {
            marks.detailRead = performance.now();
          }
        }),
        fetchAccountEncryptionCurrentnessFromServer({ token, credentials, allowCredentialRecovery: false })
          .then(() => false, (error: unknown) => {
            if (error instanceof AccountEncryptionCurrentnessUnavailableError && error.presentUserApprovalRequired) return true;
            throw error;
          }).finally(() => { marks.currentness = performance.now(); }),
        readConfirmedRestrictedMachineInstallation({ scope: restrictedScope, token }).then(
          value => ({ ok: true as const, value }),
          error => ({ ok: false as const, error }),
        ),
      ]);
      if (!currentnessRefused) return { ok: false, reason: 'missingCredentials' };
      if (!detail) return { ok: false, reason: 'sessionNotFound' };
      if (!recipientResult.ok) throw recipientResult.error;
      const recipient = recipientResult.value;
      if (!recipient) return { ok: false, reason: 'missingCredentials' };
      if (detail.machineEnvelope === null) return { ok: false, reason: 'restricted_machine_session_requires_trusted_fork' };

      const dataEncryptionKey = await openInstallationSealedDataKey({
        envelope: detail.machineEnvelope,
        scope: { purpose: 'session', sessionId },
        homeServerIdentityId: restrictedScope.homeId,
        machineId: restrictedScope.machineId,
        ...recipient,
      });
      const material = dataEncryptionKey && resolveSessionTransportContextFromMaterial({
        rawSession: detail.session,
        material: { mode: 'e2ee', dataEncryptionKey },
      });
      if (!material || !material.ok || material.mode !== 'e2ee') return { ok: false, reason: 'invalidEncryptionKey' };
      return await buildExistingSessionAttachContext({ rawSession: detail.session, credentials, sessionCrypto: material.ctx });
    }

    const readDetail = (): Promise<Parameters<typeof buildExistingSessionAttachContext>[0]['rawSession'] | null> => {
      if (_params.rawSession) {
        marks.slotAcquired = performance.now();
        marks.detailRead = marks.slotAcquired;
        return Promise.resolve(_params.rawSession);
      }
      const key = JSON.stringify([resolveServerHttpBaseUrl(), token, sessionId]);
      const existingInFlight = inFlightExistingSessionAttachDetailReads.get(key);
      if (existingInFlight) {
        marks.slotAcquired = performance.now();
        return existingInFlight.finally(() => { marks.detailRead = performance.now(); });
      }
      const pending = withExistingSessionAttachDetailReadSlot(async () => {
        marks.slotAcquired = performance.now();
        try {
          return await fetchSessionByIdCompat({ token, sessionId, reason: 'manual-recovery' });
        } finally {
          marks.detailRead = performance.now();
        }
      }).finally(() => {
        if (inFlightExistingSessionAttachDetailReads.get(key) === pending) {
          inFlightExistingSessionAttachDetailReads.delete(key);
        }
      });
      inFlightExistingSessionAttachDetailReads.set(key, pending);
      return pending;
    };

    const readAccountEncryptionMode = (): Promise<AccountEncryptionCurrentnessResponse['mode']> => {
      if (_params.accountEncryptionMode) {
        marks.currentness = performance.now();
        return Promise.resolve(_params.accountEncryptionMode);
      }
      return readAccountEncryptionCurrentnessForRead({
        token,
        ...(_params.credentials ? { credentials: _params.credentials } : {}),
      }).then((currentness) => currentness.mode).finally(() => {
        marks.currentness = performance.now();
      });
    };

    const [raw, accountEncryptionMode] = await Promise.all([
      readDetail(),
      readAccountEncryptionMode(),
    ]);
    if (!raw) return { ok: false, reason: 'sessionNotFound' };

    return await buildExistingSessionAttachContext({
      rawSession: raw,
      credentials: _params.credentials,
      accountEncryptionMode,
      ...(_params.openedBirth ? { openedBirth: _params.openedBirth } : {}),
      ...(_params.history ? { history: _params.history } : {}),
    });
  } catch (error) {
    if (restrictedScope && readAuthenticationStatus(error) === 403
      && error && typeof error === 'object' && 'code' in error && error.code === 'credential_scope_denied') {
      return { ok: false, reason: 'credential_scope_denied' };
    }
    const diagnostic = {
      ...readUnexpectedActionErrorDiagnosticV1(error),
      ...(error instanceof SessionDetailInvalidResponseError
        ? { sessionDetailValidation: { schema: error.schema, issues: error.issues } }
        : {}),
    };
    logger.warn('[DAEMON RUN] Existing Session attach read failed', {
      sessionId,
      ...diagnostic,
    });
    return { ok: false, reason: 'fetchFailed', diagnostic };
  } finally {
    logger.debug('[DAEMON RUN] Existing Session attach timing', {
      sessionId,
      slotWaitMs: elapsed(marks.slotAcquired),
      detailReadMs: marks.slotAcquired === undefined || marks.detailRead === undefined
        ? null : Math.round(marks.detailRead - marks.slotAcquired),
      currentnessMs: elapsed(marks.currentness),
      totalMs: elapsed(performance.now()),
    });
  }
}
