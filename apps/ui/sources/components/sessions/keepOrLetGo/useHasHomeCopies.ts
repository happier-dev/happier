import * as React from 'react';

import { isDirectHomeCopy } from '@/sync/domains/session/retention/directHomeCopies';
import { useSessionListRowsByServerId, type SessionListRowChanges } from '@/sync/store/hooks';

type SessionRowsByServerId = ReturnType<typeof useSessionListRowsByServerId>;

/** Whether any known Session has a copy 0.2 left. After the first look, only changed rows are read again. */
function createHomeCopySelector() {
    let known = new Set<string>();
    return (rowsByServerId: SessionRowsByServerId, changes: SessionListRowChanges | null): boolean => {
        const next = changes ? new Set(known) : new Set<string>();
        for (const rows of Object.values(rowsByServerId)) {
            for (const id of changes ? changes.sessionIds : Object.keys(rows)) {
                const row = rows[id];
                if (row && isDirectHomeCopy(row)) next.add(id);
                else next.delete(id);
            }
        }
        known = next;
        return known.size > 0;
    };
}

export function useHasHomeCopies(serverId: string): boolean {
    const [selectHasCopies] = React.useState(createHomeCopySelector);
    return useSessionListRowsByServerId([serverId], selectHasCopies);
}
