import * as React from 'react';

import { SelectionListFilterChip } from '@/components/ui/selectionList';
import { t } from '@/text';

import type { ArtifactOwnerGroup } from './groupArtifactsByOwner';

export function useArtifactOwnerFilter<T>(groups: readonly ArtifactOwnerGroup<T>[], testID: string) {
    const [selectedId, setSelectedId] = React.useState('all');
    const selected = groups.length > 1 ? groups.find(group => group.key === selectedId) : undefined;
    const options = React.useMemo(() => [{ id: 'all', label: t('common.all') },
        ...groups.map(group => ({ id: group.key, label: group.title }))], [groups]);
    const picker = React.useMemo(() => groups.length > 1 ? <SelectionListFilterChip filter={{ id: 'owner', testID,
        label: t('teams.role.owner'), selectedId: selected?.key ?? 'all', options, onChange: setSelectedId }} /> : null,
    [groups.length, options, selected?.key, testID]);
    return { owner: selected?.key, picker };
}
