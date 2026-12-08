import { expect, it } from 'vitest';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealAccountScopedBlobCiphertext, resolveAccountScopedWriteRule } from '@happier-dev/protocol/crypto/accountScopedCipher';
import {
    decryptSecretValueForAccount, encryptSecretStringV1, resealAccountSettingsSecrets,
} from '@happier-dev/protocol/crypto/settingsSecretStringsV1';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';

import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { createServedHomeAccountToken } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { readAccountSettingsWriteMaterial } from './accountSettingsWriteMaterial';

it('admits only the current rotated root for ordinary encrypted Settings writes', async () => {
    const secret = new Uint8Array(32).fill(17);
    const locator = new Uint8Array(32).fill(29);
    const expectedRoot = deriveAccountContentRootV2(secret);
    const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(expectedRoot));
    const rotatedContentKeyFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(recipient.publicKey);
    const signingKeyFingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(locator);
    const credentials = {
        token: createServedHomeAccountToken('rotated-account', true),
        secret: encodeBase64(secret, 'base64url'),
        recoveryLocator: encodeBase64(locator, 'base64url'),
    };
    const encryption = await createEncryptionFromAuthCredentials(credentials, {
        signingKeyFingerprint, contentKeyFingerprint: rotatedContentKeyFingerprint,
        readHistory: { readContent: async () => { throw new Error('Current Settings do not need recovery history'); } },
    });
    try {
        expect(() => encryption.getContentPrivateKey()).toThrow();
        const currentness = {
            mode: 'e2ee', version: 1, settingsVersion: 4, updatedAt: 1,
            signingKeyFingerprint, contentKeyFingerprint: signingKeyFingerprint,
            rotatedContentKeyFingerprint, accountScopedWriteV2At: 12,
        };
        const material = await readAccountSettingsWriteMaterial({
            credentials, encryption, request: async () => Response.json(currentness),
        });
        expect(material).toMatchObject({
            writePolicy: { accountScopedWriteV2At: 12 },
            material: { type: 'contentRoot', contentRoot: expectedRoot },
        });
        if (!material.material) throw new Error('Expected Account content material');
        const sealing = { ...material.writePolicy, material: material.material,
            randomBytes: (length: number) => new Uint8Array(length).fill(7) };
        const localReadKey = new Uint8Array(32).fill(9);
        const localValue = { _isSecretValue: true as const, encryptedValue: encryptSecretStringV1('selected', localReadKey, sealing.randomBytes) };
        const prepared = resealAccountSettingsSecrets({ selectedSecret: localValue }, { ...sealing, localReadKeys: [localReadKey] });
        expect(prepared).toMatchObject({ complete: true, changed: true });
        const payload = prepared.value;
        expect(payload.selectedSecret.encryptedValue.t).toBe('enc-v2');
        const ciphertext = sealAccountScopedBlobCiphertext({ ...sealing, writeRule: resolveAccountScopedWriteRule(sealing), kind: 'account_settings', payload });
        expect(encryption.openStoredAccountSettings(ciphertext)).toMatchObject({ format: 'account_scoped_v2', value: payload });
        expect(decryptSecretValueForAccount(payload.selectedSecret, material.material)).toBe('selected');
        const unadmitted = await createEncryptionFromAuthCredentials(credentials);
        try {
            expect(unadmitted.openStoredAccountSettings(ciphertext)).toBeNull();
        } finally {
            unadmitted.retireAccountMaterial();
        }
        await expect(readAccountSettingsWriteMaterial({
            credentials, encryption,
            request: async () => Response.json({ ...currentness, rotatedContentKeyFingerprint: signingKeyFingerprint }),
        })).rejects.toMatchObject({ code: 'account_settings_encryption_material_unavailable' });
    } finally {
        encryption.retireAccountMaterial();
    }
});
