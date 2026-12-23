import { t } from '@/text';

export type ArtifactOwnerGroupId = 'yours' | 'shared' | `team:${string}`;

export type ArtifactOwnerGroup<T> = Readonly<{
    key: ArtifactOwnerGroupId;
    title: string;
    items: readonly T[];
}>;

export function groupArtifactsByOwner<T>(
    items: readonly T[],
    readOwner: (item: T) => Readonly<{ teamId: string | null; teamName?: string | null; yours: boolean }>,
): readonly ArtifactOwnerGroup<T>[] {
    const yours: T[] = [];
    const shared: T[] = [];
    const teams = new Map<string, { items: T[]; name?: string | null }>();
    for (const item of items) {
        const owner = readOwner(item);
        if (owner.teamId) {
            const team = teams.get(owner.teamId);
            if (team) {
                team.items.push(item);
                if (owner.teamName) team.name = owner.teamName;
            } else teams.set(owner.teamId, { items: [item], name: owner.teamName });
        } else if (owner.yours) yours.push(item);
        else shared.push(item);
    }
    const groups: ArtifactOwnerGroup<T>[] = [];
    if (yours.length > 0) groups.push({ key: 'yours', title: t('projects.sources.groupYours'), items: yours });
    for (const [teamId, { name, items: teamItems }] of teams) {
        groups.push({ key: `team:${teamId}`, title: name ? t('crews.fromTeam', { name }) : t('crews.fromYourTeam'), items: teamItems });
    }
    if (shared.length > 0) groups.push({ key: 'shared', title: t('crews.factShared'), items: shared });
    return groups;
}
