import { sha256 } from '@noble/hashes/sha2.js';
import { hexToBytes } from '@noble/hashes/utils.js';

import { encodeBase64 } from '../crypto/base64.js';
import {
  ContentPublicKeyFingerprintSchema,
  type ContentPublicKeyFingerprint,
} from '../machines/identity/contentPublicKeyFingerprint.js';

const ACCOUNT_ENCRYPTION_MIGRATE_KEY_FINGERPRINT_V1_PREFIX = 'aemk1_' as const;

export function computeAccountEncryptionMigrateKeyFingerprintV1(
  publicKey: Uint8Array,
): string {
  return `${ACCOUNT_ENCRYPTION_MIGRATE_KEY_FINGERPRINT_V1_PREFIX}${encodeBase64(sha256(publicKey), 'base64url')}`;
}

/** Whether a content root is the one the Home witnesses after rotation, by its hybrid recipient's fingerprint. */
export async function isRotatedAccountContentRootV1(contentRoot: Uint8Array, rotatedContentKeyFingerprint: string): Promise<boolean> {
  const { deriveAccountXWingDraft11PublicKey } = await import('../crypto/xWingDraft11.js');
  return computeAccountEncryptionMigrateKeyFingerprintV1(await deriveAccountXWingDraft11PublicKey(contentRoot)) === rotatedContentKeyFingerprint;
}

export function convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
  fingerprint: ContentPublicKeyFingerprint,
): string {
  const canonical = ContentPublicKeyFingerprintSchema.parse(fingerprint);
  const digestHex = canonical.slice(canonical.indexOf(':') + 1);
  return `${ACCOUNT_ENCRYPTION_MIGRATE_KEY_FINGERPRINT_V1_PREFIX}${encodeBase64(hexToBytes(digestHex), 'base64url')}`;
}
