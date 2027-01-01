import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { z } from '../../../zodRuntimePolicy.js';
import { ACCOUNT_ML_DSA_65_SIGNATURE_BYTES } from '../../../crypto/accountMlDsa65WireSizes.js';

import {
  PEER_ROUTE_EPHEMERAL_ML_DSA_65_KIND_V2,
  createSignedDirectRouteGrantDigestInputV2,
  type SignedDirectRouteGrantV2,
} from './directRouteGrantV2.js';
import { decodeCanonicalBase64UrlFixedLength } from './strictBase64Url.js';

export const PEER_ROUTE_PROOF_DOMAIN_V2 = 'happier-peer-route-proof-v2\0' as const;
const PEER_ROUTE_PROOF_DIGEST_BYTES_V2 = 32;
export const PEER_ROUTE_PROOF_NONCE_BYTES_V2 = 16;

function fixedBase64UrlSchema(decodedLength: number): z.ZodMiniString<string> {
  return z.string().check(z.refine((value) => decodeCanonicalBase64UrlFixedLength(value, decodedLength) !== null, `Expected canonical unpadded base64url encoding of ${decodedLength} bytes`));
}

export const PeerRouteEphemeralProofV2Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(2),
    kind: z.literal(PEER_ROUTE_EPHEMERAL_ML_DSA_65_KIND_V2),
    signedGrantDigestBase64Url: fixedBase64UrlSchema(PEER_ROUTE_PROOF_DIGEST_BYTES_V2),
    nonceBase64Url: fixedBase64UrlSchema(PEER_ROUTE_PROOF_NONCE_BYTES_V2),
    signatureBase64Url: fixedBase64UrlSchema(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES),
  }));

export type PeerRouteEphemeralProofV2 = z.infer<typeof PeerRouteEphemeralProofV2Schema>;

export type EphemeralPeerRouteProofHandleV2 = Readonly<{
  publicKeyBase64Url: string;
  sign(grant: SignedDirectRouteGrantV2): PeerRouteEphemeralProofV2;
  dispose(): void;
}>;

export type PeerRouteEphemeralProofV2VerifyReasonCode =
  | 'proof_invalid'
  | 'proof_grant_invalid'
  | 'proof_grant_digest_mismatch'
  | 'proof_bad_signature';

export function digestSignedDirectRouteGrantV2(grant: SignedDirectRouteGrantV2): Uint8Array {
  return sha256(createSignedDirectRouteGrantDigestInputV2(grant));
}

export function createPeerRouteProofSigningInputV2(input: Readonly<{
  digest: Uint8Array;
  nonce: Uint8Array;
}>): Uint8Array {
  if (input.digest.length !== PEER_ROUTE_PROOF_DIGEST_BYTES_V2) {
    throw new Error('peer_route_proof_digest_length_invalid');
  }
  if (input.nonce.length !== PEER_ROUTE_PROOF_NONCE_BYTES_V2) {
    throw new Error('peer_route_proof_nonce_length_invalid');
  }
  const domain = new TextEncoder().encode(PEER_ROUTE_PROOF_DOMAIN_V2);
  const signingInput = new Uint8Array(domain.length + input.digest.length + input.nonce.length);
  signingInput.set(domain, 0);
  signingInput.set(input.digest, domain.length);
  signingInput.set(input.nonce, domain.length + input.digest.length);
  return signingInput;
}
