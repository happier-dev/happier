import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { xWingDraft11Vectors } from './fixtures/xWingDraft11Vectors.js';
import { openHomeEnrollmentTokenOther, sealHomeEnrollmentTokenOther } from './homeEnrollmentTokenOther.js';
import { createXWingDraft11Recipient } from './xWingDraft11.js';

const fromHex = (hex: string) => new Uint8Array(Buffer.from(hex, 'hex'));
const vector = xWingDraft11Vectors[0];
const admission = { homeId: 'srv_fixture', accountId: 'account_fixture', admissionId: 'exchange_fixture' };
const maxPlaintextBytes = 128;
const profiles = [
  ['qr-token', 'fixture-home-token', 'd5862ef0c5ef17fcefca6051438dfb87a5d238131acced24e5f2c231d25bc486'],
  ['home-directory-approval', '{"token":"fixture-home-token"}', '50751b3b9f21a675226f8d9586670cc1ce30a03779c0b822e158052026b56e64'],
] as const;

// Expected complete envelopes use draft-11 Appendix C plus independent Python HMAC and libsodium secretbox.
describe('Home enrollment OTHER token profile', () => {
  it.each(profiles)('pins the %s context and variable-length BOX bytes', async (purpose, text, envelopeSha256) => {
    const recipient = await createXWingDraft11Recipient(fromHex(vector.seed));
    const plaintext = new TextEncoder().encode(text);
    const envelope = await sealHomeEnrollmentTokenOther({
      purpose, admission, plaintext, maxPlaintextBytes,
      recipientPublicKey: recipient.publicKey,
      randomBytes: () => fromHex(vector.eseed),
    });
    expect(createHash('sha256').update(envelope).digest('hex')).toBe(envelopeSha256);
    expect(await openHomeEnrollmentTokenOther({ purpose, admission, envelope, maxPlaintextBytes, recipient })).toEqual(plaintext);
  });

  it('refuses another admitted Home, Account, exchange, recipient, or purpose and never opens a legacy tag', async () => {
    const recipient = await createXWingDraft11Recipient(fromHex(vector.seed));
    const anotherRecipient = await createXWingDraft11Recipient(fromHex(xWingDraft11Vectors[1].seed));
    const plaintext = new TextEncoder().encode('fixture-home-token');
    const envelope = await sealHomeEnrollmentTokenOther({
      purpose: 'qr-token', admission, plaintext, maxPlaintextBytes,
      recipientPublicKey: recipient.publicKey,
      randomBytes: () => fromHex(vector.eseed),
    });
    const input = { purpose: 'qr-token', admission, envelope, maxPlaintextBytes, recipient } as const;
    await expect(openHomeEnrollmentTokenOther({ ...input, admission: { ...admission, homeId: 'srv_other' } })).resolves.toBeNull();
    await expect(openHomeEnrollmentTokenOther({ ...input, admission: { ...admission, accountId: 'account_other' } })).resolves.toBeNull();
    await expect(openHomeEnrollmentTokenOther({ ...input, admission: { ...admission, admissionId: 'exchange_other' } })).resolves.toBeNull();
    await expect(openHomeEnrollmentTokenOther({ ...input, recipient: anotherRecipient })).resolves.toBeNull();
    await expect(openHomeEnrollmentTokenOther({ ...input, purpose: 'home-directory-approval' })).resolves.toBeNull();
    await expect(openHomeEnrollmentTokenOther({ ...input, maxPlaintextBytes: plaintext.length - 1 })).resolves.toBeNull();
    const legacyEnvelope = envelope.slice();
    legacyEnvelope[0] = 0;
    await expect(openHomeEnrollmentTokenOther({ ...input, envelope: legacyEnvelope })).resolves.toBeNull();
  });
});
