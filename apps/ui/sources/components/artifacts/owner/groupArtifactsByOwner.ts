import { artifactOwnerGroupId, groupArtifactsByOwner as groupOwnerItems, type ArtifactOwnerGroup, type ArtifactOwnerGroupFacts } from '@happier-dev/plugin-ui';

import type { Artifact } from '@/sync/domains/artifacts/artifactTypes';
import { t } from '@/text';

export type { ArtifactOwnerGroup, ArtifactOwnerGroupId } from '@happier-dev/plugin-ui';

/** The Teams whose members can all open an item: the one that owns it, and those it is shared with. */
export function readArtifactTeamIds(item: Pick<Artifact, 'owner' | 'sharedTeamIds'>): readonly string[] {
    return [...(item.owner?.kind === 'team' ? [item.owner.teamId] : []), ...(item.sharedTeamIds ?? [])];
}

const teamLine = (name?: string | null) => name ? t('crews.fromTeam', { name }) : t('crews.fromYourTeam');

/** "From Acme" for an item a Team owns, where a list doesn't stand under its owner; nothing for any other. */
export function describeArtifactTeam(item: Pick<Artifact, 'owner' | 'ownerDisplayName'> | undefined): string | undefined {
    return item?.owner?.kind === 'team' ? teamLine(item.ownerDisplayName) : undefined;
}

/** An owner caption adds information where the heading doesn't already name the owner. */
export function readArtifactRowOwnerCaption(owner: Pick<ArtifactOwnerGroupFacts, 'teamId' | 'yours'>,
    name: string | null | undefined, heading?: string | null): string | undefined {
    const groupId = artifactOwnerGroupId(owner);
    if (groupId === 'yours' || (groupId !== 'shared' && groupId === heading)) return undefined;
    return name ?? undefined;
}

export function groupArtifactsByOwner<T>(
    items: readonly T[],
    readOwner: (item: T) => ArtifactOwnerGroupFacts,
): readonly ArtifactOwnerGroup<T>[] {
    return groupOwnerItems(items, readOwner, {
        yours: t('projects.sources.groupYours'),
        shared: t('crews.factShared'),
        team: teamLine,
    });
}
