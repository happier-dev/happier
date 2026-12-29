import * as React from 'react';

import { describeArtifactTeam, groupArtifactsByOwner, readArtifactRowOwnerCaption } from '@/components/artifacts/owner/groupArtifactsByOwner';
import { useArtifactOwnerFilter } from '@/components/artifacts/owner/useArtifactOwnerFilter';
import type { ProfileGroups } from '@/sync/domains/profiles/profileGrouping';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { ProfileCatalogSnapshot } from '@/sync/store/settings/profileCatalogSnapshot';
import { useProfileCatalogSelection } from '@/sync/store/useProfileCatalog';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';

const selectArtifacts = (snapshot: ProfileCatalogSnapshot | null) => snapshot?.artifactsById;

const presetArtifact = (artifacts: ProfileCatalogSnapshot['artifactsById'] | undefined, profile: object) =>
    'artifactId' in profile && typeof profile.artifactId === 'string' ? artifacts?.get(profile.artifactId) : undefined;

function readPresetOwnership(profile: object, artifact: ReturnType<typeof presetArtifact>) {
    return {
        teamId: artifact?.owner?.kind === 'team' ? artifact.owner.teamId : null,
        yours: !('shared' in profile && profile.shared === true),
    };
}

/** Names the Team a Preset belongs to, for a list that doesn't stand under its owner. */
export function useDescribePresetTeam(scope: ServerAccountScope | null | undefined) {
    const artifacts = useProfileCatalogSelection(scope ?? null, selectArtifacts);
    return React.useCallback((profile: object) => describeArtifactTeam(presetArtifact(artifacts, profile)), [artifacts]);
}

export function usePresetOwnerGroups(groups: ProfileGroups, enabled: boolean) {
    const scope = useAccountSettingsScope(enabled);
    const artifacts = useProfileCatalogSelection(enabled ? scope : null, selectArtifacts);
    const ownerGroups = React.useMemo(() => {
        if (!enabled) return [];
        return groupArtifactsByOwner(
            [...groups.favoriteProfiles.filter(profile => !profile.isBuiltIn), ...groups.customProfiles, ...groups.sharedProfiles],
            profile => {
                const artifact = presetArtifact(artifacts, profile);
                return { ...readPresetOwnership(profile, artifact), teamName: artifact?.ownerDisplayName };
            },
        );
    }, [artifacts, enabled, groups]);
    const filter = useArtifactOwnerFilter(ownerGroups, 'settings.profiles.ownerFilter');
    const visibleGroups = React.useMemo(() => ownerGroups
        .filter(group => !filter.owner || group.key === filter.owner)
        .map(group => ({ ...group, items: filter.owner ? group.items : group.items.filter(item => !groups.favoriteIds.has(item.id)) })),
    [filter.owner, groups.favoriteIds, ownerGroups]);
    const describeOwner = React.useCallback((profile: object, heading?: string) => {
        const artifact = presetArtifact(artifacts, profile);
        return readArtifactRowOwnerCaption(readPresetOwnership(profile, artifact), artifact?.ownerDisplayName, heading);
    }, [artifacts]);
    return { ...filter, visibleGroups, describeOwner };
}
