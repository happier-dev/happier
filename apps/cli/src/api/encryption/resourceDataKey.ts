import { requireOwnAccountSealRecipientV1, sealAccountRecipientDataKey, type AdmittedAccountSealRecipient } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { createHash, createHmac } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { decodeEncryptedDataKeyEnvelopeV1Base64, openEncryptedDataKeyEnvelopeV1, readEncryptedDataKeyEnvelopeV1Tag, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1, type EncryptedDataKeyPurpose } from '@happier-dev/protocol/crypto/keyDerivation';
import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';
import type { XWingBoxDigest } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';

import type { Credentials, StoredCredentials } from '@/persistence';
import { decodeBase64, encodeBase64, getRandomBytes } from '@/api/encryption';

export type ResourceDataKey =
  | Readonly<{ mode: 'plain'; dataKey: null; dataEncryptionKey: null }>
  | Readonly<{ mode: 'e2ee'; dataKey: Uint8Array; dataEncryptionKey: string; recipientFingerprint?: string }>;

export class ResourceDataKeyUnavailableError extends Error {
  readonly code = 'resource_encryption_material_unavailable';
  constructor() {
    super('Resource encryption material is unavailable');
    this.name = 'ResourceDataKeyUnavailableError';
  }
}

type ContentEncryption = Pick<StoredCredentials, 'encryption'>;
type ResourceSelfPurpose = Exclude<EncryptedDataKeyPurpose, 'transfer-key'>;
function requireEncryption(credentials: ContentEncryption): Pick<Credentials, 'encryption'> {
  if (!credentials.encryption) throw new ResourceDataKeyUnavailableError();
  return { encryption: credentials.encryption };
}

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

/** A new resource owns a fresh DEK; plain resources require no Account key. */
export async function createResourceDataKey(params: Readonly<{
  credentials: ContentEncryption;
  mode: 'plain' | 'e2ee';
  expectedContentPublicKeyFingerprint?: string;
  accountRecipient?: AdmittedAccountSealRecipient;
  suite: 'legacy' | 'self';
  purpose: ResourceSelfPurpose;
}>): Promise<ResourceDataKey> {
  if (params.mode === 'plain') return { mode: 'plain', dataKey: null, dataEncryptionKey: null };
  if (params.accountRecipient) {
    const dataKey = getRandomBytes(32);
    try {
      const envelope = await sealAccountRecipientDataKey({ recipient: params.accountRecipient, purpose: params.purpose,
        dataKey, randomBytes: getRandomBytes });
      return { mode: 'e2ee', dataKey, dataEncryptionKey: envelope.encryptedDataKey,
        recipientFingerprint: envelope.recipientContentPublicKeyFingerprint };
    } catch (error) {
      dataKey.fill(0);
      throw error;
    }
  }
  const { encryption } = requireEncryption(params.credentials);
  const { suite, purpose, expectedContentPublicKeyFingerprint } = params;
  const lacksLegacyKey = encryption.type === 'rotatedContent' || encryption.type === 'legacy' && encryption.recoveryLocator !== undefined;
  if (lacksLegacyKey && (suite === 'legacy' || expectedContentPublicKeyFingerprint !== undefined)) {
    throw new ResourceDataKeyUnavailableError();
  }
  const dataKey = getRandomBytes(32);
  if (suite === 'self' && expectedContentPublicKeyFingerprint === undefined) {
    const envelope = withResourceContentRoot(encryption, contentRoot => sealEncryptedDataKeyEnvelopeV1({
      suite, purpose, dataKey, contentRoot, randomBytes: getRandomBytes,
    }));
    return { mode: 'e2ee', dataKey, dataEncryptionKey: encodeBase64(envelope, 'base64') };
  }
  if (encryption.type === 'rotatedContent') throw new ResourceDataKeyUnavailableError();
  const publicKey = encryption.type === 'dataKey' ? encryption.publicKey
    : tweetnacl.box.keyPair.fromSecretKey(resolveAccountContentSecretKey(encryption)).publicKey;
  if (expectedContentPublicKeyFingerprint !== undefined
    && computeContentPublicKeyFingerprint(publicKey) !== expectedContentPublicKeyFingerprint) {
    throw new ResourceDataKeyUnavailableError();
  }
  const envelope = suite === 'self'
    ? withResourceContentRoot(encryption, contentRoot => sealEncryptedDataKeyEnvelopeV1({
      suite, purpose, dataKey, contentRoot, randomBytes: getRandomBytes,
    }))
    : sealEncryptedDataKeyEnvelopeV1({ suite, purpose, dataKey, recipientPublicKey: publicKey, randomBytes: getRandomBytes });
  return { mode: 'e2ee', dataKey, dataEncryptionKey: encodeBase64(envelope, 'base64') };
}

