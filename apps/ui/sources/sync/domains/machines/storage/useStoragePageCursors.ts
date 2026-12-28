import * as React from 'react';

const INITIAL_CURSORS: readonly string[] = [];

/** Explicit pages requested for one list, discarded when its query changes. */
export function useStoragePageCursors(scope: string) {
    const [request, setRequest] = React.useState({ scope, cursors: INITIAL_CURSORS });
    if (request.scope !== scope) setRequest({ scope, cursors: INITIAL_CURSORS });
    const append = React.useCallback((cursor: string) => {
        setRequest(current => {
            if (current.scope !== scope || current.cursors.includes(cursor)) return current;
            return { scope, cursors: [...current.cursors, cursor] };
        });
    }, [scope]);
    return { cursors: request.scope === scope ? request.cursors : INITIAL_CURSORS, append };
}
