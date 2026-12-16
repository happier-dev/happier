import { admitReportedSessionMode } from '@happier-dev/sync-client/account/accountEncryptionCurrentnessObservation';
import { deriveSessionMutationEqualityTagV1, SESSION_INPUT_EQUALITY_HKDF_LABEL_V1 } from '@happier-dev/protocol/sessions/mutations/sessionMutationEqualityV1';
import { ENCRYPTED_DATA_KEY_V1_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { openAdmittedSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { projectSessionOwnerCompatibilityViewV1, SESSION_METADATA_LAYOUT_VERSION_V1, SessionSharedMetadataV1Schema, StoredSessionOwnerMetadataEnvelopeV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { resolveUnavailableSessionEnvelopeCause } from '@happier-dev/protocol/sessions/awareness/availability';
import { serializeSessionInputRequestEqualityIntentV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { PendingRequestedActionV1, AccountRecipientEnvelopeReadiness, SessionContentAvailabilityInputV1, SessionOwnerMetadataV1 } from '@happier-dev/protocol';
import type { StoredCredentials } from '../../../persistence';
import type { SessionMessageContent } from '../../../api/types';
import {
  decodeBase64,
  decrypt,
  decryptResult,
  encodeBase64,
  encrypt,
} from '../../../api/encryption';
import { openServedSessionDataEncryptionKey, openSessionDataEncryptionKey, readProtectedSessionDataKeyScope, type AdmittedSessionDataKey } from '../../../api/client/openSessionDataEncryptionKey';
import { assertAccountContentKeysAvailable, type ResourceDataKeyHistory } from '../../../api/encryption/resourceDataKey';
import { tryParseJsonRecord } from '../../../utils/tryParseJsonRecord';
import { resolveSessionOwnerContentReadScope, withSessionOwnerContentMaterial } from '../../metadata/sessionOwnerContentMaterial';
import {
  readSessionMetadataLayoutVersion,
  tryReadSessionMetadataRecordForLayout,
} from '../../metadata/sessionMetadataLayout';
import {
  decryptSessionPayload,
  encryptSessionPayload,
  encryptSessionMessagePayload,
  openSessionStoredContent,
  sealSessionStoredContent,
  sealSessionMessageContent,
  SessionStoredContentError,
  type SessionEncryptionContext,
  type SessionStoredContentCryptoContext,
  type SessionStoredContentEncryptionMode,
} from './sessionStoredContentCodec';

export {
  decryptSessionPayload,
  encryptSessionPayload,
  encryptSessionMessagePayload,
  openSessionStoredContent,
  sealSessionStoredContent,
  sealSessionMessageContent,
  SessionStoredContentError,
};
export type {
  SessionEncryptionContext,
  SessionStoredContentCryptoContext,
  SessionStoredContentEncryptionMode,
};

type AccountEncryptionMode = 'e2ee' | 'plain';

// The transcript-facing name remains an alias of the one stored-content error
// owner while its callers migrate independently.
export { SessionStoredContentError as SessionMessageContentError };

/** Opens an already parsed envelope only under its established Session mode. */
export function openSessionMessageContent(
  params: SessionStoredContentCryptoContext & Readonly<{ content: SessionMessageContent }>,
): unknown {
  return openSessionStoredContent(params);
}

export type SessionTransportEncryptionMaterial =
  | Readonly<{ mode: 'plain' }>
  | Readonly<{ mode: 'e2ee'; dataEncryptionKey: Uint8Array }>;

export type ResolveSessionTransportContextFromMaterialResult =
  | (Readonly<{ ok: true }> & SessionStoredContentCryptoContext)
  | Readonly<{ ok: false; code: 'encryption_material_unavailable' }>;

type SessionEncryptionContextSource = Readonly<{
  id?: unknown;
  metadata?: unknown;
  encryptionMode?: unknown;
  dataEncryptionKey?: unknown;
  effectiveAccess?: unknown;
  share?: unknown;
  metadataLayoutVersion?: unknown;
}>;

type SessionMetadataSource = SessionEncryptionContextSource & Readonly<{
  metadata?: unknown;
  metadataLayoutVersion?: unknown;
  ownerMetadata?: unknown;
}>;

export type SessionPresentationContent = Readonly<{
  metadata: Record<string, unknown> | null;
  content: SessionContentAvailabilityInputV1;
}>;

export type SessionPresentationContentInput = Readonly<{
  credentials: StoredCredentials;
  accountEncryptionMode: AccountEncryptionMode;
  recipientEnvelopeReadiness?: AccountRecipientEnvelopeReadiness;
  rawSession: SessionMetadataSource;
}>;

type SessionEncryptionContextResolution =
  | Readonly<{ ctx: SessionEncryptionContext }>
  | Readonly<{ ctx: null; failure: 'missing_envelope' | 'unopenable_envelope' | 'unknown' }>;

export function resolveSessionStoredContentEncryptionMode(rawSession?: Readonly<{ encryptionMode?: unknown; dataEncryptionKey?: unknown }>): SessionStoredContentEncryptionMode {
  if (rawSession && Object.prototype.hasOwnProperty.call(rawSession, 'encryptionMode')
    && rawSession.encryptionMode !== undefined
    && rawSession.encryptionMode !== 'plain'
    && rawSession.encryptionMode !== 'e2ee') {
    throw new SessionStoredContentError('session_content_mode_mismatch');
  }
  // This process keeps no Session mode record, so the row's own envelope is the admitted-E2EE witness.
  return admitReportedSessionMode({ reported: rawSession?.encryptionMode === 'plain' ? 'plain' : 'e2ee',
    dataEncryptionKey: rawSession?.dataEncryptionKey, admittedE2ee: false });
}

function createSessionDataKeyEncryptionContext(dataEncryptionKey: Uint8Array): SessionEncryptionContext | null {
  if (!(dataEncryptionKey instanceof Uint8Array) || dataEncryptionKey.length !== ENCRYPTED_DATA_KEY_V1_BYTES) return null;
  return { encryptionKey: new Uint8Array(dataEncryptionKey), encryptionVariant: 'dataKey' };
}

/**
 * Material only: the caller owns authenticated fetch/admission and the returned
 * context's lifetime. Possession of this key supplies no resource authority.
 * No Account credentials, owner-private metadata, currentness or cache is used.
 */
export function resolveSessionTransportContextFromMaterial(params: Readonly<{
  rawSession: Readonly<{ encryptionMode?: unknown }>;
  material: SessionTransportEncryptionMaterial;
}>): ResolveSessionTransportContextFromMaterialResult {
  const failure = { ok: false, code: 'encryption_material_unavailable' } as const;
  let mode: SessionStoredContentEncryptionMode;
  try {
    mode = resolveSessionStoredContentEncryptionMode(params.rawSession);
  } catch (error) {
    if (error instanceof SessionStoredContentError) return failure;
    throw error;
  }
  if (params.material.mode !== mode) return failure;
  if (params.material.mode === 'plain') {
    if ('dataEncryptionKey' in params.material) return failure;
    return { ok: true, mode: 'plain', ctx: null };
  }
  const ctx = createSessionDataKeyEncryptionContext(params.material.dataEncryptionKey);
  return ctx ? { ok: true, mode: 'e2ee', ctx } : failure;
}

/**
 * The one stored-content decision for an Action serving an exact Session.
 *
 * Two routes reach the same answer and must not drift apart. A composition that
 * already holds this exact Session's material — a Runner, whose Session-scoped
 * runtime principal carries no Account encryption material at all — supplies it
 * and that material decides. Every other caller keeps the released
 * Account-credential resolution. `null` is the fail-closed answer for both; a
 * missing or mode-mismatched key never degrades to plaintext.
 */
export async function resolveExactSessionOrCredentialCryptoContext(
  options: Readonly<{
    credentials: StoredCredentials;
    resolveExactSessionEncryptionMaterial?: (sessionId: string) => SessionTransportEncryptionMaterial | null;
  }>,
  sessionId: string,
  rawSession: SessionEncryptionContextSource | undefined,
): Promise<SessionStoredContentCryptoContext | null> {
  const material = options.resolveExactSessionEncryptionMaterial?.(sessionId) ?? null;
  if (material) {
    const resolved = resolveSessionTransportContextFromMaterial({ rawSession: rawSession ?? {}, material });
    if (!resolved.ok) return null;
    return resolved.mode === 'e2ee' ? { mode: 'e2ee', ctx: resolved.ctx } : { mode: 'plain', ctx: null };
  }
  try {
    const mode = resolveSessionStoredContentEncryptionMode(rawSession);
    if (mode === 'plain') return { mode, ctx: null };
    const ctx = await openSessionEncryptionContextFromCredentials(options.credentials, rawSession);
    return ctx ? { mode, ctx } : null;
  } catch (error) {
    if (error instanceof SessionStoredContentError) return null;
    throw error;
  }
}

export function resolveCredentialSessionContentCrypto(
  credentials: StoredCredentials,
  rawSession?: SessionEncryptionContextSource,
  recipientReadiness?: AccountRecipientEnvelopeReadiness,
): Readonly<{ crypto: SessionStoredContentCryptoContext }> | Readonly<{ crypto: null; errorCode: string }> {
  let mode: SessionStoredContentEncryptionMode;
  try {
    mode = resolveSessionStoredContentEncryptionMode(rawSession ?? {});
  } catch (error) {
    if (error instanceof SessionStoredContentError) return { crypto: null, errorCode: error.code };
    throw error;
  }
  if (mode === 'plain') return { crypto: { mode: 'plain', ctx: null } };
  const resolved = resolveSessionEncryptionContext(credentials, rawSession);
  if (resolved.ctx) return { crypto: { mode: 'e2ee', ctx: resolved.ctx } };
  const errorCode = resolved.failure === 'unknown' ? 'encryption_material_unavailable'
    : resolveUnavailableSessionEnvelopeCause(resolved.failure, recipientReadiness);
  return { crypto: null, errorCode };
}

export function resolveSessionEncryptionContextFromCredentials(
  credentials: StoredCredentials,
  rawSession?: SessionEncryptionContextSource,
): SessionEncryptionContext | null {
  return resolveSessionEncryptionContext(credentials, rawSession).ctx;
}

/** Opens a served Session owner or recipient envelope, including OTHER's lazy KEM. */
export async function openSessionEncryptionContextFromCredentials(
  credentials: StoredCredentials,
  rawSession?: SessionEncryptionContextSource,
  admittedSessionDataKey?: AdmittedSessionDataKey,
  /** Only a read passes the Account's recovery history. */
  history?: ResourceDataKeyHistory,
): Promise<SessionEncryptionContext | null> {
  assertAccountContentKeysAvailable(credentials);
  const dataEncryptionKey = rawSession?.dataEncryptionKey;
  if (dataEncryptionKey != null || readProtectedSessionDataKeyScope(credentials)) {
    const key = await openServedSessionDataEncryptionKey({ credential: credentials, session: rawSession, admittedSessionDataKey,
      ...(history ? { history } : {}) });
    return key ? createSessionDataKeyEncryptionContext(key) : null;
  }
  return resolveSessionEncryptionContextFromCredentials(credentials, rawSession);
}

export type SessionMetadataCryptoContext = SessionStoredContentCryptoContext | Readonly<{ mode: 'e2ee'; ctx: null }>;

/** A host may have Account E2EE custody without a key for any unbound Session. */
export function resolveSessionMetadataCryptoFromCredentials(credentials: StoredCredentials | null): SessionMetadataCryptoContext {
  return credentials?.encryption || credentials?.encryptionUnavailable
    ? { mode: 'e2ee', ctx: resolveSessionEncryptionContextFromCredentials(credentials) }
    : { mode: 'plain', ctx: null };
}

function resolveSessionEncryptionContext(
  credentials: StoredCredentials,
  rawSession?: SessionEncryptionContextSource,
): SessionEncryptionContextResolution {
  const published = rawSession?.dataEncryptionKey;
  if (published !== null && published !== undefined) {
    if (!credentials.encryption) return { ctx: null, failure: 'unknown' };
    const opened = openSessionDataEncryptionKey({
      credential: credentials,
      encryptedDataEncryptionKeyBase64: published,
    });
    const ctx = opened ? createSessionDataKeyEncryptionContext(opened) : null;
    return ctx
      ? { ctx }
      : { ctx: null, failure: 'unopenable_envelope' };
  }

  // Current access is authoritative. Only a valid owner projection or the
  // released owner marker may use historical Account-key material.
  const accessRole = readSessionAccessProjectionRoleV1(rawSession ?? {});
  if (accessRole === 'unavailable') return { ctx: null, failure: 'unknown' };
  if (accessRole === 'recipient') {
    return { ctx: null, failure: 'missing_envelope' };
  }

  if (!credentials.encryption || credentials.encryption.type === 'rotatedContent'
    || credentials.encryption.type === 'legacy' && credentials.encryption.recoveryLocator) {
    return { ctx: null, failure: 'unknown' };
  }

  // Retain the cli-v0.2.11 owner-only absent-envelope readers. These Account
  // keys are historical content material, never transferable Session DEKs.
  return { ctx: credentials.encryption.type === 'legacy'
    ? { encryptionKey: credentials.encryption.secret, encryptionVariant: 'legacy' }
    : { encryptionKey: credentials.encryption.machineKey, encryptionVariant: 'dataKey' } };
}

export function tryDecryptSessionMetadata(params: Readonly<{
  credentials: StoredCredentials;
  rawSession: SessionMetadataSource;
}>): Record<string, unknown> | null {
  return readSessionMetadataContent(params).metadata;
}

function readSessionMetadataContent(params: Readonly<{
  credentials: StoredCredentials;
  recipientEnvelopeReadiness?: AccountRecipientEnvelopeReadiness;
  rawSession: SessionMetadataSource;
}>): SessionPresentationContent {
  const encodedMetadata =
    typeof params.rawSession.metadata === 'string' ? String(params.rawSession.metadata).trim() : '';
  const mode = resolveSessionStoredContentEncryptionMode(params.rawSession);
  if (mode === 'plain') {
    return {
      metadata: tryReadSessionMetadataRecordForLayout(
        tryParseJsonRecord(encodedMetadata),
        params.rawSession.metadataLayoutVersion,
      ),
      content: { mode },
    };
  }

  let resolved: SessionEncryptionContextResolution;
  try {
    resolved = resolveSessionEncryptionContext(
      params.credentials,
      params.rawSession,
    );
  } catch (error) {
    if (!(error instanceof PairingContentRelinkRequiredError)) throw error;
    // Metadata is read for whole lists and scans, where one Session this device cannot open
    // stays one unreadable row. Opening that Session's key directly still names the re-link.
    resolved = { ctx: null, failure: 'unopenable_envelope' };
  }
  if (!resolved.ctx) {
    const readiness = params.recipientEnvelopeReadiness;
    let keyState: Extract<SessionContentAvailabilityInputV1, { mode: 'e2ee' }>['keyState'] = 'unknown';
    if (resolved.failure === 'unopenable_envelope') {
      keyState = 'inconsistent';
    } else if (resolved.failure === 'missing_envelope') {
      if (readiness?.status === 'available') keyState = 'access_pending';
      else if (readiness?.status === 'unavailable') {
        if (readiness.reason === 'encryption_inconsistent') keyState = 'inconsistent';
        else if (readiness.reason === 'plain_account' || readiness.reason === 'encryption_setup_required') keyState = 'setup_required';
      }
    }
    return { metadata: null, content: { mode, keyState } };
  }

  const unknown: SessionPresentationContent = { metadata: null, content: { mode, keyState: 'unknown' } };
  if (!encodedMetadata) return unknown;

  try {
    const decrypted = decryptResult(
      resolved.ctx.encryptionKey,
      resolved.ctx.encryptionVariant,
      decodeBase64(encodedMetadata, 'base64'),
    );
    if (decrypted.status === 'authentication_failed') {
      return { metadata: null, content: { mode, keyState: 'content_unavailable' } };
    }
    if (decrypted.status !== 'authenticated') return unknown;
    const metadata = tryReadSessionMetadataRecordForLayout(
      decrypted.value,
      params.rawSession.metadataLayoutVersion,
    );
    return metadata ? { metadata, content: { mode, keyState: 'opened' } } : unknown;
  } catch {
    return unknown;
  }
}

export function tryOpenSessionOwnerMetadata(params: Readonly<{
  credentials: StoredCredentials;
  accountEncryptionMode: 'plain' | 'e2ee';
  rawSession: Readonly<{
    metadataLayoutVersion?: unknown;
    ownerMetadata?: unknown;
  }>;
}>) {
  if (params.rawSession.metadataLayoutVersion !== 1) return null;
  const parsed = StoredSessionOwnerMetadataEnvelopeV1Schema.safeParse(params.rawSession.ownerMetadata);
  if (!parsed.success) return null;
  const envelope = parsed.data;
  const scope = resolveSessionOwnerContentReadScope(params.accountEncryptionMode, envelope);
  return withSessionOwnerContentMaterial(params.credentials, scope, material => {
    const opened = openAdmittedSessionOwnerMetadataEnvelopeV1({ accountMode: params.accountEncryptionMode, envelope, material });
    return opened.ok ? { ownerMetadata: opened.ownerMetadata, ownerMetadataEnvelope: envelope } : null;
  });
}

export function tryDecryptSessionOwnerMetadata(params: Parameters<typeof tryOpenSessionOwnerMetadata>[0]): SessionOwnerMetadataV1 | null {
  return tryOpenSessionOwnerMetadata(params)?.ownerMetadata ?? null;
}

export function tryDecryptSessionOwnerMetadataView(params: SessionPresentationContentInput): Record<string, unknown> | null {
  return projectSessionOwnerMetadataView(params, tryDecryptSessionMetadata(params));
}

/** Owner-locality wins; layout-one private fields never fall back to a raw projection. */
export function readSessionOwnerLocality(params: Readonly<{
  metadata: Readonly<Record<string, unknown>> | null;
  rawSession: Readonly<{ metadataLayoutVersion?: unknown; machineId?: unknown; host?: unknown; homeDir?: unknown }>;
}>): Readonly<{ machineId: string | null; host: string | null; homeDir: string | null }> | null {
  const { metadata, rawSession } = params;
  if (!metadata && rawSession.metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1) return null;
  const readNonEmptyString = (value: unknown): string | null => {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  };
  const field = (key: 'machineId' | 'host' | 'homeDir') => readNonEmptyString(metadata?.[key])
    ?? (rawSession.metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1 ? null : readNonEmptyString(rawSession[key]));
  return { machineId: field('machineId'), host: field('host'), homeDir: field('homeDir') };
}

function projectSessionOwnerMetadataView(
  params: SessionPresentationContentInput,
  sharedOrLegacyMetadata: Record<string, unknown> | null,
): Record<string, unknown> | null {
  if (!sharedOrLegacyMetadata) return null;

  const metadataLayoutVersion = readSessionMetadataLayoutVersion(
    params.rawSession.metadataLayoutVersion,
  );
  if (metadataLayoutVersion === 0) return sharedOrLegacyMetadata;
  if (metadataLayoutVersion !== SESSION_METADATA_LAYOUT_VERSION_V1) return null;

  const sharedMetadata = SessionSharedMetadataV1Schema.safeParse(
    sharedOrLegacyMetadata,
  );
  const ownerMetadata = tryDecryptSessionOwnerMetadata(params);
  if (!sharedMetadata.success || !ownerMetadata) return null;

  return projectSessionOwnerCompatibilityViewV1({
    sharedMetadata: sharedMetadata.data,
    ownerMetadata,
  });
}

export function readSessionPresentationContent(params: SessionPresentationContentInput): SessionPresentationContent {
  return readSessionMetadataViews(params).presentation;
}

/** One metadata opening for callers that consume both presentation and owner facts. */
export function readSessionMetadataViews(params: SessionPresentationContentInput): Readonly<{
  presentation: SessionPresentationContent;
  ownerMetadata: Record<string, unknown> | null;
}> {
  const result = readSessionMetadataContent(params);
  const ownerMetadata = projectSessionOwnerMetadataView(params, result.metadata);
  return {
    presentation: {
      ...result,
      // Owner-private metadata is independent Account content. Its absence or
      // failure cannot invalidate successfully authenticated shared metadata.
      metadata: ownerMetadata ?? result.metadata,
    },
    ownerMetadata,
  };
}

/** Opens shared Session presentation metadata from already-authorized material. */
export function readSessionPresentationContentFromMaterial(params: Readonly<{
  rawSession: SessionMetadataSource;
  material: SessionTransportEncryptionMaterial;
}>): SessionPresentationContent {
  const mode = resolveSessionStoredContentEncryptionMode(params.rawSession);
  if (mode === 'plain') {
    const encodedMetadata = typeof params.rawSession.metadata === 'string' ? params.rawSession.metadata.trim() : '';
    return {
      metadata: tryReadSessionMetadataRecordForLayout(
        tryParseJsonRecord(encodedMetadata),
        params.rawSession.metadataLayoutVersion,
      ),
      content: { mode: 'plain' },
    };
  }
  const resolved = resolveSessionTransportContextFromMaterial({ rawSession: params.rawSession, material: params.material });
  if (!resolved.ok || resolved.mode !== 'e2ee') {
    return { metadata: null, content: { mode: 'e2ee', keyState: 'unknown' } };
  }
  const encodedMetadata = typeof params.rawSession.metadata === 'string' ? params.rawSession.metadata.trim() : '';
  if (!encodedMetadata) return { metadata: null, content: { mode: 'e2ee', keyState: 'unknown' } };
  try {
    const decrypted = decryptResult(
      resolved.ctx.encryptionKey,
      resolved.ctx.encryptionVariant,
      decodeBase64(encodedMetadata, 'base64'),
    );
    if (decrypted.status === 'authentication_failed') {
      return { metadata: null, content: { mode: 'e2ee', keyState: 'content_unavailable' } };
    }
    if (decrypted.status !== 'authenticated') {
      return { metadata: null, content: { mode: 'e2ee', keyState: 'unknown' } };
    }
    const metadata = tryReadSessionMetadataRecordForLayout(decrypted.value, params.rawSession.metadataLayoutVersion);
    return metadata
      ? { metadata, content: { mode: 'e2ee', keyState: 'opened' } }
      : { metadata: null, content: { mode: 'e2ee', keyState: 'unknown' } };
  } catch {
    return { metadata: null, content: { mode: 'e2ee', keyState: 'unknown' } };
  }
}

export function tryDecryptSessionPresentationMetadataView(params: SessionPresentationContentInput): Record<string, unknown> | null {
  return readSessionPresentationContent(params).metadata;
}

export function encryptStoredSessionPayload(
  params: SessionStoredContentCryptoContext & Readonly<{ payload: unknown }>,
): string {
  if (params.mode === 'plain') {
    return JSON.stringify(params.payload);
  }
  return encodeBase64(encrypt(params.ctx.encryptionKey, params.ctx.encryptionVariant, params.payload), 'base64');
}

export function decryptStoredSessionPayload(
  params: SessionStoredContentCryptoContext & Readonly<{ value: string }>,
): unknown {
  const raw = params.value.trim();
  if (params.mode === 'plain') {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return decrypt(
    params.ctx.encryptionKey,
    params.ctx.encryptionVariant,
    decodeBase64(raw, 'base64'),
  );
}

/**
 * Derives the server-opaque equality fact used only to reconcile an E2EE
 * Session input after its randomized request ciphertext has been replaced.
 *
 * The derivation itself belongs to the shared Protocol Session-mutation
 * equality primitive, which the UI owner consumes through the same purpose
 * label; this remains the CLI-side convenience that knows the Session cipher.
 */
export function deriveSessionInputEqualityTagV1(params: Readonly<{
  ctx: SessionEncryptionContext;
  sessionId: string;
  requestEnvelope: unknown;
  requestedAction: PendingRequestedActionV1;
}>): string {
  return deriveSessionMutationEqualityTagV1({
    keyMaterial: params.ctx.encryptionKey,
    sessionId: params.sessionId,
    purpose: SESSION_INPUT_EQUALITY_HKDF_LABEL_V1,
    canonicalIntent: serializeSessionInputRequestEqualityIntentV1({
      requestEnvelope: params.requestEnvelope,
      requestedAction: params.requestedAction,
    }),
  });
}
