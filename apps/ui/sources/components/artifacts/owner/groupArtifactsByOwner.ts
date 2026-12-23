import { t } from '@/text';

export type ArtifactOwnerGroupId = 'yours' | 'shared' | `team:${string}`;

export type ArtifactOwnerGroup<T> = Readonly<{
    key: ArtifactOwnerGroupId;
    title: string;
    items: readonly T[];
}>;

export function groupArtifactsByOwner<T>(
    items: readonly T[],
    readOwner: (item: T) => Readonly<{ teamId: string | null; yours: boolean }>,
    teamName: (teamId: string) => string | null,
): readonly ArtifactOwnerGroup<T>[] {
    const yours: T[] = [];
    const shared: T[] = [];
    const teams = new Map<string, T[]>();
    for (const item of items) {
        const owner = readOwner(item);
        if (owner.teamId) {
            const list = teams.get(owner.teamId);
            if (list) list.push(item);
            else teams.set(owner.teamId, [item]);
        } else if (owner.yours) yours.push(item);
        else shared.push(item);
    }
    const groups: ArtifactOwnerGroup<T>[] = [];
    if (yours.length > 0) groups.push({ key: 'yours', title: t('crews.yourCrews'), items: yours });
    for (const [teamId, teamItems] of teams) {
        const name = teamName(teamId);
        groups.push({ key: `team:${teamId}`, title: name ? t('crews.fromTeam', { name }) : t('crews.fromYourTeam'), items: teamItems });
    }
    if (shared.length > 0) groups.push({ key: 'shared', title: t('crews.factShared'), items: shared });
    return groups;
}
