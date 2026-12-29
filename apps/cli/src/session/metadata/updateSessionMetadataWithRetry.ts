import { projectUsageLimitWaitChange } from '@/session/usageLimitRecoveryControls/projectUsageLimitWait';
import { resolveCatalogAgentRequestCoverageOptions } from '@/agent/catalog/registry';
import { randomBytes as nodeRandomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { readSessionModelSelectionV2FromMetadata, resolveModelSelectionIntentFromSessionMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { sessionModelSelectionV2TeamBindingIntent } from '@happier-dev/protocol/providers/selection/v2';

import { SessionModelSelectionIntentV1Schema } from '@happier-dev/protocol/providers/model-selection';

import {
  prepareSessionMetadataTuplePatchV1,
  updateSessionMetadataTupleWithRetry,
  type SessionMetadataLegacyOwnerTupleMutationSnapshotV1,
  type SessionMetadataOwnerTupleMutationSnapshotV1,
  type SessionMetadataSharedEditorTupleMutationSnapshotV1,
  type SessionMetadataTupleMutationV1,
  type SessionMetadataTupleMutationCryptoV1,
} from '@happier-dev/cli-common/sessionMetadata';
import { createPlainSessionOwnerMetadataEnvelopeV1, projectSessionMetadataAgentVocabularyWriteCompatibilityV1, projectSessionOwnerCompatibilityViewV1, resolveSessionOwnerMetadataModeV1, SESSION_METADATA_LAYOUT_VERSION_V1, StoredSessionOwnerMetadataEnvelopeV1Schema, StoredSessionSharedMetadataV1Schema, validateAdmittedSessionOwnerMetadataEnvelopeForAccountModeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { V2SessionRecord } from '@happier-dev/protocol/sessions/control/contract';
import { openSessionOwnerMetadataEnvelopeV1, sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { SessionDisplayProjectionV1Schema, type SessionOwnerDisplayV1 } from '@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1';
import { sealSessionSharedDisplayEnvelopeV1Sync, sealSessionOwnerDisplayEnvelopeV1, openSessionSharedDisplayEnvelopeV1Sync, openSessionOwnerDisplayEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionDisplayEnvelopesV1';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { deriveCliX25519PublicKey } from '@/api/encryption/native25519';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1, type AdmittedAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { normalizeSessionMetadataForRead } from '@happier-dev/protocol/sessions/metadata/terminalMetadata';
import type { SessionMetadataInactiveModelIntentExpectationV1, SessionMetadataInactiveModelIntentOwnerPatchV1, SessionOwnerMetadataEnvelopeV1, SessionOwnerMetadataV1, SessionMetadataOwnerPatchV1, SessionMetadataPublisherPreconditionV1, SessionMetadataTuplePatchV1, AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol';
import type {
  SessionTeamCredentialBindingIntentListV1,
  SessionTeamCredentialBindingMutationOperationV1,
} from '@happier-dev/protocol/teams';
import type { SessionTeamCredentialBindingMetadataPatchV1 } from '@happier-dev/protocol/teams';
import type { SessionDirectTeamModelCommitV1 } from '@happier-dev/protocol/sessions/creation/sessionDirectTeamModelGrantV1';

import type { AgentState, Metadata } from '@/api/types';
import { deriveActivitySummaryFromAgentState } from '@/api/session/deriveActivitySummaryFromAgentState';
import { SessionActionConfirmationsV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionActionConfirmationsV1';
import type { StoredCredentials } from '@/persistence';
import { requireAccountEncryptionCredentials } from '@/api/client/encryptionKey';
import { resolveCliAccountContentStorageForIdentity } from '@/api/client/accountKvJsonTransport';
import type { AdmittedSessionDataKey } from '@/api/client/openSessionDataEncryptionKey';
import { fetchAccountEncryptionCurrentness } from '@/api/client/connectedServiceCredentialApi';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import {
  decryptStoredSessionPayload,
  encryptStoredSessionPayload,
  hasRetiredSessionOwnerMetadata,
  openSessionEncryptionContextFromCredentials,
  resolveSessionStoredContentEncryptionMode,
  tryDecryptSessionOwnerMetadata,
  tryOpenSessionOwnerMetadata,
  type SessionEncryptionContext,
  type SessionPresentationContentInput,
  type SessionStoredContentCryptoContext,
  type SessionStoredContentEncryptionMode,
} from '@/session/transport/encryption/sessionEncryptionContext';
import type { ResourceDataKeyHistory } from '@/api/encryption/resourceDataKey';
import type { RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import {
  fetchSessionByIdCompat,
  patchSessionMetadataEnvelopeTuple,
  type PatchSessionMetadataEnvelopeTupleResult,
} from '@/session/transport/http/sessionsHttp';
import { logger } from '@/ui/logger';
import { readSessionMetadataLayoutVersion } from './sessionMetadataLayout';
import { readSessionMetadataMutationFailureCodeV1, type SessionMetadataMutationFailureCodeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { readSessionMetadataFailureDiagnostic } from './failureDiagnostic';
import { readPredecessorSessionOwnerContentMaterial, resolveSessionOwnerContentReadScope, resolveSessionOwnerContentWriteScope, withSessionOwnerContentMaterial } from './sessionOwnerContentMaterial';

function createMetadataUpdateError(
  message: string,
  code: SessionMetadataMutationFailureCodeV1,
): Error & { code: SessionMetadataMutationFailureCodeV1; retryable: false } {
  return Object.assign(new Error(message), { code, retryable: false as const });
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return Object.fromEntries(Object.entries(value));
}

function readNonNegativeInteger(value: unknown): number | null {
  return typeof value === 'number'
    && Number.isSafeInteger(value)
    && value >= 0
    ? value
    : null;
}

function isAmbiguousTupleCommitError(error: unknown): boolean {
  const failure = classifyServerEndpointError(error);
  // An HTTP failure can follow a committed tuple, just like a lost response.
  // The tuple owner reconciles exact results and replays only an unchanged
  // source within its containing operation's lifetime/currentness checks.
  // Explicit 409 responses are handled by the tuple protocol above; an
  // unexpected conflict envelope must retain its protocol failure.
  return failure.retryable && failure.kind !== 'generation_conflict';
}

export type SessionMetadataEnvelopeTupleSnapshot =
  SessionMetadataOwnerTupleMutationSnapshotV1<Metadata, AgentState> & Pick<V2SessionRecord, 'runtimePlacement'>;

export type SessionMetadataLegacyOwnerSnapshot =
  SessionMetadataLegacyOwnerTupleMutationSnapshotV1<
    Metadata,
    AgentState
  >;

export type SessionMetadataTupleWriterSnapshot =
  | SessionMetadataLegacyOwnerSnapshot
  | SessionMetadataEnvelopeTupleSnapshot;

export type SessionMetadataSharedEditorSnapshot =
  SessionMetadataSharedEditorTupleMutationSnapshotV1<Metadata>;

export type SessionMetadataWriterSnapshot =
  | SessionMetadataTupleWriterSnapshot
  | SessionMetadataSharedEditorSnapshot;

/**
 * The explicit authority a Session metadata tuple write is made under.
 *
 * `owner` carries the Account material required to open and reseal the owner
 * envelope. `shared_editor` deliberately carries none: a shared editor writes
 * only the Session-data-key shared projection the server's `shared_editor`
 * tuple mode accepts, and can never reach owner metadata or full Agent state.
 * `session_key_runtime` is a restricted Session process running another
 * person's Session: it holds the Session key, never the owner's Account
 * credentials. It writes the owner tuple's Session-key leaves (shared metadata
 * and Agent state) and re-sends the owner envelope unopened; its transport
 * reaches the Home through the Session's own bound socket and admitted read.
 */
export type SessionMetadataTupleWriteAuthority =
  | Readonly<{
    kind: 'owner';
    credentials: StoredCredentials;
    accountEncryptionCurrentness: AccountEncryptionCurrentnessResponse;
  }>
  | Readonly<{ kind: 'shared_editor' }>
  | Readonly<{ kind: 'session_key_runtime'; transport: SessionKeyRuntimeTupleTransport }>;

export type SessionKeyRuntimeTupleTransport = Readonly<{
  commit: (patch: SessionMetadataOwnerPatchV1, signal?: AbortSignal) => Promise<PatchSessionMetadataEnvelopeTupleResult>;
  readSession: (signal?: AbortSignal) => Promise<LayoutAwareRawSession | null>;
}>;

export type SessionMetadataMutationCurrentness = Readonly<{
  signal?: AbortSignal;
  assertCurrent?: () => void;
  verifyCurrent?: () => Promise<boolean>;
}>;

export function assertSessionMetadataMutationCurrentness(
  currentness: SessionMetadataMutationCurrentness | undefined,
): void {
  currentness?.assertCurrent?.();
  currentness?.signal?.throwIfAborted();
}

export async function verifySessionMetadataMutationCurrentness(
  currentness: SessionMetadataMutationCurrentness | undefined,
): Promise<void> {
  assertSessionMetadataMutationCurrentness(currentness);
  if (currentness?.verifyCurrent && !await currentness.verifyCurrent()) {
    throw createMetadataUpdateError('Session publisher authority is no longer current', 'session_publisher_authority_lost');
  }
  assertSessionMetadataMutationCurrentness(currentness);
}

/** Non-content accepted-selection facts acquired with metadata on this exact CAS attempt. */
export type SessionMetadataMutationContext = Readonly<{
  metadataRevision?: number;
  acceptedTeamCredentialBinding?: SessionTeamCredentialBindingIntentListV1[number] | null;
}>;

type MetadataTupleMutation = SessionMetadataTupleMutationV1<Metadata, AgentState>;
export type SessionMetadataEnvelopeTupleMutation =
  | Exclude<MetadataTupleMutation, { kind: 'metadata' }>
  | (Omit<Extract<MetadataTupleMutation, { kind: 'metadata' }>, 'update'> & Readonly<{
      update: (metadata: Metadata, context?: SessionMetadataMutationContext) => Metadata | Promise<Metadata>;
    }>);

type LayoutAwareRawSession = Readonly<{
  id?: unknown;
  acceptedTeamCredentialBinding?: SessionTeamCredentialBindingIntentListV1[number] | null;
  metadata: string;
  metadataLayoutVersion?: unknown;
  metadataVersion: number;
  ownerMetadata?: unknown;
  agentState?: unknown;
  agentStateVersion?: unknown;
  encryptionMode?: unknown;
  dataEncryptionKey?: unknown;
  displayProjectionV1?: unknown;
}> & Pick<V2SessionRecord, 'runtimePlacement'>
  & Pick<SessionPresentationContentInput['rawSession'], 'effectiveAccess' | 'share'>;

function readDisplayProjectionField(rawSession: LayoutAwareRawSession) {
  const parsed = SessionDisplayProjectionV1Schema.safeParse(rawSession.displayProjectionV1);
  // A malformed or absent display never invalidates the authoritative full tuple.
  return parsed.success ? { displayProjectionV1: parsed.data } : {};
}

/**
 * A waiting 0.2 message has no sender proof. Its computer admits it by the old layout, so nothing automatic changes that until
 * the message is taken.
 */
export function isOldLayoutKeptForWaitingMessage(rawSession: Readonly<{ metadataLayoutVersion?: unknown; pendingCount?: number }>): boolean {
  return readSessionMetadataLayoutVersion(rawSession.metadataLayoutVersion) === 0 && (rawSession.pendingCount ?? 0) > 0;
}

async function resolveStoredSessionCryptoContext(params: Readonly<{
  admittedSessionDataKey?: AdmittedSessionDataKey;
  credentials: StoredCredentials;
  rawSession: LayoutAwareRawSession;
  mode: SessionStoredContentEncryptionMode;
}>): Promise<SessionStoredContentCryptoContext> {
  if (params.mode === 'plain' && !params.admittedSessionDataKey) return { mode: 'plain', ctx: null };
  const context = await openSessionEncryptionContextFromCredentials(
    params.credentials,
    params.rawSession,
    params.admittedSessionDataKey,
  );
  if (!context || params.mode !== 'e2ee') {
    throw createMetadataUpdateError(
      'Served Session encryption material is unavailable',
      'metadata_privacy_upgrade_required',
    );
  }
  return { mode: 'e2ee', ctx: context };
}

async function admitLayoutOneDisplayOwner(params: Readonly<{
  credentials: StoredCredentials;
  accountEncryptionCurrentness: AccountEncryptionCurrentnessResponse;
  rawSession: Pick<LayoutAwareRawSession, 'metadataLayoutVersion'>;
  signal?: AbortSignal;
}>): Promise<void> {
  if (readSessionMetadataLayoutVersion(params.rawSession.metadataLayoutVersion) !== SESSION_METADATA_LAYOUT_VERSION_V1) return;
  await resolveCliAccountContentStorageForIdentity({
    currentness: params.accountEncryptionCurrentness,
    credentials: params.credentials,
    signal: params.signal,
  });
}

function resolveOwnerMigrationCurrentness(params: Readonly<{
  credentials: StoredCredentials;
  accountEncryptionCurrentness: AccountEncryptionCurrentnessResponse;
}>) {
  if (params.accountEncryptionCurrentness.mode === 'plain') {
    return {
      expectedAccountEncryptionMode: 'plain' as const,
      expectedAccountContentPublicKeyFingerprint: null,
    };
  }
  const encryption =
    requireAccountEncryptionCredentials(params.credentials).encryption;
  const material = readPredecessorSessionOwnerContentMaterial(params.credentials);
  if (!material) throw createMetadataUpdateError('Predecessor Account material is unavailable for owner migration', 'metadata_privacy_upgrade_required');
  const snapshot = createAccountScopedCryptoMaterialSnapshotV1({
    accountEncryptionMode: 'e2ee',
    material,
    ...(encryption.type === 'dataKey'
      ? { dataKeyPublicKey: encryption.publicKey }
      : {}),
  }, deriveCliX25519PublicKey);
  if (
    params.accountEncryptionCurrentness.contentKeyFingerprint === null
    || convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
      snapshot.contentPublicKeyFingerprint,
    )
      !== params.accountEncryptionCurrentness.contentKeyFingerprint
  ) {
    throw createMetadataUpdateError(
      'Account encryption material does not match current Account state',
      'metadata_privacy_upgrade_required',
    );
  }
  return {
    expectedAccountEncryptionMode: 'e2ee' as const,
    expectedAccountContentPublicKeyFingerprint:
      snapshot.contentPublicKeyFingerprint,
  };
}

function encodeSessionOwnerMetadataEnvelope(params: Readonly<{
  credentials: StoredCredentials;
  accountEncryptionMode: AccountEncryptionCurrentnessResponse['mode'];
  ownerMetadata: SessionOwnerMetadataV1;
  retainedOwnerMetadata?: SessionOwnerMetadataV1;
  writePolicy: AdmittedAccountWritePolicy;
}>): SessionOwnerMetadataEnvelopeV1 {
  if (params.accountEncryptionMode === 'plain') {
    return createPlainSessionOwnerMetadataEnvelopeV1(
      params.ownerMetadata,
      params.retainedOwnerMetadata,
    );
  }
  const scope = resolveSessionOwnerContentWriteScope(params.accountEncryptionMode, params.writePolicy);
  return withSessionOwnerContentMaterial(params.credentials, scope, material => {
    if (!material) throw createMetadataUpdateError('Owner Session metadata material is unavailable', 'metadata_privacy_upgrade_required');
    return sealSessionOwnerMetadataEnvelopeV1({
      material,
      ownerMetadata: params.ownerMetadata,
      retainedOwnerMetadata: params.retainedOwnerMetadata,
      randomBytes: length => nodeRandomBytes(length),
      writePolicy: params.writePolicy,
    });
  });
}

/** Only crypto and captured authority live here; semantic projection belongs to cli-common. */
function createSessionMetadataTupleCrypto(params: Readonly<{
  cryptoContext: SessionStoredContentCryptoContext;
  runtimePlacement?: V2SessionRecord['runtimePlacement'];
  readOwnerAuthority?: () => Readonly<{
    credentials: StoredCredentials;
    accountEncryptionMode: AccountEncryptionCurrentnessResponse['mode'];
    writePolicy: AdmittedAccountWritePolicy;
  }> | null;
}>): SessionMetadataTupleMutationCryptoV1 {
  const requireOwnerAuthority = () => {
    const owner = params.readOwnerAuthority?.();
    if (!owner) throw createMetadataUpdateError('Owner Session metadata material is unavailable', 'metadata_privacy_upgrade_required');
    return owner;
  };
  return {
    sharedMetadataIsPlain: () => params.cryptoContext.mode === 'plain',
    encryptPayload: async payload => encryptStoredSessionPayload({ ...params.cryptoContext, payload }),
    encodeOwnerMetadata: (ownerMetadata, retainedOwnerMetadata) => {
      const owner = requireOwnerAuthority();
      const ownerMetadataMode = resolveSessionOwnerMetadataModeV1({ accountMode: owner.accountEncryptionMode,
        sessionMode: params.cryptoContext.mode, runtimePlacement: params.runtimePlacement });
      return encodeSessionOwnerMetadataEnvelope({ ...owner, accountEncryptionMode: ownerMetadataMode, ownerMetadata, retainedOwnerMetadata });
    },
    encodeSharedDisplay: display => {
      const sealed = sealSessionSharedDisplayEnvelopeV1Sync({
        sessionMode: params.cryptoContext.mode, display,
        encryptPayload: payload => encryptStoredSessionPayload({ ...params.cryptoContext, payload }) });
      if (!sealed.ok) throw createMetadataUpdateError(`Session display encryption unavailable: ${sealed.reason}`, 'metadata_privacy_upgrade_required');
      return sealed.envelope;
    },
    ...(params.readOwnerAuthority ? { encodeOwnerDisplay: (display: SessionOwnerDisplayV1) => {
      const owner = requireOwnerAuthority();
      const scope = resolveSessionOwnerContentWriteScope(owner.accountEncryptionMode, owner.writePolicy);
      return withSessionOwnerContentMaterial(owner.credentials, scope, material => {
        const sealed = sealSessionOwnerDisplayEnvelopeV1({
          accountMode: owner.accountEncryptionMode, display, material,
          writePolicy: owner.writePolicy,
          randomBytes: length => nodeRandomBytes(length),
        });
        if (!sealed.ok) throw createMetadataUpdateError(`Owner display encryption unavailable: ${sealed.reason}`, 'metadata_privacy_upgrade_required');
        return sealed.envelope;
      });
    } } : {}),
  };
}

function readLayout0WriterSnapshot(params: Readonly<{
  rawSession: LayoutAwareRawSession;
}> & SessionStoredContentCryptoContext): SessionMetadataLegacyOwnerSnapshot {
  const cryptoContext: SessionStoredContentCryptoContext = params;
  if (
    params.rawSession.metadataLayoutVersion !== undefined
    && params.rawSession.metadataLayoutVersion !== 0
  ) {
    throw createMetadataUpdateError(
      'Session metadata layout changed during legacy mutation',
      'metadata_privacy_upgrade_required',
    );
  }
  const metadataVersion =
    readNonNegativeInteger(params.rawSession.metadataVersion);
  const agentStateVersion =
    readNonNegativeInteger(params.rawSession.agentStateVersion);
  const metadataCiphertext =
    typeof params.rawSession.metadata === 'string'
      ? params.rawSession.metadata
      : '';
  const agentStateCiphertext =
    params.rawSession.agentState === null
      ? null
      : typeof params.rawSession.agentState === 'string'
        ? params.rawSession.agentState
        : undefined;
  if (
    metadataVersion === null
    || agentStateVersion === null
    || metadataVersion >= Number.MAX_SAFE_INTEGER
    || agentStateVersion >= Number.MAX_SAFE_INTEGER
    || metadataCiphertext.length === 0
    || agentStateCiphertext === undefined
    || (
      params.rawSession.ownerMetadata !== null
      && params.rawSession.ownerMetadata !== undefined
    )
  ) {
    throw createMetadataUpdateError(
      'Layout-0 Session metadata source tuple is invalid',
      'metadata_privacy_upgrade_required',
    );
  }
  const metadata = asRecord(decryptStoredSessionPayload({
    ...cryptoContext,
    value: metadataCiphertext,
  }));
  const agentState = agentStateCiphertext === null
    ? null
    : asRecord(decryptStoredSessionPayload({
        ...cryptoContext,
        value: agentStateCiphertext,
      }));
  if (!metadata || (agentStateCiphertext !== null && !agentState)) {
    throw createMetadataUpdateError(
      'Layout-0 Session metadata source payload is invalid',
      'metadata_privacy_upgrade_required',
    );
  }
  const metadataValue = normalizeSessionMetadataForRead(metadata) as Metadata;
  return {
    mode: 'legacy_owner',
    metadataLayoutVersion: 0,
    metadataVersion,
    metadataCiphertext,
    ownerMetadata: null,
    agentStateVersion,
    agentStateCiphertext,
    ...(cryptoContext.mode === 'e2ee' && typeof params.rawSession.id === 'string' ? {
      encryptedSource: {
        sessionId: params.rawSession.id,
        sessionDataKey: params.rawSession.dataEncryptionKey != null ? cryptoContext.ctx.encryptionKey : null,
      },
    } : {}),
    value: {
      metadata: metadataValue,
      agentState: agentState as AgentState | null,
    },
  };
}

/**
 * Parses the stored owner envelope explicitly (`plain` or `encrypted`) without
 * opening it. With an Account mode it must match that mode; without one (a
 * Session-key holder that is not the owner) the Home checks it against the
 * Session owner's Account mode, never this runtime's.
 */
function readUnopenedOwnerMetadataEnvelope(
  ownerMetadata: unknown,
  accountMode: AccountEncryptionCurrentnessResponse['mode'] | null,
): Readonly<{ ownerMetadata: null; ownerMetadataEnvelope: SessionOwnerMetadataEnvelopeV1 }> | null {
  const parsed = StoredSessionOwnerMetadataEnvelopeV1Schema.safeParse(ownerMetadata);
  if (!parsed.success) return null;
  if (accountMode === null) return { ownerMetadata: null, ownerMetadataEnvelope: parsed.data };
  const admission = validateAdmittedSessionOwnerMetadataEnvelopeForAccountModeV1({ accountMode, envelope: parsed.data });
  return admission.ok ? { ownerMetadata: null, ownerMetadataEnvelope: admission.envelope } : null;
}

function readLayout1TupleSnapshot(params: Readonly<{
  /** Opens or admits the owner envelope; null carries it unopened for a Session-key holder. */
  ownerRead: Readonly<{
    admittedSessionDataKey?: AdmittedSessionDataKey;
    credentials: StoredCredentials;
    accountEncryptionCurrentness: AccountEncryptionCurrentnessResponse;
    predecessorHistory?: RecoverySelectedResealHistory;
    openedOwner?: OpenedTupleOwner;
  }> | null;
  rawSession: LayoutAwareRawSession;
}> & SessionStoredContentCryptoContext): SessionMetadataEnvelopeTupleSnapshot {
  const cryptoContext: SessionStoredContentCryptoContext = params;
  const ownerRead = params.ownerRead;
  if (
    readSessionMetadataLayoutVersion(params.rawSession.metadataLayoutVersion)
    !== SESSION_METADATA_LAYOUT_VERSION_V1
  ) {
    throw createMetadataUpdateError(
      'Session metadata layout changed during tuple mutation',
      'metadata_privacy_upgrade_required',
    );
  }
  const metadataVersion = readNonNegativeInteger(params.rawSession.metadataVersion);
  const agentStateVersion = readNonNegativeInteger(params.rawSession.agentStateVersion);
  if (metadataVersion === null || agentStateVersion === null) {
    throw createMetadataUpdateError(
      'Session metadata tuple versions are invalid',
      'metadata_privacy_upgrade_required',
    );
  }

  const sharedPlaintext = decryptStoredSessionPayload({
    ...cryptoContext,
    value: String(params.rawSession.metadata ?? '').trim(),
  });
  const sharedMetadata = StoredSessionSharedMetadataV1Schema.safeParse(sharedPlaintext);
  const openOwner = (predecessorHistory?: RecoverySelectedResealHistory) => ownerRead && tryOpenSessionOwnerMetadata({
    credentials: ownerRead.credentials,
    accountEncryptionMode: ownerRead.accountEncryptionCurrentness.mode,
    rawSession: params.rawSession,
    retainStoredFields: true,
    ...(predecessorHistory ? { predecessorHistory } : {}),
  }, predecessorHistory !== undefined);
  const currentOwner = ownerRead?.openedOwner
    ? ownerRead.openedOwner.current
    : ownerRead === null
    ? readUnopenedOwnerMetadataEnvelope(params.rawSession.ownerMetadata, null)
    : ownerRead.admittedSessionDataKey
      ? readUnopenedOwnerMetadataEnvelope(params.rawSession.ownerMetadata, ownerRead.accountEncryptionCurrentness.mode)
      : openOwner();
  const owner = ownerRead?.openedOwner
    ? ownerRead.openedOwner.owner
    : currentOwner ?? (ownerRead?.predecessorHistory ? openOwner(ownerRead.predecessorHistory) : null);
  if (
    !sharedMetadata.success
    || !owner
  ) {
    throw createMetadataUpdateError(
      'Owner session metadata is unavailable',
      'metadata_privacy_upgrade_required',
    );
  }
  const { ownerMetadata, ownerMetadataEnvelope } = owner;

  let agentState: AgentState | null = null;
  const rawAgentState = typeof params.rawSession.agentState === 'string'
    ? params.rawSession.agentState.trim()
    : '';
  if (rawAgentState) {
    const decryptedAgentState = asRecord(decryptStoredSessionPayload({
      ...cryptoContext,
      value: rawAgentState,
    }));
    if (!decryptedAgentState) {
      throw createMetadataUpdateError(
        'Session AgentState payload is invalid',
        'metadata_privacy_upgrade_required',
      );
    }
    agentState = decryptedAgentState as AgentState;
  } else if (
    params.rawSession.agentState !== null
    && params.rawSession.agentState !== undefined
  ) {
    throw createMetadataUpdateError(
      'Session AgentState payload is invalid',
      'metadata_privacy_upgrade_required',
    );
  }

  return {
    mode: 'owner',
    metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
    ...(params.rawSession.runtimePlacement ? { runtimePlacement: params.rawSession.runtimePlacement } : {}),
    metadataVersion,
    sharedMetadataCiphertext:
      String(params.rawSession.metadata ?? '').trim(),
    ...readDisplayProjectionField(params.rawSession),
    rawSharedMetadata: sharedPlaintext,
    rawOwnerMetadata: 'rawOwnerMetadata' in owner ? owner.rawOwnerMetadata : undefined,
    ownerMetadataEnvelope,
    ...(currentOwner ? {} : { ownerMetadataEnvelopeRetired: true as const }),
    agentStateVersion,
    agentStateCiphertext: rawAgentState || null,
    value: {
      metadata: ownerMetadata ? projectSessionOwnerCompatibilityViewV1({
        sharedMetadata: sharedMetadata.data,
        ownerMetadata,
      }) as Metadata : sharedMetadata.data as unknown as Metadata,
      sharedMetadata: sharedMetadata.data,
      ownerMetadata,
      agentState,
    },
  };
}

export async function readSessionMetadataEnvelopeTupleSnapshot(params: Readonly<{
  credentials: StoredCredentials;
  accountEncryptionCurrentness: AccountEncryptionCurrentnessResponse;
  rawSession: LayoutAwareRawSession;
}>): Promise<SessionMetadataEnvelopeTupleSnapshot> {
  const source = await admitSessionMetadataTupleSource(params);
  const cryptoContext = await resolveStoredSessionCryptoContext({ ...params, mode: source.mode });
  return readLayout1TupleSnapshot({
    ownerRead: source,
    rawSession: params.rawSession,
    ...cryptoContext,
  });
}

/**
 * Reads the layout-1 tuple a Session-key holder that is not the owner may
 * write: shared metadata and Agent state open with the Session key; the owner
 * envelope is parsed explicitly and carried unopened.
 */
export function readSessionKeyRuntimeTupleSnapshot(params: Readonly<{
  rawSession: LayoutAwareRawSession;
}> & SessionStoredContentCryptoContext): SessionMetadataEnvelopeTupleSnapshot {
  return readLayout1TupleSnapshot({ ...params, ownerRead: null });
}

/**
 * Reads the layout-1 shared projection a non-owner editor may see and rewrite.
 *
 * It opens only the Session-data-key shared metadata. The owner envelope and
 * full Agent state are not read, because a shared editor holds no Account
 * content key and the server never serves it either value.
 */
export function readSessionMetadataSharedEditorTupleSnapshot(
  params: Readonly<{
    rawSession: LayoutAwareRawSession;
  }> & SessionStoredContentCryptoContext,
): SessionMetadataSharedEditorSnapshot {
  const cryptoContext: SessionStoredContentCryptoContext = params;
  if (
    readSessionMetadataLayoutVersion(params.rawSession.metadataLayoutVersion)
    !== SESSION_METADATA_LAYOUT_VERSION_V1
  ) {
    throw createMetadataUpdateError(
      'Shared-editor Session metadata requires the layout-1 tuple',
      'metadata_privacy_upgrade_required',
    );
  }
  const metadataVersion = readNonNegativeInteger(
    params.rawSession.metadataVersion,
  );
  if (metadataVersion === null) {
    throw createMetadataUpdateError(
      'Session metadata tuple versions are invalid',
      'metadata_privacy_upgrade_required',
    );
  }
  const sharedMetadataCiphertext =
    String(params.rawSession.metadata ?? '').trim();
  const rawSharedMetadata = decryptStoredSessionPayload({
    ...cryptoContext,
    value: sharedMetadataCiphertext,
  });
  const sharedMetadata = StoredSessionSharedMetadataV1Schema.safeParse(rawSharedMetadata);
  if (!sharedMetadata.success) {
    throw createMetadataUpdateError(
      'Shared Session metadata is unavailable',
      'metadata_privacy_upgrade_required',
    );
  }
  return {
    mode: 'shared_editor',
    metadataLayoutVersion: SESSION_METADATA_LAYOUT_VERSION_V1,
    metadataVersion,
    sharedMetadataCiphertext,
    rawSharedMetadata,
    ...readDisplayProjectionField(params.rawSession),
    value: {
      metadata: sharedMetadata.data as unknown as Metadata,
      sharedMetadata: sharedMetadata.data,
      ownerMetadata: null,
      agentState: null,
    },
  };
}

type OpenedTupleOwner = Readonly<{
  current: ReturnType<typeof tryOpenSessionOwnerMetadata>;
  owner: ReturnType<typeof tryOpenSessionOwnerMetadata>;
}>;

type SessionMetadataTupleRead = Readonly<{
  admittedSessionDataKey?: AdmittedSessionDataKey;
  credentials: StoredCredentials;
  accountEncryptionCurrentness: AccountEncryptionCurrentnessResponse;
  predecessorHistory?: RecoverySelectedResealHistory;
  openedOwner?: OpenedTupleOwner;
  rawSession: LayoutAwareRawSession;
}>;

/** Admit the exact row before a tuple write, reusing an owner opening as mode evidence and tuple content. */
async function admitSessionMetadataTupleSource(
  params: SessionMetadataTupleRead,
  history?: ResourceDataKeyHistory,
  admittedE2ee = false,
) {
  const { credentials, rawSession, accountEncryptionCurrentness } = params;
  const accountEncryptionMode = accountEncryptionCurrentness.mode;
  const ownerInput = {
    retainStoredFields: true, credentials, rawSession, accountEncryptionMode };
  const expectedOwnerMode = resolveSessionOwnerMetadataModeV1({ accountMode: accountEncryptionMode,
    sessionMode: rawSession.encryptionMode === 'plain' ? 'plain' : undefined,
    runtimePlacement: rawSession.runtimePlacement });
  const canReuseForAdmission = rawSession.encryptionMode === 'plain'
    && expectedOwnerMode === 'e2ee' && readSessionAccessProjectionRoleV1(rawSession) === 'owner';
  const current = canReuseForAdmission || (history && expectedOwnerMode === 'e2ee' && !params.admittedSessionDataKey)
    ? tryOpenSessionOwnerMetadata(ownerInput) : undefined;
  const predecessorHistory = params.predecessorHistory ?? (history && hasRetiredSessionOwnerMetadata(ownerInput, current)
    ? await history.read() ?? undefined : undefined);
  const openedOwner = current === undefined ? undefined : {
    current,
    owner: current ?? (predecessorHistory ? tryOpenSessionOwnerMetadata({ ...ownerInput, predecessorHistory }, true) : null),
  };
  const sealed = openedOwner?.owner;
  const mode = resolveSessionStoredContentEncryptionMode(rawSession, admittedE2ee, {
    credentials,
    predecessorHistory,
    openedSealedOwnerMetadata: canReuseForAdmission ? sealed?.ownerMetadata ?? null : undefined,
  });
  return { ...params, mode, predecessorHistory, openedOwner: params.admittedSessionDataKey ? undefined : openedOwner };
}

export async function openSessionMetadataTupleWriterSnapshot(params: SessionMetadataTupleRead) {
  const source = await admitSessionMetadataTupleSource(params);
  const cryptoContext = await resolveStoredSessionCryptoContext(source);
  return { snapshot: readOpenedSessionMetadataTupleWriterSnapshot(source, cryptoContext), cryptoContext };
}

export async function readSessionMetadataTupleWriterSnapshot(
  params: SessionMetadataTupleRead,
): Promise<SessionMetadataTupleWriterSnapshot> {
  return (await openSessionMetadataTupleWriterSnapshot(params)).snapshot;
}

function readOpenedSessionMetadataTupleWriterSnapshot(
  params: SessionMetadataTupleRead,
  cryptoContext: SessionStoredContentCryptoContext,
): SessionMetadataTupleWriterSnapshot {
  const layoutVersion = readSessionMetadataLayoutVersion(
    params.rawSession.metadataLayoutVersion,
  );
  if (layoutVersion === 0) {
    return readLayout0WriterSnapshot({
      rawSession: params.rawSession,
      ...cryptoContext,
    });
  }
  if (layoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1) {
    return readLayout1TupleSnapshot({
      ownerRead: {
        admittedSessionDataKey: params.admittedSessionDataKey,
        credentials: params.credentials,
        accountEncryptionCurrentness: params.accountEncryptionCurrentness,
        predecessorHistory: params.predecessorHistory,
        openedOwner: params.openedOwner,
      },
      rawSession: params.rawSession,
      ...cryptoContext,
    });
  }
  throw createMetadataUpdateError(
    'Unsupported Session metadata layout',
    'metadata_privacy_upgrade_required',
  );
}

/** Read-local availability only; the caller must separately prove current owner material. */
function attachDisplayProjectionAvailability(params: Readonly<{
  snapshot: SessionMetadataTupleWriterSnapshot;
  credentials: StoredCredentials;
  accountEncryptionCurrentness: AccountEncryptionCurrentnessResponse;
  cryptoContext: SessionStoredContentCryptoContext;
}>): SessionMetadataTupleWriterSnapshot {
  const snapshot = params.snapshot;
  if (snapshot.mode === 'legacy_owner') return snapshot;
  const projection = snapshot.displayProjectionV1;
  const linked = projection?.metadataLayoutVersion === snapshot.metadataLayoutVersion
    && projection.sourceMetadataVersion === snapshot.metadataVersion;
  const shared = linked && openSessionSharedDisplayEnvelopeV1Sync({
    sessionMode: params.cryptoContext.mode, envelope: projection.shared,
    decryptPayload: value => decryptStoredSessionPayload({ ...params.cryptoContext, value }),
  }).ok;
  const owner = linked && withSessionOwnerContentMaterial(params.credentials,
    resolveSessionOwnerContentReadScope(params.accountEncryptionCurrentness.mode, projection.owner),
    material => openSessionOwnerDisplayEnvelopeV1({
      accountMode: params.accountEncryptionCurrentness.mode, envelope: projection.owner, material,
    }).ok);
  return { ...snapshot, displayProjectionV1Availability: { shared, owner } };
}

/**
 * Best-effort maintenance after a direct Account-owner full read. It consumes
 * that exact snapshot, never refetches it before CAS, and records no completion
 * state on refusal: the full read remains usable and a later read can retry.
 */
export async function ensureSessionDisplayProjectionAfterOwnerRead(params: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  accountEncryptionCurrentness: AccountEncryptionCurrentnessResponse;
  rawSession: LayoutAwareRawSession & Readonly<{ effectiveAccess?: unknown; share?: unknown; pendingCount?: number }>;
  signal?: AbortSignal;
}>): Promise<void> {
  if (readSessionAccessProjectionRoleV1(params.rawSession) !== 'owner') return;
  if (isOldLayoutKeptForWaitingMessage(params.rawSession)) return;
  try {
    params.signal?.throwIfAborted();
    const source = await admitSessionMetadataTupleSource(params);
    // A Session encrypted before its Account turned encryption off keeps its stored tuple.
    if (params.accountEncryptionCurrentness.mode === 'plain' && source.mode === 'e2ee') return;
    await admitLayoutOneDisplayOwner(params);
    const cryptoContext = await resolveStoredSessionCryptoContext(source);
    const initialSnapshot = attachDisplayProjectionAvailability({ ...params, cryptoContext,
      snapshot: readOpenedSessionMetadataTupleWriterSnapshot(source, cryptoContext) });
    await updateSessionMetadataEnvelopeTupleWithRetry({
      token: params.credentials.token, sessionId: params.sessionId,
      authority: { kind: 'owner', credentials: params.credentials,
        accountEncryptionCurrentness: params.accountEncryptionCurrentness },
      initialSnapshot, mutation: { kind: 'ensureDisplayProjection' }, ...cryptoContext,
      ...(params.signal ? { currentness: { signal: params.signal } } : {}),
    });
  } catch (error) {
    params.signal?.throwIfAborted();
    logger.infoFile('[API] session_display_projection_ensure_unavailable', {
      sessionId: params.sessionId, code: readSessionMetadataMutationFailureCodeV1(error),
      classification: classifyServerEndpointError(error),
    });
  }
}

/**
 * Before a write: when the owner's own metadata only opens through recovery history, seal it again with the current
 * key, beside the refreshed Session key copy. Returns the row's new owner fields, or null when nothing was retired.
 */
export async function refreshOwnSessionOwnerMetadata(params: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  accountEncryptionCurrentness: AccountEncryptionCurrentnessResponse;
  rawSession: LayoutAwareRawSession & Pick<SessionPresentationContentInput['rawSession'], 'effectiveAccess' | 'share'>;
  ctx: SessionEncryptionContext;
  history: ResourceDataKeyHistory;
  signal?: AbortSignal;
}>): Promise<Pick<V2SessionRecord, 'metadata' | 'ownerMetadata' | 'metadataVersion' | 'agentState' | 'agentStateVersion' | 'displayProjectionV1'> | null> {
  const { credentials, rawSession, accountEncryptionCurrentness, history } = params;
  if (!hasRetiredSessionOwnerMetadata({ credentials, rawSession, accountEncryptionMode: accountEncryptionCurrentness.mode })) return null;
  const predecessorHistory = await history.read();
  if (!predecessorHistory) return null;
  const cryptoContext: SessionStoredContentCryptoContext = { mode: 'e2ee', ctx: params.ctx };
  const updated = await updateSessionMetadataEnvelopeTupleWithRetry({
    token: credentials.token, sessionId: params.sessionId, predecessorHistory,
    authority: { kind: 'owner', credentials, accountEncryptionCurrentness },
    initialSnapshot: readOpenedSessionMetadataTupleWriterSnapshot({ credentials, accountEncryptionCurrentness, predecessorHistory,
      rawSession }, cryptoContext),
    mutation: { kind: 'ownerReseal', sessionId: params.sessionId }, ...cryptoContext,
    ...(params.signal ? { currentness: { signal: params.signal } } : {}),
  });
  // The whole stored tuple: after a conflict its content is another writer's, and it belongs to these versions.
  return updated.mode === 'owner' ? { metadata: updated.sharedMetadataCiphertext, metadataVersion: updated.metadataVersion,
    ownerMetadata: updated.ownerMetadataEnvelope, agentState: updated.agentStateCiphertext, agentStateVersion: updated.agentStateVersion, displayProjectionV1: updated.displayProjectionV1 ?? undefined } : null;
}

export async function prepareSessionMetadataTuplePatchForTransaction(
  params: Readonly<{
    credentials: StoredCredentials;
    accountEncryptionCurrentness: AccountEncryptionCurrentnessResponse;
    rawSession: LayoutAwareRawSession;
    clearAgentState?: true;
    updater: (
      metadata: Record<string, unknown>,
    ) => Record<string, unknown> | Promise<Record<string, unknown>>;
  }>,
): Promise<SessionMetadataOwnerPatchV1> {
  const { snapshot: current, cryptoContext } = await openSessionMetadataTupleWriterSnapshot(params);
  if (current.mode === 'legacy_owner') {
    throw createMetadataUpdateError(
      'External Session metadata is not eligible for tuple conversion',
      'metadata_privacy_upgrade_required',
    );
  }
  const patch = await prepareSessionMetadataTuplePatchV1<Metadata, AgentState>({
    // The surrounding transaction has its own admission. Retain extensions
    // in its encrypted payloads and keep its existing plaintext write shape.
    current: cryptoContext.mode === 'plain'
      ? { ...current, rawSharedMetadata: undefined, rawOwnerMetadata: undefined }
      : current,
    ...(params.clearAgentState ? { clearAgentState: true } : {}),
    mutation: {
      kind: 'metadata',
      update: async (metadata) =>
        await params.updater(metadata as Record<string, unknown>) as Metadata,
    },
    crypto: createSessionMetadataTupleCrypto({ cryptoContext, runtimePlacement: current.runtimePlacement,
      readOwnerAuthority: () => ({ credentials: params.credentials, accountEncryptionMode: params.accountEncryptionCurrentness.mode,
        writePolicy: admitAccountWritePolicy({ mode: params.accountEncryptionCurrentness.mode,
          accountScopedWriteV2At: params.accountEncryptionCurrentness.accountScopedWriteV2At ?? null }) }) }),
  });
  if (!patch) {
    throw createMetadataUpdateError(
      'External Session link retirement produced no metadata change',
      'metadata_privacy_upgrade_required',
    );
  }
  if (patch.mode !== 'owner') {
    throw createMetadataUpdateError(
      'External Session link retirement requires owner metadata authority',
      'metadata_privacy_upgrade_required',
    );
  }
  return patch;
}

export async function updateSessionMetadataEnvelopeTupleWithRetry(
  params: Readonly<{
    token: string;
    admittedSessionDataKey?: AdmittedSessionDataKey;
    resolveAuthorizationHeaders?: (request: Readonly<{
      method: 'GET' | 'POST' | 'PATCH'; path: string; body?: unknown;
    }>) => Readonly<Record<string, string>> | null;
    authority: SessionMetadataTupleWriteAuthority;
    sessionId: string;
    initialSnapshot: SessionMetadataWriterSnapshot;
    mutation: SessionMetadataEnvelopeTupleMutation;
    /** Opens an owner envelope the previous recovery key sealed when a conflict reads the row again. */
    predecessorHistory?: RecoverySelectedResealHistory;
    projectKey?: string | null;
    workspaceId?: string | null;
    botPausedAt?: number | null;
    publisherPrecondition?: SessionMetadataPublisherPreconditionV1;
    sessionExpectation?:
      SessionMetadataInactiveModelIntentExpectationV1;
    teamCredentialBindings?: SessionTeamCredentialBindingIntentListV1;
    acceptedTeamCredentialBinding?: SessionTeamCredentialBindingIntentListV1[number] | null;
    /** Carries validated refreshes and committed binding facts to a retaining writer. */
    onOwnerSnapshotContextChanged?: (admission: Readonly<{
      accountEncryptionCurrentness: AccountEncryptionCurrentnessResponse;
      acceptedTeamCredentialBinding: NonNullable<Awaited<ReturnType<typeof fetchSessionByIdCompat>>>['acceptedTeamCredentialBinding'];
      rawSession?: NonNullable<Awaited<ReturnType<typeof fetchSessionByIdCompat>>>;
    }>) => void;
    teamCredentialBindingOperation?: SessionTeamCredentialBindingMutationOperationV1;
    commitDirectTeamModel?: SessionDirectTeamModelCommitV1;
    teamVisibilityGrantConsent?: Readonly<{ teamId: string }>;
    currentness?: SessionMetadataMutationCurrentness;
  }> & SessionStoredContentCryptoContext,
): Promise<SessionMetadataWriterSnapshot> {
  try {
    const cryptoContext: SessionStoredContentCryptoContext = params;
    const owner = params.authority.kind === 'owner' ? params.authority : null;
    const sessionKeyRuntime = params.authority.kind === 'session_key_runtime' ? params.authority : null;
    if (sessionKeyRuntime
      ? params.initialSnapshot.mode !== 'owner' || params.initialSnapshot.value.ownerMetadata !== null
      : !owner && params.initialSnapshot.mode !== 'shared_editor') {
      throw createMetadataUpdateError(
        'Owner Session metadata authority is unavailable to a shared editor',
        'metadata_privacy_upgrade_required',
      );
    }
    let accountEncryptionCurrentness = owner?.accountEncryptionCurrentness;
    let usageLimitWaitV1: SessionMetadataOwnerPatchV1['usageLimitWaitV1'];
    let activitySummaryV1: SessionMetadataOwnerPatchV1['activitySummaryV1'];
    let sharedActionConfirmationSummaryV1: SessionMetadataOwnerPatchV1['sharedActionConfirmationSummaryV1'];
    let teamCredentialBindings = params.teamCredentialBindings;
    let acceptedTeamCredentialBinding = params.acceptedTeamCredentialBinding;
    const mutation = params.mutation;
    const requestCoverage = mutation.kind === 'agentState'
      ? resolveCatalogAgentRequestCoverageOptions({ metadata: params.initialSnapshot.value.metadata })
      : undefined;
    const mutationWithSummary: MetadataTupleMutation = mutation.kind === 'agentState'
      ? {
          ...mutation,
          update: async (previous: AgentState) => {
            const next = await mutation.update(previous);
            const summary = deriveActivitySummaryFromAgentState(next, previous, requestCoverage);
            activitySummaryV1 = {
              pendingPermissionRequestCount: summary.pendingPermissionRequestCount,
              pendingUserActionRequestCount: summary.pendingUserActionRequestCount,
              pendingRequestNewestCreatedAt: summary.pendingRequestNewestCreatedAt,
              ...(summary.newUserActionRequiredOccurrences.length ? {
                newUserActionRequiredOccurrences: [...summary.newUserActionRequiredOccurrences],
              } : {}),
            };
            return next;
          },
        }
      : mutation.kind === 'metadata' ? {
          ...mutation,
          update: async (previous: Metadata, metadataRevision?: number) => {
            const next = await mutation.update(previous, { acceptedTeamCredentialBinding, metadataRevision });
            usageLimitWaitV1 = owner ? projectUsageLimitWaitChange(previous, next) : undefined;
            // Recompute on each tuple CAS attempt, from the transition that
            // actually won. Active and inactive model owners share this writer.
            teamCredentialBindings = params.teamCredentialBindings;
            const previousModelIntentV2 = readSessionModelSelectionV2FromMetadata(previous);
            const nextModelIntentV2 = readSessionModelSelectionV2FromMetadata(next);
            if (!teamCredentialBindings && nextModelIntentV2
              && !isDeepStrictEqual(previousModelIntentV2?.ref, nextModelIntentV2.ref)
              && (nextModelIntentV2.ref.source === 'team_resource'
                || previousModelIntentV2?.ref.source === 'team_resource'
                || acceptedTeamCredentialBinding?.resourceId != null)) {
              const nextBinding = sessionModelSelectionV2TeamBindingIntent(nextModelIntentV2);
              const nextSource = { ...nextBinding, providerModelSelection: undefined };
              const acceptedSource = { ...acceptedTeamCredentialBinding, providerModelSelection: undefined };
              const previousModel = previousModelIntentV2?.ref
                ?? resolveModelSelectionIntentFromSessionMetadata(previous, nextModelIntentV2.ref.agentTargetKey)?.selection;
              // Startup can normalize a V1 model tuple using the source Home
              // already accepted. That projection does not admit a new choice.
              if (!isDeepStrictEqual(nextSource, acceptedSource)
                || previousModel?.agentTargetKey !== nextModelIntentV2.ref.agentTargetKey
                || previousModel.modelId !== nextModelIntentV2.ref.modelId) {
                teamCredentialBindings = [nextBinding];
              }
            }
            if (!teamCredentialBindings && next.modelSelectionIntentV2 === undefined
              && (previous.modelSelectionIntentV2 !== undefined || acceptedTeamCredentialBinding?.resourceId != null)) {
              const previousIntent = SessionModelSelectionIntentV1Schema.safeParse(previous.modelSelectionIntentV1);
              const nextIntent = SessionModelSelectionIntentV1Schema.safeParse(next.modelSelectionIntentV1);
              const ordinaryIntentChanged = nextIntent.success && (!previousIntent.success
                || JSON.stringify(previousIntent.data) !== JSON.stringify(nextIntent.data));
              const removedTeamIntent = readSessionModelSelectionV2FromMetadata(previous)?.ref.source === 'team_resource';
              if (nextIntent.success && (removedTeamIntent
                || (acceptedTeamCredentialBinding?.resourceId != null && ordinaryIntentChanged))) {
                teamCredentialBindings = [{ v: 1, slot: { kind: 'provider_model' }, resourceId: null }];
              }
            }
            if (previous.actionConfirmationsV1 !== undefined || next.actionConfirmationsV1 !== undefined) {
              const confirmations = next.actionConfirmationsV1 === undefined
                ? null : SessionActionConfirmationsV1Schema.parse(next.actionConfirmationsV1);
              const summary = deriveActivitySummaryFromAgentState(confirmations);
              sharedActionConfirmationSummaryV1 = {
                pendingPermissionRequestCount: summary.pendingPermissionRequestCount,
              };
            }
            return next;
          },
        } : mutation;
    const updated = await updateSessionMetadataTupleWithRetry<
      Metadata,
      AgentState
    >({
      initialSnapshot: params.initialSnapshot,
      mutation: mutationWithSummary,
      ...(params.projectKey !== undefined ? { projectKey: params.projectKey } : {}),
      ...(params.workspaceId !== undefined ? { workspaceId: params.workspaceId } : {}),
      botPausedAt: params.botPausedAt,
      crypto: createSessionMetadataTupleCrypto({ cryptoContext,
        runtimePlacement: params.initialSnapshot.mode === 'owner' ? params.initialSnapshot.runtimePlacement : undefined,
        ...(owner ? { readOwnerAuthority: () => accountEncryptionCurrentness
          ? { credentials: owner.credentials, accountEncryptionMode: accountEncryptionCurrentness.mode,
            writePolicy: admitAccountWritePolicy({ mode: accountEncryptionCurrentness.mode,
              accountScopedWriteV2At: accountEncryptionCurrentness.accountScopedWriteV2At ?? null }) } : null } : {}) }),
      commit: async (patch, retainedPlain) => {
        assertSessionMetadataMutationCurrentness(params.currentness);
        let transportPatch:
          | SessionMetadataTuplePatchV1
          | SessionMetadataInactiveModelIntentOwnerPatchV1
          | SessionTeamCredentialBindingMetadataPatchV1 = patch;
        if (params.publisherPrecondition) {
          if (patch.mode !== 'owner' || params.sessionExpectation) {
            throw createMetadataUpdateError(
              'Current-publisher metadata authority applies only to active owner tuple writes',
              'metadata_privacy_upgrade_required',
            );
          }
          transportPatch = {
            ...patch,
            publisherPrecondition: params.publisherPrecondition,
          } satisfies SessionMetadataOwnerPatchV1;
        }
        if (params.sessionExpectation) {
          if (patch.mode !== 'owner') {
            throw createMetadataUpdateError(
              'Inactive Session model intent requires owner metadata authority',
              'metadata_privacy_upgrade_required',
            );
          }
          transportPatch = {
            ...patch,
            mode: 'owner_inactive_model_intent',
            sessionExpectation: params.sessionExpectation,
          } satisfies SessionMetadataInactiveModelIntentOwnerPatchV1;
        }
        if (teamCredentialBindings) {
          if (patch.mode !== 'owner') {
            throw createMetadataUpdateError(
              'Team credential binding requires owner metadata authority',
              'metadata_privacy_upgrade_required',
            );
          }
          transportPatch = {
            ...patch,
            mode: 'owner_team_credential_binding',
            operation: params.teamCredentialBindingOperation ?? 'session.model.set',
            teamCredentialBindings,
            ...(params.publisherPrecondition ? { publisherPrecondition: params.publisherPrecondition } : {}),
            ...(params.teamVisibilityGrantConsent ? { teamVisibilityGrantConsent: params.teamVisibilityGrantConsent } : {}),
            ...(params.sessionExpectation ? { sessionExpectation: params.sessionExpectation } : {}),
          };
        }
        if (usageLimitWaitV1 && (transportPatch.mode === 'owner' || transportPatch.mode === 'owner_team_credential_binding')) {
          transportPatch = { ...transportPatch, usageLimitWaitV1 };
        }
        if (activitySummaryV1 && transportPatch.mode === 'owner') {
          transportPatch = { ...transportPatch, activitySummaryV1 };
        }
        if (sharedActionConfirmationSummaryV1 && (transportPatch.mode === 'owner'
          || transportPatch.mode === 'shared_editor')) {
          transportPatch = { ...transportPatch, sharedActionConfirmationSummaryV1 };
        }
        await verifySessionMetadataMutationCurrentness(params.currentness);
        const committedPatch = transportPatch;
        if (sessionKeyRuntime && committedPatch.mode !== 'owner') {
          throw createMetadataUpdateError(
            'A Session-key runtime writes only the owner tuple\'s Session-key leaves',
            'metadata_privacy_upgrade_required',
          );
        }
        const result = sessionKeyRuntime && committedPatch.mode === 'owner'
          ? await sessionKeyRuntime.transport.commit(committedPatch, params.currentness?.signal)
          : await patchSessionMetadataEnvelopeTuple({
            token: params.token,
            ...(params.currentness?.signal ? { signal: params.currentness.signal } : {}),
            ...(params.resolveAuthorizationHeaders
              ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders }
              : {}),
            sessionId: params.sessionId,
            patch: committedPatch,
            ...(retainedPlain ? { deferInvalidParametersFallback: true } : {}),
            commitDirectTeamModel: params.commitDirectTeamModel,
          });
        if (result.success) {
          if (teamCredentialBindings && accountEncryptionCurrentness) {
            acceptedTeamCredentialBinding = teamCredentialBindings.find(binding => binding.slot.kind === 'provider_model')
              ?? acceptedTeamCredentialBinding;
            params.onOwnerSnapshotContextChanged?.({ accountEncryptionCurrentness, acceptedTeamCredentialBinding });
          }
          // A shared-editor commit never carries an Agent-state version because
          // the server's shared-editor tuple mode does not write that value.
          if (transportPatch.mode === 'shared_editor') {
            return {
              result: 'success' as const,
              metadataVersion: result.sharedMetadata.version,
            };
          }
          if (!result.agentState) {
            throw createMetadataUpdateError(
              'Session AgentState tuple version is unavailable',
              'metadata_privacy_upgrade_required',
            );
          }
          return {
              result: 'success' as const,
              metadataVersion: result.sharedMetadata.version,
              agentStateVersion: result.agentState.version,
            };
        }
        if (result.error === 'session_active') {
          throw createMetadataUpdateError(
            'Session became active before its model intent could be recorded',
            'session_active',
          );
        }
        if (result.error === 'session_publisher_authority_lost') {
          throw createMetadataUpdateError(
            'Session publisher authority was superseded before metadata commit',
            'session_publisher_authority_lost',
          );
        }
        if (result.error === 'session_team_credential_binding_rejected') {
          throw Object.assign(
            createMetadataUpdateError(
              'Team credential binding was rejected by current Session policy',
              'session_team_credential_binding_rejected',
            ),
            { reason: result.reason },
          );
        }
        return { result: 'conflict' as const };
      },
      refreshAfterConflict: async () => {
        await verifySessionMetadataMutationCurrentness(params.currentness);
        if (sessionKeyRuntime) {
          const runtimeRaw = await sessionKeyRuntime.transport.readSession(params.currentness?.signal);
          assertSessionMetadataMutationCurrentness(params.currentness);
          if (!runtimeRaw) {
            throw createMetadataUpdateError('Session not found', 'session_not_found');
          }
          if (resolveSessionStoredContentEncryptionMode(runtimeRaw, params.mode === 'e2ee', { noOwnerEvidence: 'session-principal' }) !== params.mode) {
            throw createMetadataUpdateError(
              'Session encryption context changed during tuple mutation',
              'metadata_privacy_upgrade_required',
            );
          }
          return readSessionKeyRuntimeTupleSnapshot({ rawSession: runtimeRaw, ...cryptoContext });
        }
        if (!owner) {
          const sharedRaw = await fetchSessionByIdCompat({
            token: params.token,
            ...(params.currentness?.signal ? { signal: params.currentness.signal } : {}),
            ...(params.resolveAuthorizationHeaders
              ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders }
              : {}),
            sessionId: params.sessionId,
            reason: 'waitForMetadataUpdate',
          });
          assertSessionMetadataMutationCurrentness(params.currentness);
          if (!sharedRaw) {
            throw createMetadataUpdateError(
              'Session not found',
              'session_not_found',
            );
          }
          if (
            resolveSessionStoredContentEncryptionMode(sharedRaw, params.mode === 'e2ee', { noOwnerEvidence: 'shared-editor' }) !== params.mode
          ) {
            throw createMetadataUpdateError(
              'Session encryption context changed during tuple mutation',
              'metadata_privacy_upgrade_required',
            );
          }
          return readSessionMetadataSharedEditorTupleSnapshot({
            rawSession: sharedRaw,
            ...cryptoContext,
          });
        }
        if (owner.credentials.token !== params.token) {
          throw createMetadataUpdateError(
            'Current Account credentials do not match the Session owner',
            'metadata_privacy_upgrade_required',
          );
        }
        const [authoritativeRaw, refreshedAccountCurrentness] =
          await Promise.all([
            fetchSessionByIdCompat({
              token: params.token,
              ...(params.currentness?.signal ? { signal: params.currentness.signal } : {}),
              ...(params.resolveAuthorizationHeaders
                ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders }
                : {}),
              sessionId: params.sessionId,
              reason: 'waitForMetadataUpdate',
            }),
            fetchAccountEncryptionCurrentness({
              token: params.token,
              ...(params.currentness?.signal ? { signal: params.currentness.signal } : {}),
              ...(params.resolveAuthorizationHeaders
                ? {
                    authorizationHeaders: params.resolveAuthorizationHeaders({
                      method: 'GET', path: '/v1/account/encryption/currentness',
                    }) ?? undefined,
                  }
                : {}),
            }),
          ]);
        assertSessionMetadataMutationCurrentness(params.currentness);
        if (!authoritativeRaw) {
          throw createMetadataUpdateError(
            'Session not found',
            'session_not_found',
          );
        }
        accountEncryptionCurrentness = refreshedAccountCurrentness;
        acceptedTeamCredentialBinding = authoritativeRaw.acceptedTeamCredentialBinding;
        const authoritativeSource = await admitSessionMetadataTupleSource({
          admittedSessionDataKey: params.admittedSessionDataKey,
          credentials: owner.credentials,
          accountEncryptionCurrentness: refreshedAccountCurrentness,
          rawSession: authoritativeRaw,
          predecessorHistory: params.predecessorHistory,
        }, undefined, params.mode === 'e2ee');
        const authoritativeMode = authoritativeSource.mode;
        const authoritativeContext = await resolveStoredSessionCryptoContext(authoritativeSource);
        const contextChanged = authoritativeMode !== params.mode
          || (
            authoritativeMode === 'e2ee'
            && params.mode === 'e2ee'
            && authoritativeContext.mode === 'e2ee'
            && authoritativeContext.ctx.encryptionVariant
              !== params.ctx.encryptionVariant
          );
        const ensureKeyChanged = params.mutation.kind === 'ensureDisplayProjection'
          && authoritativeContext.mode === 'e2ee' && params.mode === 'e2ee'
          && !Buffer.from(authoritativeContext.ctx.encryptionKey).equals(Buffer.from(params.ctx.encryptionKey));
        if (contextChanged || ensureKeyChanged) {
          throw createMetadataUpdateError(
            'Session encryption context changed during tuple mutation',
            'metadata_privacy_upgrade_required',
          );
        }
        if (params.mutation.kind === 'ensureDisplayProjection') {
          if (readSessionAccessProjectionRoleV1(authoritativeRaw) !== 'owner') {
            throw createMetadataUpdateError('Session owner authority changed during display maintenance', 'metadata_privacy_upgrade_required');
          }
          await admitLayoutOneDisplayOwner({ credentials: owner.credentials,
            accountEncryptionCurrentness: refreshedAccountCurrentness, rawSession: authoritativeRaw, signal: params.currentness?.signal });
        }
        const authoritativeSnapshot = readOpenedSessionMetadataTupleWriterSnapshot(authoritativeSource, authoritativeContext);
        params.onOwnerSnapshotContextChanged?.({ accountEncryptionCurrentness: refreshedAccountCurrentness,
          acceptedTeamCredentialBinding: authoritativeRaw.acceptedTeamCredentialBinding, rawSession: authoritativeRaw });
        return params.mutation.kind === 'ensureDisplayProjection'
          ? attachDisplayProjectionAvailability({ snapshot: authoritativeSnapshot,
            credentials: owner.credentials, accountEncryptionCurrentness: refreshedAccountCurrentness,
            cryptoContext: authoritativeContext }) : authoritativeSnapshot;
      },
      isAmbiguousCommitError: isAmbiguousTupleCommitError,
      ...(owner
        ? {
          resolveOwnerMigrationCurrentness: () =>
            resolveOwnerMigrationCurrentness({
              credentials: owner.credentials,
              accountEncryptionCurrentness:
                accountEncryptionCurrentness ?? owner.accountEncryptionCurrentness,
            }),
        }
        : {}),
      assertCurrent: () =>
        assertSessionMetadataMutationCurrentness(params.currentness),
    });
    if (updated.mode === 'shared_editor') {
      if (owner || sessionKeyRuntime) {
        throw createMetadataUpdateError(
          'Owner session metadata mutation changed to shared-editor authority',
          'metadata_privacy_upgrade_required',
        );
      }
      return updated;
    }
    if (sessionKeyRuntime) {
      if (updated.mode !== 'owner' || updated.value.ownerMetadata !== null) {
        throw createMetadataUpdateError(
          'Session-key runtime metadata mutation changed authority',
          'metadata_privacy_upgrade_required',
        );
      }
      return updated;
    }
    if (!owner) {
      throw createMetadataUpdateError(
        'Shared-editor session metadata mutation changed to owner authority',
        'metadata_privacy_upgrade_required',
      );
    }
    if (updated.mode === 'owner') {
      return updated;
    }
    if (updated.mode !== 'legacy_owner') {
      throw createMetadataUpdateError(
        'Unsupported Session metadata mutation authority',
        'metadata_privacy_upgrade_required',
      );
    }
    return updated;
  } catch (error) {
    const superseded = typeof error === 'object'
      && error !== null
      && 'code' in error
      && error.code === 'session_publisher_authority_lost';
    if (params.mutation.kind === 'metadata' && !params.currentness?.signal?.aborted && !superseded) {
      logger.infoFile('[API] session_metadata_update_failed', {
        phase: 'terminal_failure',
        operation: 'update-metadata',
        sessionId: params.sessionId,
        code: readSessionMetadataMutationFailureCodeV1(error),
        classification: classifyServerEndpointError(error),
        ...readSessionMetadataFailureDiagnostic(error),
      });
    }
    throw error;
  }
}

export async function updateSessionMetadataWithRetry(params: Readonly<{
  token: string;
  resolveAuthorizationHeaders?: (request: Readonly<{
    method: 'GET' | 'POST' | 'PATCH'; path: string; body?: unknown;
  }>) => Readonly<Record<string, string>> | null;
  credentials: StoredCredentials;
  accountEncryptionCurrentness?: AccountEncryptionCurrentnessResponse;
  history?: ResourceDataKeyHistory;
  sessionId: string;
  rawSession: LayoutAwareRawSession;
  /** Accepted non-content Project relationship, written only by the owner tuple. */
  projectKey?: string | null;
  workspaceId?: string | null;
  botPausedAt?: number | null;
  updater: (
    metadata: Record<string, unknown>,
    context?: SessionMetadataMutationContext,
  ) => Record<string, unknown> | Promise<Record<string, unknown>>;
  expectedMetadataRevision?: number;
  sessionExpectation?:
    SessionMetadataInactiveModelIntentExpectationV1;
  teamCredentialBindings?: SessionTeamCredentialBindingIntentListV1;
  teamCredentialBindingOperation?: SessionTeamCredentialBindingMutationOperationV1;
  commitDirectTeamModel?: SessionDirectTeamModelCommitV1;
  teamVisibilityGrantConsent?: Readonly<{ teamId: string }>;
  currentness?: SessionMetadataMutationCurrentness;
}>): Promise<{ version: number; metadata: Record<string, unknown> }> {
  await verifySessionMetadataMutationCurrentness(params.currentness);
  const accountEncryptionCurrentness = params.accountEncryptionCurrentness
    ?? await fetchAccountEncryptionCurrentness({
      token: params.token,
      ...(params.currentness?.signal ? { signal: params.currentness.signal } : {}),
      ...(params.resolveAuthorizationHeaders
        ? {
            authorizationHeaders: params.resolveAuthorizationHeaders({
              method: 'GET', path: '/v1/account/encryption/currentness',
            }) ?? undefined,
          }
        : {}),
    });
  assertSessionMetadataMutationCurrentness(params.currentness);
  const source = await admitSessionMetadataTupleSource({
    credentials: params.credentials,
    accountEncryptionCurrentness,
    rawSession: params.rawSession,
  }, params.history);
  const { predecessorHistory } = source;
  const cryptoContext = await resolveStoredSessionCryptoContext(source);
  let initialSnapshot = readOpenedSessionMetadataTupleWriterSnapshot(source, cryptoContext);
  if (params.teamCredentialBindings && initialSnapshot.mode === 'legacy_owner') {
    throw createMetadataUpdateError(
      'Team credential binding requires Session metadata layout v1',
      'metadata_privacy_upgrade_required',
    );
  }
  // Migration has its own strict wire shape. Publish the accepted relationship
  // only after the canonical migration has produced a layout-one owner tuple.
  if ((params.projectKey !== undefined || params.workspaceId !== undefined || params.botPausedAt !== undefined) && initialSnapshot.mode === 'legacy_owner') {
    const migrated = await updateSessionMetadataEnvelopeTupleWithRetry({
      token: params.token,
      ...(params.resolveAuthorizationHeaders ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders } : {}),
      authority: { kind: 'owner', credentials: params.credentials, accountEncryptionCurrentness },
      sessionId: params.sessionId, ...cryptoContext, initialSnapshot,
      mutation: { kind: 'ownerMigration' }, currentness: params.currentness,
    });
    if (migrated.mode !== 'owner') {
      throw createMetadataUpdateError('Session routing metadata requires owner metadata authority', 'metadata_privacy_upgrade_required');
    }
    initialSnapshot = migrated;
  }
  assertSessionMetadataMutationCurrentness(params.currentness);
  const updated = await updateSessionMetadataEnvelopeTupleWithRetry({
    token: params.token,
    ...(params.resolveAuthorizationHeaders
      ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders }
      : {}),
    authority: {
      kind: 'owner',
      credentials: params.credentials,
      accountEncryptionCurrentness,
    },
    sessionId: params.sessionId,
    ...cryptoContext,
    initialSnapshot,
    predecessorHistory,
    ...(params.projectKey !== undefined ? { projectKey: params.projectKey } : {}),
    ...(params.workspaceId !== undefined ? { workspaceId: params.workspaceId } : {}),
    botPausedAt: params.botPausedAt,
    currentness: params.currentness,
    sessionExpectation: params.sessionExpectation,
    teamCredentialBindings: params.teamCredentialBindings,
    acceptedTeamCredentialBinding: params.rawSession.acceptedTeamCredentialBinding,
    teamCredentialBindingOperation: params.teamCredentialBindingOperation,
    commitDirectTeamModel: params.commitDirectTeamModel,
    teamVisibilityGrantConsent: params.teamVisibilityGrantConsent,
    mutation: {
      kind: 'metadata',
      ...(params.expectedMetadataRevision !== undefined ? { expectedMetadataRevision: params.expectedMetadataRevision } : {}),
      update: async (metadata, context) =>
        await params.updater(metadata, context) as Metadata,
    },
  });
  return {
    version: updated.metadataVersion,
    metadata: updated.value.metadata,
  };
}
