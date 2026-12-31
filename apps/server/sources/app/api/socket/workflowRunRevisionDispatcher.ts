import { WORKFLOW_RUN_REVISION_SERVER_ORIGIN } from '@happier-dev/protocol/socketRpc';
import { WorkflowRunUpdateResultV1Schema, type WorkflowRunUpdateResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { WORKFLOW_RUN_REVISION_DAEMON_RPC_METHOD_V1, type WorkflowRunRevisionDispatchV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import type { Server } from 'socket.io';

import { createExactMachineInstallationTargetGuard } from './rpc/exactMachineTargetGuard';
import { forwardRpcCall } from './rpc/forwardRpcCall';

export type ForwardWorkflowRunRevision = (
    accountId: string,
    request: WorkflowRunRevisionDispatchV1,
) => Promise<WorkflowRunUpdateResultV1>;

export function createWorkflowRunRevisionDispatcher(io: Server): ForwardWorkflowRunRevision {
    return async (accountId, request) => {
        const { target } = request;
        try {
            const forwarded = await forwardRpcCall({
                scope: 'machine', io, targetUserId: accountId,
                method: `${target.machineId}:${WORKFLOW_RUN_REVISION_DAEMON_RPC_METHOD_V1}`,
                traceId: request.runId, callParams: request,
                authorization: WORKFLOW_RUN_REVISION_SERVER_ORIGIN,
                targetGuard: createExactMachineInstallationTargetGuard(target),
            });
            if (forwarded.ok) {
                const result = WorkflowRunUpdateResultV1Schema.safeParse(forwarded.result);
                if (result.success) return result.data;
            }
        } catch {
            // The coordinator owns publication. An interrupted RPC can rejoin through the same request ID.
        }
        return { kind: 'coordinator_unavailable' };
    };
}
