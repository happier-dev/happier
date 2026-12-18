import { createHash, createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { decodeSessionMediaBase64, decodeSessionMediaBase64Prefix } from '@/session/media/base64';
import { deriveKey, deriveSecretKeyTreeChild, deriveSecretKeyTreeRoot } from '@/utils/deriveKey';
import { deepEqual, deterministicStringify, hashObject, objectKey } from '@/utils/deterministicJson';
import { hashStableJsonIdentity, stableJsonStringify, toStableJsonValue } from '@/utils/stableJsonIdentity';

function referenceDeriveKey(master: Uint8Array, usage: string, path: readonly string[]): Uint8Array {
    const rootI = new Uint8Array(createHmac('sha512', Buffer.from(`${usage} Master Seed`, 'utf8')).update(master).digest());
    let key = rootI.slice(0, 32);
    let chainCode = rootI.slice(32);
    for (const seg of path) {
        const segBytes = Buffer.from(seg, 'utf8');
        const data = Buffer.alloc(1 + segBytes.byteLength);
        data[0] = 0;
        segBytes.copy(data, 1);
        const childI = new Uint8Array(createHmac('sha512', chainCode).update(data).digest());
        key = childI.slice(0, 32);
        chainCode = childI.slice(32);
    }
    return key;
}

describe('W31-S CLI key-derivation, canonical JSON, and media base64 cost contracts & byte-equality', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    describe('utils/deriveKey', () => {
        it('matches reference HMAC-SHA512 key tree byte-for-byte with 0 per-call TextEncoder and Array.slice allocations', async () => {
            const master = new Uint8Array(32).map((_, i) => (i * 11 + 5) & 0xff);
            const path = ['seg-0', 'seg-1', 'unicode-αβγ', 'seg-3', 'seg-4', 'seg-5', 'seg-6', 'seg-7'];

            const OrigTextEncoder = globalThis.TextEncoder;
            let encoderConstructs = 0;
            vi.stubGlobal('TextEncoder', class CountingTextEncoder extends OrigTextEncoder {
                constructor() {
                    super();
                    encoderConstructs += 1;
                }
            });
            // Count only the derivations. The test runner and reference assertions also use arrays.
            const arraySliceSpy = vi.spyOn(Array.prototype, 'slice');
            const root = await deriveSecretKeyTreeRoot(master, 'happier-usage-é');
            const child = await deriveSecretKeyTreeChild(root.chainCode, 'unicode-αβγ');
            const derived = await deriveKey(master, 'happier-usage-é', path);
            const empty = await deriveKey(master, 'empty-path', []);
            const arraySlices = arraySliceSpy.mock.calls.length;
            arraySliceSpy.mockRestore();
            vi.unstubAllGlobals();

            expect(encoderConstructs).toBe(0);
            expect(arraySlices).toBe(0);
            const expectedRoot = new Uint8Array(createHmac('sha512', Buffer.from('happier-usage-é Master Seed', 'utf8')).update(master).digest());
            expect(root.key).toEqual(expectedRoot.slice(0, 32));
            expect(root.chainCode).toEqual(expectedRoot.slice(32));

            const expectedChild = new Uint8Array(
                createHmac('sha512', root.chainCode)
                    .update(Buffer.concat([Buffer.from([0]), Buffer.from('unicode-αβγ', 'utf8')]))
                    .digest(),
            );
            expect(child.key).toEqual(expectedChild.slice(0, 32));
            expect(child.chainCode).toEqual(expectedChild.slice(32));

            expect(derived).toEqual(referenceDeriveKey(master, 'happier-usage-é', path));
            expect(empty).toEqual(referenceDeriveKey(master, 'empty-path', []));
        });
    });

    describe('utils/deterministicJson', () => {
        it('preserves exact byte-for-byte canonical output across all options and special types', () => {
            class CustomClass {
                b = 2;
                a = 1;
            }
            const date = new Date('2026-06-01T12:34:56.789Z');
            const complex = {
                z: [3, undefined, 1, () => {}, Symbol('ignored'), BigInt(99)],
                date,
                regex: /abc/gi,
                custom: new CustomClass(),
                nested: { d: Number.NaN, c: Number.POSITIVE_INFINITY, b: false, a: 'hi"there\n' },
                omitMe: undefined,
            };

            expect(deterministicStringify(complex)).toBe(
                '{"custom":{"a":1,"b":2},"date":"2026-06-01T12:34:56.789Z","nested":{"a":"hi\\"there\\n","b":false,"c":null,"d":null},"regex":"/abc/gi","z":[3,1,"99n"]}',
            );
            expect(deterministicStringify({ b: undefined, a: 1 }, { undefinedBehavior: 'null' })).toBe('{"a":1,"b":null}');
            expect(() => deterministicStringify({ b: undefined, a: 1 }, { undefinedBehavior: 'throw' })).toThrow('Undefined value at key: b');
            expect(deterministicStringify({ s: Symbol('k'), a: 1 }, { includeSymbols: true })).toBe('{"a":1,"s":"Symbol(k)"}');
            expect(deterministicStringify({ a: 1, b: 2 }, { replacer: (k, v) => (k === 'b' ? v * 10 : v) })).toBe('{"a":1,"b":20}');
            expect(deterministicStringify(undefined)).toBe(undefined);
            expect(deterministicStringify(undefined, { undefinedBehavior: 'null' })).toBe('null');

            const cyclic: Record<string, unknown> = { a: 1 };
            cyclic.self = cyclic;
            expect(() => deterministicStringify(cyclic)).toThrow('Circular reference detected');
            expect(deepEqual(cyclic, cyclic)).toBe(false);

            const expectedHash = createHash('sha256').update('{"a":1,"b":2}').digest('hex');
            expect(hashObject({ b: 2, a: 1 })).toBe(expectedHash);
            expect(objectKey({ b: 2, a: 1 })).toBe(createHash('sha256').update('{"a":1,"b":2}').digest('base64url'));
        });

        it('sorts arrays with Schwartzian O(N) canonicalization instead of O(N log N) recursive re-stringification', () => {
            const items = Array.from({ length: 40 }, (_, i) => ({
                z: (40 - i) % 17,
                a: `item-${String(40 - i).padStart(2, '0')}`,
                nested: { y: i, x: 'v' },
            }));

            const objectKeysSpy = vi.spyOn(Object, 'keys');
            const out = deterministicStringify(items, { sortArrays: true });

            // Verify exact sorted order (each element formatted once, sorted by localeCompare).
            const parsed = JSON.parse(out) as Array<{ a: string }>;
            expect(parsed).toHaveLength(40);
            expect(parsed[0].a).toBe('item-01');
            expect(parsed[39].a).toBe('item-40');

            // 40 outer objects + 40 nested objects = 80 Object.keys calls total (was >1,000 before Schwartzian transform!).
            expect(objectKeysSpy.mock.calls.length).toBeLessThanOrEqual(85);
        });

        it('skips Array.prototype.sort for already-sorted object keys', () => {
            const sortSpy = vi.spyOn(Array.prototype, 'sort');
            const alreadySorted = { a: 1, b: { c: 2, d: 3 }, e: [1, 2, 3] };

            for (let i = 0; i < 30; i += 1) {
                expect(deterministicStringify(alreadySorted)).toBe('{"a":1,"b":{"c":2,"d":3},"e":[1,2,3]}');
            }
            expect(sortSpy).toHaveBeenCalledTimes(0);
        });
    });

    describe('utils/stableJsonIdentity', () => {
        it('produces byte-identical SHA-256 identity hashes with single-pass stringification and 0 sort calls on sorted keys', () => {
            const shared = { b: 'two', a: 'one' };
            const cyclic: Record<string, unknown> = { b: 2, a: 1 };
            cyclic.c = cyclic;

            const value = {
                z: [1, Number.NaN, Number.POSITIVE_INFINITY, undefined, () => {}, 'str"q'],
                m: shared,
                n: shared,
                drop: undefined,
                cyc: cyclic,
            };

            const expectedJson = JSON.stringify(toStableJsonValue(value), null, 0);
            expect(stableJsonStringify(value)).toBe(expectedJson);
            expect(hashStableJsonIdentity(value)).toBe(createHash('sha256').update(expectedJson, 'utf8').digest('hex'));

            const sortedTree = {
                alpha: Array.from({ length: 25 }, (_, i) => ({ a: i, b: 'ok', c: true })),
                beta: { x: 1, y: 2 },
            };
            const expectedSortedJson = JSON.stringify(sortedTree);

            const sortSpy = vi.spyOn(Array.prototype, 'sort');
            const jsonStringifySpy = vi.spyOn(JSON, 'stringify');

            const rendered = stableJsonStringify(sortedTree);
            expect(rendered).toBe(expectedSortedJson);
            expect(sortSpy).toHaveBeenCalledTimes(0);
            // Only string primitives should ever touch JSON.stringify; no intermediate object/array tree stringify.
            const objectStringifies = jsonStringifySpy.mock.calls.filter(
                (call) => typeof call[0] === 'object' && call[0] !== null,
            );
            expect(objectStringifies).toHaveLength(0);
        });
    });

    describe('session/media/base64', () => {
        it('matches canonical decoding & strict rejection rules byte-for-byte across standard, urlsafe, padding, and malformed cases', () => {
            const raw = Buffer.alloc(65537);
            for (let i = 0; i < raw.byteLength; i += 1) raw[i] = (i * 37 + 13) & 0xff;
            const stdB64 = raw.toString('base64');
            const urlB64 = raw.toString('base64url');

            // Standard padded
            const r1 = decodeSessionMediaBase64(stdB64, raw.byteLength);
            expect(r1).toEqual({ success: true, bytes: raw });

            // URL-safe unpadded + surrounding whitespace
            const r2 = decodeSessionMediaBase64(`  ${urlB64}\n`, raw.byteLength);
            expect(r2).toEqual({ success: true, bytes: raw });

            // Exact 0, 1, 2 padding byte lengths
            for (const len of [1, 2, 3, 4, 5, 6, 7]) {
                const slice = raw.subarray(0, len);
                expect(decodeSessionMediaBase64(slice.toString('base64'), 64)).toEqual({ success: true, bytes: slice });
                expect(decodeSessionMediaBase64(slice.toString('base64').replace(/=+$/, ''), 64)).toEqual({ success: true, bytes: slice });
                expect(decodeSessionMediaBase64(slice.toString('base64url'), 64)).toEqual({ success: true, bytes: slice });
            }

            // Size limit rejection
            expect(decodeSessionMediaBase64(stdB64, raw.byteLength - 1)).toMatchObject({ success: false, code: 'media_too_large' });

            // Invalid base64 rejections including non-canonical trailing padding bits!
            const invalidInputs = [
                '',
                '   ',
                'A',
                'A===',
                'AA=A',
                'AA==A',
                'AB==', // 'B' (1) has non-zero low 4 bits for 2-byte padding!
                'AQ=='.replace('Q', 'R'), // 'R' (17 = 0b010001) has non-zero low 4 bits
                'AAB=', // 'B' (1) has non-zero low 2 bits for 1-byte padding!
                'AA B=', // interior whitespace
                'ab+c-d==', // mixed standard & urlsafe
                'ab!c', // non-alphabet char
                '====', // padding only
            ];
            for (const invalid of invalidInputs) {
                expect(decodeSessionMediaBase64(invalid, 1024), `invalid:${JSON.stringify(invalid)}`).toMatchObject({
                    success: false,
                    code: 'invalid_base64',
                });
            }

            // Prefix decoding matches exact leading bytes and rejects invalid suffix.
            const prefixRes = decodeSessionMediaBase64Prefix(stdB64, 16);
            expect(prefixRes).toEqual({ success: true, bytes: raw.subarray(0, 16) });
            expect(decodeSessionMediaBase64Prefix(`${stdB64.slice(0, 16)}!!!`, 16)).toMatchObject({
                success: false,
                code: 'invalid_base64',
            });
        });

        it('decodes 64 KiB payloads with 0 Buffer.prototype.toString re-encodes and 0 RegExp.prototype.test full-string scans', () => {
            const raw = Buffer.alloc(65536);
            for (let i = 0; i < raw.byteLength; i += 1) raw[i] = (i * 53 + 19) & 0xff;
            const stdB64 = raw.toString('base64');

            const bufToStringSpy = vi.spyOn(Buffer.prototype, 'toString');
            const regexTestSpy = vi.spyOn(RegExp.prototype, 'test');

            const res = decodeSessionMediaBase64(stdB64, raw.byteLength);
            expect(res).toEqual({ success: true, bytes: raw });
            expect(bufToStringSpy).toHaveBeenCalledTimes(0);
            expect(regexTestSpy).toHaveBeenCalledTimes(0);
        });
    });
});
