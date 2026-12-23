import * as React from 'react';

import { groupArtifactsByOwner, type ArtifactOwnerGroup } from '@/components/artifacts/owner/groupArtifactsByOwner';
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
 * so a Team's crews read as that Team's.
 */
export function groupCrewsByOwner(
    items: readonly CrewSummary[],
): readonly CrewOwnerGroup[] {
    const names = new Map<string, string>();
    for (const { owner, ownerDisplayName } of items) {
        if (owner?.kind === 'team' && ownerDisplayName) names.set(owner.teamId, ownerDisplayName);
    }
    return groupArtifactsByOwner(items, readCrewOwnership, teamId => names.get(teamId) ?? null);
}

export function useCrewOwnerGroups(items: readonly CrewSummary[]): readonly CrewOwnerGroup[] {
    return React.useMemo(() => groupCrewsByOwner(items), [items]);
}
