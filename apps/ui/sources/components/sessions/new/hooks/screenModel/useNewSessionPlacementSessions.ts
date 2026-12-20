import * as React from 'react';
import { shallow } from 'zustand/shallow';

import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { storage, useStorage } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { StorageState } from '@/sync/store/types';
import { readRecentSessionFolderFacts } from '@/utils/sessions/recentPaths';

function selectFolderHistory(state: StorageState) {
    return state.isDataReady ? readRecentSessionFolderFacts(Object.values(state.sessions)) : null;
}

const noHistory = () => null;

/**
 * Read placement history at folder-selection intent. The always-mounted composer
 * needs initial hydration. A presented wizard, an open picker, or an unresolved
 * default may follow history updates while visible.
 */
export function useNewSessionPlacementSessions(subscribeToHistory = false): () => Session[] | null {
    const presented = useLayoutPresentationActive();
    const ready = useStorage(state => state.isDataReady);
    const folderFacts = useStorage(subscribeToHistory && presented ? selectFolderHistory : noHistory, undefined, shallow);
    return React.useCallback(() => {
        const state = storage.getState();
        return state.isDataReady ? Object.values(state.sessions) : null;
    }, [ready, folderFacts]);
}
