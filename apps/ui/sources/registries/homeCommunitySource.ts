import * as React from 'react';
import { createHomeCommunitySourceV1, type RegistryRemoteSourceDescriptorV1 } from '@happier-dev/protocol/registries';

import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { isRuntimeFeatureEnabled } from '@/sync/domains/features/featureDecisionInputs';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById, readServerProfileHomeName, subscribeServerProfiles, type ServerProfile } from '@/sync/domains/server/serverProfiles';
import { useAccountSettingsScope } from '@/sync/store/settingsReadHooks';
import { t } from '@/text';

/** Where other people read what is published on a Home. */
export function readHomeCommunityIndexUrl(home: Pick<ServerProfile, 'publicServerUrl' | 'canonicalServerUrl' | 'serverUrl'>): string {
    return home.publicServerUrl ?? home.canonicalServerUrl ?? home.serverUrl;
}

/** The Home's own Community index as a Store source. Whether the Home offers one is the `communityIndex` decision's answer. */
export function describeHomeCommunitySource(serverId: string): RegistryRemoteSourceDescriptorV1 | null {
    const home = getServerProfileById(serverId);
    return home ? createHomeCommunitySourceV1({ indexUrl: readHomeCommunityIndexUrl(home),
        title: readServerProfileHomeName(home) ?? t('capabilities.store.community.publish.listedOnValue') }) : null;
}

export async function readHomeCommunitySource(serverId: string, signal?: AbortSignal): Promise<RegistryRemoteSourceDescriptorV1 | null> {
    return await isRuntimeFeatureEnabled({ featureId: 'communityIndex', serverId, signal }) ? describeHomeCommunitySource(serverId) : null;
}

/** Follows the given Account's Home, or the active one. */
export function useHomeCommunitySource(scope?: ServerAccountScope | null, enabled = true): RegistryRemoteSourceDescriptorV1 | null {
    const activeScope = useAccountSettingsScope(enabled && scope === undefined);
    const serverId = enabled ? (scope === undefined ? activeScope : scope)?.serverId : undefined;
    const offered = useFeatureEnabled(serverId ? 'communityIndex' : null, { scopeKind: 'spawn', serverId });
    const read = React.useCallback(() => offered && serverId ? JSON.stringify(describeHomeCommunitySource(serverId)) : 'null', [offered, serverId]);
    const source = React.useSyncExternalStore(subscribeServerProfiles, read, read);
    return React.useMemo(() => JSON.parse(source) as RegistryRemoteSourceDescriptorV1 | null, [source]);
}
