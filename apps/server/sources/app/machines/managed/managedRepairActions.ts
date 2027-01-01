import { BROKER_SSH_CUSTODY_UNVERIFIED } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import { MACHINE_REPAIR_ACTION_IDS_V1, type MachineRepairActionIdV1 } from '@happier-dev/protocol/machines/managed/repairActionIdsV1';

import { admitManagedRepairReboot, beginManagedServiceRestart, eraseManagedRepairReturnInTx, readManagedRepairReturn,
    recordManagedRepairRebootOutcome, recordManagedServiceRestartOutcome } from '@/app/machines/machineAutomaticRestart';
import { clearBrokerRepairPermissionInTx } from '@/app/machines/machineMaintenancePolicy';
import { acquireAccountChangePublicationLocksInTx, markAccountChanged } from '@/app/changes/markAccountChanged';
import { lockMachinePublicationInTx, resolveEffectiveMachineRoleInTx } from '@/app/machines/machineAccess';
import { readManagedRepairCapacityFailureInTx } from '@/app/plans/accountPlanEntitlement';
import { refreshManagedRepairHomeMonitorInTx } from '@/app/workers/homeMonitorPlacement';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';

import { isHomeProvidedMachine } from './managedMachineProjection';
import { BROKER_REPAIR_CUSTODY, isManagedRepairTrustFailure, readPersonalBrokerRepairEnrolmentInTx, managedRepairHasPrivateBroker, readManagedRepairCredentialsForMachines, runAdmittedManagedRepairSsh,
    type RepairOwner } from './managedRepairCustody';

const ids = MACHINE_REPAIR_ACTION_IDS_V1;
const refuse = <T extends string>(error: T) => ({ ok: false as const, error });
const succeed = <T>(value: T) => ({ ok: true as const, value });

async function readTargetInTx(tx: Tx, input: RepairOwner) {
    const machine = await tx.machine.findFirst({
        where: { id: input.machineId, kind: 'persistent', revokedAt: null, replacedByMachineId: null },
        select: { accountId: true, installationId: true,
            managedResource: { select: { launch: true, admittedInput: true, controllerMachineId: true } },
            repairCredential: {
            select: { installationId: true, setupId: true, hostKey: true, trustFailure: true,
                sealedKey: true, address: true, port: true, repairPublicKey: true },
        } },
    });
    if (!machine?.installationId) return refuse('machine_unavailable');
    if (await resolveEffectiveMachineRoleInTx(tx, input) !== 'manage') return refuse('machine_access_denied');
    const source = { accountId: machine.accountId, machineId: input.machineId, installationId: machine.installationId };
    return succeed({ source, managed: machine.managedResource, repair: machine.repairCredential?.installationId === machine.installationId
        ? machine.repairCredential : null });
}

