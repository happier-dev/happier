/** ML-DSA-65 itself. This file loads the library at once, so nothing the App loads at start may import it. */
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';

import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES } from './accountMlDsa65WireSizes.js';

const ML_DSA_SEED_BYTES = 32;

function expandSeed(seed: Uint8Array) {
  if (seed.length !== ML_DSA_SEED_BYTES) throw new RangeError('Invalid ML-DSA-65 seed length');
  return ml_dsa65.keygen(seed);
}

export function deriveMlDsa65PublicKey(seed: Uint8Array): Uint8Array {
  const { publicKey, secretKey } = expandSeed(seed);
  secretKey.fill(0);
  return publicKey;
}

/** Without `randomBytes` the library takes its entropy from the global `crypto`. */
export function signMlDsa65(message: Uint8Array, seed: Uint8Array, randomBytes?: (length: number) => Uint8Array): Uint8Array {
  const { secretKey } = expandSeed(seed);
  try {
    if (!randomBytes) return ml_dsa65.sign(message, secretKey);
    const extraEntropy = randomBytes(32);
    try {
      return ml_dsa65.sign(message, secretKey, { extraEntropy });
    } finally {
      extraEntropy.fill(0);
    }
  } finally {
    secretKey.fill(0);
  }
}

export function verifyMlDsa65(message: Uint8Array, signature: Uint8Array, publicKey: Uint8Array): boolean {
  return signature.length === ACCOUNT_ML_DSA_65_SIGNATURE_BYTES && publicKey.length === ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES
    && ml_dsa65.verify(signature, message, publicKey);
}
