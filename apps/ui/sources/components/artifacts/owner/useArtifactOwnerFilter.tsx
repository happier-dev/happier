import * as React from 'react';
import { resolveArtifactOwnerGroupFilter } from '@happier-dev/plugin-ui';

import { SelectionListFilterChip } from '@/components/ui/selectionList';
import { t } from '@/text';

import type { ArtifactOwnerGroup } from './groupArtifactsByOwner';

export function useArtifactOwnerFilter<T>(groups: readonly ArtifactOwnerGroup<T>[], testID: string) {
    const [selectedId, setSelectedId] = React.useState('all');
    const selected = resolveArtifactOwnerGroupFilter(groups, selectedId);
    const options = React.useMemo(() => [{ id: 'all', label: t('common.all') },
        ...groups.map(group => ({ id: group.key, label: group.title }))], [groups]);
    const picker = React.useMemo(() => groups.length > 1 ? <SelectionListFilterChip filter={{ id: 'owner', testID,
        label: t('teams.role.owner'), selectedId: selected?.key ?? 'all', options, onChange: setSelectedId }} /> : null,
    [groups.length, options, selected?.key, testID]);
    return { owner: selected?.key, picker };
}
