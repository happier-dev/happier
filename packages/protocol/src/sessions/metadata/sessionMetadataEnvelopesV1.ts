import type { AccountEncryptionMode } from '../../features/payload/capabilities/encryptionCapabilities.js';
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
  SESSION_OWNER_METADATA_ACCOUNT_SCOPED_KIND,
  SessionOwnerMetadataEnvelopeV1Schema,
  SessionOwnerMetadataV1Schema,
  validateAdmittedSessionOwnerMetadataEnvelopeForAccountModeV1,
  type SessionOwnerMetadataV1,
  type SessionOwnerMetadataEnvelopeV1,
  type OpenSessionOwnerMetadataEnvelopeV1Result,
} from './sessionMetadataSchemasV1.js';

// Crypto operations retain the incumbent entry point; portable schema consumers use the leaf.
export * from './sessionMetadataSchemasV1.js';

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
  const ownerMetadata = params.currentAlreadyTried
    ? readOpenedOwnerMetadata(openAccountScopedPredecessorCiphertext({
      kind: SESSION_OWNER_METADATA_ACCOUNT_SCOPED_KIND, ciphertext,
    }, params.predecessorHistory))
    : createSessionOwnerMetadataOpenerV1(params.material, params.predecessorHistory ?? undefined)(ciphertext);
  return ownerMetadata
    ? { ok: true, ownerMetadata }
    : { ok: false, reason: 'invalid_ciphertext' };
}

export function openSessionOwnerMetadataV1(params: Readonly<{
  material: AccountScopedContentCryptoMaterial;
  ciphertext: string;
}>): SessionOwnerMetadataV1 | null {
  return createSessionOwnerMetadataOpenerV1(params.material)(params.ciphertext);
}

/** Opens owner metadata using one key derivation for this reader's finite batch. */
export function createSessionOwnerMetadataOpenerV1(
  material: AccountScopedContentCryptoMaterial,
  predecessorHistory?: RecoverySelectedResealHistory,
): (ciphertext: string) => SessionOwnerMetadataV1 | null {
  const open = createAccountScopedBlobOpener({ kind: SESSION_OWNER_METADATA_ACCOUNT_SCOPED_KIND, material, predecessorHistory });
  return ciphertext => readOpenedOwnerMetadata(open(ciphertext));
}

function readOpenedOwnerMetadata(opened: AccountScopedOpenResult): SessionOwnerMetadataV1 | null {
  if (!opened || opened.kindTag !== 'canonical') return null;
  try {
    const parsed = createStoredReadSchema(SessionOwnerMetadataV1Schema).safeParse(migrateRetainedSessionMetadataContextV1(opened.value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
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
