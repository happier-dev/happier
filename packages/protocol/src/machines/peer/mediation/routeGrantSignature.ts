import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES } from '../../../crypto/accountMlDsa65WireSizes.js';
import { verifyMlDsa65 } from '../../../crypto/mlDsa65.js';
import { decodeCanonicalBase64UrlFixedLength } from './strictBase64Url.js';

/** One key a Home advertises for the permissions it signs. */
export type DirectRouteGrantTrustRoot = Readonly<{
  keyId: string;
  publicKey: string;
  expiresAt?: number | null;
}>;

export type RouteGrantSignatureResult =
  | Readonly<{ valid: true }>
  | Readonly<{ valid: false; reasonCode: 'unknown_key' | 'bad_signature' }>;

/**
 * Checks who signed a route permission, for Home and computers alike. Callers own the strict
 * payload and its audience, Account, Machine, purpose and time. It loads the signature library, so
 * the package entry exports only its types.
 */
export function verifyRouteGrantSignature(input: Readonly<{
  signingInput: string;
  signature: Readonly<{ keyId: string; valueBase64Url: string }>;
  trustRoots: readonly DirectRouteGrantTrustRoot[];
  nowMs: number;
}>): RouteGrantSignatureResult {
  const root = input.trustRoots.find((entry) => entry.keyId === input.signature.keyId);
  if (!root || (root.expiresAt != null && input.nowMs >= root.expiresAt)) return { valid: false, reasonCode: 'unknown_key' };
  const publicKey = decodeCanonicalBase64UrlFixedLength(root.publicKey, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
  if (!publicKey) return { valid: false, reasonCode: 'unknown_key' };
  const signature = decodeCanonicalBase64UrlFixedLength(input.signature.valueBase64Url, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
  return signature && verifyMlDsa65(new TextEncoder().encode(input.signingInput), signature, publicKey)
    ? { valid: true }
    : { valid: false, reasonCode: 'bad_signature' };
}
