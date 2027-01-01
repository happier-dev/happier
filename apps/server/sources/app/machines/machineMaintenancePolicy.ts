import { isDeepStrictEqual } from 'node:util';
import type { Prisma } from '@prisma/client';
import { getActivePrismaRuntime } from '@/storage/prisma';
import {
    admitMachineMaintenanceJobV1,
    DEFAULT_MACHINE_MAINTENANCE_POLICY_V1,
    evaluateMaintenanceWindowV1,
    MachineMaintenancePolicyV1Schema,
    type MachineMaintenanceFailureV1,
    type MachineMaintenancePolicyV1,
    type MaintenanceWindowEvaluationV1,
    type MachineMaintenanceSetInputV1,
} from '@happier-dev/protocol/machines/maintenanceWindowV1';

import { refreshManagedRepairHomeMonitorInTx } from '@/app/workers/homeMonitorPlacement';
import { markAccountChanged } from '@/app/changes/markAccountChanged';
import { resolveEffectiveMachineRoleInTx } from '@/app/machines/machineAccess';
import type { Tx } from '@/storage/inTx';

export function parseStoredMaintenancePolicy(raw: unknown): MachineMaintenancePolicyV1 {
    if (raw === null || raw === undefined) return DEFAULT_MACHINE_MAINTENANCE_POLICY_V1;
    const parsed = MachineMaintenancePolicyV1Schema.safeParse(raw);
    return parsed.success ? parsed.data : DEFAULT_MACHINE_MAINTENANCE_POLICY_V1;
}

// Existing clients decode grants with a strict schema. The repair client opts into its new grant.
export function projectMachineMaintenancePolicyForClient(policy: MachineMaintenancePolicyV1, includeServiceRestart: boolean): MachineMaintenancePolicyV1 {
    if (includeServiceRestart) return policy;
    const { serviceRestart: _serviceRestart, ...grants } = policy.grants;
    const { repairPermission: _repairPermission, ...projected } = policy;
    return { ...projected, grants };
}

export async function clearBrokerRepairPermissionInTx(tx: Tx, machineId: string): Promise<void> {
    const { maintenancePolicyV1 } = await tx.machine.findUniqueOrThrow({
        where: { id: machineId }, select: { maintenancePolicyV1: true },
    });
    const { repairPermission, ...policy } = parseStoredMaintenancePolicy(maintenancePolicyV1);
    if (!repairPermission) return;
    await tx.machine.update({
        where: { id: machineId },
        data: { maintenancePolicyV1: { ...policy, grants: { ...policy.grants, serviceRestart: 'ask' } } },
    });
}

export function readManagedRepairWindow(machine: Readonly<{
    maintenancePolicyV1: unknown;
    repairServiceOccurrence?: string | null;
    repairRebootOccurrence?: string | null;
}>, job: 'service' | 'reboot', atMs: number, automatic: boolean) {
    const consumed = job === 'service' ? machine.repairServiceOccurrence : machine.repairRebootOccurrence;
    const result = admitMachineMaintenanceJobV1({
        policy: parseStoredMaintenancePolicy(machine.maintenancePolicyV1),
        job: job === 'service' ? 'serviceRestart' : job,
        atMs, approved: automatic ? undefined : true,
    });
    if (result.admitted && consumed && consumed >= result.occurrenceStartDate) {
        return { ...result, admitted: false as const, reason: 'occurrence_already_consumed' as const };
    }
    return result;
}

export type StoredMachineMaintenanceWindowEvaluationV1 = Readonly<{
    policy: MachineMaintenancePolicyV1;
    evaluation: MaintenanceWindowEvaluationV1 | null;
}>;

/**
 * Canonical stored maintenancePolicyV1 parser and window evaluator shared by
 * Managed Server maintenance admission and batched Deployment admission.
 */
export function evaluateStoredMachineMaintenanceWindow(
    rawPolicy: unknown,
    atMs: number,
): StoredMachineMaintenanceWindowEvaluationV1 {
    const policy = parseStoredMaintenancePolicy(rawPolicy);
    return {
        policy,
        evaluation: policy.window ? evaluateMaintenanceWindowV1(policy.window, atMs) : null,
    };
}

export type MachineMaintenanceReadResultV1 =
    | Readonly<{ ok: true; machineId: string; policy: MachineMaintenancePolicyV1 }>
    | MachineMaintenanceFailureV1;

/**
 * Reads the persisted maintenance window and standing update/reboot grants for a Machine.
 * Requires any active Machine access role (use or manage) for the requesting Account.
 */
export async function readMachineMaintenancePolicyInTx(
    tx: Tx,
    input: Readonly<{ actorAccountId: string; machineId: string }>,
): Promise<MachineMaintenanceReadResultV1> {
    const machine = await tx.machine.findUnique({
        where: { id: input.machineId },
        select: {
            id: true,
            revokedAt: true,
            replacedByMachineId: true,
            maintenancePolicyV1: true,
        },
    });
    if (!machine || machine.revokedAt !== null || machine.replacedByMachineId !== null) {
        return { ok: false, error: 'machine_unavailable' };
    }
    const role = await resolveEffectiveMachineRoleInTx(tx, {
        actorAccountId: input.actorAccountId,
        machineId: input.machineId,
    });
    if (!role) {
        return { ok: false, error: 'machine_access_denied' };
    }
    return {
        ok: true,
        machineId: machine.id,
        policy: parseStoredMaintenancePolicy(machine.maintenancePolicyV1),
    };
}

