import { describe, expect, it, vi } from 'vitest';

import { profileDefaults } from '@/sync/domains/profiles/profile';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { EncryptionMaterialUnavailableError } from '@/sync/encryption/encryption';
import { savePendingAccountSettings } from '@/sync/domains/state/accountSettingsPersistence';
import type { ThemeProfileV1 } from '@/theme/profiles/themeProfileTypes';

vi.mock('expo-constants', () => ({
    default: {},
}));

vi.mock('expo-notifications', () => ({
    getPermissionsAsync: vi.fn(),
    requestPermissionsAsync: vi.fn(),
    getExpoPushTokenAsync: vi.fn(),
}));

describe('handleUpdateAccountSocketUpdate settingsV2 (plain)', () => {
    it('applies settingsV2 plaintext content and preserves local server-selection keys', async () => {
        const { handleUpdateAccountSocketUpdate } = await import('./syncAccount');

        const applyProfile = vi.fn();
        const applySettings = vi.fn();
        const encryption = await createEncryptionFromAuthCredentials({ token: 'plain-token' });
        const secret = {
            id: 'secret-a', name: 'API key', kind: 'apiKey',
            encryptedValue: { _isSecretValue: true, value: 'plain-secret' },
            createdAt: 1, updatedAt: 1,
        };

        await handleUpdateAccountSocketUpdate({
            accountUpdate: {
                settingsV2: {
                    content: { t: 'plain', v: { analyticsOptOut: true, secrets: [secret] } },
                    version: 5,
                },
            },
            updateCreatedAt: 123,
            currentProfile: { ...profileDefaults },
            encryption,
            applyProfile,
            applySettings,
            getLocalSettings: () => ({
                serverSelectionGroups: [{ id: 'grp-dev', name: 'Dev', serverIds: ['server-a'] }],
                serverSelectionActiveTargetKind: 'group',
                serverSelectionActiveTargetId: 'grp-dev',
            }),
            log: { log: vi.fn() },
        });

        expect(applySettings).toHaveBeenCalledWith(
            expect.objectContaining({
                analyticsOptOut: true,
                secrets: [secret],
                serverSelectionGroups: [{ id: 'grp-dev', name: 'Dev', serverIds: ['server-a'], presentation: 'grouped' }],
                serverSelectionActiveTargetKind: 'group',
                serverSelectionActiveTargetId: 'grp-dev',
            }),
            5,
        );
        expect(encryption.hasEncryptionMaterial()).toBe(false);
    });

    it('uses the durable theme edit when the socket applies an Account settings update', async () => {
        const { handleUpdateAccountSocketUpdate } = await import('./syncAccount');
        const encryption = await createEncryptionFromAuthCredentials({ token: 'plain-token' });
        const scope = { serverId: 'server-a', accountId: 'account-a' };
        const applySettings = vi.fn();
        const theme = (id: string): ThemeProfileV1 => ({
            schemaVersion: 1, id, name: id,
            createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z',
            base: { light: 'light', dark: 'dark' }, assetAppearance: 'dark', overrides: { light: {}, dark: {} },
        });

        const update = (version: number) => handleUpdateAccountSocketUpdate({
            accountUpdate: {
                settingsV2: { content: { t: 'plain', v: { themeProfiles: [theme('server')] } }, version },
            },
            updateCreatedAt: 123,
            currentProfile: { ...profileDefaults },
            encryption,
            settingsScope: scope,
            applyProfile: vi.fn(),
            applySettings,
            getPendingSettings: () => ({ analyticsOptOut: true, themeProfiles: [theme('stale-tab')] }),
            log: { log: vi.fn() },
        });

        try {
            savePendingAccountSettings(scope, { themeProfiles: [theme('durable-tab')] });
            await update(6);
            expect(applySettings).toHaveBeenLastCalledWith(expect.objectContaining({
                analyticsOptOut: true,
                themeProfiles: [theme('durable-tab')],
            }), 6);

            savePendingAccountSettings(scope, { themeProfiles: [theme('completed-migration')] }, {
                edits: [], legacyProfileIds: {}, acknowledged: true,
            });
            await update(7);
            expect(applySettings).toHaveBeenLastCalledWith(expect.objectContaining({
                analyticsOptOut: true,
                themeProfiles: [theme('server')],
            }), 7);
        } finally {
            savePendingAccountSettings(scope, {});
        }
    });

    it('rejects encrypted socket settings when account encryption material is absent', async () => {
        const { handleUpdateAccountSocketUpdate } = await import('./syncAccount');
        const encryption = await createEncryptionFromAuthCredentials({ token: 'plain-token' });
        const applySettings = vi.fn();
        const log = { log: vi.fn() };

        await handleUpdateAccountSocketUpdate({
            accountUpdate: { settingsV2: { content: { t: 'encrypted', c: 'ciphertext' }, version: 6 } },
            updateCreatedAt: 123,
            currentProfile: { ...profileDefaults },
            encryption,
            applyProfile: vi.fn(),
            applySettings,
            log,
        });

        expect(applySettings).not.toHaveBeenCalled();
        expect(log.log).toHaveBeenCalledWith(expect.stringContaining(new EncryptionMaterialUnavailableError().message));
    });
});
