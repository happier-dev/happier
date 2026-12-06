import { XWING_DRAFT11_SEED_BYTES } from './encryptedDataKeyEnvelopeFormatV1.js';
import type { XWingDraft11Kem, XWingDraft11Recipient } from './xWingBoxV1.js';

async function loadKem() {
  const { ml_kem768_x25519 } = await import('@noble/post-quantum/hybrid.js');
  return ml_kem768_x25519;
}

export async function loadXWingDraft11(): Promise<XWingDraft11Kem> {
  return await loadKem();
}

/** An installation supplies its independently generated and durably held 32-byte seed. */
export async function createXWingDraft11Recipient(seed: Uint8Array): Promise<XWingDraft11Recipient> {
  if (seed.length !== XWING_DRAFT11_SEED_BYTES) throw new Error('Invalid X-Wing recipient seed length');
  return (await loadKem()).keygen(seed);
}
