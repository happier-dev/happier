import { createHash, createPublicKey, generateKeyPairSync, sign, verify, randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import {
  deriveAccountMlDsa65PublicKey,
  signAccountMlDsa65,
  verifyAccountMlDsa65,
} from './accountMlDsa65.js';
import acvp from './testFixtures/accountMlDsa65Acvp.json';

describe('Account ML-DSA-65', () => {
  // NIST ACVP-Server c719d09ba78c58c8a2083f0967c23fafb2e088bc,
  // ML-DSA-keyGen-FIPS204, parameter set ML-DSA-65, tgId 2, tcId 26.
  const seed = Buffer.from('89fa68c4fb91ef4b99881feec9c101b9b58387d20ac49067fcd0948ee63abdf7', 'hex');
  const publicKeyDigest = '2e1ce7bf4fa9e8fe95222ee73e72656b3fda0c15b5f0fc0f5906f4a20254c9e7';
  const message = new TextEncoder().encode('Account proof with an empty FIPS 204 context');

  it('derives the NIST seeded public key', async () => {
    const publicKey = await deriveAccountMlDsa65PublicKey(seed);
    expect(publicKey).toHaveLength(1952);
    expect(createHash('sha256').update(publicKey).digest('hex')).toBe(publicKeyDigest);
  });

  it('creates a hedged proof with only the platform entropy source', async () => {
    const publicKey = await deriveAccountMlDsa65PublicKey(seed);
    vi.stubGlobal('crypto', undefined);
    try {
      const first = await signAccountMlDsa65(message, seed, length => new Uint8Array(length).fill(1));
      const second = await signAccountMlDsa65(message, seed, length => new Uint8Array(length).fill(2));
      expect(second).not.toEqual(first);
      await expect(verifyAccountMlDsa65(message, first, publicKey)).resolves.toBe(true);
      await expect(verifyAccountMlDsa65(message, second, publicKey)).resolves.toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('matches the NIST hedged signature with the supplied test entropy', async () => {
    // ML-DSA-sigGen-FIPS204, pure external interface and empty context, tgId 15, tcId 223.
    const { ml_dsa65 } = await import('@noble/post-quantum/ml-dsa.js');
    const fixture = acvp.hedgedSignature;
    const secretKey = Buffer.from(fixture.secretKey, 'base64');
    const signature = ml_dsa65.sign(Buffer.from(fixture.message, 'base64'), secretKey, {
      extraEntropy: Buffer.from(fixture.randomness, 'base64'),
    });
    expect(createHash('sha256').update(signature).digest('hex')).toBe(fixture.signatureSha256);
  });

  it('rejects the NIST invalid signature with the exact canonical byte lengths', async () => {
    // ML-DSA-sigVer-FIPS204, pure external interface and empty context, tgId 3, tcId 40.
    const fixture = acvp.invalidSignature;
    await expect(verifyAccountMlDsa65(
      Buffer.from(fixture.message, 'base64'),
      Buffer.from(fixture.signature, 'base64'),
      Buffer.from(fixture.publicKey, 'base64'),
    )).resolves.toBe(false);
  });

  it('interoperates in both directions with Node native pure ML-DSA', async () => {
    const ours = await deriveAccountMlDsa65PublicKey(seed);
    const signature = await signAccountMlDsa65(message, seed, randomBytes);
    expect(signature).toHaveLength(3309);

    // RFC 9881 SubjectPublicKeyInfo prefix for a 1952-byte ML-DSA-65 key.
    const spkiPrefix = Buffer.from('308207b2300b0609608648016503040312038207a100', 'hex');
    const ourKey = createPublicKey({ format: 'der', type: 'spki', key: Buffer.concat([spkiPrefix, ours]) });
    expect(verify(null, message, ourKey, signature)).toBe(true);

    const native = generateKeyPairSync('ml-dsa-65');
    const nativeSpki = native.publicKey.export({ format: 'der', type: 'spki' });
    expect(nativeSpki.subarray(0, spkiPrefix.length)).toEqual(spkiPrefix);
    const nativePublicKey = nativeSpki.subarray(spkiPrefix.length);
    const nativeSignature = sign(null, message, native.privateKey);
    await expect(verifyAccountMlDsa65(message, nativeSignature, nativePublicKey)).resolves.toBe(true);
    const changed = Uint8Array.from(message);
    changed[0] ^= 1;
    await expect(verifyAccountMlDsa65(changed, nativeSignature, nativePublicKey)).resolves.toBe(false);
    await expect(verifyAccountMlDsa65(message, nativeSignature.subarray(1), nativePublicKey)).resolves.toBe(false);
  });
});
