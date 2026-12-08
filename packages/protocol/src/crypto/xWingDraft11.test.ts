import { describe, expect, it } from 'vitest';

import xWingFixture from './fixtures/xWingDraft11Vectors.json';
import { openXWingBoxV1, sealXWingBoxV1 } from './xWingBoxV1.js';
import { createXWingDraft11Recipient, loadXWingDraft11 } from './xWingDraft11.js';

const fromHex = (hex: string) => new Uint8Array(Buffer.from(hex, 'hex'));

// Pinned to draft-connolly-cfrg-xwing-kem-11, Appendix C.
describe('locked draft-11 X-Wing provider', () => {
  it.each(xWingFixture.kem)('matches each Appendix C vector from its seed ($seed)', async (vector) => {
    const kem = await loadXWingDraft11();
    const recipient = await createXWingDraft11Recipient(fromHex(vector.seed));
    expect(recipient.publicKey).toEqual(fromHex(vector.pk));
    expect(kem.decapsulate(fromHex(vector.ct), recipient.secretKey)).toEqual(fromHex(vector.ss));
    expect(kem.encapsulate(recipient.publicKey, fromHex(vector.eseed))).toEqual({
      cipherText: fromHex(vector.ct),
      sharedSecret: fromHex(vector.ss),
    });
  });

  it.each(xWingFixture.contextualEnvelopes)('matches the contextual $purpose envelope', async (vector) => {
    const source = xWingFixture.kem[vector.kemVector];
    const recipient = await createXWingDraft11Recipient(fromHex(source.seed));
    const kem = await loadXWingDraft11();
    const purpose = vector.purpose as 'transfer-key' | 'qr-token';
    const context = new TextEncoder().encode(vector.contextUtf8);
    const plaintext = fromHex(vector.plaintext);
    const envelope = sealXWingBoxV1({
      plaintext, recipientPublicKey: recipient.publicKey, purpose, context, kem,
      randomBytes: () => fromHex(source.eseed),
    });
    expect(envelope).toEqual(fromHex('02' + source.ct + vector.secretbox));
    expect(openXWingBoxV1({ envelope, recipient, purpose, context, kem })).toEqual(plaintext);
    expect(openXWingBoxV1({ envelope, recipient, purpose, context: new Uint8Array(), kem })).toBeNull();
  });

  it('rejects a malformed public key and refuses to authenticate corrupted encapsulation', async () => {
    const vector = xWingFixture.kem[0];
    const recipient = await createXWingDraft11Recipient(fromHex(vector.seed));
    const kem = await loadXWingDraft11();
    const context = new Uint8Array(0);
    const payload = new Uint8Array(32).fill(11);
    const seal = (recipientPublicKey: Uint8Array) => sealXWingBoxV1({
      plaintext: payload, recipientPublicKey, purpose: 'machine', context, kem,
      randomBytes: () => fromHex(vector.eseed),
    });
    const badPublicKey = recipient.publicKey.slice();
    badPublicKey.set([0xff, 0xff, 0xff]);
    expect(() => seal(badPublicKey)).toThrow();
    const envelope = seal(recipient.publicKey);
    expect(openXWingBoxV1({ envelope, recipient, purpose: 'machine', context, kem })).toEqual(payload);
    envelope[1] ^= 1;
    expect(openXWingBoxV1({ envelope, recipient, purpose: 'machine', context, kem })).toBeNull();
  });
});
