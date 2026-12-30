import { decodeCanonicalBase64UrlFixedLength } from '../machines/peer/mediation/strictBase64Url.js';
import { AccountPqModuleLoadError } from './accountPqModuleLoadError.js';
import { encodeBase64 } from './base64.js';

import { ACCOUNT_ML_DSA_65_SIGNATURE_BYTES, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES } from './accountMlDsa65WireSizes.js';
export { ACCOUNT_ML_DSA_65_SIGNATURE_BYTES, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES } from './accountMlDsa65WireSizes.js';

const ML_DSA_SEED_BYTES = 32;

async function loadMlDsa65() {
  try {
    const { ml_dsa65 } = await import('@noble/post-quantum/ml-dsa.js');
    return ml_dsa65;
  } catch {
    throw new AccountPqModuleLoadError();
  }
}

async function expandAccountSigningSeed(seed: Uint8Array) {
  if (seed.length !== ML_DSA_SEED_BYTES) throw new RangeError('Invalid Account ML-DSA-65 seed length');
  const mlDsa65 = await loadMlDsa65();
  return { mlDsa65, ...mlDsa65.keygen(seed) };
}

export async function deriveAccountMlDsa65PublicKey(seed: Uint8Array): Promise<Uint8Array> {
  const { publicKey, secretKey } = await expandAccountSigningSeed(seed);
  secretKey.fill(0);
  return publicKey;
}

export async function signAccountMlDsa65(
  message: Uint8Array,
  seed: Uint8Array,
  randomBytes: (length: number) => Uint8Array,
): Promise<Uint8Array> {
  const { mlDsa65, secretKey } = await expandAccountSigningSeed(seed);
  try {
    const extraEntropy = randomBytes(32);
    try {
      return mlDsa65.sign(message, secretKey, { extraEntropy });
    } finally {
      extraEntropy.fill(0);
    }
  } finally {
    secretKey.fill(0);
  }
}

/** Signs with the initial Account signing branch without retaining its derived seed. */
export async function signInitialAccountMlDsa65Proof(
  message: Uint8Array,
  recoverySecret: Uint8Array,
  randomBytes: (length: number) => Uint8Array,
): Promise<Uint8Array> {
  const { deriveAccountSigningSeedV2 } = await import('./keyDerivation.js');
  const seed = deriveAccountSigningSeedV2(recoverySecret);
  try {
    return await signAccountMlDsa65(message, seed, randomBytes);
  } finally {
    seed.fill(0);
  }
}

export async function verifyAccountMlDsa65(
  message: Uint8Array,
  signature: Uint8Array,
  publicKey: Uint8Array,
): Promise<boolean> {
  if (signature.length !== ACCOUNT_ML_DSA_65_SIGNATURE_BYTES || publicKey.length !== ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES) {
    return false;
  }
  return (await loadMlDsa65()).verify(signature, message, publicKey);
}

/** Signs an admitted statement only with the initial Account key already pinned by its authority. */
export async function signPinnedInitialAccountMlDsa65Proof(input: Readonly<{
  message: Uint8Array;
  recoverySecret: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
  accountMlDsa65Pk: string;
}>): Promise<string | null> {
  const accountKey = decodeCanonicalBase64UrlFixedLength(input.accountMlDsa65Pk, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
  if (!accountKey || input.recoverySecret.length !== 32) return null;
  const signature = await signInitialAccountMlDsa65Proof(input.message, input.recoverySecret, input.randomBytes);
  return await verifyAccountMlDsa65(input.message, signature, accountKey) ? encodeBase64(signature, 'base64url') : null;
}
