import {
  ACCOUNT_SCOPED_SECRETBOX_NONCE_BYTES as NONCE_BYTES,
  ACCOUNT_SCOPED_SECRETBOX_OVERHEAD_BYTES,
} from '../crypto/accountScopedCipherEnvelope.js';

export const RECOVERY_HISTORY_KEY_BYTES = 32;
const BOX_OVERHEAD = NONCE_BYTES + ACCOUNT_SCOPED_SECRETBOX_OVERHEAD_BYTES;
export const RECOVERY_HISTORY_LEGACY_SECRETBOX_OFFSET = 1 + RECOVERY_HISTORY_KEY_BYTES;
export const RECOVERY_HISTORY_ROOTS_OFFSET = RECOVERY_HISTORY_LEGACY_SECRETBOX_OFFSET + BOX_OVERHEAD + RECOVERY_HISTORY_KEY_BYTES;

/** Each rotation retains exactly the outgoing root in the replacement capsule. */
export function isNextAccountRecoveryHistoryCapsuleV1Length(
  previousLength: number | null,
  replacementLength: number,
): boolean {
  return replacementLength === (previousLength ?? RECOVERY_HISTORY_ROOTS_OFFSET + BOX_OVERHEAD) + RECOVERY_HISTORY_KEY_BYTES;
}

export function isAccountRecoveryHistoryCapsuleV1Length(length: number): boolean {
  const rootBytes = length - BOX_OVERHEAD - RECOVERY_HISTORY_ROOTS_OFFSET;
  return rootBytes >= RECOVERY_HISTORY_KEY_BYTES && rootBytes % RECOVERY_HISTORY_KEY_BYTES === 0;
}
