import * as React from 'react';

import { groupArtifactsByOwner, type ArtifactOwnerGroup } from '@/components/artifacts/owner/groupArtifactsByOwner';
import { useTeamsDirectory } from '@/hooks/teams/useTeamsDirectory';
import { readArtifactAccessCapabilities } from '@/sync/domains/artifacts/artifactAccessCapabilities';

import type { CrewSummary } from './crewEditorActions';

type OwnedCrew = Pick<CrewSummary, 'access' | 'owner' | 'canManageGrants' | 'canDelete'>;

/**
 * Whose a crew is, and what this person may do with it besides editing. `access` is `owner` only for their own Account's
 * crew: a Team's crew has no owner Account, and the Home says what its managers may do.
 */
export function readCrewOwnership(crew: OwnedCrew): Readonly<{ teamId: string | null; yours: boolean; canShare: boolean; canDelete: boolean }> {
    const teamId = crew.owner?.kind === 'team' ? crew.owner.teamId : null;
    const { isOwner, canManage, canShare } = readArtifactAccessCapabilities(crew);
    return { teamId, yours: isOwner, canShare, canDelete: teamId === null ? isOwner : canManage };
}

export type CrewOwnerGroup = ArtifactOwnerGroup<CrewSummary>;

/**
 * The Crews home and its rail group the same way (lab crewsHome): yours, then one group per Team that owns crews
 * ("From Acme"), then what people shared with you. A Team-owned crew sits under its Team whatever your access,
 * so a Team's crews read as that Team's. Empty groups drop out; `query` matches the crew's name.
 */
export function groupCrewsByOwner(
    items: readonly CrewSummary[],
    teamName: (teamId: string) => string | null,
    query = '',
): readonly CrewOwnerGroup[] {
    const needle = query.trim().toLocaleLowerCase();
    const matches = needle ? items.filter(item => item.name.toLocaleLowerCase().includes(needle)) : items;
    return groupArtifactsByOwner(matches, readCrewOwnership, teamName);
}

/** Team names for the owner groups, read only while some listed crew is Team-owned. */
export function useCrewOwnerGroups(items: readonly CrewSummary[], query = ''): readonly CrewOwnerGroup[] {
    const teamOwned = items.some(item => readCrewOwnership(item).teamId !== null);
    const directory = useTeamsDirectory({ archived: 'active', enabled: teamOwned });
    const names = React.useMemo(() => new Map(directory.rows.map(({ team }) => [team.id, team.name] as const)), [directory.rows]);
    return React.useMemo(() => groupCrewsByOwner(items, teamId => names.get(teamId) ?? null, query), [items, names, query]);
}
