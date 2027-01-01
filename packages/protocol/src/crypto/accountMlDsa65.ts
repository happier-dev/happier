import { decodeCanonicalBase64UrlFixedLength } from '../machines/peer/mediation/strictBase64Url.js';
import { AccountPqModuleLoadError } from './accountPqModuleLoadError.js';
import { encodeBase64 } from './base64.js';

import { ACCOUNT_ML_DSA_65_SIGNATURE_BYTES, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES } from './accountMlDsa65WireSizes.js';
export { ACCOUNT_ML_DSA_65_SIGNATURE_BYTES, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES } from './accountMlDsa65WireSizes.js';

async function loadMlDsa65() {
  try {
    return await import('./mlDsa65.js');
  } catch {
    throw new AccountPqModuleLoadError();
  }
}

export async function deriveAccountMlDsa65PublicKey(seed: Uint8Array): Promise<Uint8Array> {
  return (await loadMlDsa65()).deriveMlDsa65PublicKey(seed);
}

export async function signAccountMlDsa65(
  message: Uint8Array,
  seed: Uint8Array,
  randomBytes: (length: number) => Uint8Array,
): Promise<Uint8Array> {
  return (await loadMlDsa65()).signMlDsa65(message, seed, randomBytes);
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
  return (await loadMlDsa65()).verifyMlDsa65(message, signature, publicKey);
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
