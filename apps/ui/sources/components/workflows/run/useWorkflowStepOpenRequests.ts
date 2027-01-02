import * as React from 'react';
import type { WorkflowProgressEnvelopeV1, WorkflowRunInvocationIndexV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import type { SessionOpenRequest } from '@/sync/domains/session/listing/sessionOpenApprovalRows';
import { useSessionOpenRequests } from '@/sync/store/hooks';

export type WorkflowStepOpenRequests = ReadonlyMap<string, SessionOpenRequest>;

/**
 * A running step whose own Session asks the person something outside the Run (a password for a page it works on) still
 * runs for its Workflow. Here it is the step that waits, with the request that answers it, by invocation id.
 */
export function useWorkflowStepOpenRequests(input: Readonly<{
    serverId: string | null | undefined;
    active: boolean;
    invocations: readonly WorkflowRunInvocationIndexV1[];
    progressById: ReadonlyMap<string, WorkflowProgressEnvelopeV1>;
}>): Readonly<{ invocations: readonly WorkflowRunInvocationIndexV1[]; requests: WorkflowStepOpenRequests }> {
    const { serverId, active, invocations, progressById } = input;
    const sessionByStep = React.useMemo(() => new Map(!active ? [] : invocations.flatMap(({ id, lifecycle }) => {
        const execution = lifecycle === 'running' ? progressById.get(id)?.execution : undefined;
        return execution?.kind === 'session' ? [[id, execution.sessionId] as const] : [];
    })), [active, invocations, progressById]);
    const sessionIds = React.useMemo(() => [...sessionByStep.values()], [sessionByStep]);
    const bySession = useSessionOpenRequests(serverId, sessionIds);
    return React.useMemo(() => {
        const requests = new Map([...sessionByStep].flatMap(([id, sessionId]) => {
            const request = bySession.get(sessionId);
            return request ? [[id, request] as const] : [];
        }));
        return { requests, invocations: requests.size === 0 ? invocations : invocations.map(invocation => requests.has(invocation.id)
            ? { ...invocation, lifecycle: 'waiting_for_approval' as const } : invocation) };
    }, [bySession, invocations, sessionByStep]);
}
