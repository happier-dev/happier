import { BOX_BUNDLE_MIN_BYTES } from './boxBundleFormat.js';

export const ENCRYPTED_DATA_KEY_V1_BYTES = 32;
export const ENCRYPTED_DATA_KEY_LEGACY_TAG = 0x00;
export const ENCRYPTED_DATA_KEY_SELF_TAG = 0x01;
export const ENCRYPTED_DATA_KEY_OTHER_TAG = 0x02;

export const XWING_DRAFT11_SEED_BYTES = 32;
export const XWING_DRAFT11_PUBLIC_KEY_BYTES = 1216;
export const XWING_DRAFT11_CIPHERTEXT_BYTES = 1120;
export const XWING_DRAFT11_SHARED_SECRET_BYTES = 32;
export const XWING_BOX_V1_OVERHEAD_BYTES = 1 + XWING_DRAFT11_CIPHERTEXT_BYTES + 16;

/** Raw tag and length allocations shared by wire schemas and the envelope codec. */
export const ENCRYPTED_DATA_KEY_ENVELOPE_SUITES = {
  [ENCRYPTED_DATA_KEY_LEGACY_TAG]: {
    bytes: 1 + BOX_BUNDLE_MIN_BYTES + ENCRYPTED_DATA_KEY_V1_BYTES,
    writable: false,
  },
  [ENCRYPTED_DATA_KEY_SELF_TAG]: {
    bytes: 1 + 24 + 16 + ENCRYPTED_DATA_KEY_V1_BYTES,
    writable: true,
  },
  [ENCRYPTED_DATA_KEY_OTHER_TAG]: {
    bytes: XWING_BOX_V1_OVERHEAD_BYTES + ENCRYPTED_DATA_KEY_V1_BYTES,
    writable: true,
  },
} as const;

// Existing v0-only callers use these names until they move to suite dispatch.
export const ENCRYPTED_DATA_KEY_ENVELOPE_V1_VERSION_BYTE = ENCRYPTED_DATA_KEY_LEGACY_TAG;
export const ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES =
  ENCRYPTED_DATA_KEY_ENVELOPE_SUITES[ENCRYPTED_DATA_KEY_LEGACY_TAG].bytes;
export const ENCRYPTED_DATA_KEY_ENVELOPE_V1_BASE64_LENGTH =
  4 * Math.ceil(ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES / 3);
