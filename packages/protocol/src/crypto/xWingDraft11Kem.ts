import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';

import type { XWingDraft11Kem, XWingDraft11Recipient } from './xWingBoxV1.js';

/**
 * The X-Wing KEM for hosts whose key readers are synchronous. Importing this module loads the
 * provider, so a browser or native bundle uses the lazy `loadXWingDraft11` instead.
 */
export const xWingDraft11Kem: XWingDraft11Kem & Readonly<{ keygen(seed: Uint8Array): XWingDraft11Recipient }> = ml_kem768_x25519;
