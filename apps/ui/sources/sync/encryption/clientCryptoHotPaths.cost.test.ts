import { afterEach, describe, expect, it, vi } from 'vitest';
import { Platform } from 'react-native';

import { encodeBase64 } from '@/encryption/base64';
import { decryptAESGCMString } from '@/encryption/aes.web';
import { decodeUTF8, encodeUTF8 } from '@/encryption/text';
import { parseSessionDataKeyValue } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { AccessibleMachineAccessStoredReadV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { MachineKeyBasisStoredReadV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';

import { AES256Encryption } from './encryptor';
import { EncryptionCache } from './encryptionCache';
import { readMachineEncryptionContextInput } from './machineEncryption';
import { createNativeCryptoWorkerBatchQueue } from './nativeCryptoWorker/nativeCryptoWorkerQueue';
import type { DecryptedMessage } from '../domains/state/storageTypes';

afterEach(() => {
    vi.restoreAllMocks();
});

describe('client E2EE decrypt/encrypt & cache hot-loop cost contracts', () => {
    it('reuses one imported WebCrypto key on AES256Encryption V0 encrypts and skips regex copies in shouldDecryptBase64', async () => {
        const originalOs = Platform.OS;
        Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
        try {
            const key = globalThis.crypto.getRandomValues(new Uint8Array(32));
            const key64 = encodeBase64(key, 'base64');
            const cipher = new AES256Encryption(key);

            const importKeySpy = vi.spyOn(globalThis.crypto.subtle, 'importKey');
            const payloads = Array.from({ length: 50 }, (_, i) => ({ idx: i, text: `msg-${i}` }));
            const encrypted = await cipher.encrypt(payloads);

            // Before: 50 crypto.subtle.importKey calls (1 per item) + 50 encodeBase64 + 50 decodeBase64!
            // After: 1 cached WebCrypto key import for the entire AES256Encryption instance.
            expect(importKeySpy).toHaveBeenCalledTimes(1);

            // Verify exact V0 wire parity with both AES256Encryption.decrypt and decryptAESGCMString.
            const decrypted = await cipher.decrypt(encrypted);
            expect(decrypted).toEqual(payloads);
            const rawV0Payload = encodeBase64(encrypted[0]!.subarray(1), 'base64');
            expect(parseSessionDataKeyValue((await decryptAESGCMString(rawV0Payload, key64))!)).toEqual({
                status: 'authenticated',
                value: payloads[0],
            });

            // Base64 threshold check must not allocate regex string copies for ordinary or large payloads.
            const smallBase64s = encrypted.map((bytes) => encodeBase64(bytes, 'base64'));
            const largeBase64 = 'A'.repeat(400_000);
            const whitespaceOnly = ' '.repeat(400_000);
            const replaceSpy = vi.spyOn(String.prototype, 'replace');
            const smallResult = cipher.decryptBase64?.shouldDecryptBase64?.(smallBase64s);
            const largeResult = cipher.decryptBase64?.shouldDecryptBase64?.([largeBase64]);
            const whitespaceResult = cipher.decryptBase64?.shouldDecryptBase64?.([whitespaceOnly]);
            const replaceCallCount = replaceSpy.mock.calls.length;
            replaceSpy.mockRestore();

            expect(smallResult).toBe(false);
            expect(largeResult).toBe(true);
            expect(whitespaceResult).toBe(false);
            expect(replaceCallCount).toBe(0);
        } finally {
            Object.defineProperty(Platform, 'OS', { value: originalOs, configurable: true });
        }
    });

    it('reuses shared TextEncoder/TextDecoder singletons in encodeUTF8 and decodeUTF8', () => {
        // Warm singletons
        const warmed = decodeUTF8(encodeUTF8('warm'));
        expect(warmed).toBe('warm');

        const origEncoder = globalThis.TextEncoder;
        const origDecoder = globalThis.TextDecoder;
        let encoderConstructs = 0;
        let decoderConstructs = 0;
        globalThis.TextEncoder = class extends origEncoder {
            constructor() {
                super();
                encoderConstructs += 1;
            }
        } as typeof TextEncoder;
        globalThis.TextDecoder = class extends origDecoder {
            constructor(...args: ConstructorParameters<typeof origDecoder>) {
                super(...args);
                decoderConstructs += 1;
            }
        } as typeof TextDecoder;
        try {
            for (let i = 0; i < 50; i += 1) {
                const encoded = encodeUTF8(`hello-${i}`);
                expect(decodeUTF8(encoded)).toBe(`hello-${i}`);
            }
            expect(encoderConstructs).toBe(0);
            expect(decoderConstructs).toBe(0);
        } finally {
            globalThis.TextEncoder = origEncoder;
            globalThis.TextDecoder = origDecoder;
        }
    });

    it('clears one session in EncryptionCache in O(session messages) without scanning the entire messageCache or allocating Object.entries', () => {
        const cache = new EncryptionCache({ maxMessageBytes: 32 * 1024 * 1024 });
        const objectEntriesSpy = vi.spyOn(Object, 'entries');

        for (let s = 0; s < 20; s += 1) {
            const sessionId = `session-${s}`;
            for (let m = 0; m < 100; m += 1) {
                const msg: DecryptedMessage = {
                    id: `${sessionId}-m-${m}`,
                    seq: m,
                    localId: null,
                    messageRole: null,
                    createdAt: 1_000 + m,
                    content: { role: 'agent', content: { type: 'text', text: 'payload' } } as never,
                } as DecryptedMessage;
                cache.setCachedMessage(msg.id, msg, 'fp', sessionId);
            }
        }
        expect(objectEntriesSpy).toHaveBeenCalledTimes(0);

        const mapEntriesSpy = vi.spyOn(Map.prototype, 'entries');
        for (let i = 0; i < 50; i += 1) {
            cache.clearSessionCache(`nonexistent-${i}`);
        }
        cache.clearSessionCache('session-0');
        expect(mapEntriesSpy).toHaveBeenCalledTimes(0);
        expect(cache.getStats().messages).toBe(1_900);
        expect(cache.getCachedMessage('session-0-m-0', 'fp', 'session-0')).toBeNull();
        expect(cache.getCachedMessage('session-1-m-0', 'fp', 'session-1')).not.toBeNull();
    });

    it('skips Zod safeParse in readMachineEncryptionContextInput when keyBasis and access are omitted', () => {
        const basisSpy = vi.spyOn(MachineKeyBasisStoredReadV1Schema, 'safeParse');
        const accessSpy = vi.spyOn(AccessibleMachineAccessStoredReadV1Schema, 'safeParse');

        for (let i = 0; i < 200; i += 1) {
            const result = readMachineEncryptionContextInput(
                { dataEncryptionKey: `dek-${i}` },
                'viewer-1',
            );
            expect(result.dataEncryptionKey).toBe(`dek-${i}`);
            expect(result.expectedDataEncryptionKey).toBe(`dek-${i}`);
        }

        expect(basisSpy).toHaveBeenCalledTimes(0);
        expect(accessSpy).toHaveBeenCalledTimes(0);
    });

    it('drains queued native crypto batches in O(1) without Array.prototype.splice shifts', async () => {
        const spliceSpy = vi.spyOn(Array.prototype, 'splice');
        const dispatched: number[][] = [];
        const queue = createNativeCryptoWorkerBatchQueue<number, number>({
            maxBatchSize: 8,
            dispatch: async (items) => {
                dispatched.push([...items]);
                return items.map((x) => x * 2);
            },
        });

        const promises = Array.from({ length: 200 }, (_, i) => queue.enqueue(i));
        const results = await Promise.all(promises);

        expect(results).toEqual(Array.from({ length: 200 }, (_, i) => i * 2));
        expect(dispatched).toHaveLength(25);
        expect(queue.getQueueDepth()).toBe(0);
        expect(spliceSpy).toHaveBeenCalledTimes(0);
    });
});
