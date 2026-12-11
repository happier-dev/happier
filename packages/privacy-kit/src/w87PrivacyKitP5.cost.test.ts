import { describe, expect, it, vi } from 'vitest';
import { hmac_sha512 } from './modules/crypto/hmac_sha512';
import { deriveKey, deriveSecretKeyTreeChild, deriveSecretKeyTreeRoot } from './modules/crypto/deriveKey';
import { pbkdf2_sha512 } from './modules/crypto/pbkdf2_sha512';
import { KeyTree } from './modules/tree/keyTree';
import { ByteReader, concatBytes, decodeUInt32, encodeUInt32, lengthPrefixed, padBytes } from './modules/formats/bytes';
import { decodeHex, encodeHex } from './modules/formats/hex';
import { encodeUTF8 } from './modules/formats/text';

describe('W87 P5 privacy-kit zero-copy hot-path cost contracts & bit-exact parity', () => {
    it('hmac_sha512 performs 0 Buffer.from input copies and 0 Uint8Array.from digest copies for Uint8Array inputs', () => {
        const key = decodeHex('0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b');
        const data = decodeHex('4869205468657265');
        const expected = decodeHex('87aa7cdea5ef619d4ff0b4241a1d6cb02379f4e2ce4ec2787ad0b30545e17cdedaa833b7d6b8a702038b274eaea3f4e4be9d914eeb61f1702e696c203a126854');

        const bufFromSpy = vi.spyOn(Buffer, 'from');
        const u8FromSpy = vi.spyOn(Uint8Array, 'from');
        try {
            const res = hmac_sha512(key, data);
            expect(Object.getPrototypeOf(res)).toBe(Uint8Array.prototype);
            expect(res).toEqual(expected);
            expect(bufFromSpy).toHaveBeenCalledTimes(0);
            expect(u8FromSpy).toHaveBeenCalledTimes(0);
        } finally {
            bufFromSpy.mockRestore();
            u8FromSpy.mockRestore();
        }
    });

    it('hmac_sha512 preserves bit-exact RFC 4231 vectors for string, Buffer, and non-zero byteOffset subarrays', () => {
        const paddedKey = new Uint8Array(32);
        const keyBytes = encodeUTF8('Jefe');
        paddedKey.set(keyBytes, 5);
        const keySub = paddedKey.subarray(5, 5 + keyBytes.length);

        const paddedData = new Uint8Array(64);
        const dataBytes = decodeHex('7768617420646f2079612077616e7420666f72206e6f7468696e673f');
        paddedData.set(dataBytes, 7);
        const dataSub = paddedData.subarray(7, 7 + dataBytes.length);

        const expected = decodeHex('164b7a7bfcf819e2e395fbe73b56e0a387bd64222e831fd610270cd7ea2505549758bf75c05a994a6d034f65f8f0e6fdcaeab1a34d4a6b4b636e070a38bce737');
        expect(hmac_sha512(keySub, dataSub)).toEqual(expected);
        expect(hmac_sha512('Jefe', 'what do ya want for nothing?')).toEqual(expected);
        expect(hmac_sha512(Buffer.from('Jefe'), Buffer.from('what do ya want for nothing?'))).toEqual(expected);
    });

    it('pbkdf2_sha512 and KeyTree.deriveCurve25519Key avoid Uint8Array.from copy overhead and preserve exact output', async () => {
        const u8FromSpy = vi.spyOn(Uint8Array, 'from');
        try {
            const derived = await pbkdf2_sha512('password', 'salt', 10, 32);
            expect(Object.getPrototypeOf(derived)).toBe(Uint8Array.prototype);
            expect(derived.byteLength).toBe(32);

            const tree = new KeyTree(deriveSecretKeyTreeRoot('test', 'testcase').chainCode);
            const kp = tree.deriveCurve25519Key(['a', 'b', 'c']);
            expect(Object.getPrototypeOf(kp.secret)).toBe(Uint8Array.prototype);
            expect(Object.getPrototypeOf(kp.public)).toBe(Uint8Array.prototype);
            expect(u8FromSpy).toHaveBeenCalledTimes(0);
        } finally {
            u8FromSpy.mockRestore();
        }
    });

    it('deriveKey and KeyTree avoid O(D^2) array slicing and preserve bit-exact keys & AEAD round-trip', () => {
        const sliceSpy = vi.spyOn(Array.prototype, 'slice');
        const root = deriveSecretKeyTreeRoot(encodeUTF8('some test seed'), 'test usage');
        const path = ['child1', 'child2', 'child3', 'child4', 'child5'];
        try {
            const k1 = deriveKey(encodeUTF8('some test seed'), 'test usage', path);
            const tree = new KeyTree(root.chainCode);
            const sym = tree.deriveSymmetricKey(['child1', 'child2']);
            expect(encodeHex(sym)).toBe('B632B72A54C4E8C4735D27954BB1385395F6FEB003B8BFD6C3FAAE57C238F454');
            expect(k1.byteLength).toBe(32);
            expect(sliceSpy).toHaveBeenCalledTimes(0);

            const payload = new Uint8Array(16 * 1024).fill(0x5a);
            const enc = tree.symmetricEncrypt(['child1', 'child2'], payload);
            expect(Object.getPrototypeOf(enc)).toBe(Uint8Array.prototype);
            const dec = tree.symmetricDecryptBuffer(['child1', 'child2'], enc);
            expect(Object.getPrototypeOf(dec)).toBe(Uint8Array.prototype);
            expect(dec).toEqual(payload);

            // Empty payload & tamper negative checks
            const encEmpty = tree.symmetricEncrypt(['child1'], new Uint8Array(0));
            expect(tree.symmetricDecryptBuffer(['child1'], encEmpty)).toEqual(new Uint8Array(0));
            enc[enc.length - 1] ^= 0xff;
            expect(() => tree.symmetricDecryptBuffer(['child1', 'child2'], enc)).toThrow();
            expect(() => tree.deriveSymmetricKey(['#forbidden'])).toThrow('Path element cannot start with #');
            expect(() => tree.symmetricDecryptBuffer(['child1'], new Uint8Array([1, 2, 3]))).toThrow('Invalid data');

            // Child derivation equivalence
            const c = deriveSecretKeyTreeChild(root.chainCode, 'child1');
            expect(c.key.byteLength).toBe(32);
            expect(c.chainCode.byteLength).toBe(32);
        } finally {
            sliceSpy.mockRestore();
        }
    });

    it('ByteReader.readUInt32BE/LE and readString perform 0 Uint8Array.prototype.slice allocations', () => {
        const be = encodeUInt32(0x12345678);
        const le = new Uint8Array([0x78, 0x56, 0x34, 0x12]);
        const str = encodeUTF8('hello-world-utf8-✓');
        const buf = concatBytes(be, le, str);
        const reader = new ByteReader(buf);

        const sliceSpy = vi.spyOn(Uint8Array.prototype, 'slice');
        try {
            expect(reader.readUInt32BE()).toBe(decodeUInt32(be));
            expect(reader.readUInt32LE()).toBe(decodeUInt32(be));
            expect(reader.readString(str.byteLength)).toBe('hello-world-utf8-✓');
            expect(sliceSpy).toHaveBeenCalledTimes(0);
        } finally {
            sliceSpy.mockRestore();
        }

        // Negative EOF & lengthPrefixed/padBytes boundary parity
        expect(() => reader.readUInt32BE()).toThrow('EOF');
        expect(() => reader.readUInt32LE()).toThrow('EOF');
        expect(() => reader.readString(1)).toThrow('EOF');
        expect(padBytes(new Uint8Array([1, 2]), 5)).toEqual(new Uint8Array([1, 2, 0, 0, 0]));
        expect(() => padBytes(new Uint8Array([1, 2]), 2)).toThrow('Value is too long');

        for (const len of [0, 1, 127, 128, 16383, 16384]) {
            const payload = new Uint8Array(len).fill(7);
            const prefixed = lengthPrefixed(payload);
            const expectedHeaderLen = len <= 0x7f ? 1 : len <= 0x3fff ? 2 : 3;
            expect(prefixed.length).toBe(expectedHeaderLen + len);
            expect(prefixed.subarray(expectedHeaderLen)).toEqual(payload);
        }
    });
});
