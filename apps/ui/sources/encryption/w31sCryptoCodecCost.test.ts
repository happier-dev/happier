import { createHmac, webcrypto } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    decodeBase64StoredJsonContentEnvelope,
    encodeBase64StoredJsonContentEnvelope,
} from '@/sync/encryption/base64StoredJsonContent';
import {
    estimateCryptoWorkerBase64BridgeBytes,
    estimateCryptoWorkerBatchBridgeBytes,
    estimateCryptoWorkerRawBatchBridgeBytes,
} from '@/sync/encryption/nativeCryptoWorker/nativeCryptoWorkerBridgePayload';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';

function referenceStableJsonStringify(value: unknown): string {
    const seen = new WeakSet<object>();
    const format = (input: unknown): string => {
        if (input === null || input === undefined) return 'null';
        if (typeof input === 'string') return JSON.stringify(input);
        if (typeof input === 'number') return Number.isFinite(input) ? String(input) : 'null';
        if (typeof input === 'boolean') return input ? 'true' : 'false';
        if (Array.isArray(input)) return `[${input.map((v) => format(v)).join(',')}]`;
        if (typeof input === 'object') {
            const obj = input as Record<string, unknown>;
            if (seen.has(obj)) return JSON.stringify('[Circular]');
            seen.add(obj);
            const keys = Object.keys(obj).sort();
            const out = `{${keys.map((k) => `${JSON.stringify(k)}:${format(obj[k])}`).join(',')}}`;
            seen.delete(obj);
            return out;
        }
        return 'null';
    };
    return format(value);
}

