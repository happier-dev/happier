import { defineSettingsPage } from '@/components/settings/catalog/settingDeclarations';
import { pqcWriterActivationEnabled } from '@happier-dev/protocol/crypto/pqcWriterActivation';
import { accountNotificationStorageBinding } from '@/components/settings/notifications/notificationPreferences';

/**
 * Sign-in & security's searchable settings. Rows render their labels from these declarations.
 * The encryption controls are not declared: they render only behind `encryption.accountOptOut`, and a
 * page-level declaration cannot follow that gate, so search would offer rows that are not there.
 */
export const ACCOUNT_SECURITY_SETTINGS = defineSettingsPage({
    pageId: 'accountSecurity',
    sections: {
        emailPassword: {
            titleKey: 'settingsAccount.nativePassword.securitySectionTitle',
            settings: {
                signInEmail: {},
                password: {},
            },
        },
        backup: {
            titleKey: 'settingsAccount.backup',
            settings: {
                recoveryKey: {},
            },
        },
        notifications: {
            titleKey: 'settingsAccount.notificationsSectionTitle',
            // The push sender applies this choice only after PQC switch-on; until then the row and its search result stay hidden.
            host: () => pqcWriterActivationEnabled,
            settings: {
                encryptedNotificationsOnly: { storage: accountNotificationStorageBinding('encryptedContentOnly') },
            },
        },
        sessions: {
            titleKey: 'settingsAccount.sessionsSectionTitle',
            settings: {
                signedInDevices: {},
                signOutEverywhere: {},
            },
        },
    },
});
