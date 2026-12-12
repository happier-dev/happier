import type { StoredCredentials } from '@/persistence';

import { decodeEncryptedDataKeyEnvelopeV1Base64 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { readSessionKeyBoundSharedMetadataV1, type SessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { decodeBase64, decrypt } from '../encryption';
import { openOwnResourceDataKeyEnvelope, openResourceDataKeyEnvelope } from '../encryption/resourceDataKey';

export function openSessionDataEncryptionKey(params: {
  credential: StoredCredentials;
  encryptedDataEncryptionKeyBase64: unknown;
}): Uint8Array | null {
  const encryption = params.credential.encryption;
  if (!encryption) return null;
  const encryptedBase64 = params.encryptedDataEncryptionKeyBase64;
  if (typeof encryptedBase64 !== 'string' || encryptedBase64.length === 0) {
    return null;
  }

  try {
    const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(encryptedBase64);
    return envelope ? openOwnResourceDataKeyEnvelope({ credentials: params.credential, envelope, purpose: 'session' }) : null;
  } catch (error) {
    if (error instanceof PairingContentRelinkRequiredError) throw error;
    return null;
  }
}

export async function openServedSessionDataEncryptionKey(params: Readonly<{
  credential: StoredCredentials;
  encryptedDataEncryptionKeyBase64: unknown;
}>): Promise<Uint8Array | null> {
  const dataEncryptionKey = params.encryptedDataEncryptionKeyBase64;
  if (typeof dataEncryptionKey === 'string'
    && readEncryptedDataKeyEnvelopeV1Base64Tag(dataEncryptionKey) === ENCRYPTED_DATA_KEY_OTHER_TAG) {
    return openResourceDataKeyEnvelope({ credentials: params.credential, dataEncryptionKey, purpose: 'session' });
  }
  return openSessionDataEncryptionKey(params);
}

type ServedSessionKeyRow = Readonly<{ dataEncryptionKey?: unknown; metadata?: unknown; metadataLayoutVersion?: unknown }>;
type ProvenSessionDataKey = Readonly<{ dataKey: Uint8Array; sharedMetadata: SessionSharedMetadataV1 }>;

/**
 * Opens the Session key the Home served for a reseal and proves it is this Session's: it must
 * open the served metadata into strict layout-1 shared metadata. Every path that seals the key
 * to someone else, or states a share under it, opens it here.
 */
export async function openSessionDataEncryptionKeyForReseal(params: Readonly<{
  credential: StoredCredentials;
  session: ServedSessionKeyRow;
}>): Promise<ProvenSessionDataKey | null> {
  const dataKey = await openServedSessionDataEncryptionKey({
    credential: params.credential, encryptedDataEncryptionKeyBase64: params.session.dataEncryptionKey,
  });
  return proveSessionDataKeyForReseal(params.session, dataKey);
}

function proveSessionDataKeyForReseal(session: ServedSessionKeyRow, dataKey: Uint8Array | null): ProvenSessionDataKey | null {
  if (!dataKey || typeof session.metadata !== 'string') return null;
  let decryptedMetadata: unknown;
  try {
    decryptedMetadata = decrypt(dataKey, 'dataKey', decodeBase64(session.metadata));
  } catch {
    return null;
  }
  const sharedMetadata = readSessionKeyBoundSharedMetadataV1({
    metadataLayoutVersion: session.metadataLayoutVersion,
    decryptedMetadata,
  });
  return sharedMetadata ? { dataKey, sharedMetadata } : null;
}
