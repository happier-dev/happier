import axios from '@/api/client/credentialAxios';
import { DeploymentChildRpcV1Schema } from '@happier-dev/protocol/deployments/deploymentChildRpcV1';
import { DeploymentNativeSnapshotOfferV1Schema } from '@happier-dev/protocol/deployments/deploymentBackupRestoreV1';
import type { ActionExecutorContext, DeploymentChildRpcV1, DeploymentBackupRestoreInputV1, DeploymentNativeSnapshotOfferV1 } from '@happier-dev/protocol';
import { ManagedListOutputV1Schema, ManagedGetOutputV1Schema, managedMachineActionEndpointPathV1,
    unwrapManagedMachineReadV1, type ManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { ManagedMachineFullV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { MachineProvisionerSnapshotResultV1Schema, type MachineProvisionerSnapshotResultV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import type { ManagedNativeSnapshotRequest } from '@/machines/managed/acquire';
import { ActionExecuteFailureSchema, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { carryActionFailureDiagnostic } from '@happier-dev/protocol/actions/executor/resultProjection';
import { projectDeploymentException } from './deploymentFailure';

export type ExecuteManagedNativeSnapshot = (request: ManagedNativeSnapshotRequest) => Promise<MachineProvisionerSnapshotResultV1>;

/** Restore spends its retained admission through the incumbent signed child transport. */
export function createDaemonDeploymentNativeSnapshot(host: Readonly<{
    serverHttpBaseUrl: string;
    executeManagedSnapshot?: ExecuteManagedNativeSnapshot;
}>, ports: Readonly<{
    headers(context: ActionExecutorContext, actionId: string, request: Readonly<{ method: string; path: string; body?: unknown }>): Promise<Record<string, string>>;
    sendChild(job: DeploymentChildRpcV1, context: ActionExecutorContext): Promise<unknown>;
    /** Account custody opens only the recipient projection chosen by Home. */
    openManagedRead(read: ManagedMachineReadV1, context: ActionExecutorContext): Promise<ManagedMachineFullV1 | null>;
}>) {
    async function read(input: Extract<DeploymentBackupRestoreInputV1, { mode: 'prepare' }>, context: ActionExecutorContext): Promise<DeploymentNativeSnapshotOfferV1 | null> {
        // Home admits this offer read as the managed list Action it calls, scoped to
        // the restore's own enrolled Machine (readDeploymentTargetRetentionHttpPurpose).
        const actionId = 'machines.managed.list';
        const body = { homeId: input.serverId, enrolledMachineId: input.machineId };
        const path = managedMachineActionEndpointPathV1(actionId);
        const response = await axios.post(`${host.serverHttpBaseUrl}${path}`, body, {
            headers: await ports.headers(context, actionId, { method: 'POST', path, body }), signal: context.signal,
        });
        const selected = ManagedListOutputV1Schema.parse(response.data).machines
            .find(row => unwrapManagedMachineReadV1(row).enrolledMachineId === input.machineId);
        const machine = selected ? await ports.openManagedRead(selected, context) : null;
        const provisioner = machine?.reviewedFacts?.provisioner;
        if (!machine?.controller || !machine.resource || !provisioner?.actions.snapshot || !provisioner.snapshot) return null;
        return DeploymentNativeSnapshotOfferV1Schema.parse({ managedId: machine.id, intentRevision: machine.intentRevision,
            controller: machine.controller, resource: machine.resource, contribution: machine.launch.provider,
            ...provisioner.snapshot,
            consistency: machine.observation?.power === 'running' ? 'running'
                : machine.observation?.power === 'stopped' ? 'stopped' : 'unknown' });
    }
    async function execute(request: Readonly<{ input: Extract<DeploymentBackupRestoreInputV1, { mode: 'confirm' }>; offer: DeploymentNativeSnapshotOfferV1;
        label: string; reason: string; context: ActionExecutorContext }>): Promise<MachineProvisionerSnapshotResultV1 | ActionExecuteFailure> {
        const { input, offer, label, reason, context } = request;
        try {
            const actionOperationId = context.operationAcceptance?.operationId;
            if (!actionOperationId) return { kind: 'refused', code: 'admission_unavailable' };
            const job = DeploymentChildRpcV1Schema.parse({ v: 1, kind: 'snapshot', actionId: 'deployments.backups.restore',
                ...offer.controller, actionOperationId, input, offer, label, reason });
            const result = await ports.sendChild(job, context);
            const failure = ActionExecuteFailureSchema.safeParse(result);
            return failure.success ? carryActionFailureDiagnostic(failure.data, result)
                : MachineProvisionerSnapshotResultV1Schema.parse(result);
        } catch (error) {
            return projectDeploymentException(error, { signal: context.signal, phase: 'deployment.restore.snapshot' });
        }
    }
    async function executeChild(job: Extract<DeploymentChildRpcV1, { kind: 'snapshot' }>, context: ActionExecutorContext): Promise<MachineProvisionerSnapshotResultV1 | ActionExecuteFailure> {
        try {
            if (!host.executeManagedSnapshot) return { kind: 'unsupported', code: 'native_snapshot_unsupported' };
            const body = { homeId: job.input.serverId, managedId: job.offer.managedId };
            const path = managedMachineActionEndpointPathV1('machines.managed.get');
            const response = await axios.post(`${host.serverHttpBaseUrl}${path}`, body, {
                headers: await ports.headers(context, job.actionId, { method: 'POST', path, body }), signal: context.signal,
            });
            // Home returns the exact managed projection captured at child admission,
            // including incumbent credential references. No second manage check.
            const machine = await ports.openManagedRead(ManagedGetOutputV1Schema.parse(response.data), context);
            if (!machine) return { kind: 'unknown', code: 'native_snapshot_outcome_unknown' };
            return await host.executeManagedSnapshot({ machine, label: job.label, reason: job.reason,
                options: { requestId: job.actionOperationId, signal: context.signal, context: { ...context,
                    operationAcceptance: { actionId: job.actionId, operationId: job.actionOperationId, accept() {} } } } });
        } catch (error) {
            return projectDeploymentException(error, { signal: context.signal, phase: 'deployment.restore.snapshot.child' });
        }
    }
    return { read, execute, executeChild };
}