describe('W31-S UI crypto/digest/codec cost contracts & byte-equality', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        vi.resetModules();
    });

    describe('platform/hmacSha512', () => {
        it('matches Node crypto.createHmac("sha512") byte-for-byte across key/payload sizes and caches WebCrypto CryptoKey', async () => {
            const importKeySpy = vi.spyOn(webcrypto.subtle, 'importKey');
            const signSpy = vi.spyOn(webcrypto.subtle, 'sign');
            const expoDigestSpy = vi.fn(async (_algo: string, data: Uint8Array) => {
                const out = await webcrypto.subtle.digest('SHA-512', new Uint8Array(data));
                return out;
            });

            vi.stubGlobal('crypto', webcrypto);
            vi.doMock('react-native', () => ({ Platform: { OS: 'web' } }));
            vi.doMock('expo-crypto', () => ({
                CryptoDigestAlgorithm: { SHA256: 'SHA-256', SHA512: 'SHA-512' },
                digest: expoDigestSpy,
            }));

            const { hmacSha512 } = await import('../platform/hmacSha512');

            const keyBacking = new Uint8Array(64);
            for (let i = 0; i < keyBacking.length; i += 1) keyBacking[i] = (i * 17 + 3) & 0xff;
            const dataBacking = new Uint8Array(256);
            for (let i = 0; i < dataBacking.length; i += 1) dataBacking[i] = (i * 31 + 7) & 0xff;

            const vectors: Array<{ name: string; key: Uint8Array; data: Uint8Array }> = [
                { name: 'empty key', key: new Uint8Array(0), data: new Uint8Array([1, 2, 3]) },
                { name: 'short key', key: new Uint8Array([1, 2, 3]), data: new Uint8Array(0) },
                { name: '32B key', key: keyBacking.subarray(5, 37), data: dataBacking.subarray(9, 109) },
                { name: '128B block key', key: new Uint8Array(128).fill(0x5a), data: new TextEncoder().encode('block-size-key') },
                { name: '200B >block key', key: new Uint8Array(200).map((_, i) => i & 0xff), data: new Uint8Array(4096).map((_, i) => (i * 13) & 0xff) },
            ];

            for (const vector of vectors) {
                const actual = await hmacSha512(vector.key, vector.data);
                const expected = new Uint8Array(createHmac('sha512', vector.key).update(vector.data).digest());
                expect(actual, vector.name).toEqual(expected);
            }

            // Cost contract: 20 calls with the same non-empty key reuse 1 imported CryptoKey and 0 ExpoCrypto.digest calls.
            importKeySpy.mockClear();
            signSpy.mockClear();
            expoDigestSpy.mockClear();

            const repeatedKey = new Uint8Array(32).fill(0x42);
            const payload = new TextEncoder().encode('repeated-key-derivation-step');
            const expectedRepeated = new Uint8Array(createHmac('sha512', repeatedKey).update(payload).digest());

            for (let i = 0; i < 20; i += 1) {
                const out = await hmacSha512(repeatedKey, payload);
                expect(out).toEqual(expectedRepeated);
            }

            expect(importKeySpy).toHaveBeenCalledTimes(1);
            expect(signSpy).toHaveBeenCalledTimes(20);
            expect(expoDigestSpy).toHaveBeenCalledTimes(0);
        });

        it('matches Node HMAC-SHA512 byte-for-byte on the native/digest fallback path', async () => {
            const expoDigestSpy = vi.fn(async (_algo: string, data: Uint8Array) => {
                const out = await webcrypto.subtle.digest('SHA-512', new Uint8Array(data));
                return out;
            });

            vi.doMock('react-native', () => ({ Platform: { OS: 'ios' } }));
            vi.doMock('expo-crypto', () => ({
                CryptoDigestAlgorithm: { SHA256: 'SHA-256', SHA512: 'SHA-512' },
                digest: expoDigestSpy,
            }));

            const { hmacSha512 } = await import('../platform/hmacSha512');

            const cases = [
                { key: new Uint8Array(0), data: new Uint8Array([9, 8, 7]) },
                { key: new Uint8Array(32).map((_, i) => i), data: new TextEncoder().encode('native-hmac-check') },
                { key: new Uint8Array(160).map((_, i) => (i * 7) & 0xff), data: new Uint8Array([0, 255, 128]) },
            ];
            for (const c of cases) {
                const actual = await hmacSha512(c.key, c.data);
                const expected = new Uint8Array(createHmac('sha512', c.key).update(c.data).digest());
                expect(actual).toEqual(expected);
            }
        });
    });

    describe('sync/encryption/base64StoredJsonContent', () => {
        it('preserves exact roundtrip and envelope decoding semantics including BOM/whitespace/malformed inputs', () => {
            const plain = { t: 'plain' as const, v: { title: 'Héllo 🌍', count: 42, nested: [1, true, null] } };
            const encrypted = { t: 'encrypted' as const, c: 'YWJjZGVm' };

            const encodedPlain = encodeBase64StoredJsonContentEnvelope(plain);
            const encodedEncrypted = encodeBase64StoredJsonContentEnvelope(encrypted);

            expect(encodedPlain).toBe(Buffer.from(JSON.stringify(plain), 'utf8').toString('base64'));
            expect(encodedEncrypted).toBe(Buffer.from(JSON.stringify(encrypted), 'utf8').toString('base64'));
            expect(decodeBase64StoredJsonContentEnvelope(encodedPlain)).toEqual(plain);
            expect(decodeBase64StoredJsonContentEnvelope(encodedEncrypted)).toEqual(encrypted);

            // Whitespace-padded and UTF-8 BOM-prefixed JSON envelopes must still decode identically.
            const whitespaceB64 = Buffer.from(`  \n\t${JSON.stringify(plain)} `, 'utf8').toString('base64');
            expect(decodeBase64StoredJsonContentEnvelope(whitespaceB64)).toEqual(plain);

            const bomBytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(plain), 'utf8')]);
            expect(decodeBase64StoredJsonContentEnvelope(bomBytes.toString('base64'))).toEqual(plain);

            // Non-object JSON and invalid envelopes must still return null.
            expect(decodeBase64StoredJsonContentEnvelope(Buffer.from('[1,2,3]', 'utf8').toString('base64'))).toBeNull();
            expect(decodeBase64StoredJsonContentEnvelope(Buffer.from('"hello"', 'utf8').toString('base64'))).toBeNull();
            expect(decodeBase64StoredJsonContentEnvelope(Buffer.from('{"t":"other"}', 'utf8').toString('base64'))).toBeNull();
            expect(decodeBase64StoredJsonContentEnvelope('')).toBeNull();
        });

        it('hoists TextEncoder/TextDecoder and skips decode + JSON.parse on E2EE binary ciphertexts', () => {
            const OrigTextEncoder = globalThis.TextEncoder;
            const OrigTextDecoder = globalThis.TextDecoder;
            let encoderConstructs = 0;
            let decoderConstructs = 0;
            vi.stubGlobal('TextEncoder', class CountingTextEncoder extends OrigTextEncoder {
                constructor() {
                    super();
                    encoderConstructs += 1;
                }
            });
            vi.stubGlobal('TextDecoder', class CountingTextDecoder extends OrigTextDecoder {
                constructor(...args: ConstructorParameters<typeof OrigTextDecoder>) {
                    super(...args);
                    decoderConstructs += 1;
                }
            });
            const decodeSpy = vi.spyOn(OrigTextDecoder.prototype, 'decode');
            const jsonParseSpy = vi.spyOn(JSON, 'parse');

            const plain = { t: 'plain' as const, v: { ok: true } };
            for (let i = 0; i < 50; i += 1) {
                encodeBase64StoredJsonContentEnvelope(plain);
            }
            expect(encoderConstructs).toBe(0);

            // 50 realistic E2EE ciphertexts whose first byte is not '{' / JSON whitespace / BOM.
            const ciphertexts = Array.from({ length: 50 }, (_, idx) => {
                const bytes = new Uint8Array(96);
                bytes[0] = ((idx % 200) + 1) === 0x7b ? 0x7c : ((idx % 200) + 1);
                if (bytes[0] === 0x20 || bytes[0] === 0x09 || bytes[0] === 0x0a || bytes[0] === 0x0d || bytes[0] === 0xef) {
                    bytes[0] = 0x01;
                }
                for (let j = 1; j < bytes.length; j += 1) bytes[j] = (idx * 17 + j * 31) & 0xff;
                return Buffer.from(bytes).toString('base64');
            });

            for (const ct of ciphertexts) {
                expect(decodeBase64StoredJsonContentEnvelope(ct)).toBeNull();
            }

            expect(decoderConstructs).toBe(0);
            expect(decodeSpy).toHaveBeenCalledTimes(0);
            expect(jsonParseSpy).toHaveBeenCalledTimes(0);
        });
    });

    describe('utils/json/stableJsonStringify', () => {
        it('matches the reference serializer byte-for-byte across edge cases and eliminates per-call WeakSet/map/sort overhead', () => {
            const cyclic: Record<string, unknown> = { z: 1, a: [true, false, null, undefined, Number.NaN, Number.POSITIVE_INFINITY, 'hi\n"q"'] };
            cyclic.self = cyclic;
            const shared = { b: 2, a: 1 };
            const samples: unknown[] = [
                null,
                undefined,
                true,
                false,
                0,
                -0,
                42.5,
                Number.NaN,
                Number.POSITIVE_INFINITY,
                'hello\u0000"world"\\',
                [],
                [1, 'two', null, undefined, () => {}, Symbol('x')],
                {},
                { a: 1 },
                { c: 3, a: 1, b: 2 },
                { x: shared, y: shared, fn: () => {}, sym: Symbol('s') },
                cyclic,
            ];

            for (const sample of samples) {
                expect(stableJsonStringify(sample)).toBe(referenceStableJsonStringify(sample));
            }

            const OrigWeakSet = globalThis.WeakSet;
            let weakSetConstructs = 0;
            vi.stubGlobal('WeakSet', class CountingWeakSet<T extends WeakKey> extends OrigWeakSet<T> {
                constructor(values?: readonly T[] | null) {
                    super(values ?? undefined);
                    weakSetConstructs += 1;
                }
            });
            const mapSpy = vi.spyOn(Array.prototype, 'map');
            const sortSpy = vi.spyOn(Array.prototype, 'sort');

            const primitiveArray = [1, 2, 'three', true, null];
            for (let i = 0; i < 50; i += 1) {
                expect(stableJsonStringify('simple-key')).toBe('"simple-key"');
                expect(stableJsonStringify(primitiveArray)).toBe('[1,2,"three",true,null]');
            }
            expect(weakSetConstructs).toBe(0);
            expect(mapSpy).toHaveBeenCalledTimes(0);

            const sortedObj = { alpha: 1, beta: 'two', gamma: [1, 2, 3], zeta: { a: true, b: false } };
            for (let i = 0; i < 50; i += 1) {
                expect(stableJsonStringify(sortedObj)).toBe('{"alpha":1,"beta":"two","gamma":[1,2,3],"zeta":{"a":true,"b":false}}');
            }
            expect(mapSpy).toHaveBeenCalledTimes(0);
            expect(sortSpy).toHaveBeenCalledTimes(0);
        });
    });

    describe('sync/encryption/nativeCryptoWorker/nativeCryptoWorkerBridgePayload', () => {
        it('estimates lenient non-canonical base64 byte lengths identically with zero regex String.prototype.replace passes', () => {
            const samples = [
                { value: '', expectedDecoded: 0 },
                { value: 'A', expectedDecoded: 0 },
                { value: 'AA', expectedDecoded: 1 },
                { value: 'AAE', expectedDecoded: 2 },
                { value: 'AAEC', expectedDecoded: 3 },
                { value: ' A A E \n', expectedDecoded: 2 },
                { value: 'not-base64 ***', expectedDecoded: 6 },
                { value: '@@@', expectedDecoded: 0 },
                { value: ` ${'AAEC'.repeat(300)}\n\t `, expectedDecoded: 900 },
            ];

            const replaceSpy = vi.spyOn(String.prototype, 'replace');

            for (const sample of samples) {
                const est = estimateCryptoWorkerBase64BridgeBytes(sample.value);
                expect(est.decodedBytes, sample.value).toBe(sample.expectedDecoded);
                expect(est.base64Utf16Bytes).toBe(sample.value.length * 2);
                expect(est.totalBridgeBytes).toBe(sample.expectedDecoded + sample.value.length * 2);
            }

            expect(replaceSpy).toHaveBeenCalledTimes(0);

            // Batch helpers preserve exact totals.
            const rawBatch = estimateCryptoWorkerRawBatchBridgeBytes([new Uint8Array(1), new Uint8Array(3), new Uint8Array(7)]);
            expect(rawBatch).toEqual({
                items: 3,
                decodedBytes: 11,
                base64Utf16Bytes: (4 + 4 + 12) * 2,
                totalBridgeBytes: 11 + 40,
            });

            const b64Batch = estimateCryptoWorkerBatchBridgeBytes(['AAEC', ' A A E \n', `${'A'.repeat(1022)}==`]);
            expect(b64Batch.items).toBe(3);
            expect(b64Batch.decodedBytes).toBe(3 + 2 + 766);
        });
    });
});
