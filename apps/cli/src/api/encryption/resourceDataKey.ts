import { createActionExecuteFailureError, SAVED_CONTENT_AUTHORSHIP_REQUIRED, type SavedContentAuthorshipKind } from '@happier-dev/protocol/actions/actionExecutionResult';
import { AccountRecipientKeyUnavailableError, requireAccountSealCurrentnessProofV1, requireOwnAccountSealRecipientV1, sealAccountRecipientDataKey, type AdmittedAccountSealRecipient } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { createHash, createHmac } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { decodeEncryptedDataKeyEnvelopeV1Base64, openEncryptedDataKeyEnvelopeV1, readEncryptedDataKeyEnvelopeV1Tag, sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1, type ResourceDataKeyPurpose } from '@happier-dev/protocol/crypto/keyDerivation';
import type { createRecoverySelectedResealHistoryReader, RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';
import type { XWingBoxDigest } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { xWingDraft11Kem } from '@happier-dev/protocol/crypto/xWingDraft11Kem';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';

import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol';

import { readAccountE2eeCustody, type Credentials, type StoredCredentials, type TokenOnlyCredentials } from '@/persistence';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { decodeBase64, encodeBase64, getRandomBytes } from '@/api/encryption';
import { withStoredCredentialRecoveryHistory } from '@/api/client/storedCredentialRecoveryHistory';

export type ResourceDataKey =
  | Readonly<{ mode: 'plain'; dataKey: null; dataEncryptionKey: null }>
  | Readonly<{ mode: 'e2ee'; dataKey: Uint8Array; dataEncryptionKey: string; recipientFingerprint?: string;
    /** The opened SELF envelope authenticated with this Account's current or predecessor root. */
    authoredBy?: 'account';
    /** Opened with a replaced recovery key's custody: readable, never sealed under again. */
    historical?: true }>;

export class ResourceDataKeyUnavailableError extends Error {
  readonly code = 'resource_encryption_material_unavailable';
  readonly ok = false;
  readonly errorCode = this.code;
  get error(): string { return this.message; }
  constructor() {
    super('Resource encryption material is unavailable');
    this.name = 'ResourceDataKeyUnavailableError';
  }
}

const savedContentAuthorshipRecovery = {
  workflow: "Happier can't confirm that you saved this Workflow. Copy it (Copy to → Yours) and use the copy.",
  environment: "Happier can't confirm that you saved this Environment. Create it again.",
  domain: "Happier can't confirm that you saved this Domain. Add it again from Domains.",
  preset: "Happier can't confirm that you saved this Preset. Open it and save it once.",
  pluginArchive: "Happier can't confirm that you published this plugin archive. Publish it again from your updated device.",
} satisfies Record<SavedContentAuthorshipKind, string>;

export function requireSavedContentAuthorship(
  authoredBy: 'account' | undefined,
  kind: SavedContentAuthorshipKind,
  finishDeviceUpdate = false,
) {
  if (authoredBy === 'account') return;
  throw createActionExecuteFailureError({
    ok: false,
    errorCode: SAVED_CONTENT_AUTHORSHIP_REQUIRED,
    error: (finishDeviceUpdate ? 'Finish updating this device first. ' : '') + savedContentAuthorshipRecovery[kind],
    details: { savedContentKind: kind, ...(finishDeviceUpdate ? { finishDeviceUpdate: true } : {}) },
    effectAttempted: false,
  });
}

type ContentEncryption = Pick<StoredCredentials, 'encryption'> & Pick<TokenOnlyCredentials, 'encryptionUnavailable'>;
type ResourceSelfPurpose = ResourceDataKeyPurpose;
export type ResourceKeyCustody =
  | Readonly<{ suite: 'legacy' | 'self'; accountRecipient?: never }>
  | Readonly<{ suite?: never; accountRecipient: AdmittedAccountSealRecipient }>;
/** One read operation's signed recovery history, fetched at most once and only when current custody can't open a record. */
export type ResourceDataKeyHistory = Pick<ReturnType<typeof createRecoverySelectedResealHistoryReader>, 'read'>;

/** Keys withheld from this call answer with their own cause, never as missing material. */
export function assertAccountContentKeysAvailable(credentials: Pick<TokenOnlyCredentials, 'encryptionUnavailable'> | undefined): void {
  if (credentials?.encryptionUnavailable) throw createActionExecuteFailureError(credentials.encryptionUnavailable);
}

function requireEncryption(credentials: ContentEncryption): Pick<Credentials, 'encryption'> {
  assertAccountContentKeysAvailable(credentials);
  if (!credentials.encryption) throw new ResourceDataKeyUnavailableError();
  return { encryption: credentials.encryption };
}

export function hasResourceContentRoot(encryption: StoredCredentials['encryption']): boolean {
  return encryption != null && (encryption.type === 'legacy' || encryption.contentRoot !== undefined);
}

/** The answer when an Action needs the Account key and this computer's sign-in doesn't hold it. */
export const ACCOUNT_KEY_NOT_HERE = { ok: false as const, errorCode: 'encryption_material_unavailable', effectAttempted: false as const,
  error: "This needs your encryption key, which isn't on this computer. Do it in your App." };

export function withResourceContentRoot<T>(encryption: Credentials['encryption'], use: (root: Uint8Array) => T): T {
  if (encryption.type !== 'legacy') {
    if (!encryption.contentRoot) throw new PairingContentRelinkRequiredError();
    return use(encryption.contentRoot);
  }
  const root = deriveAccountContentRootV2(encryption.secret);
  try {
    return use(root);
  } finally {
    root.fill(0);
  }
}

export function sealOwnResourceDataKey(encryption: Credentials['encryption'], purpose: ResourceSelfPurpose, dataKey: Uint8Array): string {
  const envelope = withResourceContentRoot(encryption, contentRoot => sealOwnResourceDataKeyEnvelopeV1({
    purpose, dataKey, contentRoot, randomBytes: getRandomBytes,
  }));
  return encodeBase64(envelope, 'base64');
}

/** A new resource owns a fresh DEK; plain resources require no Account key. */
export async function createResourceDataKey(params: Readonly<{
  credentials: ContentEncryption;
  mode: 'plain' | 'e2ee';
  expectedContentPublicKeyFingerprint?: string;
  purpose: ResourceSelfPurpose;
  /** The resource's own derived key, sealed to `accountRecipient` in place of a random one. */
  dataKey?: Uint8Array;
}> & ResourceKeyCustody): Promise<ResourceDataKey> {
  if (params.mode === 'plain') return { mode: 'plain', dataKey: null, dataEncryptionKey: null };
  const { accountRecipient, suite, purpose, expectedContentPublicKeyFingerprint } = params;
  if (accountRecipient) {
    const dataKey = params.dataKey ?? getRandomBytes(32);
    try {
      const envelope = await sealAccountRecipientDataKey({ recipient: accountRecipient, purpose,
        dataKey, randomBytes: getRandomBytes });
      return { mode: 'e2ee', dataKey, dataEncryptionKey: envelope.encryptedDataKey,
        recipientFingerprint: envelope.recipientContentPublicKeyFingerprint };
    } catch (error) {
      dataKey.fill(0);
      throw error;
    }
  }
  const { encryption } = requireEncryption(params.credentials);
  const lacksLegacyKey = encryption.type === 'rotatedContent' || encryption.type === 'legacy' && encryption.recoveryLocator !== undefined;
  if (lacksLegacyKey && (suite === 'legacy' || expectedContentPublicKeyFingerprint !== undefined)) {
    throw new ResourceDataKeyUnavailableError();
  }
  const dataKey = getRandomBytes(32);
  if (suite === 'self' && expectedContentPublicKeyFingerprint === undefined) {
    return { mode: 'e2ee', dataKey, dataEncryptionKey: sealOwnResourceDataKey(encryption, purpose, dataKey) };
  }
  if (encryption.type === 'rotatedContent') throw new ResourceDataKeyUnavailableError();
  const publicKey = encryption.type === 'dataKey' ? encryption.publicKey
    : tweetnacl.box.keyPair.fromSecretKey(resolveAccountContentSecretKey(encryption)).publicKey;
  if (expectedContentPublicKeyFingerprint !== undefined
    && computeContentPublicKeyFingerprint(publicKey) !== expectedContentPublicKeyFingerprint) {
    throw new ResourceDataKeyUnavailableError();
  }
  const dataEncryptionKey = suite === 'self' ? sealOwnResourceDataKey(encryption, purpose, dataKey)
    : encodeBase64(sealOwnResourceDataKeyEnvelopeV1({ purpose, dataKey, predecessorPublicKey: publicKey, randomBytes: getRandomBytes }), 'base64');
  return { mode: 'e2ee', dataKey, dataEncryptionKey };
}

const nodeBoxDigest: XWingBoxDigest = {
  sha256: message => createHash('sha256').update(message).digest(),
  hmacSha512: (key, message) => createHmac('sha512', key).update(message).digest(),
};

/** Local key custody opens every envelope suite here: historical BOX, current SELF, and OTHER sealed to the Account recipient. */
export function openOwnResourceDataKeyEnvelope(params: Readonly<{
  credentials: ContentEncryption;
  envelope: Uint8Array;
  purpose?: ResourceSelfPurpose;
}>): Uint8Array | null {
  const { encryption } = params.credentials;
  if (!encryption) return null;
  const { envelope, purpose } = params;
  const tag = readEncryptedDataKeyEnvelopeV1Tag(envelope);
  if (tag === ENCRYPTED_DATA_KEY_LEGACY_TAG) {
    if (encryption.type === 'rotatedContent' || encryption.type === 'legacy' && encryption.recoveryLocator) return null;
    const recipientSecretKeyOrSeed = resolveAccountContentSecretKey(encryption);
    try {
      return openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed });
    } finally {
      recipientSecretKeyOrSeed.fill(0);
    }
  }
  if (!purpose || (tag !== ENCRYPTED_DATA_KEY_SELF_TAG && tag !== ENCRYPTED_DATA_KEY_OTHER_TAG)) return null;
  return withResourceContentRoot(encryption, contentRoot => openContentRootDataKeyEnvelope(envelope, purpose, contentRoot));
}

