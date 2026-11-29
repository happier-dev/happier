import * as React from 'react';

import { readCachedDaemonMergedProjectionCacheEntry, readObservedDaemonMergedProjectionCacheEntry } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

export type WorkflowCatalogScope = Readonly<{
    machineId: string | null;
    serverId?: string | null;
    enabled: boolean;
    accountLifetime?: ServerAccountScopeLifetime | null;
}>;

/** One section demand and its admitted answer for all catalogs a surface presents. */
export function useWorkflowCatalogProjection(scope: WorkflowCatalogScope, sections: readonly string[]) {
    const [refreshKey, refresh] = React.useReducer(key => key + 1, 0);
    const { machineId, serverId, enabled, accountLifetime } = scope;
    const projection = useDaemonMergedProjectionInputs({ ...scope, refreshKey, sections });
    const entry = React.useMemo(() => {
        if (!enabled || projection.phase !== 'ready') return null;
        const question = { machineId, serverId, sections };
        return accountLifetime === undefined ? readCachedDaemonMergedProjectionCacheEntry(question)
            : readObservedDaemonMergedProjectionCacheEntry({ ...question, accountLifetime });
    }, [enabled, machineId, serverId, accountLifetime, sections, projection.phase, projection.inputs]);
    return { projection, entry, refreshKey, refresh };
}
