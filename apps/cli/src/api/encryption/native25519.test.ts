import { randomBytes } from 'node:crypto';

import { signEd25519Message } from '@happier-dev/protocol/crypto/ed25519';
import tweetnacl from 'tweetnacl';
import { describe, expect, it } from 'vitest';

import { deriveCliX25519PublicKey, signCliEd25519Message } from './native25519';

describe('CLI Node Ed25519 and X25519', () => {
    it('matches RFC 8032 §7.1 test 1 and RFC 7748 §6.1', () => {
        const edSeed = Buffer.from('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60', 'hex');
        const edKey = Buffer.concat([edSeed, Buffer.from('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a', 'hex')]);
        const signature = Buffer.from('e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b', 'hex');
        const xKey = Buffer.from('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a', 'hex');
        const xPublic = Buffer.from('8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a', 'hex');
        const signed = signCliEd25519Message(new Uint8Array(), edKey);
        const derived = deriveCliX25519PublicKey(xKey);
        expect(signed.constructor).toBe(Uint8Array);
        expect(derived.constructor).toBe(Uint8Array);
        expect(signature.equals(signed)).toBe(true);
        expect(xPublic.equals(derived)).toBe(true);
    });

    it('matches the JS signers and public derivation over randomized keys, messages and views', () => {
        for (let index = 0; index < 64; index++) {
            const seed = randomBytes(34).subarray(1, 33);
            const { secretKey } = tweetnacl.sign.keyPair.fromSeed(seed);
            const message = randomBytes(index * 17 + 2).subarray(1, index * 17 + 1);
            const prefixed = Buffer.concat([Buffer.alloc(1), secretKey, Buffer.alloc(1)]).subarray(1, 65);
            expect(Buffer.from(signCliEd25519Message(message, prefixed)).equals(signEd25519Message(message, secretKey))).toBe(true);
            expect(Buffer.from(signCliEd25519Message(message, prefixed)).equals(tweetnacl.sign.detached(message, secretKey))).toBe(true);
            expect(Buffer.from(deriveCliX25519PublicKey(seed)).equals(tweetnacl.box.keyPair.fromSecretKey(seed).publicKey)).toBe(true);
        }
    });

    it('refuses private keys of the wrong length', () => {
        const message = Uint8Array.of(42);
        for (const length of [31, 33]) {
            expect(() => deriveCliX25519PublicKey(new Uint8Array(length))).toThrow('bad secret key size');
        }
        for (const length of [63, 65]) {
            const malformed = new Uint8Array(length);
            expect(() => signCliEd25519Message(message, malformed)).toThrow('Invalid Ed25519 secret key length: expected 64 bytes');
        }
    });
});
