import { resolveBuildAccountServiceUrl } from '@happier-dev/cli-common/happierCloud';
import { getOrganizationPolicyPluginCatalog } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { createHappierCommunitySourceV1, listRegistrySourcesV1 } from '@happier-dev/protocol/registries';

import { readOrganizationPolicy } from '@/sync/domains/organizationPolicy/organizationPolicy';

export const APP_HAPPIER_COMMUNITY_SOURCE = createHappierCommunitySourceV1(resolveBuildAccountServiceUrl());

export function listAppRegistrySources(input: Omit<Parameters<typeof listRegistrySourcesV1>[0], 'communitySource' | 'organizationCatalog'>) {
    return listRegistrySourcesV1({ ...input, communitySource: APP_HAPPIER_COMMUNITY_SOURCE,
        organizationCatalog: getOrganizationPolicyPluginCatalog(readOrganizationPolicy()) });
}
