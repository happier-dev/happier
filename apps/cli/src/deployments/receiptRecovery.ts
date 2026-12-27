import type { ActionExecutorContext, ActionExecuteFailure, ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { hasNativeDeploymentCommitStartedV1, type DeploymentContentV1, type DeploymentReceiptHeaderV1, type DeploymentStateV1 } from '@happier-dev/deployments/contracts/v1';
import { settleRunningDeploymentSteps } from '@/daemon/local/services/launch/nativeComposeProgress';
import type { DeploymentTransitionResultForHost } from './deploymentTransitionResult';

/** Reconcile at daemon restoration or the next receipt admission, through the signed writer.
 * Operation success alone cannot prove native activation or uniform settlement. */
export async function settleInterruptedDeploymentReceiptForHost(request: Readonly<{
    environmentId: string; accountId: string; machineId: string; installationId: string; context: ActionExecutorContext;
    nextAction?: Readonly<{ operation: DeploymentReceiptHeaderV1['operation']; requestKey?: string }>;
}>, host: Readonly<{
    readInProgress(): Promise<readonly DeploymentReceiptHeaderV1[]>;
    readOperation(operationId: string, context: ActionExecutorContext): Promise<ActionOperationSnapshotV1 | null>;
    readReceipt(header: DeploymentReceiptHeaderV1, context: ActionExecutorContext):
        Promise<Readonly<{ content: DeploymentContentV1 }>>;
    writeTransition(request: Readonly<{ environmentId: string; deploymentId: string; receiptHeader: DeploymentReceiptHeaderV1;
        expectedRevision: number; state: DeploymentStateV1; context: ActionExecutorContext; content?: DeploymentContentV1 }>):
        Promise<DeploymentTransitionResultForHost>;
}>): Promise<ActionExecuteFailure | Readonly<{ ok: true; state: 'failed' }> | null> {
    for (const header of await host.readInProgress()) {
        const controller = header.acceptedExecution?.controller;
        // A scoped not_found says nothing about another requester's operation,
        // or an operation on a different captured controller installation.
        if (header.requestedByAccountId !== request.accountId || controller?.machineId !== request.machineId
            || controller.installationId !== request.installationId
            || header.actionOperationId === request.context.operationAcceptance?.operationId) continue;
        // Ask preparation can run before the operation runner matches a retry.
        // The same receipt intent can only rejoin or conflict at that owner.
        if (request.nextAction && header.operation === request.nextAction.operation && header.requestKey === request.nextAction.requestKey) continue;
        const startup = !request.nextAction;
        if (startup && (header.operation !== 'deploy' || header.cancelRequestedAtMs !== undefined
            || (header.state !== 'running' && header.state !== 'outcome_unknown'))) continue;
        const operation = await host.readOperation(header.actionOperationId, request.context);
        if (operation && operation.state !== 'failed' && operation.state !== 'cancelled' && operation.state !== 'succeeded') continue;
        let state: DeploymentStateV1 = operation?.state === 'failed' ? 'failed' : operation?.state === 'cancelled' ? 'cancelled' : 'outcome_unknown';
        const receipt = startup || state === 'outcome_unknown' ? await host.readReceipt(header, request.context) : null;
        // A finite controller operation can finish after handing work to a
        // provider. Its retained provider id belongs to the existing observer.
        if (receipt?.content.platform?.observation.providerDeploymentId) continue;
        let content: DeploymentContentV1 | undefined;
        if (startup && receipt) {
            const retained = receipt.content;
            const builder = header.acceptedExecution?.builder;
            const building = builder && retained.ownServer?.stageLogs?.some(log => log.machineId === builder.machineId
                && log.installationId === builder.installationId && log.steps?.some(step => step.ref === 'build' && step.range.end === null));
            if (operation || !building || hasNativeDeploymentCommitStartedV1(retained)) continue;
            // The same revision guards the activation marker and this settlement.
            state = 'failed';
            content = { ...retained, steps: settleRunningDeploymentSteps(retained.steps, 'failed'),
                failure: { code: 'machine_unavailable', phase: 'build', effectAttempted: false,
                    failureCause: { phase: 'deployment.controller', errorClass: 'RpcError',
                        errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN, httpStatus: null } } };
        } else if (receipt && !receipt.content.failure) {
            content = { ...receipt.content, failure: { code: 'deployment_activation_not_observed', phase: 'observe' } };
        }
        const written = await host.writeTransition({ environmentId: request.environmentId, deploymentId: header.id,
            receiptHeader: header, expectedRevision: header.revision, state, context: request.context, content });
        if (!written.ok) return written;
        if (startup && written.state === 'failed') return { ok: true, state: written.state };
    }
    return null;
}
