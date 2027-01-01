import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';

/**
 * Loads the primitive with the module, for the Home, which publishes its own public key in a synchronous
 * answer. Clients use `accountMlDsa65.ts`, which loads it on demand.
 */
export function deriveMlDsa65PublicKeySync(seed: Uint8Array): Uint8Array {
  const { publicKey, secretKey } = ml_dsa65.keygen(seed);
  secretKey.fill(0);
  return publicKey;
}
