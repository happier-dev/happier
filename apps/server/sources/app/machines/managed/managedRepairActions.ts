import { MACHINE_REPAIR_ACTION_IDS_V1, type MachineRepairActionIdV1 } from '@happier-dev/protocol/machines/managed/repairActionIdsV1';

import { admitManagedRepairReboot, beginManagedServiceRestart, eraseManagedRepairReturnInTx, readManagedRepairReturn,
    recordManagedRepairRebootOutcome, recordManagedServiceRestartOutcome } from '@/app/machines/machineAutomaticRestart';
import { acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import { lockMachinePublicationInTx, resolveEffectiveMachineRoleInTx } from '@/app/machines/machineAccess';
import { refreshManagedRepairHomeMonitorInTx } from '@/app/workers/homeMonitorPlacement';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';

import { managedRepairHasPrivateBroker, readManagedRepairCredentialsForMachines, runAdmittedManagedRepairSsh,
    type RepairOwner } from './managedRepairCustody';

const ids = MACHINE_REPAIR_ACTION_IDS_V1;
const refuse = <T extends string>(error: T) => ({ ok: false as const, error });
const succeed = <T>(value: T) => ({ ok: true as const, value });

async function readTargetInTx(tx: Tx, input: RepairOwner) {
    const machine = await tx.machine.findFirst({
        where: { id: input.machineId, kind: 'persistent', revokedAt: null, replacedByMachineId: null },
        select: { accountId: true, installationId: true, repairCredential: {
            select: { installationId: true, setupId: true, hostKey: true, trustFailure: true },
        } },
    });
    if (!machine?.installationId) return refuse('machine_unavailable');
    if (await resolveEffectiveMachineRoleInTx(tx, input) !== 'manage') return refuse('machine_access_denied');
    const source = { accountId: machine.accountId, machineId: input.machineId, installationId: machine.installationId };
    return succeed({ source, repair: machine.repairCredential?.installationId === machine.installationId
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
        await eraseManagedRepairReturnInTx(tx, source);
        await refreshManagedRepairHomeMonitorInTx(tx, { ...source, enabled: false, now: new Date() });
        return disabled;
    }, { isolationLevel: 'Serializable', signal: input.signal });

    const admitted = await inReadSnapshot(tx => readTargetInTx(tx, input));
    if (!admitted.ok) return admitted;
    if (managedRepairHasPrivateBroker()) return refuse('broker_unavailable');
    const { source, repair } = admitted.value;
    if (actionId === ids.get) {
        if (!repair) return succeed({ state: 'off' as const });
        if (repair.trustFailure === 'host_key_changed' || repair.trustFailure === 'authentication_failed') {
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
    if (repair.trustFailure === 'host_key_changed' || repair.trustFailure === 'authentication_failed') {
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