function openContentRootDataKeyEnvelope(envelope: Uint8Array, purpose: ResourceSelfPurpose, contentRoot: Uint8Array): Uint8Array | null {
  if (readEncryptedDataKeyEnvelopeV1Tag(envelope) === ENCRYPTED_DATA_KEY_SELF_TAG) {
    return openEncryptedDataKeyEnvelopeV1({ envelope, contentRoot, purpose });
  }
  const seed = deriveAccountXWingSeedV1(contentRoot);
  try {
    const recipient = xWingDraft11Kem.keygen(seed);
    try {
      return openEncryptedDataKeyEnvelopeV1({ envelope, recipient, purpose, kem: xWingDraft11Kem, digest: nodeBoxDigest });
    } finally {
      recipient.secretKey.fill(0);
    }
  } finally {
    seed.fill(0);
  }
}

/**
 * Opens a key sealed before a recovery-key replacement, after current custody could not: the original content key for
 * BOX, then each predecessor root for SELF and OTHER, as the UI does. A sign-in that recovered the original key uses
 * it without another history read. The result is for reading; nothing new is sealed under it.
 */
export async function openPredecessorResourceDataKeyEnvelope(params: Readonly<{
  credentials: ContentEncryption;
  dataEncryptionKey: string;
  purpose: ResourceSelfPurpose;
  history?: ResourceDataKeyHistory;
}>): Promise<Uint8Array | null> {
  const { credentials: { encryption } } = params;
  const tag = readPredecessorEnvelopeTag(params.dataEncryptionKey);
  // History is read only for an envelope it can open: BOX without a recovered original key, SELF, or OTHER.
  const needsHistory = !!encryption && (tag === ENCRYPTED_DATA_KEY_LEGACY_TAG
    ? !(encryption.type !== 'dataKey' && encryption.legacyContentKey)
    : tag === ENCRYPTED_DATA_KEY_SELF_TAG || tag === ENCRYPTED_DATA_KEY_OTHER_TAG);
  return openPredecessorResourceDataKeyEnvelopeFromHistory({ ...params,
    history: needsHistory ? await params.history?.read() ?? null : null });
}

