import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyMachineInstallationPredecessorProof } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { describe, expect, it } from 'vitest';

import { encodeBase64 } from '@/api/encryption';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol';

import { buildInstallationProofForMachine, buildMachineRegistrationProof } from './proof';

function createJwt(sub: string): string {
    return [
        Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' }), 'utf8').toString('base64url'),
        Buffer.from(JSON.stringify({ sub }), 'utf8').toString('base64url'),
        '',
    ].join('.');
}

describe('installation identity proof', () => {
    it('binds proof to machine id, replacement intent, account id, and content key fingerprint', () => {
        const keyPair = installationKeyPairFixture();
        const result = buildInstallationProofForMachine({
            identity: {
                version: 1,
                installationId: 'installation-1',
                createdAt: 123,
                publicKey: encodeBase64(keyPair.ed25519PublicKey, 'base64url'),
                privateKey: encodeBase64(keyPair.secretKey, 'base64url'),
            },
            machineId: 'machine-new',
            token: createJwt('account-1'),
            contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(new Uint8Array([1, 2, 3])),
            replacementIntent: {
                replacesMachineId: 'machine-old',
                replacementReason: 'reauth',
            },
        });

        expect(result.installationId).toBe('installation-1');
        expect(result.replacesMachineId).toBe('machine-old');
        expect(result.replacementReason).toBe('reauth');
        expect(result.payload.accountId).toBe('account-1');
        expect(result.contentPublicKeyFingerprint).toMatch(/^content-public-key-sha256:[a-f0-9]{64}$/u);
        expect(result.installationProof.algorithm).toBe('ml-dsa-65');
        expect(verifyMachineInstallationProof({
            payload: result.payload,
            proof: result.installationProof,
            publicKey: keyPair.publicKey,
        })).toBe(true);
        expect(verifyMachineInstallationProof({
            payload: { ...result.payload, replacementReason: 'rotation' },
            proof: result.installationProof,
            publicKey: keyPair.publicKey,
        })).toBe(false);
    });

    const keys = installationKeyPairFixture(new Uint8Array(32).fill(7));
    const identity = { version: 1 as const, installationId: 'installation-1', createdAt: 123,
        publicKey: encodeBase64(keys.ed25519PublicKey, 'base64url'), privateKey: encodeBase64(keys.secretKey, 'base64url') };
    const installationMlDsa65PublicKey = encodeBase64(keys.publicKey, 'base64url');
    const register = (row: Parameters<typeof buildMachineRegistrationProof>[0]['row']) =>
        buildMachineRegistrationProof({ row, identity, machineId: 'machine', token: createJwt('account-1') });

    it('registers the ML-DSA-65 key of a computer from 0.2 once, signed with the key in its row', () => {
        const result = register({ installationPublicKey: encodeBase64(keys.ed25519PublicKey, 'base64') });
        expect(result).toMatchObject({ installationPublicKey: identity.publicKey, installationMlDsa65PublicKey,
            payload: { installationPublicKey: identity.publicKey, installationMlDsa65PublicKey } });
        if (result.installationProof.algorithm !== 'ed25519') throw new Error('Expected the proof of the key in the row');
        expect(verifyMachineInstallationPredecessorProof({ payload: result.payload, proof: result.installationProof,
            publicKey: keys.ed25519PublicKey })).toBe(true);
    });

    it.each([
        ['a new computer', null],
        ['a row without keys', { installationPublicKey: null }],
        ['a row with the ML-DSA-65 key', { installationPublicKey: encodeBase64(keys.ed25519PublicKey, 'base64'), installationMlDsa65PublicKey }],
        ['a row of another installation', { installationPublicKey: encodeBase64(installationKeyPairFixture().ed25519PublicKey, 'base64') }],
    ] as const)('signs the registration of %s with the ML-DSA-65 key only', (_name, row) => {
        const result = register(row);
        expect(result.payload).toMatchObject({ installationPublicKey: identity.publicKey, installationMlDsa65PublicKey });
        if (result.installationProof.algorithm !== 'ml-dsa-65') throw new Error('Expected the ML-DSA-65 proof');
        expect(verifyMachineInstallationProof({ payload: result.payload, proof: result.installationProof,
            publicKey: keys.publicKey })).toBe(true);
    });
});
