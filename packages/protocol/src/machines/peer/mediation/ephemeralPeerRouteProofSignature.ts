/** Makes and checks the proof of a one-connection key. It loads the signature library: the App imports it on first use. */
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES } from '../../../crypto/accountMlDsa65WireSizes.js';
import { deriveMlDsa65PublicKey, signMlDsa65, verifyMlDsa65 } from '../../../crypto/mlDsa65.js';

import { PEER_ROUTE_EPHEMERAL_ML_DSA_65_KIND_V2, SignedDirectRouteGrantV2Schema } from './directRouteGrantV2.js';
import {
  PEER_ROUTE_PROOF_NONCE_BYTES_V2,
  PeerRouteEphemeralProofV2Schema,
  createPeerRouteProofSigningInputV2,
  digestSignedDirectRouteGrantV2,
  type EphemeralPeerRouteProofHandleV2,
  type PeerRouteEphemeralProofV2VerifyReasonCode,
} from './ephemeralPeerRouteProofV2.js';
import { decodeCanonicalBase64UrlFixedLength, encodeCanonicalBase64Url } from './strictBase64Url.js';

const PEER_ROUTE_EPHEMERAL_SEED_BYTES_V2 = 32;

export function createEphemeralPeerRouteProofHandleV2(input: Readonly<{
  randomBytes(length: number): Uint8Array;
}>): EphemeralPeerRouteProofHandleV2 {
  const generatedSeed = input.randomBytes(PEER_ROUTE_EPHEMERAL_SEED_BYTES_V2);
  if (generatedSeed.length !== PEER_ROUTE_EPHEMERAL_SEED_BYTES_V2) {
    generatedSeed.fill(0);
    throw new Error('peer_route_ephemeral_csprng_length_invalid');
  }
  const seed = new Uint8Array(generatedSeed);
  generatedSeed.fill(0);
  const publicKeyBase64Url = encodeCanonicalBase64Url(deriveMlDsa65PublicKey(seed));
  let disposed = false;

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    seed.fill(0);
  };

  return Object.freeze({
    publicKeyBase64Url,
    sign(grant) {
      if (disposed) throw new Error('peer_route_ephemeral_handle_disposed');
      let nonce: Uint8Array | null = null;
      let digest: Uint8Array | null = null;
      let signingInput: Uint8Array | null = null;
      let signature: Uint8Array | null = null;
      try {
        const parsedGrant = SignedDirectRouteGrantV2Schema.parse(grant);
        if (parsedGrant.payload.ephemeralPublicKeyBase64Url !== publicKeyBase64Url) {
          throw new Error('peer_route_ephemeral_public_key_mismatch');
        }
        const generatedNonce = input.randomBytes(PEER_ROUTE_PROOF_NONCE_BYTES_V2);
        if (generatedNonce.length !== PEER_ROUTE_PROOF_NONCE_BYTES_V2) {
          generatedNonce.fill(0);
          throw new Error('peer_route_ephemeral_nonce_length_invalid');
        }
        nonce = new Uint8Array(generatedNonce);
        generatedNonce.fill(0);
        digest = digestSignedDirectRouteGrantV2(parsedGrant);
        signingInput = createPeerRouteProofSigningInputV2({ digest, nonce });
        signature = signMlDsa65(signingInput, seed, input.randomBytes);
        return PeerRouteEphemeralProofV2Schema.parse({
          v: 2,
          kind: PEER_ROUTE_EPHEMERAL_ML_DSA_65_KIND_V2,
          signedGrantDigestBase64Url: encodeCanonicalBase64Url(digest),
          nonceBase64Url: encodeCanonicalBase64Url(nonce),
          signatureBase64Url: encodeCanonicalBase64Url(signature),
        });
      } finally {
        nonce?.fill(0);
        digest?.fill(0);
        signingInput?.fill(0);
        signature?.fill(0);
        dispose();
      }
    },
    dispose,
  });
}

export function verifyPeerRouteEphemeralProofV2(input: Readonly<{
  grant: unknown;
  proof: unknown;
}>): Readonly<{ valid: true }> | Readonly<{
  valid: false;
  reasonCode: PeerRouteEphemeralProofV2VerifyReasonCode;
}> {
  const parsedGrant = SignedDirectRouteGrantV2Schema.safeParse(input.grant);
  if (!parsedGrant.success) return { valid: false, reasonCode: 'proof_grant_invalid' };
  const parsedProof = PeerRouteEphemeralProofV2Schema.safeParse(input.proof);
  if (!parsedProof.success) return { valid: false, reasonCode: 'proof_invalid' };

  const proof = parsedProof.data;
  const expectedDigest = digestSignedDirectRouteGrantV2(parsedGrant.data);
  if (proof.signedGrantDigestBase64Url !== encodeCanonicalBase64Url(expectedDigest)) {
    return { valid: false, reasonCode: 'proof_grant_digest_mismatch' };
  }

  const nonce = decodeCanonicalBase64UrlFixedLength(proof.nonceBase64Url, PEER_ROUTE_PROOF_NONCE_BYTES_V2);
  const signature = decodeCanonicalBase64UrlFixedLength(proof.signatureBase64Url, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
  const publicKey = decodeCanonicalBase64UrlFixedLength(
    parsedGrant.data.payload.ephemeralPublicKeyBase64Url,
    ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES,
  );
  if (!nonce || !signature || !publicKey) return { valid: false, reasonCode: 'proof_invalid' };

  return verifyMlDsa65(createPeerRouteProofSigningInputV2({ digest: expectedDigest, nonce }), signature, publicKey)
    ? { valid: true }
    : { valid: false, reasonCode: 'proof_bad_signature' };
}
