import type { MachineAccessClassV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { MachineKindFromLegacyProjectionSchema, isPersistentMachine } from '@happier-dev/protocol/machines/machineKind';
import { readMachineIrohEndpointAuthorityV1, supportsMachineProviderBrokerProtocolVersion, type MachineIrohEndpointAuthorityV1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';

import { classifyMachineDaemonPresence, type MachineDaemonPresenceInventory } from "@/app/machines/machineDaemonPresence";
import { classifyMachineAvailabilityState } from "@/app/machines/machineStateGuards";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";

interface TeamCredentialBrokerMachineTarget {
    readonly custodianAccountId: string;
    readonly brokerMachineId: string | null;
    readonly requiredProtocolVersion?: 1 | 2 | 3 | 4;
    readonly prefetchedMachine?: (TeamCredentialBrokerMachineProjection & Readonly<{ id: string }>) | null;
}

export type TeamCredentialBrokerMachineProjection = Readonly<{
    kind: string;
    revokedAt: Date | null;
    replacedByMachineId: string | null;
    accessClass: MachineAccessClassV1;
    operationProtocolCapabilities: unknown;
    operationProtocolCapabilitiesRevision: number | null;
}>;

export function classifyTeamCredentialBrokerMachineEligibility(
    machine: TeamCredentialBrokerMachineProjection | null,
    requiredProtocolVersion: 1 | 2 | 3 | 4 = 1,
): "eligible" | "ineligible" | "update_required" {
    if (machine === null || classifyMachineAvailabilityState(machine) !== "available") return "ineligible";
    const kind = MachineKindFromLegacyProjectionSchema.safeParse(machine.kind);
    if (!kind.success || !isPersistentMachine({ kind: kind.data })) return "ineligible";
    // Its sign-in is refused at the Home routes a broker asks for every request, and it holds no Account key.
    if (machine.accessClass === "restricted") return "ineligible";
    if (!supportsMachineProviderBrokerProtocolVersion(machine.operationProtocolCapabilities, requiredProtocolVersion)) {
        return "update_required";
    }
    if (!Number.isInteger(machine.operationProtocolCapabilitiesRevision)
        || (machine.operationProtocolCapabilitiesRevision ?? 0) <= 0) {
        return "update_required";
    }
    return "eligible";
}

export type TeamCredentialBrokerMachineEligibilityError = Readonly<{
    ok: false;
    error: "broker_unavailable" | "update_required";
}>;

/** Server-private deciding checks, never part of a route response. */
export type TeamCredentialBrokerMachineRefusal =
    | Readonly<{
        ok: false;
        error: "broker_unavailable";
        refusalReason: "broker_machine_missing" | "broker_ineligible" | "broker_offline" | "broker_presence_unknown" | "placement_endpoint_missing";
    }>
    | Readonly<{ ok: false; error: "update_required" }>;

/** Every read that classifies a Machine selects these. */
export const TEAM_CREDENTIAL_BROKER_MACHINE_SELECT = {
    kind: true,
    revokedAt: true,
    replacedByMachineId: true,
    accessClass: true,
    operationProtocolCapabilities: true,
    operationProtocolCapabilitiesRevision: true,
} as const;

/** Batch-loads distinct broker Machines for catalog readiness in one set query per chunk. */
export async function readBrokerMachinesForReadinessInTx(
    tx: Tx,
    targets: readonly Readonly<{ custodianAccountId: string; brokerMachineId: string }>[],
): Promise<Map<string, TeamCredentialBrokerMachineProjection & Readonly<{ id: string }>>> {
    const result = new Map<string, TeamCredentialBrokerMachineProjection & Readonly<{ id: string }>>();
    const distinct = [...new Map(targets.map(target => [
        `${target.custodianAccountId}\u0000${target.brokerMachineId}`,
        target,
    ])).values()];
    if (distinct.length === 0) return result;
    for (const chunk of portableQueryChunks({ values: distinct, bindingsPerValue: 2, fixedBindings: 1 })) {
        const rows = await tx.machine.findMany({
            where: {
                OR: chunk.map(target => ({ id: target.brokerMachineId, accountId: target.custodianAccountId })),
            },
            select: { id: true, accountId: true, ...TEAM_CREDENTIAL_BROKER_MACHINE_SELECT },
        });
        for (const row of rows) {
            result.set(`${row.accountId}\u0000${row.id}`, row);
        }
    }
    return result;
}

/** Current admitted Machine facts for consumers that also need its endpoint. */
export async function readEligibleBrokerMachineInTx(
    tx: Tx,
    target: TeamCredentialBrokerMachineTarget,
): Promise<Readonly<{
    ok: true;
    machine: TeamCredentialBrokerMachineProjection & Readonly<{ id: string }>;
}> | TeamCredentialBrokerMachineRefusal> {
    if (!target.brokerMachineId) return { ok: false, error: "broker_unavailable", refusalReason: "broker_machine_missing" };
    const machine = target.prefetchedMachine !== undefined
        ? target.prefetchedMachine
        : await tx.machine.findFirst({
            where: { id: target.brokerMachineId, accountId: target.custodianAccountId },
            select: { id: true, ...TEAM_CREDENTIAL_BROKER_MACHINE_SELECT },
        });
    if (machine === null) return { ok: false, error: "broker_unavailable", refusalReason: "broker_machine_missing" };
    const eligibility = classifyTeamCredentialBrokerMachineEligibility(machine, target.requiredProtocolVersion);
    if (eligibility === "ineligible") {
        return { ok: false, error: "broker_unavailable", refusalReason: "broker_ineligible" };
    }
    if (eligibility === "update_required") {
        return { ok: false, error: "update_required" } as const;
    }
    return { ok: true, machine } as const;
}

/** Saved placement requires known compatibility, but an offline broker remains repairable. */
export async function resolveTeamCredentialBrokerMachineForSaveInTx(
    tx: Tx,
    target: TeamCredentialBrokerMachineTarget,
): Promise<Readonly<{ ok: true; machineId: string }> | TeamCredentialBrokerMachineEligibilityError> {
    const eligible = await readEligibleBrokerMachineInTx(tx, target);
    if (!eligible.ok) return { ok: false, error: eligible.error };
    return { ok: true, machineId: eligible.machine.id };
}

/**
 * Rechecks saved eligibility against current presence in the caller's authority transaction, and
 * reads whatever Iroh endpoint the Machine currently advertises. The caller obtains the canonical
 * Socket.IO presence inventory before entering the transaction; persisted active/lastActiveAt
 * fields are not live presence authority.
 *
 * A broker Machine reached over the Home's server relay (resource test, external API key) carries
 * no Iroh endpoint of its own, so the endpoint is a fact, not an eligibility condition here: only
 * a consumer that opens the private peer tunnel requires one.
 */
export async function resolveTeamCredentialBrokerMachinePresentInTx(
    tx: Tx,
    params: TeamCredentialBrokerMachineTarget & Readonly<{ presence: MachineDaemonPresenceInventory }>,
): Promise<Readonly<{
    ok: true;
    machineId: string;
    endpointAuthority: MachineIrohEndpointAuthorityV1 | null;
}> | TeamCredentialBrokerMachineRefusal> {
    const eligible = await readEligibleBrokerMachineInTx(tx, params);
    if (!eligible.ok) {
        // A computer that stops withdraws what it offers. It is off then, not out of date.
        return eligible.error === "update_required" && params.brokerMachineId
            && classifyMachineDaemonPresence(params.presence, params.brokerMachineId) === "disconnected"
            ? { ok: false, error: "broker_unavailable", refusalReason: "broker_offline" }
            : eligible;
    }
    const presence = classifyMachineDaemonPresence(params.presence, eligible.machine.id);
    if (presence !== 'connected') {
        return { ok: false, error: "broker_unavailable", refusalReason: presence === 'unknown' ? "broker_presence_unknown" : "broker_offline" };
    }
    return {
        ok: true,
        machineId: eligible.machine.id,
        endpointAuthority: readMachineIrohEndpointAuthorityV1({
            capabilities: eligible.machine.operationProtocolCapabilities,
            revision: eligible.machine.operationProtocolCapabilitiesRevision,
        }),
    };
}

/**
 * The present-eligible Machine plus the private-tunnel requirement: a broker open that carries its
 * own Iroh endpoint. Relay-reached consumers use `resolveTeamCredentialBrokerMachinePresentInTx`.
 */
export async function resolveTeamCredentialBrokerMachineForOpenInTx(
    tx: Tx,
    params: TeamCredentialBrokerMachineTarget & Readonly<{ presence: MachineDaemonPresenceInventory }>,
): Promise<Readonly<{
    ok: true;
    machineId: string;
    endpointAuthority: MachineIrohEndpointAuthorityV1;
}> | TeamCredentialBrokerMachineRefusal> {
    const present = await resolveTeamCredentialBrokerMachinePresentInTx(tx, params);
    if (!present.ok) return present;
    if (present.endpointAuthority === null) return { ok: false, error: "broker_unavailable", refusalReason: "placement_endpoint_missing" };
    return { ok: true, machineId: present.machineId, endpointAuthority: present.endpointAuthority };
}
