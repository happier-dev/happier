import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';
import { defineSettingsPage } from '@/components/settings/catalog/settingDeclarations';

/** The searchable settings of the `diagnosis` page. Rows render their labels from these declarations. */
export const DIAGNOSIS_SETTINGS = defineSettingsPage({
    pageId: 'diagnosis',
    sections: {
        overview: {
            titleKey: 'diagnosis.sections.overview',
            settings: {
                activeServer: {},
            },
        },
        page: {
            settings: {
                copyReport: {},
            },
        },
    },
});

/** Debug Mode is rendered by Developer Tools and keeps its existing Action anchor. */
export const DEVELOPER_DEBUG_SETTINGS = defineSettingsPage({
    pageId: 'diagnosis',
    subpage: { id: 'developerTools', route: '/dev', titleKey: 'settings.developerTools', anchors: 'page' },
    sections: {
        overview: {
            settings: { debugMode: { host: isDevRouteEnabled } },
        },
    },
});
