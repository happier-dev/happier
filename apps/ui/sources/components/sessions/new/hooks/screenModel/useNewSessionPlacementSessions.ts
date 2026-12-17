import * as React from 'react';
import { shallow } from 'zustand/shallow';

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
 * needs initial hydration, while only an open picker or an unresolved default
 * needs live history publications. No Session snapshots are retained here.
 */
export function useNewSessionPlacementSessions(subscribeToHistory = false): () => Session[] | null {
    const ready = useStorage(state => state.isDataReady);
    const folderFacts = useStorage(subscribeToHistory ? selectFolderHistory : noHistory, undefined, shallow);
    return React.useCallback(() => {
        const state = storage.getState();
        return state.isDataReady ? Object.values(state.sessions) : null;
    }, [ready, folderFacts]);
}
