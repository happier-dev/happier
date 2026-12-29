import { resolveBuildCatalogServiceUrl } from '@happier-dev/cli-common/happierCloud';
import { getOrganizationPolicyPluginCatalog } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { createHappierCommunitySourceV1, createPluginRegistrySourceDescriptorV1, listRegistrySourcesV1,
    type RegistryFetchContextV1, type RegistrySourceDescriptorV1 } from '@happier-dev/protocol/registries';
import { PLUGIN_MANIFEST as deploymentTemplates } from '../../../../packages/plugins/deployment-templates/src/manifest';
import starterCatalog from '../../../../packages/plugins/deployment-templates/resources/registry/starters.json';

import { createPluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { readOrganizationPolicy } from '@/sync/domains/organizationPolicy/organizationPolicy';

export const APP_HAPPIER_COMMUNITY_SOURCE = createHappierCommunitySourceV1(resolveBuildCatalogServiceUrl());

const starterDeclaration = deploymentTemplates.contributes?.registrySources?.find(source => source.id === 'starters');
if (!starterDeclaration) throw new Error('Missing bundled project starters declaration');
const starterTitle = starterDeclaration.title;
const appStarterSource = createPluginRegistrySourceDescriptorV1({
    pluginId: deploymentTemplates.id,
    pluginVersion: deploymentTemplates.version,
    occurrenceId: 'bundled-app',
    definition: starterDeclaration,
    suppliers: [],
});
const starterContent = { text: JSON.stringify(starterCatalog), fetchedAt: 0 };
const appStarterContent: RegistryFetchContextV1['packageContent'] = { read: async () => starterContent };

export function appRegistryPackageContent(source: RegistrySourceDescriptorV1): RegistryFetchContextV1['packageContent'] {
    if (source.id === appStarterSource.id) return appStarterContent;
}

export function listAppRegistrySources(input: Omit<Parameters<typeof listRegistrySourcesV1>[0], 'communitySource' | 'organizationCatalog'>) {
    const localize = createPluginLocalizedTextResolver({ projection: null });
    const starterSource = { ...appStarterSource, title: localize(deploymentTemplates.id, starterTitle) };
    // Keep the installed contribution's identity so source composition admits the App copy once.
    return listRegistrySourcesV1({ ...input, pluginSources: [starterSource, ...input.pluginSources],
        communitySource: APP_HAPPIER_COMMUNITY_SOURCE,
        organizationCatalog: getOrganizationPolicyPluginCatalog(readOrganizationPolicy()) });
}
