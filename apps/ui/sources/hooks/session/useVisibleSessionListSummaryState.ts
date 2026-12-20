import * as React from 'react';

import { useSessionListSelectionState } from './useSessionListSelectionState';
import {
    readSessionListIndexForServerId,
    resolveVisibleSessionListIndexSummary,
    type VisibleSessionListSummary,
} from '@/sync/domains/session/listing/sessionListIndexPresentation';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import type { SessionListStorageFilter } from '@/sync/domains/session/sessionStorageKind';
import { useAccountInventoryDemand, useStorage } from '@/sync/domains/state/storage';
import { EMPTY_STORAGE_SCOPE } from '@/sync/domains/state/storageSubscriptions';
import type { StorageState } from '@/sync/store/types';

export type VisibleSessionListSummaryState = Readonly<{
    selection: ReturnType<typeof useSessionListSelectionState>;
    summary: VisibleSessionListSummary;
}>;

const EMPTY_INDEX_BY_SERVER_ID: Readonly<Record<string, ReadonlyArray<SessionListIndexItem> | null | undefined>> = Object.freeze({});

function areVisibleSessionListSummariesEqual(
    left: VisibleSessionListSummary,
    right: VisibleSessionListSummary,
): boolean {
    return left.sessionsReady === right.sessionsReady && left.sessionCount === right.sessionCount;
}

/** `drawn`: the caller draws the list (or what it decides), including when retained rows can already paint. */
export function useVisibleSessionListSummaryState(storageFilter: SessionListStorageFilter = 'all', drawn = true): VisibleSessionListSummaryState {
    const selection = useSessionListSelectionState();
    const selectedServerIds = React.useMemo(() => {
        if (selection.enabled) return selection.allowedServerIds;
        const allowedServerIds = selection.allowedServerIds
            .map((serverId) => String(serverId).trim())
            .filter((serverId) => serverId.length > 0);
        if (allowedServerIds.length > 0) return allowedServerIds;
        const activeServerId = String(selection.activeServerId ?? '').trim();
        return activeServerId ? [activeServerId] : [];
    }, [selection.activeServerId, selection.allowedServerIds, selection.enabled]);

    const subscriptionScope = React.useMemo(() => {
        const keys = new Set<string>();
        const activeServerId = String(selection.activeServerId ?? '').trim();
        if (activeServerId) {
            for (const key of resolveSessionListHomeSubscriptionKeys(activeServerId)) keys.add(key);
        }
        for (const serverId of selectedServerIds) {
            for (const key of resolveSessionListHomeSubscriptionKeys(serverId)) keys.add(key);
        }
        return keys.size > 0 ? { sessionListIndexByServerId: [...keys] } : EMPTY_STORAGE_SCOPE;
    }, [selectedServerIds, selection.activeServerId]);

    const selectSummary = React.useCallback((state: StorageState): VisibleSessionListSummary => {
        const byServerId = state.sessionListIndexByServerId ?? EMPTY_INDEX_BY_SERVER_ID;
        const activeServerId = String(selection.activeServerId ?? '').trim();
        const rawActiveIndex = activeServerId ? readSessionListIndexForServerId(byServerId, activeServerId) ?? null : null;
        const activeIndex = Array.isArray(rawActiveIndex) ? rawActiveIndex : null;
        return resolveVisibleSessionListIndexSummary({
            enabled: selection.enabled,
            activeServerId: selection.activeServerId,
            activeIndex,
            byServerId,
            selectedServerIds: selection.allowedServerIds,
        }, storageFilter);
    }, [selection.activeServerId, selection.allowedServerIds, selection.enabled, storageFilter]);

    const summary = useStorage(selectSummary, subscriptionScope, areVisibleSessionListSummariesEqual);

    // A visible list still needs its live page when retained rows can already paint.
    useAccountInventoryDemand(['sessions'], drawn);

    return React.useMemo(() => ({
        selection,
        summary,
    }), [selection, summary]);
}
