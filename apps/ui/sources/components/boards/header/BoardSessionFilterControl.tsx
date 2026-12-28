import * as React from 'react';
import { normalizeSessionListFilterV1, type SessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import type { WorkBoardIntentV1, WorkBoardV1 } from '@happier-dev/protocol/boards/workBoardV1';

import { buildSessionListFilterEditorLabels } from '@/components/sessions/shell/search/SessionListFilterControl';
import { SessionListFilterEditor } from '@/components/sessions/shell/search/SessionListFilterEditor';
import {
    removeUnavailableSessionListFilterSelections,
    type SessionListViewFilters,
} from '@/components/sessions/shell/search/sessionListViewFilters';
import { usePreferredLanguage } from '@/text';
import { useSessionListFilterEditorOptions } from '@/components/sessions/shell/search/useSessionListFilterEditorOptions';

import { fromStoredSessionListFilter, toStoredSessionListFilter } from '@/components/sessions/shell/search/storedSessionListFilter';
import type { BoardHomes } from '../model/useBoardContent';

const NO_OP = () => {};

/**
 * The board's inline Sessions filter: the Sessions list's own filter menu and token line over its options owners
 * (one `SessionListFilterV1` model). Only the selection is the board's; inactive Sessions stay out, as on an
 * active board.
 */
export const BoardSessionFilterControl = React.memo(function BoardSessionFilterControl(props: Readonly<{
    board: WorkBoardV1;
    filter: SessionListFilterV1;
    homes: BoardHomes;
    dispatch: (intent: WorkBoardIntentV1) => void;
}>) {
    const { board, dispatch, homes } = props;
    const mounted = homes.mountedServerIds;
    const filters = React.useMemo(() => fromStoredSessionListFilter(props.filter, mounted), [mounted, props.filter]);
    const selected = filters.homeServerIds;
    const options = useSessionListFilterEditorOptions(mounted, selected);

    const saveStored = React.useCallback((filter: SessionListFilterV1) => dispatch({
        kind: 'update',
        boardId: board.id,
        patch: { source: { filter } },
    }), [board.id, dispatch]);
    const save = React.useCallback((next: SessionListViewFilters) => {
        saveStored(toStoredSessionListFilter(next, { stored: props.filter, displayed: filters }));
    }, [filters, props.filter, saveStored]);
    const latestFilters = React.useRef(filters);
    latestFilters.current = filters;

    const language = usePreferredLanguage();
    const labels = React.useMemo(() => buildSessionListFilterEditorLabels(), [language]);

    return (
        <SessionListFilterEditor
            testIDPrefix="board-session"
            filters={filters}
            {...options}
            includeInactive={false}
            inactiveVisibilityAvailable={false}
            labels={labels}
            updateFilters={save}
            removeAuthoritativelyDeletedSelections={(deleted) => {
                const next = removeUnavailableSessionListFilterSelections(latestFilters.current, deleted);
                if (next !== latestFilters.current) save(next);
            }}
            setIncludeInactive={NO_OP}
            setSource={(source) => save({ ...latestFilters.current, source })}
            resetFilters={() => saveStored(normalizeSessionListFilterV1())}
        />
    );
});
