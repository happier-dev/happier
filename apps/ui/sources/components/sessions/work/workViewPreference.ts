import { useCallback, useState } from 'react';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { buildRealmQualifiedSessionLocalPreferenceKey } from '@/sync/domains/settings/sessionLocalPreferenceKey';
import { createPersistentUiState, usePersistentUiStateValue } from '@/sync/domains/state/persistentUiState';

/** How the one body of work can be drawn; every view reads the same projection. */
const WORK_VIEWS = ['list', 'board', 'map', 'timeline'] as const;
export type WorkViewKind = (typeof WORK_VIEWS)[number];

const workViewPreference = createPersistentUiState<WorkViewKind | null>('session-work-view-v1',
    (value) => WORK_VIEWS.find(view => view === value) ?? null);

export function useWorkViewPreference(scope: ServerAccountScope | null, sessionId: string, fallback: 'list' | 'board') {
    const key = scope ? buildRealmQualifiedSessionLocalPreferenceKey({ prefix: 'view', kind: 'session', scope, ownerId: sessionId }) : null;
    // Without an Account to keep it for, a choice lasts while the view is open.
    const [unkept, setUnkept] = useState<WorkViewKind | null>(null);
    const stored = usePersistentUiStateValue(workViewPreference, key);
    const select = useCallback((view: WorkViewKind) => {
        if (key !== null) workViewPreference.set(key, view);
        else setUnkept(view);
    }, [key]);
    return [(key === null ? unkept : stored) ?? fallback, select] as const;
}
