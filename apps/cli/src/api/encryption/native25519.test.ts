import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createPublicKey, randomBytes, verify } from 'node:crypto';

import { signEd25519Message } from '@happier-dev/protocol/crypto/ed25519';
import { deriveMlDsa65PublicKey, signMlDsa65, verifyMlDsa65 } from '@happier-dev/protocol/crypto/mlDsa65';
import {
    computeMachineInstallationKeyFingerprintV1, MachineInstallationIdentityV1Schema,
} from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { signMachineInstallationProof, verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { deriveMachineInstallationMlDsa65PublicKey, signMachineInstallationMessage } from '@happier-dev/protocol/machines/identity/installationSignature';
import tweetnacl from 'tweetnacl';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    deriveCliMachineInstallationMlDsa65PublicKey, deriveCliMlDsa65PublicKey, deriveCliX25519PublicKey, signCliEd25519Message,
    signCliMachineInstallationMessage, signCliMlDsa65Message,
} from './native25519';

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
            const { secretKey } = installationKeyPairFixture(seed);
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

describe('CLI ML-DSA-65', () => {
    afterEach(() => { vi.doUnmock('node:crypto'); vi.resetModules(); });

    /** The same functions where the runtime has no ML-DSA. */
    async function withoutNativeMlDsa() {
        const refused = vi.fn();
        vi.resetModules();
        vi.doMock('node:crypto', async importOriginal => {
            const original = await importOriginal<typeof import('node:crypto')>();
            return { ...original, createPrivateKey: (options: Parameters<typeof original.createPrivateKey>[0]) => {
                // The refusal of a runtime whose OpenSSL does not know the algorithm.
                if (typeof options === 'object' && 'key' in options && options.key.length === 54) {
                    refused();
                    throw Object.assign(new Error('unsupported'), { code: 'ERR_OSSL_UNSUPPORTED' });
                }
                return original.createPrivateKey(options);
            } };
        });
        return { ...await import('./native25519'), refused };
    }

    it('signs with the runtime itself, and the library accepts it and the other way round', async () => {
        const fallback = await withoutNativeMlDsa();
        for (let index = 0; index < 8; index++) {
            const seed = randomBytes(34).subarray(1, 33);
            const message = randomBytes(index * 17 + 2).subarray(1, index * 17 + 1);
            const publicKey = deriveCliMlDsa65PublicKey(seed);
            expect(publicKey.constructor).toBe(Uint8Array);
            expect(Buffer.from(publicKey).equals(deriveMlDsa65PublicKey(seed))).toBe(true);
            expect(Buffer.from(publicKey).equals(fallback.deriveCliMlDsa65PublicKey(seed))).toBe(true);
            const nativeKey = createPublicKey({ format: 'der', type: 'spki', key: Buffer.concat([
                Buffer.from('308207b2300b0609608648016503040312038207a100', 'hex'), publicKey]) });
            for (const signature of [signCliMlDsa65Message(message, seed), signMlDsa65(message, seed), fallback.signCliMlDsa65Message(message, seed)]) {
                expect(verifyMlDsa65(message, signature, publicKey)).toBe(true);
                expect(verify(null, message, nativeKey, signature)).toBe(true);
                const altered = Uint8Array.from(signature, (byte, at) => at === index * 400 ? byte ^ 1 : byte);
                expect(verifyMlDsa65(message, altered, publicKey)).toBe(false);
                expect(verify(null, message, nativeKey, altered)).toBe(false);
            }
        }
        // One attempt tells; after that every signature goes to the library.
        expect(fallback.refused).toHaveBeenCalledTimes(1);
    });

    it('gives a computer from 0.2 one key from the identity file it already has', async () => {
        const fallback = await withoutNativeMlDsa();
        // installation-identity.json as 0.2.28 writes it, from the seed 07…07.
        const keys = installationKeyPairFixture(new Uint8Array(32).fill(7));
        const file = MachineInstallationIdentityV1Schema.parse(JSON.parse(JSON.stringify({
            version: 1, installationId: 'installation', createdAt: 1,
            publicKey: Buffer.from(keys.ed25519PublicKey).toString('base64url'), privateKey: Buffer.from(keys.secretKey).toString('base64url'),
        })));
        const stored = Buffer.from(file.privateKey, 'base64url');
        for (const derive of [deriveCliMachineInstallationMlDsa65PublicKey, fallback.deriveCliMachineInstallationMlDsa65PublicKey,
            deriveMachineInstallationMlDsa65PublicKey]) {
            // The same value in Node and in Bun; the protocol's own test holds it too.
            expect(computeMachineInstallationKeyFingerprintV1(derive(stored))).toBe('b4rFSNuwAAP0faZNJvS86Oe6GQjksFpsMh0N5m_dB4o');
        }
        const payload = { version: 1 as const, installationId: file.installationId, machineId: 'machine' };
        const publicKey = deriveCliMachineInstallationMlDsa65PublicKey(stored);
        for (const signMessage of [signCliMachineInstallationMessage, fallback.signCliMachineInstallationMessage, signMachineInstallationMessage]) {
            const proof = signMachineInstallationProof({ payload, privateKey: file.privateKey }, signMessage);
            expect(verifyMachineInstallationProof({ payload, proof, publicKey })).toBe(true);
        }
    });

    it('refuses a seed or stored secret of the wrong length', () => {
        const message = Uint8Array.of(42);
        for (const length of [31, 33]) {
            expect(() => signCliMlDsa65Message(message, new Uint8Array(length))).toThrow('Invalid ML-DSA-65 seed length');
            expect(() => deriveCliMlDsa65PublicKey(new Uint8Array(length))).toThrow('Invalid ML-DSA-65 seed length');
        }
        expect(() => signCliMachineInstallationMessage(message, new Uint8Array(32))).toThrow(RangeError);
    });
});
