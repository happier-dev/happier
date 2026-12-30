import { builtInSettingUiDeclaration, defineSettingsPage } from '@/components/settings/catalog/settingDeclarations';
import { identitySettingHomeId } from '@/components/settings/identity/identitySettingsRoutes';

import { homeAdministrationOverviewPath } from './homeAdministrationRoutes';

const homeNameDeclaration = builtInSettingUiDeclaration('homeAdministration.overview.homeName');

/** What Overview renders as a setting, found by its name in search. */
export const HOME_OVERVIEW_SETTINGS = defineSettingsPage({
    pageId: 'homeAdministration',
    subpage: {
        id: 'overview',
        titleKey: 'homeGovernance.title',
        route: (context) => {
            const serverId = identitySettingHomeId(context);
            return serverId ? homeAdministrationOverviewPath(serverId) : null;
        },
    },
    sections: {
        thisHome: { titleKey: 'homeGovernance.overviewPage.thisHome', settings: {
            homeName: homeNameDeclaration,
        } },
    },
});
