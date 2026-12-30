import { describe, expect, it } from 'vitest';

import { sha512 } from '@noble/hashes/sha2.js';
import tweetnacl from 'tweetnacl';

import { openBoxBundle } from './boxBundle.js';
import { ENCRYPTED_DATA_KEY_SELF_TAG } from './encryptedDataKeyEnvelopeFormatV1.js';
import xWingVectors from './fixtures/xWingDraft11Vectors.json';
import { createXWingDraft11Recipient, loadXWingDraft11 } from './xWingDraft11.js';
import { CRYPTO_GOLDEN_VECTORS } from './cryptoGoldenVectors.js';
import {
  ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES,
  openEncryptedDataKeyEnvelopeV1,
  parseEncryptedDataKeyEnvelopeV1,
  sealEncryptedDataKeyEnvelopeV1,
} from './encryptedDataKeyEnvelopeV1.js';

function bytesFromHex(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g)?.map((pair) => Number.parseInt(pair, 16)) ?? []);
}

function deterministicRandomBytesFactory(): (length: number) => Uint8Array {
  let counter = 1;
  return (length: number) => {
    const out = new Uint8Array(length);
    for (let i = 0; i < length; i++) {
      out[i] = counter & 0xff;
      counter++;
    }
    return out;
  };
}

describe('encryptedDataKeyEnvelopeV1', () => {
  it('refuses a legacy envelope without its purpose', () => {
    const recipientSecretKey = new Uint8Array(32).fill(9);
    const recipientPublicKey = tweetnacl.box.keyPair.fromSecretKey(recipientSecretKey).publicKey;
    const input = {
      suite: 'legacy',
      dataKey: new Uint8Array(32).fill(4),
      recipientPublicKey,
      randomBytes: deterministicRandomBytesFactory(),
    };
    expect(() => Reflect.apply(sealEncryptedDataKeyEnvelopeV1, undefined, [input])).toThrow(TypeError);
  });

  it('refuses to create an envelope without its suite', () => {
    const recipientSecretKey = new Uint8Array(32).fill(9);
    const recipientPublicKey = tweetnacl.box.keyPair.fromSecretKey(recipientSecretKey).publicKey;
    // JavaScript callers can cross the runtime boundary without the typed write contract.
    const input = {
      purpose: 'session',
      dataKey: new Uint8Array(32).fill(4),
      recipientPublicKey,
      randomBytes: deterministicRandomBytesFactory(),
    };
    expect(() => Reflect.apply(sealEncryptedDataKeyEnvelopeV1, undefined, [input])).toThrow(TypeError);
  });

  it('parses the exact envelope shape emitted for a 32-byte data key', () => {
    const recipientSecretKey = new Uint8Array(32).fill(9);
    const recipientPublicKey = tweetnacl.box.keyPair.fromSecretKey(recipientSecretKey).publicKey;
    const envelope = sealEncryptedDataKeyEnvelopeV1({
      purpose: 'session',
      suite: 'legacy',
      dataKey: new Uint8Array(32).fill(4),
      recipientPublicKey,
      randomBytes: deterministicRandomBytesFactory(),
    });

    const parsed = parseEncryptedDataKeyEnvelopeV1(envelope);

    expect(envelope).toHaveLength(ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES);
    expect(parsed?.encryptedDataKey).toEqual(envelope);
    expect(parsed?.encryptedDataKey).not.toBe(envelope);
  });

  it('rejects unsupported versions and non-conforming envelope lengths', () => {
    const validLengthEnvelope = new Uint8Array(ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES);
    const unsupportedVersion = new Uint8Array(validLengthEnvelope);
    unsupportedVersion[0] = 1;

    expect(parseEncryptedDataKeyEnvelopeV1(unsupportedVersion)).toBeNull();
    expect(parseEncryptedDataKeyEnvelopeV1(validLengthEnvelope.slice(0, -1))).toBeNull();
    expect(parseEncryptedDataKeyEnvelopeV1(
      new Uint8Array(ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES + 1),
    )).toBeNull();
  });

  it('seals and opens a v1 envelope with recipient secret key', () => {
    const recipientSecretKey = new Uint8Array(32).fill(9);
    const recipientPublicKey = tweetnacl.box.keyPair.fromSecretKey(recipientSecretKey).publicKey;
    const dataKey = new Uint8Array(32).fill(4);

    const envelope = sealEncryptedDataKeyEnvelopeV1({
      purpose: 'session',
      suite: 'legacy',
      dataKey,
      recipientPublicKey,
      randomBytes: deterministicRandomBytesFactory(),
    });

    const opened = openEncryptedDataKeyEnvelopeV1({
      envelope,
      recipientSecretKeyOrSeed: recipientSecretKey,
    });

    expect(opened).not.toBeNull();
    expect(Array.from(opened!)).toEqual(Array.from(dataKey));
  });

  it('returns null when the envelope is opened by a different recipient', () => {
    const recipientSecretKey = new Uint8Array(32).fill(9);
    const recipientPublicKey = tweetnacl.box.keyPair.fromSecretKey(recipientSecretKey).publicKey;
    const envelope = sealEncryptedDataKeyEnvelopeV1({
      purpose: 'session',
      suite: 'legacy',
      dataKey: new Uint8Array(32).fill(4),
      recipientPublicKey,
      randomBytes: deterministicRandomBytesFactory(),
    });

    expect(openEncryptedDataKeyEnvelopeV1({
      envelope,
      recipientSecretKeyOrSeed: new Uint8Array(32).fill(10),
    })).toBeNull();
  });

  it('opens a v1 envelope when recipient secret key is provided as a seed (CLI compat)', () => {
    const seed = new Uint8Array(32).fill(11);
    const compatSecretKey = sha512(seed).slice(0, 32);
    const recipientPublicKey = tweetnacl.box.keyPair.fromSecretKey(compatSecretKey).publicKey;
    const dataKey = new Uint8Array(32).fill(1);

    const envelope = sealEncryptedDataKeyEnvelopeV1({
      purpose: 'session',
      suite: 'legacy',
      dataKey,
      recipientPublicKey,
      randomBytes: deterministicRandomBytesFactory(),
    });

    const opened = openEncryptedDataKeyEnvelopeV1({
      envelope,
      recipientSecretKeyOrSeed: seed,
    });

    expect(opened).not.toBeNull();
    expect(Array.from(opened!)).toEqual(Array.from(dataKey));
  });

  it('returns null when envelope version byte is unsupported', () => {
    const recipientSecretKey = new Uint8Array(32).fill(9);
    const recipientPublicKey = tweetnacl.box.keyPair.fromSecretKey(recipientSecretKey).publicKey;
    const dataKey = new Uint8Array(32).fill(4);

    const envelope = sealEncryptedDataKeyEnvelopeV1({
      purpose: 'session',
      suite: 'legacy',
      dataKey,
      recipientPublicKey,
      randomBytes: deterministicRandomBytesFactory(),
    });
    const mutated = new Uint8Array(envelope);
    mutated[0] = 99;

    expect(openEncryptedDataKeyEnvelopeV1({ envelope: mutated, recipientSecretKeyOrSeed: recipientSecretKey })).toBeNull();
  });

  it('returns null (and does not throw) when envelope is malformed', () => {
    const seed = new Uint8Array(32).fill(1);
    expect(openEncryptedDataKeyEnvelopeV1({ envelope: new Uint8Array([0, 1, 2]), recipientSecretKeyOrSeed: seed })).toBeNull();
  });

  it('opens the independent fixed 105-byte vector to its exact 32-byte data key', () => {
    const vector = CRYPTO_GOLDEN_VECTORS.encryptedDataKeyEnvelopeV1.directSecretKey;
    const envelope = bytesFromHex(vector.envelope.hex);

    const opened = openEncryptedDataKeyEnvelopeV1({
      envelope,
      recipientSecretKeyOrSeed: bytesFromHex(vector.recipientSecretKeyOrSeed.hex),
    });

    expect(envelope).toHaveLength(ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES);
    expect(opened).toHaveLength(32);
    expect(Buffer.from(opened!).toString('hex')).toBe(vector.dataKey.hex);
  });

  it('rejects cryptographically valid envelopes that wrap a 31- or 33-byte key', () => {
    for (const vector of [
      CRYPTO_GOLDEN_VECTORS.encryptedDataKeyEnvelopeV1.undersizedDataKeyEnvelope,
      CRYPTO_GOLDEN_VECTORS.encryptedDataKeyEnvelopeV1.oversizedDataKeyEnvelope,
    ]) {
      const envelope = bytesFromHex(vector.envelope.hex);
      const recipientSecretKeyOrSeed = bytesFromHex(vector.recipientSecretKeyOrSeed.hex);

      // The variable-length primitive still opens these bundles, so only the
      // fixed data-key contract can reject them.
      const openedBundle = openBoxBundle({
        bundle: envelope.slice(1),
        recipientSecretKeyOrSeed,
      });
      expect(openedBundle).not.toBeNull();
      expect(Buffer.from(openedBundle!).toString('hex')).toBe(vector.dataKey.hex);

      expect(envelope.length).not.toBe(ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES);
      expect(openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed })).toBeNull();
      expect(parseEncryptedDataKeyEnvelopeV1(envelope)).toBeNull();
    }
  });

  it('refuses to seal a data key that is not exactly 32 bytes', () => {
    const recipientSecretKey = new Uint8Array(32).fill(9);
    const recipientPublicKey = tweetnacl.box.keyPair.fromSecretKey(recipientSecretKey).publicKey;

    for (const length of [31, 33]) {
      expect(() => sealEncryptedDataKeyEnvelopeV1({
        purpose: 'session',
        suite: 'legacy',
        dataKey: new Uint8Array(length).fill(4),
        recipientPublicKey,
        randomBytes: deterministicRandomBytesFactory(),
      })).toThrow(/data key length/i);
    }
  });
});

