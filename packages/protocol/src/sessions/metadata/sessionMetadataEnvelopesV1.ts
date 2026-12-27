import type { AccountEncryptionMode } from '../../features/payload/capabilities/encryptionCapabilities.js';
import { digestScopedSessionKey } from '../../crypto/scopedSessionKeyDigestV1.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import type { RecoverySelectedResealHistory } from '../../auth/recoveryHistoryV1.js';
import { migrateRetainedSessionMetadataContextV1 } from '../context/sessionContextV1.js';
import {
  createAccountScopedBlobOpener,
  openAccountScopedPredecessorCiphertext,
  sealAccountScopedBlobCiphertext,
  type AccountScopedOpenResult,
  type AccountScopedContentCryptoMaterial,
  type AdmittedAccountWritePolicy,
} from '../../crypto/accountScopedCipher.js';
import {
  SESSION_METADATA_LAYOUT_VERSION_V1,
  SESSION_OWNER_METADATA_ACCOUNT_SCOPED_KIND,
  SessionOwnerMetadataEnvelopeV1Schema,
  SessionOwnerMetadataV1Schema,
  validateAdmittedSessionOwnerMetadataEnvelopeForAccountModeV1,
  type SessionOwnerMetadataV1,
  type SessionOwnerMetadataEnvelopeV1,
  type OpenSessionOwnerMetadataEnvelopeV1Result,
  type OpenSessionOwnerMetadataCiphertextV1Result,
} from './sessionMetadataSchemasV1.js';

// Crypto operations retain the incumbent entry point; portable schema consumers use the leaf.
export * from './sessionMetadataSchemasV1.js';

/** Ties a Session to its own data key inside metadata only its Account can seal. A Session without an own key is tied to none. */
export function computeSessionKeyDigestV1(sessionId: string, sessionDataKey: Uint8Array | null): string {
  return digestScopedSessionKey(sessionId, sessionDataKey ?? new Uint8Array());
}

/** What a new Session's owner metadata says about itself. The writer must know both the Session's id and its key. */
export function nameSessionInOwnerMetadataV1(
  sessionId: string,
  sessionDataKey: Uint8Array | null,
): Required<Pick<SessionOwnerMetadataV1, 'sessionId' | 'sessionKeyDigest'>> {
  return { sessionId, sessionKeyDigest: computeSessionKeyDigestV1(sessionId, sessionDataKey) };
}

/** An Account-authored key for layout 1 must match the binding sealed in its owner metadata. */
export function sessionKeyAgreesWithOwnerMetadataV1(
  ownerMetadata: Pick<SessionOwnerMetadataV1, 'sessionKeyDigest'> | null | undefined,
  sessionId: string,
  sessionDataKey: Uint8Array | null,
  servedKey?: Readonly<{ authoredBy?: 'account'; metadataLayoutVersion?: unknown }>,
): boolean {
  const digest = ownerMetadata?.sessionKeyDigest;
  if (digest === undefined) {
    return servedKey?.authoredBy !== 'account' || servedKey.metadataLayoutVersion !== SESSION_METADATA_LAYOUT_VERSION_V1;
  }
  return digest === computeSessionKeyDigestV1(sessionId, sessionDataKey);
}

export function sealSessionOwnerMetadataV1(params: Readonly<{
  material: AccountScopedContentCryptoMaterial;
  ownerMetadata: SessionOwnerMetadataV1;
  randomBytes: (length: number) => Uint8Array;
  writePolicy: AdmittedAccountWritePolicy;
}>): string {
  const ownerMetadata = SessionOwnerMetadataV1Schema.parse(
    params.ownerMetadata,
  );
  return sealAccountScopedBlobCiphertext({
    kind: SESSION_OWNER_METADATA_ACCOUNT_SCOPED_KIND,
    material: params.material,
    payload: ownerMetadata,
    randomBytes: params.randomBytes,
    writePolicy: params.writePolicy,
  });
}

export function sealSessionOwnerMetadataEnvelopeV1(params: Readonly<{
  material: AccountScopedContentCryptoMaterial;
  ownerMetadata: SessionOwnerMetadataV1;
  randomBytes: (length: number) => Uint8Array;
  writePolicy: AdmittedAccountWritePolicy;
}>): SessionOwnerMetadataEnvelopeV1 {
  return {
    t: 'encrypted',
    c: sealSessionOwnerMetadataV1(params),
  };
}

export function openSessionOwnerMetadataEnvelopeV1(params: Readonly<{
  accountMode: AccountEncryptionMode;
  envelope: unknown;
  material?: AccountScopedContentCryptoMaterial | null;
}>): OpenSessionOwnerMetadataEnvelopeV1Result {
  let normalized = params.envelope;
  try {
    if (normalized && typeof normalized === 'object' && 't' in normalized && normalized.t === 'plain' && 'v' in normalized) {
      normalized = { ...normalized, v: migrateRetainedSessionMetadataContextV1(normalized.v) };
    }
  } catch {
    return { ok: false, reason: 'invalid_envelope' };
  }
  const stored = createStoredReadSchema(SessionOwnerMetadataEnvelopeV1Schema).safeParse(normalized);
  if (!stored.success) return { ok: false, reason: 'invalid_envelope' };
  return openAdmittedSessionOwnerMetadataEnvelopeV1({ ...params, envelope: stored.data });
}

