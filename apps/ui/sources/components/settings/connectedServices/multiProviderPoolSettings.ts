import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { defineSettingsPage } from '@/components/settings/catalog/settingDeclarations';

export const MULTI_PROVIDER_POOL_SETTINGS = defineSettingsPage({
    pageId: 'connectedServices',
    subpage: { id: 'pools', anchors: 'page', route: SETTINGS_ROUTES.connectedServicesPools, titleKey: 'multiProviderPools.title' },
    sections: {
        pools: {
            titleKey: 'multiProviderPools.title',
            settings: { multiProviderPools: {}, defaultMultiProviderPool: {} },
        },
    },
});
