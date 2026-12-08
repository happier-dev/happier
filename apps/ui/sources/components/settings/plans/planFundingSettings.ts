import { defineSettingsPage } from '@/components/settings/catalog/settingDeclarations';

/** How Happier is funded's searchable settings. Rows render their labels from these declarations. */
export const PLAN_FUNDING_SETTINGS = defineSettingsPage({
    pageId: 'planFunding',
    sections: {
        referralLinks: {
            titleKey: 'planSurface.funding.referralTitle',
            settings: {
                showReferralLinks: {},
            },
        },
    },
});