/** Opens a structurally admitted envelope under the current Account mode and material. */
export function openAdmittedSessionOwnerMetadataEnvelopeV1(params: Readonly<{
  accountMode: AccountEncryptionMode;
  envelope: SessionOwnerMetadataEnvelopeV1;
  material?: AccountScopedContentCryptoMaterial | null;
  /** A read's recovery history, for an envelope sealed under a predecessor root; opened with current material. */
  predecessorHistory?: RecoverySelectedResealHistory | null;
}> & (
  | Readonly<{ currentAlreadyTried?: false }>
  | Readonly<{ currentAlreadyTried: true; predecessorHistory: RecoverySelectedResealHistory }>
)): OpenSessionOwnerMetadataEnvelopeV1Result {
  const validated = validateAdmittedSessionOwnerMetadataEnvelopeForAccountModeV1(params);
  if (!validated.ok) return validated;
  if (validated.envelope.t === 'plain') {
    return { ok: true, ownerMetadata: validated.envelope.v };
  }
  if (!params.material) {
    return { ok: false, reason: 'material_unavailable' };
  }
  const ciphertext = validated.envelope.c;
  return params.currentAlreadyTried
    ? readOpenedOwnerMetadata(openAccountScopedPredecessorCiphertext({
      kind: SESSION_OWNER_METADATA_ACCOUNT_SCOPED_KIND, ciphertext,
    }, params.predecessorHistory))
    : createSessionOwnerMetadataResultOpenerV1(params.material, params.predecessorHistory ?? undefined)(ciphertext);
}

export function openSessionOwnerMetadataV1(params: Readonly<{
  material: AccountScopedContentCryptoMaterial;
  ciphertext: string;
}>): SessionOwnerMetadataV1 | null {
  const opened = createSessionOwnerMetadataResultOpenerV1(params.material)(params.ciphertext);
  return opened.ok ? opened.ownerMetadata : null;
}

/** Nullable compatibility reader for callers that only consume successfully opened metadata. */
export function createSessionOwnerMetadataOpenerV1(
  material: AccountScopedContentCryptoMaterial,
  predecessorHistory?: RecoverySelectedResealHistory,
): (ciphertext: string) => SessionOwnerMetadataV1 | null {
  const open = createSessionOwnerMetadataResultOpenerV1(material, predecessorHistory);
  return ciphertext => {
    const opened = open(ciphertext);
    return opened.ok ? opened.ownerMetadata : null;
  };
}

/** Opens owner metadata using one key derivation for this reader's finite batch. */
export function createSessionOwnerMetadataResultOpenerV1(
  material: AccountScopedContentCryptoMaterial,
  predecessorHistory?: RecoverySelectedResealHistory,
): (ciphertext: string) => OpenSessionOwnerMetadataCiphertextV1Result {
  const open = createAccountScopedBlobOpener({ kind: SESSION_OWNER_METADATA_ACCOUNT_SCOPED_KIND, material, predecessorHistory });
  return ciphertext => readOpenedOwnerMetadata(open(ciphertext));
}

function readOpenedOwnerMetadata(opened: AccountScopedOpenResult): OpenSessionOwnerMetadataCiphertextV1Result {
  if (!opened || opened.kindTag !== 'canonical') return { ok: false, reason: 'invalid_ciphertext' };
  try {
    const parsed = createStoredReadSchema(SessionOwnerMetadataV1Schema).safeParse(migrateRetainedSessionMetadataContextV1(opened.value));
    if (parsed.success) return { ok: true, ownerMetadata: parsed.data };
  } catch {
    // Retained-context migration can also reject the opened shape.
  }
  return { ok: false, reason: 'update_required' };
}

export function rewrapSessionOwnerMetadataV1(params: Readonly<{
  sourceMaterial: AccountScopedContentCryptoMaterial;
  targetMaterial: AccountScopedContentCryptoMaterial;
  ciphertext: string;
  randomBytes: (length: number) => Uint8Array;
  writePolicy: AdmittedAccountWritePolicy;
}>): string | null {
  const ownerMetadata = openSessionOwnerMetadataV1({
    material: params.sourceMaterial,
    ciphertext: params.ciphertext,
  });
  if (!ownerMetadata) return null;
  return sealSessionOwnerMetadataV1({
    material: params.targetMaterial,
    ownerMetadata,
    randomBytes: params.randomBytes,
    writePolicy: params.writePolicy,
  });
}
