import type { StoredCredentials } from '@/persistence';

import { decodeEncryptedDataKeyEnvelopeV1Base64 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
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

type ServedSessionKeyRow = Readonly<{ dataEncryptionKey?: unknown; metadata?: unknown; metadataLayoutVersion?: unknown }>;
type ProvenSessionDataKey = Readonly<{ dataKey: Uint8Array; sharedMetadata: SessionSharedMetadataV1 }>;

/**
 * Opens the Session key the Home served for a reseal and proves it is this Session's: it must
 * open the served metadata into strict layout-1 shared metadata. Every path that seals the key
 * to someone else, or states a share under it, opens it here.
 */
export function openSessionDataEncryptionKeyForReseal(params: Readonly<{
  credential: StoredCredentials;
  session: ServedSessionKeyRow;
}>): ProvenSessionDataKey | null {
  const dataKey = openSessionDataEncryptionKey({
    credential: params.credential,
    encryptedDataEncryptionKeyBase64: params.session.dataEncryptionKey,
  });
  return proveSessionDataKeyForReseal(params.session, dataKey);
}

/** Opens the recipient's protected Session envelope before applying the same metadata proof. */
export async function openRecipientSessionDataEncryptionKeyForReseal(params: Readonly<{
  credential: StoredCredentials;
  session: ServedSessionKeyRow;
}>): Promise<ProvenSessionDataKey | null> {
  const { dataEncryptionKey } = params.session;
  if (typeof dataEncryptionKey !== 'string') return null;
  const dataKey = await openResourceDataKeyEnvelope({
    credentials: params.credential, dataEncryptionKey, purpose: 'session',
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
