import { readSessionProjectKeyProjection } from '@/session/metadata/readSessionProjectKeyProjection';
import { resolveBackendTargetFromSessionMetadata } from '@/session/backendTargets/resolveBackendTargetFromSessionMetadata';
import { SESSION_METADATA_LAYOUT_VERSION_V1, SessionOwnerMetadataEnvelopeV1Schema, SessionSharedMetadataV1Schema, projectReleasedConfiguredAcpNativeResumeV1, projectSessionOwnerCompatibilityViewV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { convertBackendTargetRefV2ToV1 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { resolveLinkedExternalSessionMetadataV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import type { BackendTargetRefV1, SessionOwnerMetadataEnvelopeV1, SessionOwnerMetadataV1, AccountEncryptionCurrentnessResponse, SessionManagerV1, SessionAwarenessOriginV1 } from '@happier-dev/protocol';
import type { V2SessionRecord } from '@happier-dev/protocol/sessions/control/contract';
import type { SessionAttachFilePayload } from '@/agent/runtime/sessionAttachPayload';
import type { ExternalSessionStorageStateV1 } from '@happier-dev/protocol/sessions/external/operationV1';
import type { RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import type { AgentState, Metadata, OpenedSessionBirth } from '@/api/types';
import type { StoredCredentials } from '@/persistence';
import { encodeBase64 } from '@/api/encryption';
import type { ResourceDataKeyHistory } from '@/api/encryption/resourceDataKey';
import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { resolveCurrentExternalSessionAgentIdentity } from '@/api/session/external/linking/qualifiedLinkIdentityRegistry';
import { resolveVendorResumeIdForExistingSession } from '@/daemon/spawn/resolveVendorResumeIdForExistingSession';
import {
  decryptStoredSessionPayload,
  openSessionEncryptionContextFromCredentials,
  readSessionRowsPredecessorHistory,
  resolveSessionStoredContentEncryptionMode,
  type SessionEncryptionContext,
  tryDecryptSessionOwnerMetadata,
  tryOpenSealedSessionOwnerMetadata,
} from '@/session/transport/encryption/sessionEncryptionContext';
import { readSessionMetadataLayoutVersion, tryReadSessionMetadataRecordForLayout } from '@/session/metadata/sessionMetadataLayout';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import { SessionDetailInvalidResponseError } from '@/session/transport/http/sessionDetailInvalidResponse';
import { tryParseJsonRecord } from '@/utils/tryParseJsonRecord';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readPendingExecutionRunIds } from '@/api/session/pendingQueueState';
import { isSessionEncryptionModeAllowedByEffectiveClientRequirement } from '@/settings/accountSettings/resolveEffectiveClientEncryptionRequirement';
import { readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { logger } from '@/ui/logger';
import { AccountModeDowngradeUnverifiedError } from '@happier-dev/sync-client/account/accountModeAdmission';

const EXISTING_SESSION_ATTACH_DETAIL_CONCURRENCY = 4;
let activeExistingSessionAttachDetailReads = 0;
const pendingExistingSessionAttachDetailReadSlots: Array<() => void> = [];
type RawExistingSessionAttachDetail = Awaited<ReturnType<typeof fetchSessionByIdCompat>>;
type ReplacementContinuation = NonNullable<RawExistingSessionAttachDetail>['replacementContinuation'];
const inFlightExistingSessionAttachDetailReads = new Map<string, Promise<RawExistingSessionAttachDetail>>();

export type ExistingSessionAttachContext = Readonly<{
  ok: true;
  archivedAt?: number | null;
  workspaceId?: string | null;
  replacementContinuation?: ReplacementContinuation;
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
  | 'restricted_machine_session_requires_trusted_fork'
  | 'invalidEncryptionKey'
  | 'invalidOwnerMetadata'
  | 'linkedResumeIdentityUnavailable'
  | 'configuredAcpResumeDefinitionMissing'
  | 'configuredAcpResumeDefinitionConflict'
  | 'clientE2eeRequired';

export type ExistingSessionAttachContextFailure = Readonly<{
  ok: false;
  reason: ExistingSessionAttachContextFailureReason;
  modeRefusal?: AccountModeDowngradeUnverifiedError;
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
  rawSession: Readonly<{ metadata?: unknown; metadataLayoutVersion?: unknown }>;
  mode: 'plain' | 'e2ee';
  sessionCrypto?: SessionEncryptionContext;
}>): Record<string, unknown> | null {
  const rawMetadata = typeof params.rawSession.metadata === 'string' ? params.rawSession.metadata.trim() : '';
  if (!rawMetadata) return null;
  if (params.mode === 'plain') return tryParseJsonRecord(rawMetadata);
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
  rawSession: Readonly<{ agentState?: unknown }>;
  mode: 'plain' | 'e2ee';
  sessionCrypto?: SessionEncryptionContext;
}>): AgentState | null | undefined {
  const rawAgentState = typeof params.rawSession.agentState === 'string' ? params.rawSession.agentState.trim() : '';
  if (!rawAgentState) return null;

  const { mode, sessionCrypto: ctx } = params;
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
    currentStorageState?: ExternalSessionStorageStateV1;
    externalLinkedRuntimeBound?: true;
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
  mode: 'plain' | 'e2ee';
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
        mode: params.mode,
        sessionCrypto: params.sessionCrypto,
      });
  if (agentState === undefined) return undefined;
  const pendingExecutionRunIds = readPendingExecutionRunIds(params.rawSession);
  const projectKey = readSessionProjectKeyProjection(params.rawSession);

  return {
    ...(params.rawSession.acceptedTeamCredentialBinding !== undefined
      ? { acceptedTeamCredentialBinding: params.rawSession.acceptedTeamCredentialBinding } : {}),
    ...(projectKey !== undefined ? { projectKey } : {}),
    ...(params.rawSession.externalLinkedRuntimeBound ? { externalLinkedRuntimeBound: true as const } : {}),
    ...(params.rawSession.currentStorageState ? { currentStorageState: params.rawSession.currentStorageState } : {}),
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
  const target = resolveBackendTargetFromSessionMetadata(metadataRecord);
  return target ? convertBackendTargetRefV2ToV1(target) : null;
}

export async function buildExistingSessionAttachContext(params: Readonly<{
  rawSession: Readonly<{
    id?: unknown;
    effectiveAccess?: unknown;
    share?: unknown;
    runtimePlacement?: V2SessionRecord['runtimePlacement'];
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
    replacementContinuation?: ReplacementContinuation;
    seq?: unknown;
    pendingExecutionRunIds?: unknown;
  }>;
  credentials: StoredCredentials | null;
  /** The caller already admitted E2EE for this exact Session. */
  admittedE2ee?: boolean;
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
  const openedSealedOwnerMetadata = params.rawSession.encryptionMode === 'plain'
    && params.credentials && !params.openedBirth && !params.openedOwnerMetadata
    ? tryOpenSealedSessionOwnerMetadata({ credentials: params.credentials, rawSession: params.rawSession })
    : null;
  const mode = resolveSessionStoredContentEncryptionMode(
    params.rawSession, params.admittedE2ee || Boolean(params.sessionCrypto ?? params.openedBirth?.crypto),
    { openedSealedOwnerMetadata: params.rawSession.ownerMetadata && typeof params.rawSession.ownerMetadata === 'object'
        && 't' in params.rawSession.ownerMetadata && params.rawSession.ownerMetadata.t === 'encrypted'
      ? params.openedOwnerMetadata ?? openedSealedOwnerMetadata : null },
  );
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
    : tryReadExistingSessionMetadataRecord({ rawSession: params.rawSession, mode, sessionCrypto });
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
    ? (params.openedBirth ? params.openedBirth.ownerMetadata : params.openedOwnerMetadata ?? openedSealedOwnerMetadata ?? readOwnerMetadata())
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
  const storedMetadata = ownerLocalRuntimeMetadata ?? metadataRecord;
  const releasedAcp = projectReleasedConfiguredAcpNativeResumeV1(storedMetadata);
  if (releasedAcp?.ok === false) return { ok: false, reason: releasedAcp.reason };
  const authorityMetadataRecord = releasedAcp?.ok
    ? { ...storedMetadata,
        runtimeDescriptorV1: releasedAcp.runtimeDescriptorV1,
        nativeResumeIdentityV1: releasedAcp.nativeResumeIdentityV1 }
    : storedMetadata;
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
    metadataRecord: ownerLocalRuntimeMetadata ? metadataRecord : authorityMetadataRecord,
    mode,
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
      ...(params.rawSession.replacementContinuation ? { replacementContinuation: params.rawSession.replacementContinuation } : {}),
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
    ...(params.rawSession.replacementContinuation ? { replacementContinuation: params.rawSession.replacementContinuation } : {}),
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
  signal?: AbortSignal;
  /** Already-fetched exact Session record from the same caller operation; skips a duplicate detail GET. */
  rawSession?: Parameters<typeof buildExistingSessionAttachContext>[0]['rawSession'];
  /** Already-observed Account encryption mode from the same caller operation; skips a duplicate currentness read. */
  accountEncryptionMode?: AccountEncryptionCurrentnessResponse['mode'];
  /** The caller already admitted E2EE for this exact Session. */
  admittedE2ee?: boolean;
  openedBirth?: OpenedSessionBirth;
  /** A read-only caller's recovery-history lease (see `buildExistingSessionAttachContext`). */
  history?: ResourceDataKeyHistory;
}>): Promise<ExistingSessionAttachContext | ExistingSessionAttachContextFailure> {
  const token = normalizeString(_params.token);
  const sessionId = normalizeString(_params.sessionId);
  if (!sessionId) return { ok: false, reason: 'missingSessionId' };
  if (!token) return { ok: false, reason: 'missingToken' };

  // A Restricted Machine resumes only through `scopedSessionReopen`, which checks the Session key against its first start.
  if (readRestrictedMachineCredentialScope(token) !== undefined) {
    return { ok: false, reason: 'restricted_machine_session_requires_trusted_fork' };
  }

  // Spawn's session_commit phase is mostly this read; separate the shared slot wait from server time.
  const startedAt = performance.now();
  const marks: { slotAcquired?: number; detailRead?: number; currentness?: number } = {};
  const elapsed = (at: number | undefined) => at === undefined ? null : Math.round(at - startedAt);
  try {
    const readDetail = (): Promise<Parameters<typeof buildExistingSessionAttachContext>[0]['rawSession'] | null> => {
      if (_params.rawSession) {
        marks.slotAcquired = performance.now();
        marks.detailRead = marks.slotAcquired;
        return Promise.resolve(_params.rawSession);
      }
      const runAttempt = <T>(attempt: () => Promise<T>) => withExistingSessionAttachDetailReadSlot(async () => {
        _params.signal?.throwIfAborted();
        marks.slotAcquired ??= performance.now();
        return await attempt();
      });
      const read = () => fetchSessionByIdCompat({ token, sessionId, reason: 'manual-recovery',
        ...(_params.signal ? { waitForRateLimit: _params.signal, runAttempt } : {}) })
        .finally(() => { marks.detailRead = performance.now(); });
      if (_params.signal) return read();
      const key = JSON.stringify([resolveServerHttpBaseUrl(), token, sessionId]);
      const existingInFlight = inFlightExistingSessionAttachDetailReads.get(key);
      if (existingInFlight) {
        marks.slotAcquired = performance.now();
        return existingInFlight.finally(() => { marks.detailRead = performance.now(); });
      }
      const pending = runAttempt(read).finally(() => {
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
      ...(_params.admittedE2ee ? { admittedE2ee: true } : {}),
      ...(_params.openedBirth ? { openedBirth: _params.openedBirth } : {}),
      ...(_params.history ? { history: _params.history } : {}),
    });
  } catch (error) {
    _params.signal?.throwIfAborted();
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
    return { ok: false, reason: 'fetchFailed', diagnostic,
      ...(error instanceof AccountModeDowngradeUnverifiedError ? { modeRefusal: error } : {}),
    };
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
