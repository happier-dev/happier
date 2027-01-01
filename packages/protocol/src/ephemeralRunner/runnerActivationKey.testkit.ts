import { deriveMlDsa65PublicKey } from '../crypto/mlDsa65.js';

/** A temporary computer's activation key as the package and the creator's device keep it: `secretKey` is the 32-byte seed. */
export function runnerActivationKeyFixture(seed: Uint8Array = crypto.getRandomValues(new Uint8Array(32))) {
  const secretKey = seed.slice();
  return { secretKey, publicKey: deriveMlDsa65PublicKey(secretKey) };
}
