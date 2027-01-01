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

/** An Account-authored key must match the binding sealed in its owner metadata. */
export function sessionKeyAgreesWithOwnerMetadataV1(
  ownerMetadata: Pick<SessionOwnerMetadataV1, 'sessionKeyDigest'> | null | undefined,
  sessionId: string,
  sessionDataKey: Uint8Array | null,
  servedKey?: Readonly<{ authoredBy?: 'account'; metadataLayoutVersion?: unknown }>,
): boolean {
  const digest = ownerMetadata?.sessionKeyDigest;
  if (digest === undefined) {
    return servedKey?.authoredBy !== 'account';
  }
  return digest === computeSessionKeyDigestV1(sessionId, sessionDataKey);
}

/**
 * From the owner metadata only this Account can seal, never from the Home's own row. It has to be this Session's: a new
 * Session is named by its id, one converted from 0.2 by its own key alone.
 */
export function readOwnSessionMachineIdV1(
    sessionId: string,
    ownerMetadata: SessionOwnerMetadataV1 | null,
): string | null {
    if (!ownerMetadata) return null;
    const named = ownerMetadata.sessionId === undefined ? ownerMetadata.sessionKeyDigest !== undefined : ownerMetadata.sessionId === sessionId;
    return named ? ownerMetadata.workspace?.machineId ?? null : null;
}

type WithStoredOwnerMetadata<T> = T & Readonly<{ rawOwnerMetadata?: unknown }>;

export function sealSessionOwnerMetadataV1(params: Readonly<{
  material: AccountScopedContentCryptoMaterial;
  ownerMetadata: SessionOwnerMetadataV1;
  /** A known-field edit with untouched extensions restored from the authenticated source. */
  retainedOwnerMetadata?: SessionOwnerMetadataV1;
  randomBytes: (length: number) => Uint8Array;
  writePolicy: AdmittedAccountWritePolicy;
}>): string {
  const ownerMetadata = SessionOwnerMetadataV1Schema.parse(
    params.ownerMetadata,
  );
  return sealAccountScopedBlobCiphertext({
    kind: SESSION_OWNER_METADATA_ACCOUNT_SCOPED_KIND,
    material: params.material,
    payload: params.retainedOwnerMetadata ?? ownerMetadata,
    randomBytes: params.randomBytes,
    writePolicy: params.writePolicy,
  });
}

export function sealSessionOwnerMetadataEnvelopeV1(params: Readonly<{
  material: AccountScopedContentCryptoMaterial;
  ownerMetadata: SessionOwnerMetadataV1;
  retainedOwnerMetadata?: SessionOwnerMetadataV1;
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
  retainStoredFields?: boolean;
}>): WithStoredOwnerMetadata<OpenSessionOwnerMetadataEnvelopeV1Result> {
  let normalized = params.envelope;
  let rawOwnerMetadata: unknown;
  try {
    if (normalized && typeof normalized === 'object' && 't' in normalized && normalized.t === 'plain' && 'v' in normalized) {
      rawOwnerMetadata = readStoredPlainSessionOwnerMetadataV1(normalized);
      normalized = { ...normalized, v: rawOwnerMetadata };
    }
  } catch {
    return { ok: false, reason: 'invalid_envelope' };
  }
  const stored = createStoredReadSchema(SessionOwnerMetadataEnvelopeV1Schema).safeParse(normalized);
  if (!stored.success) return { ok: false, reason: 'invalid_envelope' };
  const opened = openAdmittedSessionOwnerMetadataEnvelopeV1({ ...params, envelope: stored.data });
  return opened.ok && params.retainStoredFields && stored.data.t === 'plain'
    ? { ...opened, rawOwnerMetadata }
    : opened;
}

/** Read the plaintext payload beside an already admitted owner projection. */
export function readStoredPlainSessionOwnerMetadataV1(envelope: unknown): unknown {
  if (envelope && typeof envelope === 'object' && 't' in envelope && envelope.t === 'plain' && 'v' in envelope) {
    return migrateRetainedSessionMetadataContextV1(envelope.v);
  }
}

/** Opens a structurally admitted envelope under the current Account mode and material. */
export function openAdmittedSessionOwnerMetadataEnvelopeV1(params: Readonly<{
  accountMode: AccountEncryptionMode;
  envelope: SessionOwnerMetadataEnvelopeV1;
  material?: AccountScopedContentCryptoMaterial | null;
  retainStoredFields?: boolean;
  /** A read's recovery history, for an envelope sealed under a predecessor root; opened with current material. */
  predecessorHistory?: RecoverySelectedResealHistory | null;
}> & (
  | Readonly<{ currentAlreadyTried?: false }>
  | Readonly<{ currentAlreadyTried: true; predecessorHistory: RecoverySelectedResealHistory }>
)): WithStoredOwnerMetadata<OpenSessionOwnerMetadataEnvelopeV1Result> {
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
    }, params.predecessorHistory), params.retainStoredFields)
    : createSessionOwnerMetadataResultOpenerV1(params.material, params.predecessorHistory ?? undefined)(ciphertext, params.retainStoredFields);
}

export function openSessionOwnerMetadataV1(params: Readonly<{
  material: AccountScopedContentCryptoMaterial;
  ciphertext: string;
}>): SessionOwnerMetadataV1 | null {
  const opened = createSessionOwnerMetadataResultOpenerV1(params.material)(params.ciphertext);
  return opened.ok ? opened.ownerMetadata : null;
}

/** Opens owner metadata using one key derivation for this reader's finite batch. */
export function createSessionOwnerMetadataResultOpenerV1(
  material: AccountScopedContentCryptoMaterial,
  predecessorHistory?: RecoverySelectedResealHistory,
): (ciphertext: string, retainStoredFields?: boolean) => WithStoredOwnerMetadata<OpenSessionOwnerMetadataCiphertextV1Result> {
  const open = createAccountScopedBlobOpener({ kind: SESSION_OWNER_METADATA_ACCOUNT_SCOPED_KIND, material, predecessorHistory });
  return (ciphertext, retainStoredFields) => readOpenedOwnerMetadata(open(ciphertext), retainStoredFields);
}

function readOpenedOwnerMetadata(opened: AccountScopedOpenResult, retainStoredFields?: boolean): WithStoredOwnerMetadata<OpenSessionOwnerMetadataCiphertextV1Result> {
  if (!opened || opened.kindTag !== 'canonical') return { ok: false, reason: 'invalid_ciphertext' };
  try {
    const rawOwnerMetadata = migrateRetainedSessionMetadataContextV1(opened.value);
    const parsed = createStoredReadSchema(SessionOwnerMetadataV1Schema).safeParse(rawOwnerMetadata);
    if (parsed.success) return { ok: true, ownerMetadata: parsed.data, ...(retainStoredFields ? { rawOwnerMetadata } : {}) };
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
