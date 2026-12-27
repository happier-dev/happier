import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
    decryptSecretValueV1,
    encryptSecretStringV1} from '@happier-dev/protocol/crypto/settingsSecretStringsV1';
import { admitAccountWritePolicy,
    sealAccountScopedBlobCiphertext,
} from '@happier-dev/protocol/crypto/accountScopedCipher';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { Encryption } from '@/sync/encryption/encryption';
import { encodeBase64 } from '@/encryption/base64';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { readRetainedAccountSettingsRawSnapshot } from '@/sync/engine/settings/accountSettingsRawSnapshot';

const secret = new Uint8Array(32).fill(7);
const credentials = { token: 'e2ee-account', secret: encodeBase64(secret, 'base64url') };

vi.mock('expo-constants', () => ({
    default: {},
}));

vi.mock('expo-notifications', () => ({
    getPermissionsAsync: vi.fn(),
    requestPermissionsAsync: vi.fn(),
    getExpoPushTokenAsync: vi.fn(),
}));

describe('handleUpdateAccountSocketUpdate account settings ciphertext', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('opens canonical account_scoped_v1 settings without calling decryptRaw', async () => {
        const { handleUpdateAccountSocketUpdate } = await import('./syncAccount');

        const applyProfile = vi.fn();
        const applySettings = vi.fn();
        const machineKey = new Uint8Array(32).fill(7);
        const ciphertext = sealAccountScopedBlobCiphertext({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            kind: 'account_settings',
            material: { type: 'dataKey', machineKey },
            payload: { analyticsOptOut: true },
            randomBytes: () => new Uint8Array(24).fill(1),
        });

        const encryption = await Encryption.createFromContentKeyPair({ machineKey, publicKey: new Uint8Array(32) });
        const decryptRaw = vi.spyOn(encryption, 'decryptRaw');


        await handleUpdateAccountSocketUpdate({
            accountUpdate: {
                settings: {
                    value: ciphertext,
                    version: 7,
                },
            },
            updateCreatedAt: 123,
            currentProfile: { ...profileDefaults },
            credentials,
            encryption,
            applyProfile,
            applySettings,
            log: { log: vi.fn() },
        });

        expect(decryptRaw).not.toHaveBeenCalled();
        expect(applySettings).toHaveBeenCalledWith(expect.objectContaining({ analyticsOptOut: true }), 7);
    });

    it('keeps the incumbent when a Plain settings update arrives on an E2EE Account', async () => {
        const { handleUpdateAccountSocketUpdate } = await import('./syncAccount');

        const applyProfile = vi.fn();
        const applySettings = vi.fn();
        const encryption = await Encryption.create(secret);
        const log = vi.fn();
        const getLocalSettings = vi.fn(() => ({ analyticsOptOut: false }));

        await handleUpdateAccountSocketUpdate({
            accountUpdate: {
                settingsV2: {
                    content: { t: 'plain', v: { analyticsOptOut: true } },
                    version: 9,
                },
            },
            updateCreatedAt: 123,
            currentProfile: { ...profileDefaults },
            credentials,
            encryption,
            applyProfile,
            applySettings,
            getLocalSettings,
            log: { log },
        });

        expect(applySettings).not.toHaveBeenCalled();
        expect(getLocalSettings).not.toHaveBeenCalled();
        expect(log).toHaveBeenCalledWith(expect.stringContaining('account_mode_downgrade_unverified'));
    });

    it('opens canonical account_scoped_v1 settingsV2 encrypted content without calling decryptRaw', async () => {
        const { handleUpdateAccountSocketUpdate } = await import('./syncAccount');

        const applyProfile = vi.fn();
        const applySettings = vi.fn();
        const machineKey = new Uint8Array(32).fill(7);
        const ciphertext = sealAccountScopedBlobCiphertext({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            kind: 'account_settings',
            material: { type: 'dataKey', machineKey },
            payload: { analyticsOptOut: true },
            randomBytes: () => new Uint8Array(24).fill(1),
        });

        const encryption = await Encryption.createFromContentKeyPair({ machineKey, publicKey: new Uint8Array(32) });
        const decryptRaw = vi.spyOn(encryption, 'decryptRaw');


        await handleUpdateAccountSocketUpdate({
            accountUpdate: {
                settingsV2: {
                    content: { t: 'encrypted', c: ciphertext },
                    version: 11,
                },
            },
            updateCreatedAt: 123,
            currentProfile: { ...profileDefaults },
            credentials,
            encryption,
            applyProfile,
            applySettings,
            log: { log: vi.fn() },
        });

        expect(decryptRaw).not.toHaveBeenCalled();
        expect(applySettings).toHaveBeenCalledWith(expect.objectContaining({ analyticsOptOut: true }), 11);
    });

    it('opens the first Settings push with the replacement key', async () => {
        const { handleUpdateAccountSocketUpdate } = await import('./syncAccount');
        const contentRoot = new Uint8Array(32).fill(19);
        const encryption = Encryption.createForRotatedAccount({
            contentKeyFingerprint: 'replacement-key',
            readContentRoot: async () => contentRoot.slice(),
        });
        const ciphertext = sealAccountScopedBlobCiphertext({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
            kind: 'account_settings',
            material: { type: 'contentRoot', contentRoot },
            payload: { analyticsOptOut: true },
            randomBytes: length => new Uint8Array(length).fill(1),
        });
        const applySettings = vi.fn();

        await handleUpdateAccountSocketUpdate({
            accountUpdate: { settingsV2: { content: { t: 'encrypted', c: ciphertext }, version: 15 } },
            updateCreatedAt: 123,
            currentProfile: { ...profileDefaults },
            credentials,
            encryption,
            applyProfile: vi.fn(),
            applySettings,
            log: { log: vi.fn() },
        });

        expect(applySettings).toHaveBeenCalledWith(expect.objectContaining({ analyticsOptOut: true }), 15);
    });

    it('keeps the newer pushed Settings when an earlier update finishes opening later', async () => {
        const { handleUpdateAccountSocketUpdate } = await import('./syncAccount');
        const contentRoot = new Uint8Array(32).fill(19);
        const predecessorRoot = new Uint8Array(32).fill(18);
        const historyStarted = createDeferred<void>();
        const releaseHistory = createDeferred<void>();
        const encryption = Encryption.createForRotatedAccount({
            contentKeyFingerprint: 'replacement-key',
            readContentRoot: async () => contentRoot.slice(),
            readHistory: {
                readContent: async () => {
                    historyStarted.resolve();
                    await releaseHistory.promise;
                    return { legacyContentKey: new Uint8Array(32), predecessorContentRoots: [predecessorRoot.slice()] };
                },
            },
        });
        const settingsScope = { serverId: 'settings-push-home', accountId: 'settings-push-account' };
        const applySettings = vi.fn();
        const cursor = vi.fn();
        const push = (version: number, root: Uint8Array, analyticsOptOut: boolean) => {
            const ciphertext = sealAccountScopedBlobCiphertext({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
                kind: 'account_settings',
                material: { type: 'contentRoot', contentRoot: root },
                payload: { analyticsOptOut },
                randomBytes: length => new Uint8Array(length).fill(version),
            });
            return handleUpdateAccountSocketUpdate({
                accountUpdate: { settingsV2: { content: { t: 'encrypted', c: ciphertext }, version } },
                updateCreatedAt: 123,
                updateSeq: version,
                recordPushedAccountSettingsCursor: cursor,
                currentProfile: { ...profileDefaults },
                credentials,
                encryption,
                settingsScope,
                applyProfile: vi.fn(),
                applySettings,
                log: { log: vi.fn() },
            });
        };

        const older = push(16, predecessorRoot, false);
        try {
            await Promise.race([historyStarted.promise, older]);
            await push(17, contentRoot, true);
            expect(readRetainedAccountSettingsRawSnapshot(settingsScope)).toMatchObject({
                version: 17, raw: { analyticsOptOut: true },
            });
        } finally {
            releaseHistory.resolve();
            await older;
        }

        expect(applySettings.mock.calls.map(([, version]) => version)).toEqual([17]);
        expect(cursor.mock.calls.map(([, , version]) => version)).toEqual([17]);
    });

    it('opens recovery-key secretbox history from the stored Settings socket field', async () => {
        const { handleUpdateAccountSocketUpdate } = await import('./syncAccount');
        const encryption = await Encryption.create(secret);
        const ciphertext = encryptSecretStringV1(JSON.stringify({ analyticsOptOut: true }), secret,
            () => new Uint8Array(24).fill(0xa2)).c;
        const applySettings = vi.fn();

        await handleUpdateAccountSocketUpdate({
            accountUpdate: { settings: { value: ciphertext, version: 12 } },
            updateCreatedAt: 123,
            currentProfile: { ...profileDefaults },
            credentials,
            encryption,
            applyProfile: vi.fn(),
            applySettings,
            log: { log: vi.fn() },
        });

        expect(applySettings).toHaveBeenCalledWith(expect.objectContaining({ analyticsOptOut: true }), 12);
    });

    it('rejects a raw cross-domain object without calling the ambiguous decryptor', async () => {
        const { handleUpdateAccountSocketUpdate } = await import('./syncAccount');
        const applySettings = vi.fn();
        const encryption = await Encryption.create(secret);
        const decryptRaw = vi.spyOn(encryption, 'decryptRaw');
        const log = vi.fn();

        await handleUpdateAccountSocketUpdate({
            accountUpdate: {
                settings: {
                    value: 'untagged-cross-domain-ciphertext',
                    version: 12,
                },
            },
            updateCreatedAt: 123,
            currentProfile: { ...profileDefaults },
            credentials,
            encryption,
            applyProfile: vi.fn(),
            applySettings,
            log: { log },
        });

        expect(decryptRaw).not.toHaveBeenCalled();
        expect(applySettings).not.toHaveBeenCalled();
        expect(log).toHaveBeenCalledWith(
            expect.stringContaining('no authenticated settings domain'),
        );
    });

    it('rejects a malformed settingsV2 envelope without replacing local settings with defaults', async () => {
        const { handleUpdateAccountSocketUpdate } = await import('./syncAccount');
        const applySettings = vi.fn();
        const log = vi.fn();

        await handleUpdateAccountSocketUpdate({
            accountUpdate: {
                settingsV2: {
                    content: { t: 'unexpected', v: { analyticsOptOut: true } },
                    version: 13,
                },
            },
            updateCreatedAt: 123,
            currentProfile: { ...profileDefaults },
            credentials,
            encryption: null,
            applyProfile: vi.fn(),
            applySettings,
            log: { log },
        });

        expect(applySettings).not.toHaveBeenCalled();
        expect(log).toHaveBeenCalledWith(
            expect.stringContaining('Invalid account settings stored content'),
        );
    });

    it('re-seals socket settings secrets through the canonical local key set', async () => {
        const { handleUpdateAccountSocketUpdate } = await import('./syncAccount');
        const applySettings = vi.fn();
        const machineKey = new Uint8Array(32).fill(7);
        const previousSettingsKey = new Uint8Array(32).fill(8);
        const currentSettingsKey = new Uint8Array(32).fill(9);
        const encryptedValue = encryptSecretStringV1(
            'retained-secret',
            previousSettingsKey,
            (length) => new Uint8Array(length).fill(1),
        );
        const ciphertext = sealAccountScopedBlobCiphertext({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            kind: 'account_settings',
            material: { type: 'dataKey', machineKey },
            payload: {
                secrets: [{
                    id: 'secret-1',
                    name: 'Secret',
                    kind: 'apiKey',
                    encryptedValue: {
                        _isSecretValue: true,
                        encryptedValue,
                    },
                    createdAt: 1,
                    updatedAt: 1,
                }],
            },
            randomBytes: () => new Uint8Array(24).fill(2),
        });

        await handleUpdateAccountSocketUpdate({
            accountUpdate: {
                settingsV2: {
                    content: { t: 'encrypted', c: ciphertext },
                    version: 14,
                },
            },
            updateCreatedAt: 123,
            currentProfile: { ...profileDefaults },
            credentials,
            encryption: await Encryption.createFromContentKeyPair({ machineKey, publicKey: new Uint8Array(32) }),
            settingsSecretsKey: currentSettingsKey,
            settingsSecretsReadKeys: [previousSettingsKey],
            applyProfile: vi.fn(),
            applySettings,
            log: { log: vi.fn() },
        });

        const appliedSecret = applySettings.mock.calls[0]?.[0]?.secrets?.[0]?.encryptedValue;
        expect(decryptSecretValueV1(appliedSecret, currentSettingsKey)).toBe('retained-secret');
    });
});
