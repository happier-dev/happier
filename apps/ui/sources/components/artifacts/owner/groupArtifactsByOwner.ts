import { groupArtifactsByOwner as groupOwnerItems, type ArtifactOwnerGroup, type ArtifactOwnerGroupFacts } from '@happier-dev/plugin-ui';

import { t } from '@/text';

export type { ArtifactOwnerGroup, ArtifactOwnerGroupId } from '@happier-dev/plugin-ui';

export function groupArtifactsByOwner<T>(
    items: readonly T[],
    readOwner: (item: T) => ArtifactOwnerGroupFacts,
): readonly ArtifactOwnerGroup<T>[] {
    return groupOwnerItems(items, readOwner, {
        yours: t('projects.sources.groupYours'),
        shared: t('crews.factShared'),
        team: name => name ? t('crews.fromTeam', { name }) : t('crews.fromYourTeam'),
    });
}