/** The same opening from a history this read already holds; synchronous readers of a whole page use it. */
export function openPredecessorResourceDataKeyEnvelopeFromHistory(params: Readonly<{
  credentials: ContentEncryption;
  dataEncryptionKey: string;
  purpose: ResourceSelfPurpose;
  history: RecoverySelectedResealHistory | null;
}>): Uint8Array | null {
  const { credentials: { encryption }, purpose } = params;
  const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(params.dataEncryptionKey);
  if (!encryption || !envelope) return null;
  const tag = readEncryptedDataKeyEnvelopeV1Tag(envelope);
  if (tag === ENCRYPTED_DATA_KEY_LEGACY_TAG) {
    const recovered = encryption.type === 'dataKey' ? undefined : encryption.legacyContentKey;
    const recipientSecretKeyOrSeed = recovered ?? params.history?.legacyContentKey;
    return recipientSecretKeyOrSeed ? openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed }) : null;
  }
  if (tag !== ENCRYPTED_DATA_KEY_SELF_TAG && tag !== ENCRYPTED_DATA_KEY_OTHER_TAG) return null;
  for (const root of params.history?.predecessorContentRoots ?? []) {
    const opened = openContentRootDataKeyEnvelope(envelope, purpose, root);
    if (opened) return opened;
  }
  return null;
}

