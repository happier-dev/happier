import { resolveBuildAccountServiceUrl } from '@happier-dev/cli-common/happierCloud';
import { createHappierCommunitySourceV1, listRegistrySourcesV1 } from '@happier-dev/protocol/registries';

export const APP_HAPPIER_COMMUNITY_SOURCE = createHappierCommunitySourceV1(resolveBuildAccountServiceUrl());

export function listAppRegistrySources(input: Omit<Parameters<typeof listRegistrySourcesV1>[0], 'communitySource'>) {
    return listRegistrySourcesV1({ ...input, communitySource: APP_HAPPIER_COMMUNITY_SOURCE });
}
