import { describe, expect, it } from 'vitest';

import { xWingDraft11Kem } from '@happier-dev/protocol/crypto/xWingDraft11Kem';

import vectors from '../../../../../packages/protocol/src/crypto/fixtures/xWingDraft11Vectors.json';
import { createNodeXWingDraft11Opener, hasNodeXWingDraft11 } from './nodeXWingDraft11Opener';

describe('the shipped Node X-Wing opener', () => {
  it.each(vectors.kem)('matches a draft 11 fixture and its implicit rejection secret', ({ seed, pk, ct, ss }) => {
    expect(hasNodeXWingDraft11()).toBe(true);
    const kem = createNodeXWingDraft11Opener();
    const seedBytes = Buffer.from(seed, 'hex');
    const recipient = kem.keygen(seedBytes);
    try {
      expect(Buffer.from(recipient.publicKey).toString('hex')).toBe(pk);
      const ciphertext = Buffer.from(ct, 'hex');
      expect(Buffer.from(kem.decapsulate(ciphertext, recipient.secretKey)).toString('hex')).toBe(ss);
      for (const index of [0, ciphertext.length - 1]) {
        const damaged = Buffer.from(ciphertext);
        damaged[index] ^= 0x01;
        expect(Buffer.from(kem.decapsulate(damaged, recipient.secretKey))).toEqual(
          Buffer.from(xWingDraft11Kem.decapsulate(damaged, seedBytes)),
        );
      }
    } finally {
      recipient.secretKey.fill(0);
      seedBytes.fill(0);
    }
  });
});
