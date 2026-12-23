import { defineSettingsPage } from '@/components/settings/catalog/settingDeclarations';

/** These rows open the existing Plans controls on the selected Home. */
export const PLAN_SUPPORTER_SETTINGS = defineSettingsPage({
    pageId: 'plan',
    sections: {
        supporterPerks: {
            settings: {
                supporterRing: {},
                supporterCredits: {},
            },
        },
    },
});
