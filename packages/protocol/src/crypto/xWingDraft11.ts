import { AccountPqModuleLoadError } from './accountPqModuleLoadError.js';
import { decodeBase64, encodeBase64 } from './base64.js';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES, XWING_DRAFT11_SEED_BYTES } from './encryptedDataKeyEnvelopeFormatV1.js';
import { isValidBoxBundlePublicKey } from './boxPublicKeyValidation.js';
import { deriveAccountXWingSeedV1 } from './keyDerivation.js';
import type { XWingDraft11Kem, XWingDraft11Recipient } from './xWingBoxV1.js';

export type XWingDraft11KeygenKem = XWingDraft11Kem & Readonly<{
  keygen(seed: Uint8Array): XWingDraft11Recipient;
}>;

async function loadKem() {
  try {
    const { ml_kem768_x25519 } = await import('@noble/post-quantum/hybrid.js');
    return ml_kem768_x25519;
  } catch {
    throw new AccountPqModuleLoadError();
  }
}

export async function loadXWingDraft11(): Promise<XWingDraft11KeygenKem> {
  return await loadKem();
}

/** An installation supplies its independently generated and durably held 32-byte seed. */
export async function createXWingDraft11Recipient(seed: Uint8Array): Promise<XWingDraft11Recipient> {
  if (seed.length !== XWING_DRAFT11_SEED_BYTES) throw new Error('Invalid X-Wing recipient seed length');
  return (await loadKem()).keygen(seed);
}

export function readXWingDraft11PublicKeyBase64(value: string): Uint8Array | null {
  if (value.length !== 4 * Math.ceil(XWING_DRAFT11_PUBLIC_KEY_BYTES / 3)) return null;
  try {
    const bytes = decodeBase64(value, 'base64');
    if (bytes.length !== XWING_DRAFT11_PUBLIC_KEY_BYTES || encodeBase64(bytes, 'base64') !== value) return null;
    // Draft-11 places the X25519 component after the ML-KEM public key.
    return isValidBoxBundlePublicKey(bytes.subarray(bytes.length - 32)) ? bytes : null;
  } catch {
    return null;
  }
}

export async function deriveAccountXWingDraft11PublicKey(contentRoot: Uint8Array): Promise<Uint8Array> {
  const seed = deriveAccountXWingSeedV1(contentRoot);
  try {
    const recipient = await createXWingDraft11Recipient(seed);
    try {
      return recipient.publicKey;
    } finally {
      recipient.secretKey.fill(0);
    }
  } finally {
    seed.fill(0);
  }
}
