import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { defineSettingsPage, settingsHosts } from '@/components/settings/catalog/settingDeclarations';
import { sessionBusySendBehaviorStorage } from '@happier-dev/protocol/actions/settings/accountSettingBindings';

/** The searchable settings of Sessions › Composer (a sub-page linked from Sessions). */
export const SESSION_COMPOSER_SETTINGS = defineSettingsPage({
    pageId: 'session',
    subpage: { id: 'composer', route: SETTINGS_ROUTES.sessionComposer, titleKey: 'settingsSession.composer.title' },
    sections: {
        newSessions: {
            titleKey: 'settingsSessionPages.composer.newSessionsSection',
            settings: {
                draftEntry: {},
                afterSend: {},
                presentation: {},
            },
        },
        typing: {
            titleKey: 'settingsSessionPages.composer.typingSection',
            settings: {
                enterToSend: {},
                keepFocus: {},
                typeToFocus: { host: settingsHosts.web },
                historyScope: { host: settingsHosts.web },
            },
        },
        sending: {
            titleKey: 'settingsSession.messageSending.title',
            settings: {
                sendMode: { storage: sessionBusySendBehaviorStorage },
                nonSteerablePrompt: {},
            },
        },
        inactiveSessions: {
            titleKey: 'settingsSessionPages.composer.inactiveSessionsSection',
            settings: {
                inactiveResume: {},
            },
        },
        pendingQueue: {
            titleKey: 'settingsSessionPages.composer.pendingSection',
            settings: {
                pendingTiming: {},
                pendingDrain: {},
            },
        },
        layout: {
            titleKey: 'settingsSessionPages.composer.layoutSection',
            settings: {
                customize: { operation: { kind: 'interaction', requiresHumanInteraction: true } },
                actionBar: {},
                chipDensity: {},
                glass: {},
            },
        },
        banners: {
            titleKey: 'settingsSession.banners.title',
            settings: {
                rememberBanners: {},
            },
        },
    },
});
