import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { verifyMachineInstallationStatement } from '@happier-dev/protocol/machines/identity/installationSignature';
import { createPrivateKey, randomBytes, sign } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';

import { computeContentPublicKeyFingerprint, encodeBase64 } from '@happier-dev/protocol';
import { createPluginInstallationManifestPublisherSigningInputV1 } from '@happier-dev/protocol/plugins/installations/manifests';

import { createCliAccountScopedCryptoMaterialSnapshot } from '@/auth/accountScopedCryptoMaterial';
import { buildInstallationProofForMachine } from '@/daemon/identity/proof';
import { signPluginInstallationPublisherHeader } from '@/plugins/installations/publisherProof';

vi.mock('node:crypto', { spy: true });

describe('native CLI installation and Account crypto', () => {
    it('uses native signing for the publisher and the registration proof', () => {
        const pair = installationKeyPairFixture();
        const identity = { version: 1 as const, installationId: 'install', createdAt: 123,
            privateKey: encodeBase64(pair.secretKey, 'base64url'), publicKey: encodeBase64(pair.ed25519PublicKey, 'base64url') };
        const before = vi.mocked(sign).mock.calls.length;
        const proof = buildInstallationProofForMachine({
            identity, machineId: 'machine', token: 'test', installationXWingPublicKey: encodeBase64(new Uint8Array(1216).fill(7), 'base64url'),
        });
        expect(verifyMachineInstallationProof({ payload: proof.payload, proof: proof.installationProof, publicKey: pair.publicKey })).toBe(true);

        const header = signPluginInstallationPublisherHeader({ identity, machineId: 'machine', path: '/test', body: { b: 2, a: 1 } });
        const { proof: { signatureBase64Url, ...signed } } = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'));
        expect(verifyMachineInstallationStatement(createPluginInstallationManifestPublisherSigningInputV1({ proof: signed }),
            signatureBase64Url, pair.publicKey)).toBe(true);
        expect(vi.mocked(sign).mock.calls.length - before).toBe(2);
    });

    it('derives the retained predecessor public key once and preserves its fingerprint', () => {
        const machineKey = randomBytes(32);
        const expected = computeContentPublicKeyFingerprint(tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey);
        const before = vi.mocked(createPrivateKey).mock.calls.length;
        const snapshot = createCliAccountScopedCryptoMaterialSnapshot({ token: 'test', encryption: {
            type: 'rotatedContent', contentRoot: randomBytes(32), recoveryLocator: randomBytes(32), legacyContentKey: machineKey,
        } });
        expect(snapshot?.material.type).toBe('dataKey');
        expect(snapshot?.contentPublicKeyFingerprint === expected).toBe(true);
        expect(vi.mocked(createPrivateKey).mock.calls.length - before).toBe(1);
    });
});
