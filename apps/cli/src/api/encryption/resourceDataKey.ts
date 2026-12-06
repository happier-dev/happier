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
  | Readonly<{ mode: 'e2ee'; dataKey: Uint8Array; dataEncryptionKey: string }>;

export class ResourceDataKeyUnavailableError extends Error {
  readonly code = 'resource_encryption_material_unavailable';
  constructor() {
    super('Resource encryption material is unavailable');
    this.name = 'ResourceDataKeyUnavailableError';
  }
}

type ContentEncryption = Pick<StoredCredentials, 'encryption'>;
function requireEncryption(credentials: ContentEncryption): Pick<Credentials, 'encryption'> {
  if (!credentials.encryption) throw new ResourceDataKeyUnavailableError();
  return { encryption: credentials.encryption };
}

async function recipientSecret(credentials: Pick<Credentials, 'encryption'>): Promise<Uint8Array> {
  return resolveAccountContentSecretKey(credentials.encryption);
}

/** A new resource owns a fresh DEK; plain resources require no Account key. */
export async function createResourceDataKey(params: Readonly<{
  credentials: ContentEncryption;
  mode: 'plain' | 'e2ee';
  expectedContentPublicKeyFingerprint?: string;
}>): Promise<ResourceDataKey> {
  if (params.mode === 'plain') return { mode: 'plain', dataKey: null, dataEncryptionKey: null };
  const credentials = requireEncryption(params.credentials);
  const publicKey = credentials.encryption.type === 'dataKey'
    ? credentials.encryption.publicKey
    : tweetnacl.box.keyPair.fromSecretKey(await recipientSecret(credentials)).publicKey;
  if (params.expectedContentPublicKeyFingerprint !== undefined
    && computeContentPublicKeyFingerprint(publicKey) !== params.expectedContentPublicKeyFingerprint) {
    throw new ResourceDataKeyUnavailableError();
  }
  const dataKey = getRandomBytes(32);
  return { mode: 'e2ee', dataKey,
    dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      dataKey, recipientPublicKey: publicKey, randomBytes: getRandomBytes,
    }), 'base64') };
}

const nodeBoxDigest: XWingBoxDigest = {
  sha256: message => createHash('sha256').update(message).digest(),
  hmacSha512: (key, message) => createHmac('sha512', key).update(message).digest(),
};

/** An authenticated slot supplies its purpose and custody. Omitted purpose is a predecessor-only read. */
export async function openResourceDataKeyEnvelope(params: Readonly<{
  credentials: ContentEncryption;
  dataEncryptionKey: string;
  purpose?: Exclude<EncryptedDataKeyPurpose, 'transfer-key'>;
}>): Promise<Uint8Array | null> {
  const { encryption } = params.credentials;
  if (!encryption) return null;
  const envelope = params.purpose ? decodeEncryptedDataKeyEnvelopeV1Base64(params.dataEncryptionKey) : decodeBase64(params.dataEncryptionKey);
  if (!envelope) return null;
  const tag = readEncryptedDataKeyEnvelopeV1Tag(envelope);
  if (tag === ENCRYPTED_DATA_KEY_LEGACY_TAG) {
    const recipientSecretKeyOrSeed = resolveAccountContentSecretKey(encryption);
    try {
      return openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed });
    } finally {
      recipientSecretKeyOrSeed.fill(0);
    }
  }
  const { purpose } = params;
  if (tag === null || !purpose) return null;
  const derivedRoot = encryption.type === 'legacy' ? deriveAccountContentRootV2(encryption.secret) : null;
  const contentRoot = derivedRoot ?? (encryption.type === 'dataKey' ? encryption.contentRoot : undefined);
  if (!contentRoot) throw new PairingContentRelinkRequiredError();
  try {
    if (tag === ENCRYPTED_DATA_KEY_SELF_TAG) return openEncryptedDataKeyEnvelopeV1({ envelope, contentRoot, purpose });
    if (tag === ENCRYPTED_DATA_KEY_OTHER_TAG) {
      const { createXWingDraft11Recipient, loadXWingDraft11 } = await import('@happier-dev/protocol/crypto/xWingDraft11');
      const seed = deriveAccountXWingSeedV1(contentRoot);
      try {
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
    return null;
  } finally {
    derivedRoot?.fill(0);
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
