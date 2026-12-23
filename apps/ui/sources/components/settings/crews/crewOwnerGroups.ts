import * as React from 'react';

import { useTeamsDirectory } from '@/hooks/teams/useTeamsDirectory';
import { readArtifactAccessCapabilities } from '@/sync/domains/artifacts/artifactAccessCapabilities';
import { t } from '@/text';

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

export type CrewOwnerGroup = Readonly<{ key: string; title: string; items: readonly CrewSummary[] }>;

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
    const yours: CrewSummary[] = [];
    const shared: CrewSummary[] = [];
    const teams = new Map<string, CrewSummary[]>();
    for (const item of items) {
        if (needle && !item.name.toLocaleLowerCase().includes(needle)) continue;
        const { teamId, yours: own } = readCrewOwnership(item);
        if (teamId) {
            const list = teams.get(teamId);
            if (list) list.push(item);
            else teams.set(teamId, [item]);
        } else if (own) yours.push(item);
        else shared.push(item);
    }
    const groups: CrewOwnerGroup[] = [];
    if (yours.length > 0) groups.push({ key: 'yours', title: t('crews.yourCrews'), items: yours });
    for (const [teamId, teamItems] of teams) {
        const name = teamName(teamId);
        groups.push({ key: `team:${teamId}`, title: name ? t('crews.fromTeam', { name }) : t('crews.fromYourTeam'), items: teamItems });
    }
    if (shared.length > 0) groups.push({ key: 'shared', title: t('crews.factShared'), items: shared });
    return groups;
}

/** Team names for the owner groups, read only while some listed crew is Team-owned. */
export function useCrewOwnerGroups(items: readonly CrewSummary[], query = ''): readonly CrewOwnerGroup[] {
    const teamOwned = items.some(item => readCrewOwnership(item).teamId !== null);
    const directory = useTeamsDirectory({ archived: 'active', enabled: teamOwned });
    const names = React.useMemo(() => new Map(directory.rows.map(({ team }) => [team.id, team.name] as const)), [directory.rows]);
    return React.useMemo(() => groupCrewsByOwner(items, teamId => names.get(teamId) ?? null, query), [items, names, query]);
}
