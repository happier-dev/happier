import * as React from 'react';

import { useActiveServerAccountScopeLifetime, useWorkflowRun } from '@/sync/store/hooks';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { refreshWorkflowRunSummaries } from '@/sync/engine/workflows/refreshWorkflowRun';

/**
 * A Run an approval refers to, from the Run owner's cache. A Run this device has not read yet is read through the summary
 * owner, which shares one pending read between every card about that Run.
 * Null `requestedRunId` reads nothing. Runs are read on the active Home: with `serverId`, a Run of another Home is not
 * looked up there and settles as unread.
 */
export function useApprovalWorkflowRunRow(requestedRunId: string | null, serverId?: string | null): Readonly<{
    row: ReturnType<typeof useWorkflowRun>; resolving: boolean;
}> {
    const lifetime = useActiveServerAccountScopeLifetime(requestedRunId !== null);
    const runId = serverId === undefined || areServerProfileIdentifiersEquivalent(lifetime?.scope.serverId, serverId) ? requestedRunId : null;
    const row = useWorkflowRun(runId, { enabled: runId !== null, ...(lifetime ? { scope: lifetime.scope } : {}) });
    const missing = runId !== null && row === null;
    const [settledRunId, setSettledRunId] = React.useState<string | null>(null);
    React.useEffect(() => {
        if (!runId || !missing || !lifetime?.isCurrent()) return;
        let mounted = true;
        void refreshWorkflowRunSummaries([{ runId }]).catch(() => {}).finally(() => { if (mounted) setSettledRunId(runId); });
        return () => { mounted = false; };
    }, [lifetime, missing, runId]);
    return { row, resolving: missing && settledRunId !== runId };
}
