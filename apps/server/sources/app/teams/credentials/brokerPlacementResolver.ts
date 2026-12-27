import type { TeamCredentialPoolSourceEligibility } from './poolSourceEligibility';
import { supportsMachineProviderBrokerProtocolVersion } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { createHash } from "node:crypto";
import { TeamCredentialBrokerPlacementV1Schema, type TeamCredentialBrokerPlacementV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import type { MachineIrohEndpointAuthorityV1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';

import type { Tx } from "@/storage/inTx";
import { isServerFeatureEnabledForHome } from "@/app/features/catalog/serverFeatureGate";
import type { MachineDaemonPresenceInventory } from "@/app/machines/machineDaemonPresence";
import {
    getMachinePoolCandidateSnapshotInTx,
    readOwnedMachinePoolPresenceTargets,
    type MachinePoolCandidateSnapshot,
} from "@/app/machines/pools/machinePoolService";
import { selectMachinePoolCandidate } from "@happier-dev/protocol/machines/pools";
import { acquireMachinePoolMutationFenceInTx } from "@/app/machines/pools/machinePoolMutationFence";
import { admitProviderBrokerTopology } from "@/app/providers/brokerConsumerAdmission";
import {
    TEAM_CREDENTIAL_BROKER_MACHINE_SELECT,
    classifyTeamCredentialBrokerMachineEligibility,
    resolveTeamCredentialBrokerMachinePresentInTx,
    resolveTeamCredentialBrokerMachineForSaveInTx,
    type TeamCredentialBrokerMachineEligibilityError,
    type TeamCredentialBrokerMachineProjection,
    type TeamCredentialBrokerMachineRefusal,
} from "./brokerMachineEligibility";

/** The two persisted placement columns exactly as the resource row carries them. */
export interface TeamCredentialBrokerPlacementRow {
    readonly brokerMachineId: string | null;
    readonly brokerPoolId: string | null;
}

export interface TeamCredentialBrokerPlacementResource extends TeamCredentialBrokerPlacementRow {
    readonly id: string;
    readonly custodianAccountId: string;
}

/** Group equivalent placements in first-resource order. */
export function groupTeamCredentialBrokerPlacementResources(resources: readonly TeamCredentialBrokerPlacementResource[]) {
    const groups = new Map<string, TeamCredentialBrokerPlacementResource[]>();
    for (const resource of resources) {
        const key = JSON.stringify([resource.custodianAccountId, resource.brokerMachineId, resource.brokerPoolId]);
        const group = groups.get(key) ?? [];
        group.push(resource);
        groups.set(key, group);
    }
    return [...groups.values()].map(group => ({ resource: group[0]!, group }));
}

export type TeamCredentialBrokerPlacementRead =
    | Readonly<{ ok: true; placement: TeamCredentialBrokerPlacementV1 | null }>
    | Readonly<{ ok: false; error: "resource_corrupt" }>;

/**
 * The one interpretation of the persisted placement columns. Exactly one of
 * the two columns names the broker location; both set is corrupt and neither
 * set is an unplaced resource. Every placement, eligibility and selection
 * decision starts from this reader; callers never compare the raw columns.
 */
export function readTeamCredentialBrokerPlacement(row: TeamCredentialBrokerPlacementRow): TeamCredentialBrokerPlacementRead {
    if (row.brokerMachineId !== null && row.brokerPoolId !== null) return { ok: false, error: "resource_corrupt" };
    if (row.brokerMachineId === null && row.brokerPoolId === null) return { ok: true, placement: null };
    const parsed = TeamCredentialBrokerPlacementV1Schema.safeParse(row.brokerMachineId !== null
        ? { kind: "machine", machineId: row.brokerMachineId }
        : { kind: "machine_pool", poolId: row.brokerPoolId });
    return parsed.success ? { ok: true, placement: parsed.data } : { ok: false, error: "resource_corrupt" };
}

/** Captures presence demand only; the placement resolver still owns fresh admission and selection. */
export async function readTeamCredentialBrokerPresenceDemand(input: Readonly<{
    resource: TeamCredentialBrokerPlacementRow & Readonly<{ custodianAccountId: string }>;
    pinnedMachineId?: string | null;
}>): Promise<readonly string[]> {
    const read = readTeamCredentialBrokerPlacement(input.resource);
    if (!read.ok || read.placement === null) return [];
    if (input.pinnedMachineId) return [input.pinnedMachineId];
    if (read.placement.kind === 'machine') return [read.placement.machineId];
    return await readOwnedMachinePoolPresenceTargets({
        accountId: input.resource.custodianAccountId, poolId: read.placement.poolId,
    });
}

/** Opaque original resource location; revisions, policy and Pool membership are not identity. */
export function resolveTeamCredentialBrokerPlacementFingerprint(
    resource: TeamCredentialBrokerPlacementRow & Readonly<{ id: string }>,
): string | null {
    const read = readTeamCredentialBrokerPlacement(resource);
    if (!read.ok || read.placement === null) return null;
    const placement = read.placement;
    return createHash("sha256").update(JSON.stringify([
        resource.id,
        placement.kind,
        placement.kind === "machine" ? placement.machineId : placement.poolId,
    ])).digest("hex");
}

/** The signed V1 broker job binds its admitted resource revision as well as its location. */
export function resolveTeamCredentialBrokerJobFingerprint(
    placementFingerprint: string | null,
    resourceRevision: number,
): string | null {
    if (placementFingerprint === null) return null;
    return createHash("sha256").update(JSON.stringify([
        "team-credential-broker-job-v1", placementFingerprint, resourceRevision,
    ])).digest("hex");
}

/**
 * Saved Pool placement validates what a saved reference must be: the operator
 * still offers Pools and the Pool is the custodian's own. It deliberately does
 * not require a member that can run the source today, so an empty, offline or
 * outdated Pool stays a truthful placement its custodian can repair instead of
 * a write the editor offers and the writer refuses. Readiness for a brokered
 * open is the separate question `admitTeamCredentialBrokerPoolForBrokeredUseInTx`
 * answers.
 */
export async function resolveTeamCredentialBrokerPoolForSaveInTx(
    tx: Tx,
    input: Readonly<{ custodianAccountId: string; poolId: string }>,
): Promise<Readonly<{ ok: true; poolId: string }> | TeamCredentialBrokerMachineEligibilityError> {
    // An operator who opted this Home out of Machine Pools has no Pool broker
    // locations at all, so a credential placement cannot be saved onto one
    // either. The Pool routes already refuse; this is the same decision at the
    // one credential placement write owner.
    if (!await isServerFeatureEnabledForHome("machines.pools", { tx })) {
        return { ok: false, error: "broker_unavailable" };
    }
    const pool = await tx.machinePool.findFirst({
        where: { id: input.poolId, accountId: input.custodianAccountId },
        select: { id: true },
    });
    if (!pool) return { ok: false, error: "broker_unavailable" };
    return { ok: true, poolId: pool.id };
}

/** Validates a selected location independently from whether its audience needs brokerage. */
export async function validateTeamCredentialBrokerPlacementForSaveInTx(
    tx: Tx,
    input: Readonly<{ custodianAccountId: string; placement: TeamCredentialBrokerPlacementV1 | null }>,
): Promise<Readonly<{ ok: true }> | TeamCredentialBrokerMachineEligibilityError> {
    if (input.placement === null) return { ok: true };
    if (input.placement.kind === "machine") {
        return await resolveTeamCredentialBrokerMachineForSaveInTx(tx, {
            custodianAccountId: input.custodianAccountId,
            brokerMachineId: input.placement.machineId,
        });
    }
    // Attachment and deletion share the Pool row's transaction lock so a
    // selected reference cannot miss deletion's resource invalidation.
    const exists = await acquireMachinePoolMutationFenceInTx({
        tx, accountId: input.custodianAccountId, poolId: input.placement.poolId,
    });
    if (!exists) return { ok: false, error: "broker_unavailable" };
    return await resolveTeamCredentialBrokerPoolForSaveInTx(tx, {
        custodianAccountId: input.custodianAccountId,
        poolId: input.placement.poolId,
    });
}

/**
 * Brokered-use readiness for an already-saved Pool placement: the placement
 * must still be a Pool this Home offers and the custodian owns, and at least
 * one enabled member must currently be a compatible persistent broker. This is
 * the admission question, not the reference-validity question the save owner
 * answers, and it is the one place Pool member eligibility is classified.
 */
export async function admitTeamCredentialBrokerPoolForBrokeredUseInTx(
    tx: Tx,
    input: Readonly<{ custodianAccountId: string; poolId: string }>,
): Promise<Readonly<{ ok: true; poolId: string }> | TeamCredentialBrokerMachineEligibilityError> {
    const saved = await resolveTeamCredentialBrokerPoolForSaveInTx(tx, input);
    if (!saved.ok) return saved;
    const members = await tx.machinePoolMember.findMany({
        where: { poolId: input.poolId, enabled: true, pool: { accountId: input.custodianAccountId } },
        select: { machine: { select: TEAM_CREDENTIAL_BROKER_MACHINE_SELECT } },
    });
    const eligibilities = members.map((member) => classifyTeamCredentialBrokerMachineEligibility(member.machine));
    if (eligibilities.includes("eligible")) return { ok: true, poolId: saved.poolId };
    return { ok: false, error: eligibilities.includes("update_required") ? "update_required" : "broker_unavailable" };
}

/**
 * How much of the placement a presented broker Machine must still satisfy.
 *
 * - `per_request` (default) — the request still gets to choose its target, so a
 *   Pool placement must currently carry that Machine as an enabled member.
 * - `established` — the target was selected for this operation before and
 *   travels in its own record or signed binding. Per 11.03 §B3, tier
 *   reordering, disabling and removal affect future selections only, so Pool
 *   membership is never an ongoing ACL for an established target.
 *
 * An exact placement always names its one Machine in both modes.
 */
export type TeamCredentialBrokerPlacementSelection = "per_request" | "established";

type TeamCredentialBrokerPlacementBinding =
    | "bound"
    | "unreadable"
    | "not_placed"
    | "not_named"
    | "not_current_member";

/** The one placement decision both the boolean predicate and admission read. */
async function checkTeamCredentialBrokerPlacementBindingInTx(
    tx: Tx,
    input: Readonly<{
        resource: TeamCredentialBrokerPlacementRow & Readonly<{ custodianAccountId: string }>;
        machineId: string;
        selection: TeamCredentialBrokerPlacementSelection;
    }>,
): Promise<TeamCredentialBrokerPlacementBinding> {
    const read = readTeamCredentialBrokerPlacement(input.resource);
    if (!read.ok) return "unreadable";
    if (read.placement === null) return "not_placed";
    if (read.placement.kind === "machine") {
        return read.placement.machineId === input.machineId ? "bound" : "not_named";
    }
    if (input.selection === "established") return "bound";
    return await isCurrentTeamCredentialBrokerPoolMemberInTx(tx, {
        custodianAccountId: input.resource.custodianAccountId,
        poolId: read.placement.poolId,
        machineId: input.machineId,
    }) ? "bound" : "not_current_member";
}

/**
 * True when this Machine is the broker the resource's current placement names.
 * Existing-Session validation and fresh Runner selection ask the `per_request`
 * question; an activation rereading the exact target it already froze asks the
 * `established` one. The Machine's own eligibility stays with the Machine owner.
 */
export async function isTeamCredentialBrokerPlacementBoundToMachineInTx(
    tx: Tx,
    input: Readonly<{
        resource: TeamCredentialBrokerPlacementRow & Readonly<{ custodianAccountId: string }>;
        machineId: string;
        selection?: TeamCredentialBrokerPlacementSelection;
    }>,
): Promise<boolean> {
    return await checkTeamCredentialBrokerPlacementBindingInTx(tx, {
        resource: input.resource,
        machineId: input.machineId,
        selection: input.selection ?? "per_request",
    }) === "bound";
}

async function isCurrentTeamCredentialBrokerPoolMemberInTx(
    tx: Tx,
    input: Readonly<{ custodianAccountId: string; poolId: string; machineId: string }>,
): Promise<boolean> {
    const member = await tx.machinePoolMember.findFirst({
        where: {
            poolId: input.poolId,
            machineId: input.machineId,
            enabled: true,
            pool: { accountId: input.custodianAccountId },
        },
        select: { machineId: true },
    });
    return member !== null;
}

export type TeamCredentialBrokerMachineAdmission =
    | Readonly<{ ok: true; machineId: string }>
    | TeamCredentialBrokerMachineEligibilityError
    | Readonly<{ ok: false; error: "resource_unavailable" | "resource_changed" }>;

/**
 * Admission of one presented broker Machine against the resource's current
 * placement, in the caller's selection mode (see
 * `TeamCredentialBrokerPlacementSelection`). An external API key's requests
 * present the Machine its per-key operation was established on, so they are
 * `established`; a resource Test request is its own selection.
 *
 * Eligibility is then rechecked by the one Machine owner.
 */
export async function admitTeamCredentialBrokerMachineForResourceInTx(
    tx: Tx,
    input: Readonly<{
        resource: TeamCredentialBrokerPlacementResource;
        brokerMachineId: string;
        selection?: TeamCredentialBrokerPlacementSelection;
    }>,
): Promise<TeamCredentialBrokerMachineAdmission> {
    const binding = await checkTeamCredentialBrokerPlacementBindingInTx(tx, {
        resource: input.resource,
        machineId: input.brokerMachineId,
        selection: input.selection ?? "per_request",
    });
    if (binding === "unreadable") return { ok: false, error: "resource_unavailable" };
    if (binding === "not_placed" || binding === "not_named") return { ok: false, error: "resource_changed" };
    if (binding === "not_current_member") return { ok: false, error: "broker_unavailable" };
    const saved = await resolveTeamCredentialBrokerMachineForSaveInTx(tx, {
        custodianAccountId: input.resource.custodianAccountId,
        brokerMachineId: input.brokerMachineId,
    });
    return saved.ok ? { ok: true, machineId: saved.machineId } : saved;
}

type TeamCredentialBrokerPlacementFailure =
    | TeamCredentialBrokerMachineRefusal
    | Readonly<{
        ok: false;
        error: "broker_unavailable";
        /** Server-private diagnostics; consumers translate only the public error. */
        refusalReason: "placement_missing" | "pool_snapshot_unavailable"
            | "no_pool_candidates" | "pool_selection_changed" | "broker_selection_missing";
    }>
    | Readonly<{ ok: false; error: "resource_unavailable" | "resource_changed" }>;

export type TeamCredentialBrokerPlacementResolution =
    | Readonly<{
        ok: true;
        broker: Readonly<{
            machineId: string;
            /**
             * Present only when the Machine advertises its own Iroh endpoint.
             * A relay-reached broker carries none; the private-tunnel consumer
             * is the one that requires it.
             */
            endpointAuthority: MachineIrohEndpointAuthorityV1 | null;
        }> | null;
        poolSnapshot: MachinePoolCandidateSnapshot | null;
        candidateMachineIds: readonly string[];
    }>
    | TeamCredentialBrokerPlacementFailure;

type TeamCredentialBrokerPlacementWithSourceEligibility = TeamCredentialBrokerPlacementResolution
    | Readonly<{ ok: false; error: "share_again_required" }>;

/** The Pool's computers a credential can run through now. */
export function readTeamCredentialBrokerPoolCandidateMachineIds(snapshot: MachinePoolCandidateSnapshot): string[] {
    return snapshot.members.flatMap(member => member.enabled && snapshot.availableMachineIds.has(member.machineId)
        && !snapshot.restrictedMachineIds?.has(member.machineId) ? [member.machineId] : []);
}

export function selectTeamCredentialBrokerPoolMachine(input: Readonly<{
    snapshot: MachinePoolCandidateSnapshot;
    candidateMachineIds: readonly string[];
    sourceEligibleMachineIds?: ReadonlySet<string>;
    requestKey: string;
}>): string | null {
    return selectMachinePoolCandidate({
        purpose: "session",
        members: input.snapshot.members,
        availableMachineIds: new Set(input.candidateMachineIds.filter(machineId =>
            input.sourceEligibleMachineIds?.has(machineId) ?? true)),
        requestKey: input.requestKey,
    })?.machineId ?? null;
}

type TeamCredentialBrokerPlacementInput = Readonly<{
    resource: TeamCredentialBrokerPlacementResource;
    presence: MachineDaemonPresenceInventory;
    requestKey: string;
    requiredProtocolVersion?: 1 | 2 | 3 | 4;
    pinnedMachineId?: string | null;
    /** Private peer opens filter before source RPC; relay consumers omit it. */
    poolInitiator?: Readonly<{ machineId: string; endpointId: string }>;
    poolEligibleMachineIds?: ReadonlySet<string>;
    poolSourceEligibility?: TeamCredentialPoolSourceEligibility;
    expectedPoolMachineId?: string;
    /** Read projections reuse their already acquired canonical Pool snapshot. Launch admission omits this. */
    poolSnapshotForProjection?: MachinePoolCandidateSnapshot;
    /** Read projections reuse their batch-loaded Machine row. Launch admission omits this. */
    prefetchedBrokerMachine?: (TeamCredentialBrokerMachineProjection & Readonly<{ id: string }>) | null;
}>;

/**
 * Canonical exact-placement resolver for a new credential-broker open.
 * Pool selection ends here: consumers receive one exact Machine, while the
 * Pool snapshot and source-eligible set remain server-private.
 *
 * A pinned Machine belongs to an already-established open and deliberately
 * bypasses current Pool membership ranking. Pool edits affect future opens;
 * current resource, source and exact-Machine authority remain independently
 * revalidated by the broker admission owner.
 */
export function resolveTeamCredentialBrokerPlacementInTx(
    tx: Tx,
    input: TeamCredentialBrokerPlacementInput & Readonly<{ poolSourceEligibility?: never }>,
): Promise<TeamCredentialBrokerPlacementResolution>;
export function resolveTeamCredentialBrokerPlacementInTx(
    tx: Tx,
    input: TeamCredentialBrokerPlacementInput,
): Promise<TeamCredentialBrokerPlacementWithSourceEligibility>;
export async function resolveTeamCredentialBrokerPlacementInTx(
    tx: Tx,
    input: TeamCredentialBrokerPlacementInput,
): Promise<TeamCredentialBrokerPlacementWithSourceEligibility> {
    const read = readTeamCredentialBrokerPlacement(input.resource);
    if (!read.ok) return { ok: false, error: "resource_unavailable" };
    const placement = read.placement;
    if (placement === null) return { ok: false, error: "broker_unavailable", refusalReason: "placement_missing" };

    const pinnedMachineId = input.pinnedMachineId ?? null;
    let selectedMachineId: string | null = pinnedMachineId;
    let poolSnapshot: MachinePoolCandidateSnapshot | null = null;
    let candidateMachineIds: readonly string[] = [];

    if (placement.kind === "machine") {
        if (pinnedMachineId !== null && placement.machineId !== pinnedMachineId) {
            return { ok: false, error: "resource_changed" };
        }
        selectedMachineId = placement.machineId;
    } else if (pinnedMachineId === null) {
        const snapshot = input.poolSnapshotForProjection
            ? { ok: true as const, value: input.poolSnapshotForProjection }
            : await getMachinePoolCandidateSnapshotInTx(tx, {
            accountId: input.resource.custodianAccountId,
            poolId: placement.poolId,
            presence: input.presence,
        });
        if (!snapshot.ok) return { ok: false, error: "broker_unavailable", refusalReason: "pool_snapshot_unavailable" };
        if (snapshot.value.presenceState === 'unavailable') {
            return { ok: false, error: "broker_unavailable", refusalReason: "broker_presence_unknown" };
        }
        poolSnapshot = snapshot.value;
        candidateMachineIds = readTeamCredentialBrokerPoolCandidateMachineIds(snapshot.value);
        if (input.poolInitiator !== undefined) {
            const initiator = input.poolInitiator;
            const topologyCandidates = candidateMachineIds.filter(machineId => admitProviderBrokerTopology(initiator, {
                machineId, endpointId: snapshot.value.machineEndpointIds.get(machineId) ?? null,
            }).ok);
            if (candidateMachineIds.length > 0 && topologyCandidates.length === 0) {
                return { ok: false, error: 'resource_unavailable' };
            }
            candidateMachineIds = topologyCandidates;
        }
        if (input.requiredProtocolVersion !== undefined) {
            const required = input.requiredProtocolVersion;
            const compatible = candidateMachineIds.filter(machineId => supportsMachineProviderBrokerProtocolVersion(
                snapshot.value.machineOperationProtocolCapabilities?.get(machineId), required));
            if (candidateMachineIds.length > 0 && compatible.length === 0) return { ok: false, error: 'update_required' };
            candidateMachineIds = compatible;
        }
        if (input.poolInitiator !== undefined) {
            const peers = candidateMachineIds.filter(machineId => snapshot.value.machineEndpointIds.get(machineId) != null);
            if (candidateMachineIds.length > 0 && peers.length === 0) {
                return { ok: false, error: 'broker_unavailable', refusalReason: 'placement_endpoint_missing' };
            }
            candidateMachineIds = peers;
        }
        const sourceEligibleMachineIds = input.poolSourceEligibility?.eligibleMachineIds ?? input.poolEligibleMachineIds;
        if (sourceEligibleMachineIds === undefined
            && (input.poolInitiator !== undefined || input.requiredProtocolVersion === undefined)) {
            return { ok: true, broker: null, poolSnapshot, candidateMachineIds };
        }
        selectedMachineId = selectTeamCredentialBrokerPoolMachine({
            snapshot: snapshot.value,
            candidateMachineIds,
            sourceEligibleMachineIds,
            requestKey: input.requestKey,
        });
        if (selectedMachineId === null) {
            if (candidateMachineIds.length > 0 && candidateMachineIds.every(machineId =>
                input.poolSourceEligibility?.reasons.get(machineId) === 'share_again_required')) {
                return { ok: false, error: 'share_again_required' };
            }
            return { ok: false, error: "broker_unavailable", refusalReason: "no_pool_candidates" };
        }
        if (input.expectedPoolMachineId !== undefined && selectedMachineId !== input.expectedPoolMachineId) {
            return { ok: false, error: "broker_unavailable", refusalReason: "pool_selection_changed" };
        }
    }

    if (selectedMachineId === null) return { ok: false, error: "broker_unavailable", refusalReason: "broker_selection_missing" };
    const broker = await resolveTeamCredentialBrokerMachinePresentInTx(tx, {
        custodianAccountId: input.resource.custodianAccountId,
        brokerMachineId: selectedMachineId,
        presence: input.presence,
        ...(input.requiredProtocolVersion === undefined ? {} : { requiredProtocolVersion: input.requiredProtocolVersion }),
        ...(input.prefetchedBrokerMachine !== undefined ? { prefetchedMachine: input.prefetchedBrokerMachine } : {}),
    });
    if (!broker.ok) return broker;
    return {
        ok: true,
        broker: {
            machineId: broker.machineId,
            endpointAuthority: broker.endpointAuthority,
        },
        poolSnapshot,
        candidateMachineIds,
    };
}
