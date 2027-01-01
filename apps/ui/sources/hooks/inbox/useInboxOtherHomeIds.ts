import * as React from 'react';

import { useResolvedActiveServerSelection } from '@/hooks/server/useEffectiveServerSelection';
import { useUsableHomeServerIds } from '@/sync/domains/scope/usableHomeServerIds';
import { isAllHomesSelectionTargetId } from '@/sync/domains/server/selection/allHomesSelectionTarget';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

const NO_HOMES: readonly string[] = [];

export function useInboxOtherHomeIds(activeServerId: string | null): readonly string[] {
    const { activeTarget } = useResolvedActiveServerSelection();
    const usable = useUsableHomeServerIds();
    return React.useMemo(() =>
        activeServerId && usable && activeTarget.kind === 'group' && isAllHomesSelectionTargetId(activeTarget.id)
            ? usable.filter(serverId => !areServerProfileIdentifiersEquivalent(serverId, activeServerId)) : NO_HOMES,
    [activeServerId, activeTarget.id, activeTarget.kind, usable]);
}