const nodeBoxDigest: XWingBoxDigest = {
  sha256: message => createHash('sha256').update(message).digest(),
  hmacSha512: (key, message) => createHmac('sha512', key).update(message).digest(),
};

/** Local key custody can open historical BOX and current SELF without loading the OTHER provider. */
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
  if (tag !== ENCRYPTED_DATA_KEY_SELF_TAG || !purpose) return null;
  return withResourceContentRoot(encryption, contentRoot => openEncryptedDataKeyEnvelopeV1({ envelope, contentRoot, purpose }));
}

/** The X-Wing public key of the local Account content root, the key OTHER envelopes above open with. */
export async function readOwnAccountXWingPublicKey(credentials: ContentEncryption): Promise<Uint8Array | null> {
  const { encryption } = credentials;
  if (!encryption || (encryption.type !== 'legacy' && !encryption.contentRoot)) return null;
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
  credentials: ContentEncryption;
  signedXWingRecipient: unknown;
  homeId: string;
  accountId: string;
}>) {
  const xWingPublicKey = await readOwnAccountXWingPublicKey(params.credentials);
  return requireOwnAccountSealRecipientV1({ signedXWingRecipient: params.signedXWingRecipient, homeId: params.homeId,
    own: xWingPublicKey ? { accountId: params.accountId, xWingPublicKey } : null });
}

/** An authenticated slot supplies its purpose and custody. Omitted purpose is a predecessor-only read. */
export async function openResourceDataKeyEnvelope(params: Readonly<{
  credentials: ContentEncryption;
  dataEncryptionKey: string;
  purpose?: ResourceSelfPurpose;
}>): Promise<Uint8Array | null> {
  const { encryption } = params.credentials;
  if (!encryption) return null;
  const envelope = params.purpose ? decodeEncryptedDataKeyEnvelopeV1Base64(params.dataEncryptionKey) : decodeBase64(params.dataEncryptionKey);
  if (!envelope) return null;
  const tag = readEncryptedDataKeyEnvelopeV1Tag(envelope);
  if (tag !== ENCRYPTED_DATA_KEY_OTHER_TAG) {
    return openOwnResourceDataKeyEnvelope({ credentials: params.credentials, envelope, purpose: params.purpose });
  }
  const { purpose } = params;
  if (!purpose) return null;
  const seed = withResourceContentRoot(encryption, deriveAccountXWingSeedV1);
  try {
    const { createXWingDraft11Recipient, loadXWingDraft11 } = await import('@happier-dev/protocol/crypto/xWingDraft11');
    const kem = await loadXWingDraft11();
    const recipient = await createXWingDraft11Recipient(seed);
    try {
      return openEncryptedDataKeyEnvelopeV1({ envelope, recipient, purpose, kem, digest: nodeBoxDigest });
    } finally {
      recipient.secretKey.fill(0);
    }
  } finally {
    seed.fill(0);
  }
}

/** Open only the exact recipient envelope supplied by the admitted resource. */
export async function openResourceDataKey(params: Readonly<{
  credentials: ContentEncryption;
  mode: 'plain' | 'e2ee';
  dataEncryptionKey: string | null;
  purpose?: Exclude<EncryptedDataKeyPurpose, 'transfer-key'>;
}>): Promise<ResourceDataKey> {
  if (params.mode === 'plain') {
    if (params.dataEncryptionKey !== null) throw new ResourceDataKeyUnavailableError();
    return { mode: 'plain', dataKey: null, dataEncryptionKey: null };
  }
  if (!params.dataEncryptionKey) throw new ResourceDataKeyUnavailableError();
  const dataKey = await openResourceDataKeyEnvelope({
    credentials: params.credentials, dataEncryptionKey: params.dataEncryptionKey, purpose: params.purpose,
  });
  if (!dataKey) throw new ResourceDataKeyUnavailableError();
  return { mode: 'e2ee', dataKey, dataEncryptionKey: params.dataEncryptionKey };
}
