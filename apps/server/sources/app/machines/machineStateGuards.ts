import { db } from "@/storage/db";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import type { MachineAvailabilityDiagnosticV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { readMachineIrohEndpointAuthorityV1, supportsMachineOperationProtocolCapabilityV1, type MachineOperationProtocolCapabilityNameV1, type MachineIrohEndpointAuthorityV1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';

export type MachineAvailabilityState = "available" | "revoked" | "replaced" | "missing";

export const MACHINE_OFFLINE_AVAILABILITY_DIAGNOSTIC = {
    reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine',
} as const satisfies MachineAvailabilityDiagnosticV1;

export const MACHINE_OPERATION_CAPABILITY_UNCONFIRMED_DIAGNOSTIC = {
    reason: 'machine_operation_capability_unconfirmed', requiredFact: 'machine_operation_capability', remedy: 'reconnect_machine',
} as const satisfies MachineAvailabilityDiagnosticV1;

/** The stored observation is written by the managed Machine provider owner. */
export function readManagedMachineDisconnectedDiagnostic(observation: unknown): MachineAvailabilityDiagnosticV1 | undefined {
    const power = observation && typeof observation === 'object' && 'power' in observation ? observation.power : undefined;
    if (power !== 'stopped' && power !== 'suspended') return undefined;
    return { ...MACHINE_OFFLINE_AVAILABILITY_DIAGNOSTIC, reason: power === 'stopped' ? 'machine_stopped' : 'machine_suspended' };
}

/** For admissions that require the published online observation. */
export function readMachineOnlineAvailabilityDiagnostic(machine: Readonly<{ active: boolean }>, requireOnline?: boolean): MachineAvailabilityDiagnosticV1 | undefined {
    return requireOnline === true && !machine.active
        ? MACHINE_OFFLINE_AVAILABILITY_DIAGNOSTIC : undefined;
}

export function classifyMachineAvailabilityState(
    machine: Readonly<{ revokedAt: Date | null; replacedByMachineId: string | null }> | null,
): MachineAvailabilityState {
    if (!machine) return "missing";
    if (machine.revokedAt) return "revoked";
    if (machine.replacedByMachineId) return "replaced";
    return "available";
}

export async function readMachineAvailabilityState(params: Readonly<{
    accountId: string;
    machineId: string;
}>): Promise<MachineAvailabilityState> {
    const machine = await db.machine.findFirst({
        where: { accountId: params.accountId, id: params.machineId },
        select: { revokedAt: true, replacedByMachineId: true },
    });
    return classifyMachineAvailabilityState(machine);
}

export async function readMachineAvailabilityStates(params: Readonly<{
    accountId: string;
    machineIds: readonly string[];
}>): Promise<ReadonlyMap<string, MachineAvailabilityState>> {
    const uniqueIds = [...new Set(params.machineIds)];
    if (uniqueIds.length === 0) return new Map();
    const machines: Array<{ id: string; revokedAt: Date | null; replacedByMachineId: string | null }> = [];
    for (const chunk of portableQueryChunks({ values: uniqueIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        machines.push(...await db.machine.findMany({
            where: { accountId: params.accountId, id: { in: [...chunk] } },
            select: { id: true, revokedAt: true, replacedByMachineId: true },
        }));
    }
    const byId = new Map(machines.map(machine => [machine.id, machine]));
    return new Map(uniqueIds.map(id => [id, classifyMachineAvailabilityState(byId.get(id) ?? null)]));
}

/**
 * One of this Account's own online Machines that holds its keys and can run a Home-signed Action,
 * most recently seen first. `withinMachineIds` narrows the choice to a credential's granted Machines.
 */
export async function findOwnOnlineExternalActionMachineId(params: Readonly<{
    accountId: string;
    withinMachineIds?: readonly string[];
}>): Promise<string | null> {
    const baseWhere = {
        accountId: params.accountId,
        kind: "persistent" as const,
        accessClass: "full" as const,
        active: true,
        revokedAt: null,
        replacedByMachineId: null,
    };
    if (params.withinMachineIds !== undefined) {
        const uniqueMachineIds = [...new Set(params.withinMachineIds)];
        if (uniqueMachineIds.length === 0) return null;
        let best: { id: string; lastActiveAt: Date } | null = null;
        for (const chunk of portableQueryChunks({ values: uniqueMachineIds, bindingsPerValue: 1, fixedBindings: 6 })) {
            const machines: Array<{ id: string; lastActiveAt: Date; operationProtocolCapabilities: unknown }> = await db.machine.findMany({
                // A restricted Machine never holds the Account's content keys.
                where: { ...baseWhere, id: { in: [...chunk] } },
                select: { id: true, lastActiveAt: true, operationProtocolCapabilities: true },
                orderBy: [{ lastActiveAt: "desc" }, { id: "asc" }],
            });
            const candidate = machines.find(machine =>
                supportsMachineOperationProtocolCapabilityV1(machine.operationProtocolCapabilities, "externalActionExecutionAuthorization"));
            if (candidate && (
                best === null
                || candidate.lastActiveAt.getTime() > best.lastActiveAt.getTime()
                || (candidate.lastActiveAt.getTime() === best.lastActiveAt.getTime() && candidate.id < best.id)
            )) {
                best = candidate;
            }
        }
        return best?.id ?? null;
    }
    const machines: Array<{ id: string; operationProtocolCapabilities: unknown }> = await db.machine.findMany({
        // A restricted Machine never holds the Account's content keys.
        where: baseWhere,
        select: { id: true, operationProtocolCapabilities: true },
        orderBy: [{ lastActiveAt: "desc" }, { id: "asc" }],
    });
    return machines.find(machine =>
        supportsMachineOperationProtocolCapabilityV1(machine.operationProtocolCapabilities, "externalActionExecutionAuthorization"))?.id ?? null;
}

/**
 * Reads the sole server-visible current daemon Iroh identity. The authenticated
 * Machine socket replaces this complete projection and the server assigns its
 * monotonic revision; encrypted daemonState is deliberately not consulted.
 */
export async function readAvailableMachineIrohEndpointAuthority(params: Readonly<{
    accountId: string;
    machineId: string;
    installationId?: string;
    requiredCapability?: MachineOperationProtocolCapabilityNameV1;
}>): Promise<MachineIrohEndpointAuthorityV1 | null> {
    return readCurrentMachineIrohEndpointAuthority(params);
}

/** Transport identity only: the receiving prepared job owns filesystem access. */
export async function readAvailableMachineIrohTransportEndpointAuthority(params: Readonly<{
    machineId: string;
}>): Promise<MachineIrohEndpointAuthorityV1 | null> {
    return readCurrentMachineIrohEndpointAuthority(params);
}

async function readCurrentMachineIrohEndpointAuthority(params: Readonly<{
    accountId?: string;
    machineId: string;
    installationId?: string;
    requiredCapability?: MachineOperationProtocolCapabilityNameV1;
}>): Promise<MachineIrohEndpointAuthorityV1 | null> {
    const machine = await db.machine.findFirst({
        where: {
            id: params.machineId,
            ...(params.accountId === undefined ? {} : { accountId: params.accountId }),
            ...(params.installationId === undefined ? {} : { installationId: params.installationId }),
        },
        select: {
            revokedAt: true,
            replacedByMachineId: true,
            operationProtocolCapabilities: true,
            operationProtocolCapabilitiesRevision: true,
        },
    });
    return projectAvailableMachineIrohEndpointAuthority(machine, params.requiredCapability);
}

/** Project the Machine owner's endpoint from an already scoped storage read. */
export function projectAvailableMachineIrohEndpointAuthority(
    machine: Readonly<{
        revokedAt: Date | null;
        replacedByMachineId: string | null;
        operationProtocolCapabilities: unknown;
        operationProtocolCapabilitiesRevision: number | null;
    }> | null,
    requiredCapability?: MachineOperationProtocolCapabilityNameV1,
): MachineIrohEndpointAuthorityV1 | null {
    if (machine === null || classifyMachineAvailabilityState(machine) !== "available") return null;
    return readMachineIrohEndpointAuthorityV1({
        capabilities: machine.operationProtocolCapabilities,
        revision: machine.operationProtocolCapabilitiesRevision,
        requiredCapability,
    });
}

/** Transaction-bound form for domain consumers that must share one DB snapshot. */
export async function readMachineAvailabilityStateInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    machineId: string;
}>): Promise<MachineAvailabilityState> {
    const machine = await params.tx.machine.findFirst({
        where: { accountId: params.accountId, id: params.machineId },
        select: { revokedAt: true, replacedByMachineId: true },
    });
    return classifyMachineAvailabilityState(machine);
}

/** Set-oriented transaction-bound companion to `readMachineAvailabilityStateInTx`. */
export async function readMachineAvailabilityStatesInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    machineIds: readonly string[];
}>): Promise<ReadonlyMap<string, MachineAvailabilityState>> {
    const uniqueIds = [...new Set(params.machineIds)];
    if (uniqueIds.length === 0) return new Map();
    const machines: Array<{ id: string; revokedAt: Date | null; replacedByMachineId: string | null }> = [];
    for (const chunk of portableQueryChunks({ values: uniqueIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        machines.push(...await params.tx.machine.findMany({
            where: { accountId: params.accountId, id: { in: [...chunk] } },
            select: { id: true, revokedAt: true, replacedByMachineId: true },
        }));
    }
    const byId = new Map(machines.map((machine) => [machine.id, machine]));
    return new Map(uniqueIds.map((id) => [id, classifyMachineAvailabilityState(byId.get(id) ?? null)]));
}