export async function executeManagedRepairAction(actionId: MachineRepairActionIdV1, input: RepairOwner & { signal: AbortSignal }) {
    if (actionId === ids.disable) return inTx(async tx => {
        const admitted = await readTargetInTx(tx, input);
        if (!admitted.ok) return admitted;
        const { source, repair } = admitted.value;
        const disabled = succeed({ state: 'off' as const, remove: { kind: 'remove' as const } });
        if (!repair) return disabled;
        await acquireAccountChangePublicationLocksInTx(tx, [source.accountId], { intent: 'exclusive' });
        await lockMachinePublicationInTx(tx, input.machineId);
        const erased = await tx.machineRepairCredential.deleteMany({ where: {
            machineId: input.machineId, installationId: source.installationId, setupId: repair.setupId,
        } });
        if (erased.count === 0) return refuse('setup_stale');
        if (repair.sealedKey === BROKER_REPAIR_CUSTODY) {
            await clearBrokerRepairPermissionInTx(tx, input.machineId);
            await markAccountChanged(tx, { accountId: source.accountId, kind: 'machine', entityId: input.machineId });
        }
        await eraseManagedRepairReturnInTx(tx, source);
        await refreshManagedRepairHomeMonitorInTx(tx, { ...source, enabled: false, now: new Date() });
        return disabled;
    }, { isolationLevel: 'Serializable', signal: input.signal });

    const admitted = await inReadSnapshot(async tx => {
        const target = await readTargetInTx(tx, input);
        if (!target.ok) return target;
        const { source, repair, managed } = target.value;
        if (!managedRepairHasPrivateBroker(repair)) {
            if (actionId === ids.get) {
                const failure = await readManagedRepairCapacityFailureInTx(tx, source.accountId, new Date());
                if (failure) return refuse(failure);
            }
            return succeed({ ...target.value, broker: undefined });
        }
        if (managed?.controllerMachineId === null && isHomeProvidedMachine(managed)) return refuse(BROKER_SSH_CUSTODY_UNVERIFIED);
        if (input.actorAccountId !== source.accountId) return refuse('machine_access_denied');
        if (actionId !== ids.get) return refuse('broker_unavailable');
        const installationId = await readPersonalBrokerRepairEnrolmentInTx(tx, source);
        if (!installationId) return refuse('management_off');
        const failure = await readManagedRepairCapacityFailureInTx(tx, source.accountId, new Date());
        if (failure) return refuse(failure);
        const brokerTarget = repair?.sealedKey === BROKER_REPAIR_CUSTODY && repair.hostKey
            ? { address: repair.address, port: repair.port, hostKey: repair.hostKey, publicKey: repair.repairPublicKey } : undefined;
        return succeed({ ...target.value, broker: { installationId, ...(brokerTarget ? { target: brokerTarget } : {}) } });
    });
    if (!admitted.ok) return admitted;
    const { source, repair, broker } = admitted.value;
    if (broker) {
        const trustFailure = repair?.trustFailure;
        return succeed({ state: broker.target && isManagedRepairTrustFailure(trustFailure) ? trustFailure
            : broker.target ? 'ready' as const : 'off' as const, broker });
    }
    if (actionId === ids.get) {
        if (!repair) return succeed({ state: 'off' as const });
        if (isManagedRepairTrustFailure(repair.trustFailure)) {
            return succeed({ state: repair.trustFailure });
        }
        if (!repair.hostKey) return succeed({ state: 'pending' as const });
        const receipt = await readManagedRepairReturn(source);
        if (!receipt?.repair) return succeed({ state: 'ready' as const });
        if (receipt.missed) return succeed({ state: 'ready' as const, dueAt: receipt.dueAt });
        return succeed({ state: 'ready' as const, awaiting: receipt.repair.kind, dueAt: receipt.dueAt,
            ...(receipt.repair.restartOutcome === 'service_failed' ? { serviceFailureConfirmed: true as const } : {}) });
    }
    if (!repair) return refuse('repair_off');
    if (isManagedRepairTrustFailure(repair.trustFailure)) {
        return refuse(repair.trustFailure);
    }
    if (!repair.hostKey) return refuse('repair_unavailable');
    const [credential] = await readManagedRepairCredentialsForMachines([input.machineId]);
    if (!credential || credential.installationId !== source.installationId) return refuse('repair_unavailable');
    const atMs = Date.now();
    const reboot = actionId === ids.reboot;
    const start = reboot ? admitManagedRepairReboot : beginManagedServiceRestart;
    const admission = await start({ source, atMs, setupId: credential.setupId, automatic: false, signal: input.signal });
    if (!admission.ok) return admission;
    if (input.signal.aborted) {
        const skipped = { outcome: 'ssh_unavailable' as const };
        if (reboot) await recordManagedRepairRebootOutcome(admission.receipt, skipped);
        else await recordManagedServiceRestartOutcome(admission.receipt, skipped, Date.now());
        return refuse('cancelled');
    }
    const result = await runAdmittedManagedRepairSsh({ credential, command: reboot ? 'reboot' : 'restart', signal: input.signal });
    let cleanupWarning = result.cleanupWarning;
    try {
        if (reboot) await recordManagedRepairRebootOutcome(admission.receipt, result);
        else await recordManagedServiceRestartOutcome(admission.receipt, result, Date.now());
    } catch {
        cleanupWarning = true;
    }
    return succeed({ outcome: result.outcome, ...(cleanupWarning ? { cleanupWarning } : {}) });
}
