import { createHash, webcrypto } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

import xWingDraft11Fixture from '../../../../../packages/protocol/src/crypto/fixtures/xWingDraft11Vectors.json';
import * as node from '@happier-dev/transfers/node';
import * as ui from '../../../../../apps/ui/sources/sync/domains/transfers/runtime/transferRuntime/plumbing/finiteTransferCrypto';
import { decryptEncryptedTransferChunkEnvelope as decryptUiClassicChunk } from '../../../../../apps/ui/sources/sync/domains/transfers/runtime/transferRuntime/plumbing/voiceTransferChunkEncryption';

const vector = xWingDraft11Fixture.kem[0];
const fromHex = (hex: string) => new Uint8Array(Buffer.from(hex, 'hex'));
const context = {
  homeId: 'home-fixture', accountId: 'account-fixture', transferId: 'transfer-fixture',
  grantId: 'grant-fixture', direction: 'download',
} as const;
const firstChunk = new Uint8Array(node.TRANSFER_CHUNK_HARD_MAX_BYTES).fill(13);
const lastChunk = Uint8Array.of(19, 23, 29);
const manifest = {
  transferId: context.transferId,
  totalChunks: 2,
  sizeBytes: firstChunk.length + lastChunk.length,
  manifestHash: `sha256:${createHash('sha256').update(firstChunk).update(lastChunk).digest('hex')}`,
};

describe('finite transfer manifest and symmetric chunks', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    { name: 'Node', decrypt: node.decryptEncryptedTransferChunkEnvelope },
    { name: 'UI', decrypt: decryptUiClassicChunk },
  ])('opens the released 0.2 chunk format on $name', async ({ decrypt }) => {
    vi.stubGlobal('crypto', webcrypto);
    // Emitted by cli-v0.2.26 (59cc5917bcf) with fixed randomness and recipient seed.
    const bytes = await decrypt({
      transferId: 'predecessor-transfer',
      sequence: 2,
      payloadBase64: 'AAwMDAwMDAwMDAwMDG/XYP4ksEZ7R1VZ7avCY6KxHFDJ',
      encryptedDataKeyEnvelopeBase64: 'AAZFP82c71ofU6zE+UIQTAyOnifVx7N/VQfNzRYoEFljGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYVHi43NlrODsEgbJ5+JtrqayruySbmbY0E/mmTBsX0OeA/k2i6XmVgknYm34AO+zq',
      recipientSecretKeySeed: new Uint8Array(32).fill(7),
    });
    expect(Buffer.from(bytes)).toEqual(Buffer.from([0, 255, 42, 128]));
  });

  it.each([
    { name: 'Node to UI', sender: node, receiver: ui },
    { name: 'UI to Node', sender: ui, receiver: node },
  ])('checks the wire vector and resumes on the admitted manifest ($name)', async ({ sender, receiver }) => {
    vi.stubGlobal('crypto', webcrypto);
    const recipient = await receiver.createFiniteTransferRecipient({ randomBytes: () => fromHex(vector.seed) });
    expect(Buffer.from(recipient.recipientPublicKeyBase64, 'base64')).toEqual(Buffer.from(vector.pk, 'hex'));
    let encapsulations = 0;
    let nonceOffset = 1;
    const senderState = await sender.startFiniteTransfer({
      context, manifest, recipientPublicKeyBase64: recipient.recipientPublicKeyBase64,
      randomBytes: length => {
        if (length === 64) {
          encapsulations += 1;
          return fromHex(vector.eseed);
        }
        if (length === 12) {
          const offset = nonceOffset--;
          return Uint8Array.from({ length }, (_, index) => index + offset);
        }
        return Uint8Array.from({ length }, (_, index) => index);
      },
    });
    const envelope = Buffer.from(senderState.manifest.encryptedDataKeyEnvelopeBase64, 'base64');
    expect([envelope[0], envelope.byteLength]).toEqual([2, 1169]);
    // Independent Python HMAC and libsodium secretbox over the draft-11 Appendix C vector.
    expect(createHash('sha256').update(envelope).digest('hex')).toBe('340d9adfd3f8d5770d5d46cb16a47ab9efc7c535920bd461e59607b48a720f69');

    const receiverState = await receiver.openFiniteTransfer({ context, manifest: senderState.manifest, recipient });
    const first = await senderState.sealChunk(0, firstChunk);
    expect(await receiverState.openChunk(0, first)).toEqual(firstChunk);
    expect(receiverState.matchesManifest({ ...senderState.manifest })).toBe(true);
    expect(receiverState.matchesManifest({ ...senderState.manifest, sizeBytes: manifest.sizeBytes + 1 })).toBe(false);
    expect(receiverState.matchesManifest({ ...senderState.manifest, encryptedDataKeyEnvelopeBase64: 'AAAA' })).toBe(false);
    const last = await senderState.sealChunk(1, lastChunk);
    // Independent AES-GCM vector over the canonical JSON AAD.
    expect(Buffer.from(last, 'base64').toString('hex')).toBe('01000102030405060708090a0b5415cb8c57aae1394cb62d26dd041786773388');
    expect(await receiverState.openChunk(1, last)).toEqual(lastChunk);
    expect(encapsulations).toBe(1);

    await expect(receiverState.openChunk(0, last)).rejects.toThrow();
    await expect(receiverState.openChunk(2, last)).rejects.toThrow();
    await expect(senderState.sealChunk(0, new Uint8Array(firstChunk.length + 1))).rejects.toThrow();
    const differentEnd = await receiver.openFiniteTransfer({
      context, manifest: { ...senderState.manifest, totalChunks: 3 }, recipient,
    });
    await expect(differentEnd.openChunk(1, last)).rejects.toThrow();
  });

  it('rejects a manifest envelope moved across the independent admission or encoded outside the exact OTHER format', async () => {
    const recipient = await node.createFiniteTransferRecipient({ randomBytes: () => fromHex(vector.seed) });
    const sender = await node.startFiniteTransfer({ context, manifest, recipientPublicKeyBase64: recipient.recipientPublicKeyBase64 });
    for (const alternate of [
      { ...context, homeId: 'other-home' },
      { ...context, accountId: 'other-account' },
      { ...context, grantId: 'other-grant' },
      { ...context, direction: 'upload' } as const,
      { ...context, transferId: 'other-transfer' },
    ]) {
      await expect(node.openFiniteTransfer({ context: alternate, manifest: { ...sender.manifest, transferId: alternate.transferId }, recipient })).rejects.toThrow();
    }
    const otherBytes = Buffer.from(sender.manifest.encryptedDataKeyEnvelopeBase64, 'base64');
    otherBytes[0] = 0;
    for (const envelope of [otherBytes.toString('base64'), `${sender.manifest.encryptedDataKeyEnvelopeBase64}\n`]) {
      await expect(node.openFiniteTransfer({ context, manifest: { ...sender.manifest, encryptedDataKeyEnvelopeBase64: envelope }, recipient })).rejects.toThrow();
    }
  });
});
