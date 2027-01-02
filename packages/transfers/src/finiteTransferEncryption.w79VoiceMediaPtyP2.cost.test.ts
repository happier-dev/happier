import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCipheriv, createDecipheriv } from 'node:crypto';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';

import { createFiniteTransferEncryption } from './finiteTransferEncryption.js';

function deterministicRandomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) out[i] = (i * 31 + 7) & 0xff;
  return out;
}

function sealAes256GcmBytes(params: Readonly<{ key: Uint8Array; nonce: Uint8Array; aad: Uint8Array; plaintext: Uint8Array }>): Uint8Array {
  const cipher = createCipheriv('aes-256-gcm', params.key, params.nonce);
  cipher.setAAD(params.aad);
  const enc = cipher.update(params.plaintext);
  const fin = cipher.final();
  const tag = cipher.getAuthTag();
  return Buffer.concat([enc, fin, tag]);
}

function openAes256GcmBytes(params: Readonly<{ key: Uint8Array; nonce: Uint8Array; aad: Uint8Array; ciphertext: Uint8Array }>): Uint8Array {
  const body = params.ciphertext.subarray(0, params.ciphertext.length - 16);
  const tag = params.ciphertext.subarray(params.ciphertext.length - 16);
  const decipher = createDecipheriv('aes-256-gcm', params.key, params.nonce);
  decipher.setAAD(params.aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('W79 Flow #27 finiteTransferEncryption per-chunk AAD cost contract', () => {
  it('precomputes constant canonical JSON AAD segments once per transfer with 0 per-chunk JSON.stringify calls and byte-exact AAD parity', async () => {
    const observedAads: Uint8Array[] = [];
    const encryption = createFiniteTransferEncryption({
      randomBytes: deterministicRandomBytes,
      sealAes256GcmBytes: (params) => {
        observedAads.push(params.aad);
        return sealAes256GcmBytes(params);
      },
      openAes256GcmBytes,
    });

    const recipient = await encryption.createFiniteTransferRecipient();
    const context = {
      homeId: 'home-"quoted"\\slash',
      accountId: 'acct-αβγ-1',
      transferId: 'tx-w79-cost-1',
      grantId: 'grant-1',
      direction: 'upload' as const,
    };
    const totalChunks = 32;
    const payload = new Uint8Array(128).fill(0x42);

    const started = await encryption.startFiniteTransfer({
      context,
      manifest: { transferId: context.transferId, totalChunks, sizeBytes: totalChunks * payload.length },
      recipientPublicKeyBase64: recipient.recipientPublicKeyBase64,
    });
    const opened = await encryption.openFiniteTransfer({
      context,
      manifest: started.manifest,
      recipient,
    });

    const stringifySpy = vi.spyOn(JSON, 'stringify');
    const sealed: string[] = [];
    for (let seq = 0; seq < totalChunks; seq += 1) {
      sealed.push(await started.sealChunk(seq, payload));
    }
    for (let seq = 0; seq < totalChunks; seq += 1) {
      const dec = await opened.openChunk(seq, sealed[seq]!);
      expect(new Uint8Array(dec.buffer, dec.byteOffset, dec.byteLength)).toEqual(payload);
    }

    // Cost contract: sealing + opening 32 chunks must perform 0 JSON.stringify calls in the per-chunk hot loop.
    expect(stringifySpy).toHaveBeenCalledTimes(0);

    // Byte-exact interoperability contract against canonical JSON reference.
    const decoder = new TextDecoder();
    for (let seq = 0; seq < totalChunks; seq += 1) {
      const expected = createCanonicalJsonSigningInput({
        ...context,
        v: 1,
        sequence: seq,
        final: seq === totalChunks - 1,
      });
      expect(decoder.decode(observedAads[seq]!)).toBe(expected);
    }
  });
});

it.each(['default', 'platform'] as const)('opens each finite chunk with the %s decoder after one alphabet scan', async (decoder) => {
  const decodeChunkBase64 = vi.fn((base64: string) => Buffer.from(base64, 'base64'));
  const encryption = createFiniteTransferEncryption({
    randomBytes: deterministicRandomBytes, sealAes256GcmBytes, openAes256GcmBytes,
    decodeChunkBase64: decoder === 'platform' ? decodeChunkBase64 : undefined,
  });
  const recipient = await encryption.createFiniteTransferRecipient();
  const context = {
    homeId: 'home', accountId: 'requester', transferId: 'finite-canonical', grantId: 'grant', direction: 'upload' as const,
  };
  const plaintext = new Uint8Array(16_385).fill(0x42);
  const totalChunks = 3;
  const sender = await encryption.startFiniteTransfer({
    context, manifest: { transferId: context.transferId, totalChunks, sizeBytes: totalChunks * plaintext.length },
    recipientPublicKeyBase64: recipient.recipientPublicKeyBase64,
  });
  const receiver = await encryption.openFiniteTransfer({ context, manifest: sender.manifest, recipient });
  const frames = await Promise.all(Array.from({ length: totalChunks }, (_, sequence) => sender.sealChunk(sequence, plaintext)));
  const scan = vi.spyOn(RegExp.prototype, 'exec');
  let opened: Uint8Array[];
  let scannedFrames: string[];
  try {
    opened = await Promise.all(frames.map((frame, sequence) => receiver.openChunk(sequence, frame)));
    scannedFrames = scan.mock.calls.map(([input]) => input).filter(input => frames.includes(input));
  } finally { scan.mockRestore(); }
  for (const bytes of opened) expect(Buffer.from(bytes)).toEqual(Buffer.from(plaintext));

  const frame = frames[0]!;
  expect(frame.endsWith('==')).toBe(true);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const last = alphabet.indexOf(frame[frame.length - 3]!);
  const noncanonical = `${frame.slice(0, -3)}${alphabet[last | 1]}==`;
  expect(Buffer.from(noncanonical, 'base64')).toEqual(Buffer.from(frame, 'base64'));
  await expect(receiver.openChunk(0, noncanonical)).rejects.toThrow('Invalid finite transfer encoding');
  await expect(receiver.openChunk(0, 'AAAA')).rejects.toThrow('Invalid finite transfer encoding');
  await expect(receiver.openChunk(0, 'A'.repeat(2 * frame.length * 64))).rejects.toThrow('Invalid finite transfer encoding');
  expect(scannedFrames).toEqual(frames);
  expect(decodeChunkBase64).toHaveBeenCalledTimes(decoder === 'platform' ? frames.length : 0);
  expect(decodeChunkBase64.mock.calls.every(([value], index) => value === frames[index])).toBe(true);
});