function readPredecessorEnvelopeTag(dataEncryptionKey: string) {
  const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(dataEncryptionKey);
  return envelope ? readEncryptedDataKeyEnvelopeV1Tag(envelope) : null;
}

type OwnAccountRecipientSource = ContentEncryption & Readonly<{ accountXWingPublicKey?: Uint8Array }>;

/**
 * Whether these credentials can name their own Account's X-Wing key: from the content root,
 * or the public key a requester's own custody derived and carried to this Machine.
 */
export function hasOwnAccountXWingPublicKey(credentials: OwnAccountRecipientSource): boolean {
  const { encryption } = credentials;
  return !!credentials.accountXWingPublicKey || !!encryption && (encryption.type === 'legacy' || !!encryption.contentRoot);
}

/**
 * The X-Wing public key of the local Account content root, the key OTHER envelopes above open with.
 * Projected requester credentials carry it instead of the root. Either way a seal uses it only
 * when the Home's signed proof names this exact key (requireOwnAccountSealRecipientV1).
 */
export async function readOwnAccountXWingPublicKey(credentials: OwnAccountRecipientSource): Promise<Uint8Array | null> {
  const { encryption } = credentials;
  if (!encryption || encryption.type === 'dataKey' && !encryption.contentRoot) return credentials.accountXWingPublicKey?.slice() ?? null;
  const seed = withResourceContentRoot(encryption, deriveAccountXWingSeedV1);
  try {
    const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
    const recipient = await createXWingDraft11Recipient(seed);
    recipient.secretKey.fill(0);
    return recipient.publicKey;
  } finally {
    seed.fill(0);
  }
}