describe('post-quantum fixed data key envelope', () => {
  const root = bytesFromHex('d73e3d7f874f0386583e2f9f8b2c7e447ebe5a07c54d233fac32e68381ffb7da');
  const dek = Uint8Array.from({ length: 32 }, (_, index) => index);
  // Independently computed with HMAC-SHA-512 and libsodium crypto_secretbox_easy.
  const selfEnvelope = bytesFromHex(
    '01000102030405060708090a0b0c0d0e0f1011121314151617d1b30d40fd322c905d615304993c52d4712aa2049846a19521a4f2637d8f77f01fa13c41bbf9398d6861212bcd8f34bc',
  );

  it('distinguishes canonical SELF from the same bytes with a different tag or length', () => {
    expect(parseEncryptedDataKeyEnvelopeV1(selfEnvelope)?.tag).toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
    const changedTag = selfEnvelope.slice();
    changedTag[0] = 2;
    expect(parseEncryptedDataKeyEnvelopeV1(changedTag)).toBeNull();
    expect(parseEncryptedDataKeyEnvelopeV1(selfEnvelope.subarray(0, -1))).toBeNull();
  });

  it('opens a library item key only for its item ID', () => {
    const envelope = sealEncryptedDataKeyEnvelopeV1({
      suite: 'self', purpose: 'library-item', artifactId: 'item-b', contentRoot: root, dataKey: dek,
      randomBytes: (length) => Uint8Array.from({ length }, (_, index) => index),
    });
    expect(openEncryptedDataKeyEnvelopeV1({ envelope, purpose: 'library-item', artifactId: 'item-b', contentRoot: root })).toEqual(dek);
    expect(openEncryptedDataKeyEnvelopeV1({ envelope, purpose: 'library-item', artifactId: 'item-a', contentRoot: root })).toBeNull();
  });

  it('matches the independent SELF vector and requires the admitted purpose and root', () => {
    expect(sealEncryptedDataKeyEnvelopeV1({
      suite: 'self',
      dataKey: dek,
      purpose: 'machine',
      contentRoot: root,
      randomBytes: (length) => Uint8Array.from({ length }, (_, index) => index),
    })).toEqual(selfEnvelope);

    expect(openEncryptedDataKeyEnvelopeV1({ envelope: selfEnvelope, purpose: 'machine', contentRoot: root })).toEqual(dek);
    expect(openEncryptedDataKeyEnvelopeV1({ envelope: selfEnvelope, purpose: 'session', contentRoot: root })).toBeNull();
    expect(openEncryptedDataKeyEnvelopeV1({
      envelope: selfEnvelope,
      recipientSecretKeyOrSeed: root,
    })).toBeNull();
  });
});


