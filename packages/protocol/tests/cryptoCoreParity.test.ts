import { createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha512 } from '@noble/hashes/sha2.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { describe, expect, it } from 'vitest';

import mlKemAcvp from '../../iroh-native/rust/happier-crypto-core/tests/mlKem768Acvp.json';
import primitives from '../../iroh-native/rust/happier-crypto-core/tests/primitiveGoldenVectors.json';
import { decodeBase64, encodeBase64 } from '../src/crypto/base64.js';

const bytes = (hex: string) => new Uint8Array(Buffer.from(hex, 'hex'));
const hex = (value: Uint8Array) => Buffer.from(value).toString('hex');
const digest = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');

describe('standalone crypto core reference vectors', () => {
    it('matches ML-KEM-768 ACVP key generation, encapsulation, and implicit rejection', () => {
        const { keyGen, encapsulation, implicitRejection } = mlKemAcvp;
        expect(digest(ml_kem768.keygen(bytes(keyGen.seed)).publicKey)).toBe(keyGen.encapsulationKeySha256);
        const { cipherText, sharedSecret } = ml_kem768.encapsulate(
            bytes(encapsulation.encapsulationKey), bytes(encapsulation.randomness),
        );
        expect(digest(cipherText)).toBe(encapsulation.ciphertextSha256);
        expect(hex(sharedSecret)).toBe(encapsulation.sharedSecret);
        expect(hex(ml_kem768.decapsulate(
            bytes(implicitRejection.ciphertext), bytes(implicitRejection.decapsulationKey),
        ))).toBe(implicitRejection.sharedSecret);
    });

    it('matches the digest, HKDF-SHA512, and permissive Base64 byte vectors', () => {
        const hash = createHash('sha256');
        for (const chunk of primitives.sha256.chunks) hash.update(chunk);
        expect(hash.digest('hex')).toBe(primitives.sha256.digest);
        const { ikm, salt, info, output } = primitives.hkdfSha512;
        expect(hex(hkdf(sha512, bytes(ikm), bytes(salt), bytes(info), output.length / 2))).toBe(output);
        for (const vector of primitives.base64) {
            expect(decodeBase64(vector.input)).toEqual(bytes(vector.bytes));
            expect(encodeBase64(bytes(vector.bytes))).toBe(vector.encoded);
        }
    });

    it('authenticates the AES-256-GCM known-answer vector', () => {
        const { key, nonce, aad, plaintext, ciphertextAndTag } = primitives.aes256Gcm;
        const cipher = createCipheriv('aes-256-gcm', bytes(key), bytes(nonce));
        cipher.setAAD(bytes(aad));
        const sealed = Buffer.concat([cipher.update(bytes(plaintext)), cipher.final(), cipher.getAuthTag()]);
        expect(hex(sealed)).toBe(ciphertextAndTag);
        const decipher = createDecipheriv('aes-256-gcm', bytes(key), bytes(nonce));
        decipher.setAAD(bytes(aad));
        decipher.setAuthTag(sealed.subarray(-16));
        const opened = Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
        expect(hex(opened)).toBe(plaintext);
    });
});
