import { createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import {
  openAesGcmPayloadWebCrypto,
  openSessionDataKeyBundle,
  openSessionDataKeyBundleV0,
  sealAesGcmPayloadWebCrypto,
  sealSessionDataKeyBundleV0,
  sealSessionMessageDataKeyBundle,
} from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import {
  frameSessionDataKeyBundleV0,
  packSessionDataKeyBundle,
  readSessionDataKeyBundleV0,
  serializeSessionDataKeyValue,
} from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { frameContentBytes } from '@happier-dev/protocol/crypto/contentByteCodec';
import { stringifySerializedJsonValue } from '@happier-dev/protocol/crypto/serializedJsonValue';
import {
  decodeBase64,
  decryptLegacyResult,
  decryptResult,
  decryptWithDataKeyResult,
  encodeBase64,
  encryptLegacy,
  encryptSessionMessage,
  encryptWithDataKey,
  encryptWithDerivedNonce,
  getRandomBytes,
} from './encryption';
import {
  openResourceBinaryContent,
  sealResourceBinaryBytes,
  sealResourceBinaryContent,
} from './encryption/resourceBinaryContent';

function referenceEncryptAesGcm(plaintext: Uint8Array, key: Uint8Array, nonce: Uint8Array, version: 0 | 1): Uint8Array {
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return packSessionDataKeyBundle({ nonce, ciphertext: encrypted, authTag: cipher.getAuthTag(), version });
}

function referenceDecryptAesGcmV0(bundle: Uint8Array, key: Uint8Array): Buffer {
  expect(bundle[0]).toBe(0);
  const nonce = bundle.subarray(1, 13);
  const tagOffset = bundle.length - 16;
  const decipher = createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAuthTag(bundle.subarray(tagOffset));
  return Buffer.concat([decipher.update(bundle.subarray(13, tagOffset)), decipher.final()]);
}

describe('W46-B CLI AES-GCM encryption cost contracts and interoperability', () => {
  const key = Uint8Array.from({ length: 32 }, (_, i) => (i * 11 + 5) & 0xff);
  const smallPayload = { role: 'user', content: { type: 'text', text: '跨端 🗝️ hello world' } };
  const largePayload = {
    role: 'agent',
    content: { type: 'output', data: 'repeated output line 1234567890\n'.repeat(80) },
  };

  it('performs zero Uint8Array.prototype.slice copies during decryptWithDataKeyResult (v0 and v1)', () => {
    const v0 = encryptWithDataKey(smallPayload, key);
    const v1Raw = encryptSessionMessage(key, 'dataKey', smallPayload);
    const v1Gzip = encryptSessionMessage(key, 'dataKey', largePayload);

    const sliceSpy = vi.spyOn(Uint8Array.prototype, 'slice');
    try {
      for (let i = 0; i < 50; i++) {
        expect(decryptWithDataKeyResult(v0, key)).toEqual({ status: 'authenticated', value: smallPayload });
        expect(decryptWithDataKeyResult(v1Raw, key)).toEqual({ status: 'authenticated', value: smallPayload });
        expect(decryptWithDataKeyResult(v1Gzip, key)).toEqual({ status: 'authenticated', value: largePayload });
      }
      expect(sliceSpy).toHaveBeenCalledTimes(0);
    } finally {
      sliceSpy.mockRestore();
    }
  });

  it('allocates zero per-call TextEncoder or TextDecoder instances on v0, v1, and legacy hot paths', () => {
    const v0 = encryptWithDataKey(smallPayload, key);
    const v1Raw = encryptSessionMessage(key, 'dataKey', smallPayload);
    const v1Gzip = encryptSessionMessage(key, 'dataKey', largePayload);
    const legacyV0 = encryptLegacy(smallPayload, key);
    const legacyV1 = encryptSessionMessage(key, 'legacy', largePayload);

    const OriginalEncoder = globalThis.TextEncoder;
    const OriginalDecoder = globalThis.TextDecoder;
    let encoderNews = 0;
    let decoderNews = 0;
    globalThis.TextEncoder = class CountingTextEncoder extends OriginalEncoder {
      constructor() { super(); encoderNews++; }
    };
    globalThis.TextDecoder = class CountingTextDecoder extends OriginalDecoder {
      constructor(...args: ConstructorParameters<typeof OriginalDecoder>) { super(...args); decoderNews++; }
    };
    try {
      for (let i = 0; i < 25; i++) {
        encryptWithDataKey(smallPayload, key);
        encryptSessionMessage(key, 'dataKey', smallPayload);
        encryptSessionMessage(key, 'dataKey', largePayload);
        expect(decryptWithDataKeyResult(v0, key)).toEqual({ status: 'authenticated', value: smallPayload });
        expect(decryptWithDataKeyResult(v1Raw, key)).toEqual({ status: 'authenticated', value: smallPayload });
        expect(decryptWithDataKeyResult(v1Gzip, key)).toEqual({ status: 'authenticated', value: largePayload });
        expect(decryptLegacyResult(legacyV0, key)).toEqual({ status: 'authenticated', value: smallPayload });
        expect(decryptLegacyResult(legacyV1, key)).toEqual({ status: 'authenticated', value: largePayload });
      }
      expect(encoderNews).toBe(0);
      expect(decoderNews).toBe(0);
    } finally {
      globalThis.TextEncoder = OriginalEncoder;
      globalThis.TextDecoder = OriginalDecoder;
    }
  });

  it('caches KeyObject per Uint8Array key and immediately invalidates on in-place mutation or zeroization', async () => {
    vi.resetModules();
    const keyImportCalls: number[] = [];
    const cipherKeyIsObject: boolean[] = [];
    const decipherKeyIsObject: boolean[] = [];

    vi.doMock('node:crypto', async (importOriginal) => {
      const actual = await importOriginal<typeof import('node:crypto')>();
      return {
        ...actual,
        createSecretKey: ((...args: Parameters<typeof actual.createSecretKey>) => {
          keyImportCalls.push(1);
          return actual.createSecretKey(...args);
        }) as typeof actual.createSecretKey,
        createCipheriv: ((...args: Parameters<typeof actual.createCipheriv>) => {
          cipherKeyIsObject.push(args[1] instanceof actual.KeyObject);
          return actual.createCipheriv(...args);
        }) as typeof actual.createCipheriv,
        createDecipheriv: ((...args: Parameters<typeof actual.createDecipheriv>) => {
          decipherKeyIsObject.push(args[1] instanceof actual.KeyObject);
          return actual.createDecipheriv(...args);
        }) as typeof actual.createDecipheriv,
      };
    });

    try {
      const mod = await import('./encryption');
      const backing = new Uint8Array(64);
      for (let i = 0; i < 64; i++) backing[i] = (i * 13 + 7) & 0xff;
      const viewKey = backing.subarray(16, 48);

      const sealed = mod.encryptWithDataKey(smallPayload, viewKey);
      for (let i = 0; i < 40; i++) {
        const c = mod.encryptWithDataKey(smallPayload, viewKey);
        expect(mod.decryptWithDataKeyResult(c, viewKey)).toEqual({ status: 'authenticated', value: smallPayload });
      }
      expect(keyImportCalls.length).toBe(1);
      expect(cipherKeyIsObject.length).toBe(41);
      expect(cipherKeyIsObject.every(Boolean)).toBe(true);
      expect(decipherKeyIsObject.length).toBe(40);
      expect(decipherKeyIsObject.every(Boolean)).toBe(true);

      // Mutate backing buffer in-place -> MUST miss cache and reject old ciphertext!
      backing[16] ^= 0x01;
      expect(mod.decryptWithDataKeyResult(sealed, viewKey)).toEqual({ status: 'authentication_failed' });
      expect(keyImportCalls.length).toBe(2);

      // Zeroize key in-place -> MUST miss cache and reject ciphertext encrypted under mutated key!
      const sealedMutated = mod.encryptWithDataKey(smallPayload, viewKey);
      viewKey.fill(0);
      expect(mod.decryptWithDataKeyResult(sealedMutated, viewKey)).toEqual({ status: 'authentication_failed' });
      expect(keyImportCalls.length).toBe(3);
    } finally {
      vi.doUnmock('node:crypto');
      vi.resetModules();
    }
  });

  it('preserves byte-exact interoperability with reference node:crypto and WebCrypto and rejects tampering', async () => {
    const fixedNonce = Uint8Array.from({ length: 12 }, (_, i) => i + 1);
    const serialized = serializeSessionDataKeyValue(smallPayload);
    const refV0 = referenceEncryptAesGcm(Buffer.from(serialized, 'utf8'), key, fixedNonce, 0);
    const actualV0 = encryptWithDerivedNonce(key, 'dataKey', smallPayload, fixedNonce);
    expect(actualV0).toEqual(refV0);
    expect(actualV0.byteOffset).toBe(0);
    expect(actualV0.buffer.byteLength).toBe(actualV0.byteLength);

    // Reference V1 gzip -> new decrypt
    const rawLarge = Buffer.from(stringifySerializedJsonValue(largePayload), 'utf8');
    const framedLarge = frameContentBytes(rawLarge, gzipSync(rawLarge));
    const refV1 = referenceEncryptAesGcm(framedLarge, key, fixedNonce, 1);
    const actualV1 = encryptSessionMessage(key, 'dataKey', largePayload, () => fixedNonce);
    expect(actualV1).toEqual(refV1);
    expect(decryptWithDataKeyResult(refV1, key)).toEqual({ status: 'authenticated', value: largePayload });

    // Cross-adapter WebCrypto <-> Node
    const webV0 = await sealSessionDataKeyBundleV0(smallPayload, key);
    const webV1 = await sealSessionMessageDataKeyBundle(largePayload, key);
    expect(decryptWithDataKeyResult(webV0, key)).toEqual({ status: 'authenticated', value: smallPayload });
    expect(decryptWithDataKeyResult(webV1, key)).toEqual({ status: 'authenticated', value: largePayload });

    const nodeV0 = encryptWithDataKey(smallPayload, key);
    const nodeV1 = encryptSessionMessage(key, 'dataKey', largePayload);
    expect(nodeV0.byteOffset).toBe(0);
    expect(nodeV0.buffer.byteLength).toBe(nodeV0.byteLength);
    expect(referenceDecryptAesGcmV0(nodeV0, key).toString('utf8')).toBe(serialized);
    expect(await openSessionDataKeyBundleV0(nodeV0, key)).toEqual({ status: 'authenticated', value: smallPayload });
    expect(await openSessionDataKeyBundle(nodeV1, key)).toEqual({ status: 'authenticated', value: largePayload });

    // Tamper ciphertext, nonce, authTag, version swap, wrong key, bad key length
    for (const offset of [1, 13, nodeV0.length - 1]) {
      const tampered = nodeV0.slice();
      tampered[offset] ^= 0x80;
      expect(decryptWithDataKeyResult(tampered, key)).toEqual({ status: 'authentication_failed' });
    }
    const wrongKey = key.slice();
    wrongKey[31] ^= 1;
    expect(decryptWithDataKeyResult(nodeV0, wrongKey)).toEqual({ status: 'authentication_failed' });
    expect(decryptWithDataKeyResult(nodeV0, new Uint8Array(16))).toEqual({ status: 'unsupported' });
    expect(decryptWithDataKeyResult(new Uint8Array(28), key)).toEqual({ status: 'unsupported' });

    // Invalid UTF-8 in authenticated v1 raw frame -> invalid_payload
    const invalidUtf8Frame = new Uint8Array([0, 0xff, 0xfe, 0xfd]);
    const invalidUtf8Bundle = referenceEncryptAesGcm(invalidUtf8Frame, key, fixedNonce, 1);
    expect(decryptResult(key, 'dataKey', invalidUtf8Bundle)).toEqual({ status: 'invalid_payload' });

    // getRandomBytes returns dedicated unpooled Uint8Array
    const rnd = getRandomBytes(12);
    expect(rnd).toBeInstanceOf(Uint8Array);
    expect(rnd.byteLength).toBe(12);
    expect(rnd.byteOffset).toBe(0);
    expect(rnd.buffer.byteLength).toBe(12);
    expect(getRandomBytes(0).byteLength).toBe(0);
  });

  it('seals and opens resourceBinaryContent without WebCrypto importKey and stays WebCrypto-interoperable', async () => {
    const payload = Uint8Array.from({ length: 2048 }, (_, i) => (i * 29 + 3) & 0xff);
    const ref = { blobId: 'blob_w46b_test', mime: 'application/octet-stream', sizeBytes: payload.byteLength, sha256: createHash('sha256').update(payload).digest('hex') };
    const importKeySpy = vi.spyOn(globalThis.crypto.subtle, 'importKey');
    try {
      const sealedBytes = await sealResourceBinaryBytes({ mode: 'e2ee', dataKey: key }, payload);
      expect(sealedBytes.byteOffset).toBe(0);
      expect(sealedBytes.buffer.byteLength).toBe(sealedBytes.byteLength);
      const sealedContent = await sealResourceBinaryContent({ mode: 'e2ee', dataKey: key }, payload);
      const opened = await openResourceBinaryContent({ mode: 'e2ee', dataKey: key }, ref, sealedContent);
      expect(opened).toEqual(payload);
      expect(importKeySpy).toHaveBeenCalledTimes(0);

      // Interop with WebCrypto writer & reader
      const webSealed = frameSessionDataKeyBundleV0(await sealAesGcmPayloadWebCrypto(payload, key));
      const openedFromWeb = await openResourceBinaryContent(
        { mode: 'e2ee', dataKey: key },
        ref,
        { t: 'encrypted', c: encodeBase64(webSealed) },
      );
      expect(openedFromWeb).toEqual(payload);

      const parsedNode = readSessionDataKeyBundleV0(sealedBytes);
      expect(parsedNode.status).toBe('ready');
      if (parsedNode.status === 'ready') {
        expect(await openAesGcmPayloadWebCrypto(parsedNode.payload, key)).toEqual(payload);
      }

      // Tamper rejection
      const tamperedBytes = decodeBase64((sealedContent as { t: 'encrypted'; c: string }).c);
      tamperedBytes[tamperedBytes.length - 1] ^= 1;
      await expect(
        openResourceBinaryContent({ mode: 'e2ee', dataKey: key }, ref, { t: 'encrypted', c: encodeBase64(tamperedBytes) }),
      ).rejects.toThrow('resource_binary_content_unavailable');
    } finally {
      importKeySpy.mockRestore();
    }
  });
});