/**
 * Persists the maintenance window and standing reboot/update grants on the canonical Machine row.
 * Requires the `manage` role for the requesting Account.
 */
export async function setMachineMaintenancePolicyInTx(
    tx: Tx,
    input: Readonly<MachineMaintenanceSetInputV1 & { actorAccountId: string }>,
): Promise<MachineMaintenanceReadResultV1> {
    const machine = await tx.machine.findUnique({
        where: { id: input.machineId },
        select: {
            id: true,
            accountId: true,
            maintenancePolicyV1: true,
            repairCredential: { select: { sealedKey: true } },
            revokedAt: true,
            replacedByMachineId: true,
        },
    });
    if (!machine || machine.revokedAt !== null || machine.replacedByMachineId !== null) {
        return { ok: false, error: 'machine_unavailable' };
    }
    const role = await resolveEffectiveMachineRoleInTx(tx, {
        actorAccountId: input.actorAccountId,
        machineId: input.machineId,
    });
    if (role !== 'manage') {
        return { ok: false, error: 'machine_access_denied' };
    }
    const current = parseStoredMaintenancePolicy(machine.maintenancePolicyV1);
    const { BROKER_REPAIR_CUSTODY } = await import('./managed/managedRepairCustody');
    const brokerCustody = machine.repairCredential?.sealedKey === BROKER_REPAIR_CUSTODY;
    const repairPermission = input.repairPermission === undefined ? current.repairPermission : input.repairPermission;
    const policy: MachineMaintenancePolicyV1 = {
        v: 1,
        window: input.window === undefined ? current.window : input.window,
        grants: { ...current.grants, ...input.grants },
        ...(repairPermission ? { repairPermission } : {}),
    };
    const automatic = policy.grants.serviceRestart === 'automatic' && policy.window !== null;
    const wasAutomatic = current.grants.serviceRestart === 'automatic' && current.window !== null;
    if (brokerCustody && automatic) {
        const needsNewPermission = !wasAutomatic || !isDeepStrictEqual(policy.window, current.window);
        if (!repairPermission || (needsNewPermission && repairPermission.permissionDigest === current.repairPermission?.permissionDigest)) {
            return { ok: false, error: 'machine_access_denied' };
        }
    }
    await tx.machine.update({
        where: { id: machine.id },
        data: { maintenancePolicyV1: policy as Prisma.InputJsonValue },
        select: { id: true },
    });
    if (brokerCustody && (input.repairPermission !== undefined || automatic !== wasAutomatic)) {
        await refreshManagedRepairHomeMonitorInTx(tx, {
            accountId: machine.accountId, machineId: machine.id,
            enabled: automatic && Boolean(repairPermission), now: new Date(),
        });
    }
    // The Machine's own daemon carries the policy out; its change row tells it to read it again.
    await markAccountChanged(tx, { accountId: machine.accountId, kind: 'machine', entityId: machine.id });
    return {
        ok: true,
        machineId: machine.id,
        policy,
    };
}

export type ManagedRepairClaimResult =
    | Readonly<{ ok: true }>
    | Readonly<{ ok: false; error: 'machine_unavailable' | 'occurrence_already_consumed' }>;

/**
 * Caller supplies the occurrence from the canonical maintenance window evaluator, after admission.
 * Keep these claims on Machine so withdrawing and re-enrolling cannot repeat an effect.
 */
export async function claimManagedRepairOccurrenceInTx(tx: Tx, input: Readonly<{
    machineId: string;
    installationId: string;
    job: 'service' | 'reboot';
    occurrenceStartDate: string;
}>): Promise<ManagedRepairClaimResult> {
    const field = input.job === 'reboot' ? 'repairRebootOccurrence' : 'repairServiceOccurrence';
    const target = { id: input.machineId, installationId: input.installationId, revokedAt: null, replacedByMachineId: null };
    const claimed = await tx.machine.updateMany({
        where: {
            ...target,
            OR: [{ [field]: null }, { [field]: { lt: input.occurrenceStartDate } }],
        },
        data: { [field]: input.occurrenceStartDate },
    });
    if (claimed.count === 1) return { ok: true };
    const available = await tx.machine.count({ where: target });
    return { ok: false, error: available ? 'occurrence_already_consumed' : 'machine_unavailable' };
}

/** Only the matching native reboot receipt may release its claim, in the same transaction. */
export async function releaseUnsentMachineRebootInTx(tx: Tx, source: Readonly<{ machineId: string; installationId: string }>): Promise<void> {
    await tx.machine.updateMany({
        where: { id: source.machineId, installationId: source.installationId, repairRebootOccurrence: { not: null } },
        data: { repairRebootOccurrence: null },
    });
}

/** Clears persisted maintenance policies for all Machines owned by an Account during erasure. */
export async function eraseMachineMaintenancePoliciesForAccountInTx(
    tx: Tx,
    accountId: string,
): Promise<void> {
    await tx.machine.updateMany({
        where: { accountId },
        data: { maintenancePolicyV1: getActivePrismaRuntime().DbNull, repairServiceOccurrence: null, repairRebootOccurrence: null },
    });
}
