import { FEATURE_IDS, getCanonicalFeatureId } from '@happier-dev/protocol/features/catalog';

import {
    builtInSettingsPageSections,
    defineSettingsPage,
    type SettingDeclaration,
} from '@/components/settings/catalog/settingDeclarations';
import { identitySettingHomeId } from '@/components/settings/identity/identitySettingsRoutes';

import { homeAdministrationHappierCloudPath } from './homeAdministrationRoutes';
import { homeOffersCloudSwitches } from './homeConsoleDestinations';
import { HOME_CLOUD_FEATURE_FAMILY, familyOf } from './homeFeatureRows';

/** One declared row per Happier Cloud switch, keyed by its feature id, as Features keys its own. */
function cloudSwitchSettings(): Record<string, SettingDeclaration> {
    const declared = builtInSettingsPageSections('homeAdministration.cloud').switches?.settings ?? {};
    return Object.fromEntries(FEATURE_IDS
        .filter((id) => familyOf(id) === HOME_CLOUD_FEATURE_FAMILY && getCanonicalFeatureId(id) === id && Object.hasOwn(declared, id))
        .map((id) => [id, declared[id]]));
}

/** What people on a self-hosted Home may use from Happier Cloud (owner 2026-12-05 §5), found by name in search. */
export const HOME_CLOUD_SETTINGS = defineSettingsPage({
    pageId: 'homeAdministration',
    subpage: {
        id: 'cloud',
        titleKey: 'homeGovernance.cloud.title',
        route: (context) => {
            const serverId = identitySettingHomeId(context);
            // Happier Cloud has no Cloud switches page, so search offers no row there.
            return serverId && homeOffersCloudSwitches(serverId) ? homeAdministrationHappierCloudPath(serverId) : null;
        },
    },
    sections: {
        switches: { titleKey: 'homeGovernance.cloud.switches', settings: cloudSwitchSettings() },
    },
});