/** Seal to the caller's own Account only at the key its local custody holds; the Home supplies the proof. */
export async function requireOwnAccountSealRecipient(params: Readonly<{
  credentials: OwnAccountRecipientSource;
  signedXWingRecipient: unknown;
  homeId: string;
  accountId: string;
}>) {
  const xWingPublicKey = await readOwnAccountXWingPublicKey(params.credentials);
  return requireOwnAccountSealRecipientV1({ signedXWingRecipient: params.signedXWingRecipient, homeId: params.homeId,
    own: xWingPublicKey ? { accountId: params.accountId, xWingPublicKey } : null });
}

/** Proves the active local root belongs to the birth's Account at this Home. */
export async function requireOwnAccountSelfBirthRoot(params: Readonly<{
  credentials: StoredCredentials;
  currentness: AccountEncryptionCurrentnessResponse;
  homeId: string | null | undefined;
}>) {
  const { credentials, currentness, homeId } = params;
  assertAccountContentKeysAvailable(credentials);
  const accountId = readAccountIdFromToken(credentials.token);
  if (!homeId || !accountId || readAccountE2eeCustody(credentials) !== 'active') {
    throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
  }
  return requireOwnAccountSealRecipient({
    credentials, homeId, accountId, signedXWingRecipient: requireAccountSealCurrentnessProofV1(currentness),
  });
}

/** An authenticated slot supplies its purpose and custody. Omitted purpose is a predecessor-only read. */
export async function openResourceDataKeyEnvelope(params: Readonly<{
  credentials: ContentEncryption;
  dataEncryptionKey: string;
  purpose?: ResourceSelfPurpose;
}>): Promise<Uint8Array | null> {
  if (!params.credentials.encryption) return null;
  const envelope = params.purpose ? decodeEncryptedDataKeyEnvelopeV1Base64(params.dataEncryptionKey) : decodeBase64(params.dataEncryptionKey);
  return envelope ? openOwnResourceDataKeyEnvelope({ credentials: params.credentials, envelope, purpose: params.purpose }) : null;
}

/** Open the admitted resource envelope. An admitted Account read can use the installed sign-in's history. */
export async function openResourceDataKey(params: Readonly<{
  credentials: ContentEncryption & Readonly<{ token?: string }>;
  mode: 'plain' | 'e2ee';
  dataEncryptionKey: string | null;
  purpose: ResourceSelfPurpose;
  history?: ResourceDataKeyHistory;
  access?: 'owner-read';
}>): Promise<ResourceDataKey> {
  if (params.mode === 'plain') {
    if (params.dataEncryptionKey !== null) throw new ResourceDataKeyUnavailableError();
    return { mode: 'plain', dataKey: null, dataEncryptionKey: null };
  }
  assertAccountContentKeysAvailable(params.credentials);
  const { credentials, dataEncryptionKey, purpose, history } = params;
  if (!dataEncryptionKey) throw new ResourceDataKeyUnavailableError();
  const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(dataEncryptionKey);
  if (!envelope) throw new ResourceDataKeyUnavailableError();
  const current = openOwnResourceDataKeyEnvelope({ credentials, envelope, purpose });
  const openPredecessor = (history?: ResourceDataKeyHistory) => history
    ? openPredecessorResourceDataKeyEnvelope({ credentials, dataEncryptionKey, purpose, history })
    : Promise.resolve(null);
  const predecessor = current ? null : history || params.access !== 'owner-read'
    ? await openPredecessor(history)
    : await withStoredCredentialRecoveryHistory(credentials, openPredecessor);
  const dataKey = current ?? predecessor;
  if (!dataKey) throw new ResourceDataKeyUnavailableError();
  return {
    mode: 'e2ee', dataKey, dataEncryptionKey,
    ...(readEncryptedDataKeyEnvelopeV1Tag(envelope) === ENCRYPTED_DATA_KEY_SELF_TAG ? { authoredBy: 'account' } : {}),
    ...(predecessor ? { historical: true } : {}),
  };
}
