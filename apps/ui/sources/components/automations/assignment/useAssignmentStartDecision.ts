import { useEffect, useMemo, useState } from 'react';
import { areSameAgentRoutingIdentity } from '@happier-dev/agents';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readAssignmentStartDecision, type readAssignmentWindowSources } from './assignmentWindowSources';

type Snapshot = Awaited<ReturnType<typeof readAssignmentWindowSources>>;
type Decision = NonNullable<Awaited<ReturnType<typeof readAssignmentStartDecision>>>;

export function useAssignmentStartDecision(
    accountLifetime: ServerAccountScopeLifetime,
    snapshot: Snapshot | undefined,
    project: Readonly<{ machineId: string; directory: string }> | null,
    targetKey: string | undefined,
    agentId: string | undefined,
) {
    const machineId = project?.machineId;
    const directory = project?.directory;
    const request = useMemo(() => snapshot && machineId && directory && targetKey
        ? { accountLifetime, machineId, directory, targetKey } : undefined,
    [accountLifetime, snapshot, machineId, directory, targetKey]);
    const [read, setRead] = useState<Readonly<{ request: NonNullable<typeof request>; decision: Decision }>>();
    useEffect(() => {
        if (!request || !request.accountLifetime.isCurrent()) return;
        const controller = new AbortController();
        const retirement = request.accountLifetime.onRetire(() => controller.abort());
        void readAssignmentStartDecision(request.accountLifetime, controller.signal, request.machineId, request.directory, request.targetKey).then(
            decision => {
                if (!controller.signal.aborted && request.accountLifetime.isCurrent() && decision) setRead({ request, decision });
            },
            () => { /* An optional preview failure leaves the fact absent. */ },
        );
        return () => { retirement.dispose(); controller.abort(); };
    }, [request]);
    if (!read || read.request !== request || !accountLifetime.isCurrent() || !agentId) return undefined;
    return areSameAgentRoutingIdentity(read.decision.agentId, agentId) ? read.decision : undefined;
}
