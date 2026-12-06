import * as React from 'react';

import { useVisibleSessionListSourceState } from './useVisibleSessionListSourceState';
import {
    resolveVisibleSessionListIndexSummary,
    type VisibleSessionListSummary,
} from '@/sync/domains/session/listing/sessionListIndexPresentation';
import type { SessionListStorageFilter } from '@/sync/domains/session/sessionStorageKind';
import { useAccountInventoryDemand } from '@/sync/domains/state/storage';

export type VisibleSessionListSummaryState = Readonly<{
    selection: ReturnType<typeof useVisibleSessionListSourceState>['selection'];
    summary: VisibleSessionListSummary;
}>;

/** `drawn`: the caller draws the list (or what it decides), so while it is loading it waits for the Session list. */
export function useVisibleSessionListSummaryState(storageFilter: SessionListStorageFilter = 'all', drawn = true): VisibleSessionListSummaryState {
    const { selection, activeIndex, byServerId } = useVisibleSessionListSourceState();

    const summary = React.useMemo(() => resolveVisibleSessionListIndexSummary({
        enabled: selection.enabled,
        activeServerId: selection.activeServerId,
        activeIndex,
        byServerId,
        selectedServerIds: selection.allowedServerIds,
    }, storageFilter), [
        activeIndex,
        byServerId,
        selection.activeServerId,
        selection.allowedServerIds,
        selection.enabled,
        storageFilter,
    ]);

    // A list that is still loading is waiting for the Account's Session list.
    useAccountInventoryDemand(['sessions'], drawn && !summary.sessionsReady);

    return React.useMemo(() => ({
        selection,
        summary,
    }), [selection, summary]);
}
