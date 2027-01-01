import { ED25519_PUBLIC_KEY_BYTES, ED25519_SIGNATURE_BYTES, verifyEd25519Signature } from '../../../crypto/ed25519.js';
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
 * payload and its audience, Account, Machine, purpose and time.
 */
export function verifyRouteGrantSignature(input: Readonly<{
  signingInput: string;
  signature: Readonly<{ keyId: string; valueBase64Url: string }>;
  trustRoots: readonly DirectRouteGrantTrustRoot[];
  nowMs: number;
}>): RouteGrantSignatureResult {
  const root = input.trustRoots.find((entry) => entry.keyId === input.signature.keyId);
  if (!root || (root.expiresAt != null && input.nowMs >= root.expiresAt)) return { valid: false, reasonCode: 'unknown_key' };
  const publicKey = decodeCanonicalBase64UrlFixedLength(root.publicKey, ED25519_PUBLIC_KEY_BYTES);
  if (!publicKey) return { valid: false, reasonCode: 'unknown_key' };
  const signature = decodeCanonicalBase64UrlFixedLength(input.signature.valueBase64Url, ED25519_SIGNATURE_BYTES);
  return signature && verifyEd25519Signature(new TextEncoder().encode(input.signingInput), signature, publicKey)
    ? { valid: true }
    : { valid: false, reasonCode: 'bad_signature' };
}
