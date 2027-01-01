import { useCallback, useState } from 'react';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { buildRealmQualifiedSessionLocalPreferenceKey } from '@/sync/domains/settings/sessionLocalPreferenceKey';
import { createPersistentUiState, usePersistentUiStateValue } from '@/sync/domains/state/persistentUiState';

import type { WorkPieceFilter } from './workPieces';

/** How the one body of work can be drawn; every view reads the same projection. */
const WORK_VIEWS = ['list', 'board', 'map', 'flow', 'timeline'] as const;
export type WorkViewKind = (typeof WORK_VIEWS)[number];

export type WorkPreferenceOwnerKind = 'session' | 'folder';

const workViewPreference = createPersistentUiState<WorkViewKind | null>('session-work-view-v1',
    (value) => WORK_VIEWS.find(view => view === value) ?? null);

/** One choice a person makes for one Work owner on this device. */
function useSessionChoice<Choice extends string>(
    preference: ReturnType<typeof createPersistentUiState<Choice | null>>, prefix: string, scope: ServerAccountScope | null, ownerId: string, kind: WorkPreferenceOwnerKind, fallback: Choice,
) {
    const key = scope ? buildRealmQualifiedSessionLocalPreferenceKey({ prefix, kind, scope, ownerId }) : null;
    // Without an Account to keep it for, a choice lasts while the view is open.
    const [unkept, setUnkept] = useState<Choice | null>(null);
    const stored = usePersistentUiStateValue(preference, key);
    const select = useCallback((choice: Choice) => {
        if (key !== null) preference.set(key, choice);
        else setUnkept(choice);
    }, [key, preference]);
    return [(key === null ? unkept : stored) ?? fallback, select] as const;
}

export function useWorkViewPreference(scope: ServerAccountScope | null, ownerId: string, fallback: 'list' | 'board', kind: WorkPreferenceOwnerKind = 'session') {
    return useSessionChoice<WorkViewKind>(workViewPreference, 'view', scope, ownerId, kind, fallback);
}

/** What the views show of a job that has both pieces and agents. */
const WORK_SHOWS = ['everything', 'work', 'agents'] as const satisfies readonly WorkPieceFilter[];

const workShowPreference = createPersistentUiState<WorkPieceFilter | null>('session-work-show-v1',
    (value) => WORK_SHOWS.find(show => show === value) ?? null);

export function useWorkShowPreference(scope: ServerAccountScope | null, sessionId: string) {
    return useSessionChoice(workShowPreference, 'show', scope, sessionId, 'session', 'everything');
}
