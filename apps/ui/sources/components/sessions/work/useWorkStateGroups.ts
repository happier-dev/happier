import * as React from 'react';

import { groupWorkByState, type WorkProjection, type WorkStateGroups } from './workProjection';

/** Work by its state, wherever it is shown. A group or row that did not change keeps its identity while Work refreshes. */
export function useWorkStateGroups(projection: WorkProjection | null, sessionId: string, serverId: string | null): WorkStateGroups | null {
    const previousRef = React.useRef<Readonly<{ sessionId: string; serverId: string | null; groups: WorkStateGroups }> | null>(null);
    return React.useMemo(() => {
        if (!projection) { previousRef.current = null; return null; }
        const previous = previousRef.current;
        const groups = groupWorkByState(projection, previous?.sessionId === sessionId && previous.serverId === serverId ? previous.groups : null);
        previousRef.current = { sessionId, serverId, groups };
        return groups;
    }, [projection, serverId, sessionId]);
}
