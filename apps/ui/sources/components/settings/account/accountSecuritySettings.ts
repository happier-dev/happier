import { defineSettingsPage } from '@/components/settings/catalog/settingDeclarations';
import { accountNotificationStorageBinding } from '@/components/settings/notifications/notificationPreferences';

/**
 * Sign-in & security's searchable settings. Rows render their labels from these declarations.
 * The encryption controls are not declared: they render only while the Account can change its mode on this
 * Home (`canChangeAccountEncryptionMode`), and a page-level declaration cannot follow that decision, so search would offer rows that are not there.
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