describe('shared fixed OTHER vectors', () => {
  it.each(xWingVectors.fixedEnvelopes)('seals and opens the independent $purpose envelope', async (vector) => {
    const purpose = vector.purpose === 'machine' ? 'machine' : 'session';
    expect(purpose).toBe(vector.purpose);
    const kemVector = xWingVectors.kem[vector.kemVector];
    const kem = await loadXWingDraft11();
    const recipient = await createXWingDraft11Recipient(bytesFromHex(kemVector.seed));
    const wrongRecipient = await createXWingDraft11Recipient(bytesFromHex(xWingVectors.kem[1].seed));
    const dataKey = bytesFromHex(vector.dataKey);
    const envelope = bytesFromHex(`02${kemVector.ct}${vector.secretbox}`);
    const sealed = sealEncryptedDataKeyEnvelopeV1({
      suite: 'other', dataKey, recipientPublicKey: recipient.publicKey, purpose, kem,
      randomBytes: () => bytesFromHex(kemVector.eseed),
    });
    expect(sealed).toEqual(envelope);
    const open = (bytes: Uint8Array) => openEncryptedDataKeyEnvelopeV1({ envelope: bytes, purpose, recipient, kem });
    expect(open(sealed)).toEqual(dataKey);
    expect(open(sealed.subarray(0, -1))).toBeNull();
    expect(open(Uint8Array.from([...sealed, 0]))).toBeNull();
    const wrongSuite = sealed.slice();
    wrongSuite[0] = 1;
    expect(open(wrongSuite)).toBeNull();
    const tampered = sealed.slice();
    tampered[tampered.length - 1] ^= 1;
    expect(open(tampered)).toBeNull();
    expect(openEncryptedDataKeyEnvelopeV1({ envelope: sealed, purpose, recipient: wrongRecipient, kem })).toBeNull();
    expect(openEncryptedDataKeyEnvelopeV1({ envelope: sealed, purpose: 'artifact', recipient, kem })).toBeNull();
  });
});
