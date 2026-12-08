import { encodeBase64 } from '@/encryption/base64';

import {
  formatRecoveryKey,
  isValidRecoveryKey,
  normalizeRecoveryKey,
  parseRecoveryKey,
} from '@happier-dev/protocol/auth/recoveryKey';

function invalidSecretKeyError(result: ReturnType<typeof parseRecoveryKey>): Error {
  if (result.ok) return new Error('Invalid secret key format');
  if (result.reason === 'invalid_length') {
    return new Error(`Invalid key length: expected 32 bytes, got ${result.byteLength}`);
  }
  return new Error('No valid characters found');
}

/** The display form used by recovery disclosure, copying, and file export. */
export function formatRecoveryKeyForDisplay(secret: string | Uint8Array): string {
  return formatSecretKeyForBackup(typeof secret === 'string' ? secret : encodeBase64(secret, 'base64url'));
}

/** The same grouping with every character masked. It needs no secret: a recovery key is 32 bytes. */
export function maskRecoveryKeyForDisplay(formatted: string = formatRecoveryKey(new Uint8Array(32))): string {
  return formatted.replace(/[A-Za-z0-9]/g, '•');
}

export function formatSecretKeyForBackup(secretKey: string): string {
  const result = parseRecoveryKey(secretKey);
  if (!result.ok) throw new Error('Invalid secret key format');
  try {
    return formatRecoveryKey(result.bytes, result.locator);
  } finally {
    result.bytes.fill(0);
  }
}

/** Canonical backup input, preserving a tagged backup's original Account locator. */
export function parseBackupSecretKey(formattedKey: string): string {
  const result = parseRecoveryKey(formattedKey);
  if (!result.ok) throw invalidSecretKeyError(result);
  try {
    return result.locator === undefined
      ? encodeBase64(result.bytes, 'base64url')
      : formatRecoveryKey(result.bytes, result.locator);
  } finally {
    result.bytes.fill(0);
  }
}

/**
 * Validates if a string is a properly formatted secret key
 * @param key - The key to validate (either base64url or formatted)
 * @returns true if valid, false otherwise
 */
export function isValidSecretKey(key: string): boolean {
  return isValidRecoveryKey(key);
}

/**
 * Normalizes a secret key to base64url format
 * @param key - The key in either format
 * @returns Base64url encoded secret key
 */
export function normalizeSecretKey(key: string): string {
  return normalizeRecoveryKey(key);
}
