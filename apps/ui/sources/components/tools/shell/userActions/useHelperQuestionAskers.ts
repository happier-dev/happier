import * as React from 'react';
import { readRunScopedExecutionPermissionRequestIdentity } from '@happier-dev/protocol/execution/runs/runPrimitives';

import { resolveExecutionRunBackendLabel } from '@/components/sessions/runs/resolveExecutionRunBackendLabel';
import { resolveExecutionRunTitle } from '@/components/sessions/runs/resolveExecutionRunTitle';
import { useSessionRunningExecutionRuns } from '@/hooks/session/useSessionRunningExecutionRuns';

/**
 * Which of a Session's waiting questions a helper asks, and that helper's name: a background Run asks in the Session it
 * belongs to, and its own name tells its question from the Session's and from another Run's. The name is null until the
 * Run list says it. A question that isn't here is the Session's own.
 */
export function useHelperQuestionAskers(params: Readonly<{
    sessionId: string;
    serverId?: string | null;
    requests: readonly Readonly<{ id: string }>[];
}>): ReadonlyMap<string, string | null> {
    const { requests } = params;
    const runIdByRequestId = React.useMemo(() => new Map(requests.flatMap((request) => {
        const runId = readRunScopedExecutionPermissionRequestIdentity(request.id)?.runId;
        return runId ? [[request.id, runId] as const] : [];
    })), [requests]);
    const runs = useSessionRunningExecutionRuns({ sessionId: params.sessionId, serverId: params.serverId, enabled: runIdByRequestId.size > 0 });
    return React.useMemo(() => new Map(Array.from(runIdByRequestId, ([requestId, runId]) => {
        const run = runs.find((candidate) => candidate.runId === runId);
        return [requestId, run ? resolveExecutionRunTitle(run, 'summary', resolveExecutionRunBackendLabel(run.backendTarget)) : null] as const;
    })), [runIdByRequestId, runs]);
}
