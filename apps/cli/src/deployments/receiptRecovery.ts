import type { ActionExecutorContext, ActionExecuteFailure, ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { hasNativeDeploymentCommitStartedV1, type DeploymentContentV1, type DeploymentReceiptHeaderV1, type DeploymentStateV1 } from '@happier-dev/deployments/contracts/v1';
import type { InterruptedOwnServerDeploymentObservation } from './targets/ownServer/observeInterruptedOwnServerDeployment';
import { settleNativeComposeActivationSteps, settleRunningDeploymentSteps } from '@/daemon/local/services/launch/nativeComposeProgress';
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
    observeNative?(header: DeploymentReceiptHeaderV1, content: DeploymentContentV1, markUnconfirmed: () => Promise<void>):
        Promise<InterruptedOwnServerDeploymentObservation>;
    writeTransition(request: Readonly<{ environmentId: string; deploymentId: string; receiptHeader: DeploymentReceiptHeaderV1;
        expectedRevision: number; state: DeploymentStateV1; context: ActionExecutorContext; content?: DeploymentContentV1 }>):
        Promise<DeploymentTransitionResultForHost>;
}>): Promise<ActionExecuteFailure | Readonly<{ ok: true; state: DeploymentStateV1; deploymentRevision: number; content: DeploymentContentV1 }> | null> {
    for (let header of await host.readInProgress()) {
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
        if (startup && (header.operation !== 'deploy'
            || (header.state !== 'running' && header.state !== 'outcome_unknown'))) continue;
        const operation = await host.readOperation(header.actionOperationId, request.context);
        if (operation && operation.state !== 'failed' && operation.state !== 'cancelled' && operation.state !== 'succeeded') continue;
        let state: DeploymentStateV1 = operation?.state === 'failed' ? 'failed' : operation?.state === 'cancelled' ? 'cancelled' : 'outcome_unknown';
        const receipt = await host.readReceipt(header, request.context);
        // A finite controller operation can finish after handing work to a
        // provider. Its retained provider id belongs to the existing observer.
        if (receipt.content.platform?.observation.providerDeploymentId) continue;
        let content: DeploymentContentV1 | undefined;
        let retryNativeObservation = false;
        if (startup) {
            const retained = receipt.content;
            if (operation) continue;
            if (hasNativeDeploymentCommitStartedV1(retained)) {
                if (!host.observeNative) continue;
                const observation = await host.observeNative(header, retained, async () => {
                    if (header.state === 'outcome_unknown') return;
                    const written = await host.writeTransition({ environmentId: request.environmentId, deploymentId: header.id,
                        receiptHeader: header, expectedRevision: header.revision, state: 'outcome_unknown', context: request.context });
                    if (!written.ok) throw createActionExecuteFailureError(written);
                    header = { ...header, state: written.state, revision: written.deploymentRevision };
                });
                if (observation === 'unsupported') continue;
                if (observation === 'unavailable') {
                    retryNativeObservation = true;
                    state = 'outcome_unknown';
                    if (header.state !== state) content = { ...retained,
                        failure: { code: 'deployment_activation_not_observed', phase: 'observe' } };
                } else if (observation === 'not_switched' || observation === 'no_workload') {
                    state = 'failed';
                    const steps = settleRunningDeploymentSteps(retained.steps, 'failed');
                    content = { ...retained, steps, failure: { code: 'deployment_activation_not_observed', phase: 'activate' } };
                    if (observation === 'no_workload') {
                        const previous = retained.machineResults.find(result => result.machineId === request.machineId);
                        const { currentDeploymentId: _current, restoration: _restoration, incumbentStopped: _stopped, ...member } = previous ?? {};
                        content = { ...content, machineResults: [{ ...member, ...controller,
                            actionOperationId: header.actionOperationId, steps, activation: 'failed', health: 'unhealthy',
                            ...(header.predecessorDeploymentId !== undefined ? { incumbentStopped: true } : {}) }] };
                    }
                } else {
                    const { health, currentDeploymentId } = observation;
                    const { failure: _previousFailure, ...known } = retained;
                    const previous = retained.machineResults.find(result => result.machineId === request.machineId);
                    const { currentDeploymentId: _previousDeploymentId, ...member } = previous ?? {};
                    const steps = health === 'unhealthy' ? settleRunningDeploymentSteps(retained.steps, 'failed')
                        : settleNativeComposeActivationSteps(settleRunningDeploymentSteps(retained.steps, 'succeeded'), 'health', health);
                    state = health === 'unhealthy' ? 'failed' : health === 'healthy' ? 'succeeded' : 'running_unverified';
                    content = { ...known, steps, machineResults: [{ ...member, ...controller,
                        actionOperationId: header.actionOperationId, steps, activation: 'succeeded', health,
                        ...(currentDeploymentId ? { currentDeploymentId } : {}) }],
                    ...(health === 'unhealthy' ? { failure: { code: 'deployment_health_check_failed', phase: 'activate' } } : {}) };
                }
            } else {
                const builder = header.acceptedExecution?.builder;
                const preparationSteps = retained.ownServer?.stageLogs?.flatMap(log =>
                    (log.machineId === controller.machineId && log.installationId === controller.installationId)
                    || (builder && log.machineId === builder.machineId && log.installationId === builder.installationId)
                        ? log.steps ?? [] : []);
                const phase = preparationSteps?.some(step => step.ref === 'build') ? 'build'
                    : preparationSteps?.some(step => step.ref === 'source') ? 'source' : undefined;
                if (!phase) continue;
                // The native child must publish its commit marker against the
                // same revision before it can change what runs.
                const stopped = header.cancelRequestedAtMs !== undefined;
                state = stopped ? 'cancelled' : 'failed';
                content = { ...retained, steps: settleRunningDeploymentSteps(retained.steps, state),
                    failure: stopped ? { code: 'cancelled', phase } : retained.failure
                        ?? { code: 'machine_unavailable', phase, effectAttempted: false,
                            failureCause: { phase: 'deployment.controller', errorClass: 'RpcError',
                                errorCode: RPC_ERROR_CODES.OUTCOME_UNKNOWN, httpStatus: null } } };
            }
        } else if (state === 'outcome_unknown' && !receipt.content.failure) {
            content = { ...receipt.content, failure: { code: 'deployment_activation_not_observed', phase: 'observe' } };
        }
        const unavailable = { ok: false as const, error: 'Native deployment outcome is not available',
            errorCode: 'deployment_activation_not_observed' };
        if (retryNativeObservation && !content) return unavailable;
        const written = await host.writeTransition({ environmentId: request.environmentId, deploymentId: header.id,
            receiptHeader: header, expectedRevision: header.revision, state, context: request.context, content });
        if (!written.ok) return written;
        if (retryNativeObservation) return unavailable;
        if (startup && content) return { ok: true, state: written.state, deploymentRevision: written.deploymentRevision, content };
    }
    return null;
}
