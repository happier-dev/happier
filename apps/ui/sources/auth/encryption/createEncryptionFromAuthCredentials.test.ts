import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';

import sodium from '@/encryption/libsodium.lib';
import { encodeBase64 } from '@/encryption/base64';

import { createEncryptionFromAuthCredentials } from './createEncryptionFromAuthCredentials';

describe('createEncryptionFromAuthCredentials', () => {
    it.each([
        // Token-only (Plain) credentials must not have Account encryption material invented for them.
        { token: 'plain-account-token' },
        { token: 'legacy-material-token', secret: encodeBase64(new Uint8Array(31), 'base64url') },
        { token: 'data-key-material-token', encryption: {
            publicKey: encodeBase64(new Uint8Array(31)), machineKey: encodeBase64(new Uint8Array(32)),
        } },
        { token: 'bad-root-token', encryption: {
            publicKey: encodeBase64(new Uint8Array(32)), machineKey: encodeBase64(new Uint8Array(32)),
            contentRoot: encodeBase64(new Uint8Array(31)),
        } },
    ] as const)('classifies malformed Account material as typed unavailable', async credentials => {
        await expect(createEncryptionFromAuthCredentials(credentials)).rejects.toMatchObject({
            code: 'encryption-material-unavailable',
        });
    });

    it('opens a paired recipient grant only with its matching purpose, including homogeneous batches', async () => {
        const pair = tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(11));
        const contentRoot = new Uint8Array(32).fill(76);
        const material = { publicKey: encodeBase64(pair.publicKey), machineKey: encodeBase64(pair.secretKey) };
        const credentials = { token: 'test-token', encryption: { ...material, contentRoot: encodeBase64(contentRoot) } };
        const encryption = await createEncryptionFromAuthCredentials(credentials);
        const rootless = await createEncryptionFromAuthCredentials({ token: credentials.token, encryption: material });
        const dataKey = new Uint8Array(32).fill(15);
        const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
        const envelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
            suite: 'other', purpose: 'machine', recipientPublicKey: recipient.publicKey, kem: await loadXWingDraft11(),
            randomBytes: tweetnacl.randomBytes, dataKey,
        }));
        const demand = { dataKeyPurpose: 'machine', workClass: 'interactive' } as const;
        try {
            await expect(encryption.decryptEncryptionKey(envelope, demand)).resolves.toEqual(dataKey);
            await expect(encryption.decryptEncryptionKey(envelope, { ...demand, dataKeyPurpose: 'session' })).resolves.toBeNull();
            await expect(rootless.decryptEncryptionKey(envelope, demand)).rejects.toMatchObject({ code: 're_link_required' });
            await expect(encryption.decryptEncryptionKeys([envelope], demand)).resolves.toEqual([dataKey]);
            await expect(encryption.decryptEncryptionKeys([envelope], { dataKeyPurpose: undefined })).resolves.toEqual([null]);
        } finally {
            encryption.retireAccountMaterial();
            rootless.retireAccountMaterial();
        }
    });

    it('creates Encryption from dataKey credentials (publicKey + machineKey) that can decrypt encryption keys', async () => {
        const seed = new Uint8Array(32).fill(7);
        const keyPair = sodium.crypto_box_seed_keypair(seed);

        const credentials = {
            token: 'token-test',
            encryption: {
                publicKey: encodeBase64(keyPair.publicKey),
                machineKey: encodeBase64(keyPair.privateKey),
            },
        } as const;

        const encryption = await createEncryptionFromAuthCredentials(credentials);

        const dataKey = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
        const encrypted = await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'session' });
        const decrypted = await encryption.decryptEncryptionKey(encodeBase64(encrypted, 'base64'), { dataKeyPurpose: undefined });

        expect(decrypted).not.toBeNull();
        expect(Array.from(decrypted!)).toEqual(Array.from(dataKey));
    });

    it('decrypts encryption keys for CLI-style dataKey credentials', async () => {
        // CLI derives box public key from a hashed seed, then stores the original seed as machineKey.
        const machineSeed = new Uint8Array(32).fill(11);
        const hashedSeed = new Uint8Array(createHash('sha512').update(machineSeed).digest()).slice(0, 32);
        const publicKey = tweetnacl.box.keyPair.fromSecretKey(hashedSeed).publicKey;

        const credentials = {
            token: 'token-test',
            encryption: {
                publicKey: encodeBase64(publicKey),
                machineKey: encodeBase64(machineSeed),
            },
        } as const;

        const encryption = await createEncryptionFromAuthCredentials(credentials);

        const dataKey = Uint8Array.from({ length: 32 }, (_, index) => 64 - index);
        const encrypted = await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'session' });
        const decrypted = await encryption.decryptEncryptionKey(encodeBase64(encrypted, 'base64'), { dataKeyPurpose: undefined });

        expect(decrypted).not.toBeNull();
        expect(Array.from(decrypted!)).toEqual(Array.from(dataKey));
    });
});
