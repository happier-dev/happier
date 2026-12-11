import type { Prisma } from '@prisma/client';
import { getActivePrismaRuntime } from '@/storage/prisma';
import {
    admitMachineMaintenanceJobV1,
    DEFAULT_MACHINE_MAINTENANCE_POLICY_V1,
    evaluateMaintenanceWindowV1,
    MachineMaintenancePolicyV1Schema,
    type MachineMaintenanceAdmissionV1,
    type MachineMaintenanceFailureV1,
    type MachineMaintenanceGrantsV1,
    type MachineMaintenanceJobKindV1,
    type MachineMaintenancePolicyV1,
    type MaintenanceWindowEvaluationV1,
    type MaintenanceWindowV1,
} from '@happier-dev/protocol/machines/maintenanceWindowV1';

import { resolveEffectiveMachineRoleInTx } from '@/app/machines/machineAccess';
import type { Tx } from '@/storage/inTx';

function parseStoredMaintenancePolicy(raw: unknown): MachineMaintenancePolicyV1 {
    if (raw === null || raw === undefined) return DEFAULT_MACHINE_MAINTENANCE_POLICY_V1;
    const parsed = MachineMaintenancePolicyV1Schema.safeParse(raw);
    return parsed.success ? parsed.data : DEFAULT_MACHINE_MAINTENANCE_POLICY_V1;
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
    input: Readonly<{
        actorAccountId: string;
        machineId: string;
        window: MaintenanceWindowV1 | null;
        grants: MachineMaintenanceGrantsV1;
    }>,
): Promise<MachineMaintenanceReadResultV1> {
    const machine = await tx.machine.findUnique({
        where: { id: input.machineId },
        select: {
            id: true,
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
    const policy = MachineMaintenancePolicyV1Schema.parse({
        v: 1,
        window: input.window,
        grants: input.grants,
    });
    await tx.machine.update({
        where: { id: machine.id },
        data: { maintenancePolicyV1: policy as Prisma.InputJsonValue },
        select: { id: true },
    });
    return {
        ok: true,
        machineId: machine.id,
        policy,
    };
}

export type MachineMaintenanceServerAdmissionResultV1 =
    | Readonly<{
        ok: true;
        machineId: string;
        installationId: string | null;
        policy: MachineMaintenancePolicyV1;
        admission: MachineMaintenanceAdmissionV1;
    }>
    | Readonly<{ ok: false; error: 'machine_unavailable' }>;

/**
 * Shared server-side maintenance admission owner consumed by Managed Server repair
 * and Deployments. Delegates occurrence/window evaluation to the canonical protocol helper.
 */
export async function admitMachineMaintenanceForMachineInTx(
    tx: Tx,
    input: Readonly<{
        machineId: string;
        job: MachineMaintenanceJobKindV1;
        atMs: number;
        consumedOccurrenceStartDates?: readonly string[];
    }>,
): Promise<MachineMaintenanceServerAdmissionResultV1> {
    const machine = await tx.machine.findUnique({
        where: { id: input.machineId },
        select: {
            id: true,
            installationId: true,
            revokedAt: true,
            replacedByMachineId: true,
            maintenancePolicyV1: true,
        },
    });
    if (!machine || machine.revokedAt !== null || machine.replacedByMachineId !== null) {
        return { ok: false, error: 'machine_unavailable' };
    }
    const { policy } = evaluateStoredMachineMaintenanceWindow(machine.maintenancePolicyV1, input.atMs);
    const admission = admitMachineMaintenanceJobV1({
        policy,
        job: input.job,
        atMs: input.atMs,
        ...(input.consumedOccurrenceStartDates ? { consumedOccurrenceStartDates: input.consumedOccurrenceStartDates } : {}),
    });
    return {
        ok: true,
        machineId: machine.id,
        installationId: machine.installationId,
        policy,
        admission,
    };
}

const CONSUMED_OCCURRENCE_KEY_PREFIX = 'machine.maintenance.consumed.v1:';
const consumedOccurrencePrefix = (accountId: string) => `${CONSUMED_OCCURRENCE_KEY_PREFIX}${accountId}:`;
const consumedOccurrenceKey = (accountId: string, machineId: string) => `${consumedOccurrencePrefix(accountId)}${machineId}`;

export function consumedMaintenanceOccurrenceKey(accountId: string, machineId: string): string {
    return consumedOccurrenceKey(accountId, machineId);
}

/** Reads the persisted maintenance window occurrence start dates already consumed for a Machine. */
export async function readConsumedMaintenanceOccurrencesInTx(
    tx: Tx,
    input: Readonly<{ accountId: string; machineId: string }>,
): Promise<readonly string[]> {
    const row = await tx.simpleCache.findUnique({
        where: { key: consumedOccurrenceKey(input.accountId, input.machineId) },
        select: { value: true },
    });
    if (!row) return [];
    try {
        const parsed: unknown = JSON.parse(row.value);
        return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
    } catch {
        return [];
    }
}

/** Records a consumed maintenance window occurrence start date so the same occurrence cannot fire twice. */
export async function recordConsumedMaintenanceOccurrenceInTx(
    tx: Tx,
    input: Readonly<{ accountId: string; machineId: string; occurrenceStartDate: string }>,
): Promise<void> {
    const existing = await readConsumedMaintenanceOccurrencesInTx(tx, input);
    if (existing.includes(input.occurrenceStartDate)) return;
    const next = [...existing, input.occurrenceStartDate].slice(-32);
    const key = consumedOccurrenceKey(input.accountId, input.machineId);
    const value = JSON.stringify(next);
    await tx.simpleCache.upsert({
        where: { key },
        create: { key, value },
        update: { value },
    });
}

/**
 * Clears persisted maintenance policies and consumed occurrence markers for all Machines owned by an Account during erasure.
 */
export async function eraseMachineMaintenancePoliciesForAccountInTx(
    tx: Tx,
    accountId: string,
): Promise<void> {
    await tx.machine.updateMany({
        where: { accountId },
        data: { maintenancePolicyV1: getActivePrismaRuntime().DbNull },
    });
    await tx.simpleCache.deleteMany({
        where: { key: { startsWith: consumedOccurrencePrefix(accountId) } },
    });
}
