import * as React from 'react';

import { groupArtifactsByOwner } from '@/components/artifacts/owner/groupArtifactsByOwner';
import { useArtifactOwnerFilter } from '@/components/artifacts/owner/useArtifactOwnerFilter';
import type { ProfileGroups } from '@/sync/domains/profiles/profileGrouping';
import type { ProfileCatalogSnapshot } from '@/sync/store/settings/profileCatalogSnapshot';
import { useProfileCatalogSelection } from '@/sync/store/useProfileCatalog';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';

const selectArtifacts = (snapshot: ProfileCatalogSnapshot | null) => snapshot?.artifactsById;

export function usePresetOwnerGroups(groups: ProfileGroups, enabled: boolean) {
    const scope = useAccountSettingsScope(enabled);
    const artifacts = useProfileCatalogSelection(enabled ? scope : null, selectArtifacts);
    const ownerGroups = React.useMemo(() => {
        if (!enabled) return [];
        const teamNames = new Map<string, string>();
        return groupArtifactsByOwner(
            [...groups.favoriteProfiles.filter(profile => !profile.isBuiltIn), ...groups.customProfiles, ...groups.sharedProfiles],
            profile => {
                const artifact = 'artifactId' in profile && typeof profile.artifactId === 'string'
                    ? artifacts?.get(profile.artifactId) : undefined;
                if (artifact?.owner?.kind === 'team') {
                    const { teamId } = artifact.owner;
                    if (artifact.ownerDisplayName) teamNames.set(teamId, artifact.ownerDisplayName);
                    return { teamId, yours: false };
                }
                return { teamId: null, yours: !('shared' in profile && profile.shared === true) };
            },
            id => teamNames.get(id) ?? null,
        );
    }, [artifacts, enabled, groups]);
    const filter = useArtifactOwnerFilter(ownerGroups, 'settings.profiles.ownerFilter');
    const visibleGroups = React.useMemo(() => ownerGroups
        .filter(group => !filter.owner || group.key === filter.owner)
        .map(group => ({ ...group, items: filter.owner ? group.items : group.items.filter(item => !groups.favoriteIds.has(item.id)) })),
    [filter.owner, groups.favoriteIds, ownerGroups]);
    return { ...filter, visibleGroups };
}
