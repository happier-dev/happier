export type ArtifactOwnerGroupId = 'yours' | 'shared' | `team:${string}`;

export type ArtifactOwnerGroupFacts = Readonly<{
  teamId: string | null;
  teamName?: string | null;
  yours: boolean;
}>;

export type ArtifactOwnerGroup<T> = Readonly<{
  key: ArtifactOwnerGroupId;
  title: string;
  items: readonly T[];
}>;

export function artifactOwnerGroupId(owner: ArtifactOwnerGroupFacts): ArtifactOwnerGroupId {
  if (owner.teamId) return `team:${owner.teamId}`;
  return owner.yours ? 'yours' : 'shared';
}

export function groupArtifactsByOwner<T>(
  items: readonly T[],
  readOwner: (item: T) => ArtifactOwnerGroupFacts,
  labels: Readonly<{ yours: string; shared: string; team: (name: string | null | undefined) => string }>,
): readonly ArtifactOwnerGroup<T>[] {
  const yours: T[] = [];
  const shared: T[] = [];
  const teams = new Map<`team:${string}`, { items: T[]; name?: string | null }>();
  for (const item of items) {
    const owner = readOwner(item);
    const key = artifactOwnerGroupId(owner);
    if (key === 'yours') yours.push(item);
    else if (key === 'shared') shared.push(item);
    else {
      const team = teams.get(key);
      if (team) {
        team.items.push(item);
        if (owner.teamName) team.name = owner.teamName;
      } else teams.set(key, { items: [item], name: owner.teamName });
    }
  }
  const groups: ArtifactOwnerGroup<T>[] = [];
  if (yours.length > 0) groups.push({ key: 'yours', title: labels.yours, items: yours });
  for (const [key, { name, items: teamItems }] of teams) groups.push({ key, title: labels.team(name), items: teamItems });
  if (shared.length > 0) groups.push({ key: 'shared', title: labels.shared, items: shared });
  return groups;
}

export function resolveArtifactOwnerGroupFilter<T>(groups: readonly ArtifactOwnerGroup<T>[], selectedId: string) {
  return groups.length > 1 ? groups.find(group => group.key === selectedId) : undefined;
}
