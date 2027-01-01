import { describe, expect, it } from 'vitest';

import { deriveMlDsa65PublicKey, signMlDsa65 } from '../../../crypto/mlDsa65.js';
import { verifyRouteGrantSignature } from './routeGrantSignature';

const toBase64Url = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');

function fixture() {
  const key = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(21)), secretKey: new Uint8Array(32).fill(21) };
  const other = { publicKey: deriveMlDsa65PublicKey(new Uint8Array(32).fill(22)) };
  const signingInput = '{"grantId":"grant-1"}';
  return {
    key,
    other,
    input: {
      signingInput,
      signature: {
        keyId: 'retained',
        valueBase64Url: toBase64Url(signMlDsa65(new TextEncoder().encode(signingInput), key.secretKey)),
      },
      trustRoots: [
        { keyId: 'active', publicKey: toBase64Url(other.publicKey), expiresAt: null },
        { keyId: 'retained', publicKey: toBase64Url(key.publicKey), expiresAt: null },
      ],
      nowMs: 2_000,
    },
  };
}

describe('verifyRouteGrantSignature', () => {
  it('accepts a permission signed with any advertised key', () => {
    expect(verifyRouteGrantSignature(fixture().input)).toEqual({ valid: true });
  });

  it('refuses a key that is missing, past its end, or not an ML-DSA-65 public key', () => {
    const { input, key } = fixture();
    const publicKey = toBase64Url(key.publicKey);
    for (const trustRoots of [
      [],
      [{ keyId: 'active', publicKey }],
      [{ keyId: 'retained', publicKey, expiresAt: 2_000 }],
      [{ keyId: 'retained', publicKey: publicKey.slice(0, -2) }],
      [{ keyId: 'retained', publicKey: `${publicKey}=` }],
    ]) {
      expect(verifyRouteGrantSignature({ ...input, trustRoots })).toEqual({ valid: false, reasonCode: 'unknown_key' });
    }
    expect(verifyRouteGrantSignature({
      ...input, trustRoots: [{ keyId: 'retained', publicKey, expiresAt: 2_001 }],
    })).toEqual({ valid: true });
  });

  it('refuses a swapped key, another text and a signature of the wrong length', () => {
    const { input, other } = fixture();
    const refused = { valid: false, reasonCode: 'bad_signature' };
    expect(verifyRouteGrantSignature({
      ...input, trustRoots: [{ keyId: 'retained', publicKey: toBase64Url(other.publicKey) }],
    })).toEqual(refused);
    expect(verifyRouteGrantSignature({ ...input, signingInput: '{"grantId":"grant-2"}' })).toEqual(refused);
    expect(verifyRouteGrantSignature({
      ...input, signature: { ...input.signature, valueBase64Url: input.signature.valueBase64Url.slice(0, -3) },
    })).toEqual(refused);
  });
});
