import { getMachineSocketRoom } from '@/app/api/socketRooms';
import { subscribeToSocketRoomJoins } from '@/app/api/socket/socketRoomDiscovery';
import { eventRouter } from '@/app/events/eventRouter';
import type { Prisma } from "@prisma/client";
import { readMachineIrohEndpointAuthorityV1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { serializePrivateLabelStoredV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import type { MachinePoolCreateInputV1, MachinePoolDeleteInputV1, MachinePoolDeleteOutputV1, MachinePoolDeleteReviewV1, MachinePoolErrorV1, MachinePoolPrivateViewV1, MachinePoolResolveInputV1, MachinePoolResolveResultV1, MachinePoolUpdateInputV1, MachinePoolWorkflowPlacementChoiceV1, MachinePoolWorkflowPlacementInputV1 } from '@happier-dev/protocol/machines/pools/v1';
import { core } from 'zod/mini';
import type { ManagedWakeTargetV1 } from '@happier-dev/protocol/machines/managed/managedIntentV1';

import { acquireAccountChangePublicationLocksInTx, markAccountsChanged } from "@/app/changes/markAccountChanged";
import { db, isPrismaUniqueConstraintError } from "@/storage/db";
import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { isServerFeatureEnabledForHome, readHomeEffectiveEnv } from '@/app/features/catalog/serverFeatureGate';
import { admitWorkflowPoolWorker, workflowRunSandboxClaimWhere } from '@/app/machines/managed/managedAcquire';
import { readManagedAdmissionState } from '@/app/machines/managed/managedMachineProjection';
import { ManagedMachineError } from '@/app/machines/managed/managedRows';
import { readAdmittedWorkflowPoolFunding, type AdmittedWorkflowPoolFunding } from '@/app/automations/automationRunPresetPlacement';
import { SandboxCreditError } from '@/app/sandboxes/sandboxLedger';
import { readAdmittedWorkflowPoolWakeTargetsInTx, startHomeRunMachine } from '@/app/machines/managed/managedWake';
import { loadHomeCompute } from '@/app/sandboxes/homeComputeProviders';
import { readMachineIdsMadeForOneRunInTx, resolveEffectiveMachineAccessClassesInTx } from '@/app/machines/machineAccess';
import { readActiveTeamMembershipsInTx } from '@/app/teams/actorContext';
import {
    getMachineDaemonPresenceInventory,
    observeMachinePoolPressure,
    classifyMachineDaemonPresence,
    type MachineDaemonPresenceInventory,
    type MachineDaemonPresenceSocketServer,
    type MachineDaemonPresenceSource,
} from "../machineDaemonPresence";
import { listProjectAccountRowsInTx } from '@/app/projects/projectAccountRowService';
import { initializeServerIdentityCache } from '@/app/serverIdentity/serverIdentity';
import { isMachinePoolPresetMemberV1, MachinePoolRoutingV1Schema, type MachinePoolMemberInputV1, type MachinePoolPresetMemberInputV1 } from '@happier-dev/protocol/machines/pools/v1';
import { deriveLocalRepositoryMachineIdsForRepositoryV1 } from '@happier-dev/protocol/machines/pools/machinePoolPlacement';
import { machinePoolComputersV1 } from "@happier-dev/protocol/machines/pools";
import { acquireTeamCredentialBrokerPoolAdmissionInTx, clearTeamCredentialBrokerPoolReferencesInTx, readTeamCredentialBrokerPoolReferenceSummaryInTx } from "@/app/teams/credentials/resourceBrokerPoolLifecycle";
import { acquireMachinePoolMutationFenceInTx } from "./machinePoolMutationFence";
import { readPoolMemberIneligibility, validateMachinePoolMembersInTx } from './machinePoolMemberAdmission';
import { readMachinePoolWorkerRunId, takesMachinePoolWork, validateMachinePoolPresetMembersInTx } from './machinePoolPresetMembers';
import { readActiveSessionCountsInTx, readWakeablePressMachineIdsInTx, selectMachinePoolSessionComputerInTx, selectMachinePoolSessionComputersInTx } from './machinePoolSessionPlacement';
import { canReadMachinePoolTeamInTx, canSetMachinePoolAudienceInTx, CUSTODIAN_POOL_ACCESS, TEAM_POOL_ACCESS, machinePoolAudience, readableMachinePoolTeamsInTx,
    readMachinePoolPublicationAudienceInTx, resolveMachinePoolAccessInTx, readScopedMachinePoolRelationInTx, type MachinePoolActor, type MachinePoolIdentity } from './machinePoolAccess';
import type { MachinePoolAccessV1, MachinePoolListOutputV1 } from '@happier-dev/protocol/machines/pools/v1';
import { prepareMachinePoolPrivateLabelsForWriteInTx, projectMachinePoolPrivateLabelForRecipient } from './privateLabels';

const poolAggregate = {
    include: {
        members: {
            include: {
                machine: {
                    select: {
                        accountId: true,
                        kind: true,
                        revokedAt: true,
                        replacedByMachineId: true,
                        accessClass: true,
                    },
                },
            },
        },
        presetMembers: true,
        startedMachines: {
            where: { archivedAt: null, allocation: { not: 'confirmed-absent' }, enrolledMachineId: { not: null } },
            select: {
                presetId: true, desired: true, desiredWhen: true, admittedInput: true,
                enrolledMachine: { select: { id: true, accountId: true, kind: true, revokedAt: true, replacedByMachineId: true, accessClass: true } },
            },
        },
    },
} as const satisfies Prisma.MachinePoolDefaultArgs;

type StoredPool = Prisma.MachinePoolGetPayload<typeof poolAggregate>;
const poolCandidateAggregate = {
    include: {
        members: {
            include: {
                machine: {
                    select: {
                        ...poolAggregate.include.members.include.machine.select,
                        operationProtocolCapabilities: true,
                        operationProtocolCapabilitiesRevision: true,
                    },
                },
            },
        },
    },
} as const satisfies Prisma.MachinePoolDefaultArgs;
type StoredCandidatePool = Prisma.MachinePoolGetPayload<typeof poolCandidateAggregate>;
type PoolResult<T> = Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; error: MachinePoolErrorV1 }>;
type PoolMachine = Readonly<{ machineId: string; machine: StoredPool["members"][number]["machine"]; deleting?: boolean }>;
type PoolDefinitionInput = Pick<MachinePoolUpdateInputV1, 'name' | 'description' | 'audience' | 'routing' | 'members'
    | 'maximumCpuBusyPercent' | 'minimumFreeMemoryPercent'>;

class MachinePoolDeleteCasLost extends Error {}

export type MachinePoolCandidateSnapshot = Readonly<{
    poolId: string;
    revision: number;
    members: readonly Readonly<{ machineId: string; priorityTier: number; enabled: boolean }>[];
    availableMachineIds: ReadonlySet<string>;
    restrictedMachineIds?: ReadonlySet<string>;
    machineEndpointIds: ReadonlyMap<string, string | null>;
    machineOperationProtocolCapabilities?: ReadonlyMap<string, unknown>;
    presenceState: "known" | "partial" | "unavailable";
}>;

type MachinePoolCandidateSnapshotInput = Readonly<{
    accountId: string;
    poolId: string;
    presence: MachineDaemonPresenceInventory;
}>;

/** The wire keeps one member list; own Machines and saved setups are stored beside each other. */
function splitMembers(members: readonly MachinePoolMemberInputV1[]) {
    const presets = members.filter(isMachinePoolPresetMemberV1);
    const machines = members.flatMap(member => isMachinePoolPresetMemberV1(member) ? [] : [member]);
    return { machines, presets };
}

function normalizedPresets(members: readonly MachinePoolPresetMemberInputV1[]) {
    return members.map(({ presetId, priorityTier, enabled, sessionsPerMachine, maximumMachines, keepReadyMachines = 0 }) =>
        ({ presetId, priorityTier, enabled, sessionsPerMachine, maximumMachines, keepReadyMachines }))
        .sort((left, right) => left.presetId.localeCompare(right.presetId));
}

/** The computers this Pool started from one of its saved setups and that belong to its owner. */
function startedPoolMachines(stored: Pick<StoredPool, 'accountId' | 'startedMachines'>, presetId: string): PoolMachine[] {
    return stored.startedMachines.flatMap(({ presetId: startedFrom, enrolledMachine, desired, desiredWhen }) =>
        startedFrom === presetId && enrolledMachine?.accountId === stored.accountId
            ? [{ machineId: enrolledMachine.id, machine: enrolledMachine, deleting: desired === 'delete' && desiredWhen === 'now' }] : []);
}

function normalizedMembers(members: readonly Readonly<{ machineId: string; priorityTier: number; enabled: boolean }>[]) {
    return [...members]
        .map((member) => ({
            machineId: member.machineId,
            priorityTier: member.priorityTier,
            enabled: member.enabled,
        }))
        .sort((left, right) => left.machineId.localeCompare(right.machineId));
}

function sameDefinition(
    stored: StoredPool,
    input: PoolDefinitionInput,
): boolean {
    const { machines, presets } = splitMembers(input.members);
    return stored.name === serializePrivateLabelStoredV1(input.name)
        && stored.description === (input.description === undefined || input.description === null
            ? null
            : serializePrivateLabelStoredV1(input.description))
        && (input.audience === undefined || stored.teamId === (input.audience.kind === 'team' ? input.audience.teamId : null))
        && (input.routing === undefined || stored.routing === input.routing)
        && (input.maximumCpuBusyPercent === undefined || stored.maximumCpuBusyPercent === input.maximumCpuBusyPercent)
        && (input.minimumFreeMemoryPercent === undefined || stored.minimumFreeMemoryPercent === input.minimumFreeMemoryPercent)
        && JSON.stringify(normalizedPresets(stored.presetMembers)) === JSON.stringify(normalizedPresets(presets))
        && JSON.stringify(normalizedMembers(stored.members)) === JSON.stringify(normalizedMembers(machines));
}

function classifyPoolMemberState(member: PoolMachine, inventory: MachineDaemonPresenceInventory) {
    const ineligible = readPoolMemberIneligibility(member.machine);
    if (ineligible) return ineligible;
    // It still answers while it is being deleted, but takes no work.
    if (member.deleting) return 'offline' as const;
    const presence = classifyMachineDaemonPresence(inventory, member.machineId);
    return presence === 'disconnected' ? 'offline' as const : presence;
}

function projectPool(stored: StoredPool, inventory: MachineDaemonPresenceInventory,
    access: MachinePoolAccessV1 = CUSTODIAN_POOL_ACCESS, recipientAccountId = stored.accountId,
    includeLoadLimits = false): MachinePoolPrivateViewV1 {
    // The count tells how many computers take new Sessions. A Pool for credentials or controllers uses the others too.
    const stateOf = (member: PoolMachine) => {
        const state = classifyPoolMemberState(member, inventory);
        return state === 'connected' && !takesMachinePoolWork(stored.accountId, member.machine) ? 'offline' : state;
    };
    const members = [...stored.members]
        .sort((left, right) => left.priorityTier - right.priorityTier || left.machineId.localeCompare(right.machineId))
        .map((member) => ({
            machineId: member.machineId,
            priorityTier: member.priorityTier,
            enabled: member.enabled,
            state: stateOf(member),
        }));
    const presets = [...stored.presetMembers]
        .sort((left, right) => left.priorityTier - right.priorityTier || left.presetId.localeCompare(right.presetId))
        .map(({ poolId: _poolId, keepReadyMachines, ...member }) => ({ ...member,
            ...(keepReadyMachines > 0 ? { keepReadyMachines } : {}),
            machines: startedPoolMachines(stored, member.presetId).map(machine => ({
                machineId: machine.machineId, state: stateOf(machine),
            })) }));
    const enabledComputers = machinePoolComputersV1([...members, ...presets]).filter(member => member.enabled);
    const availability = inventory.state !== "known"
        ? { state: "unknown" as const }
        : {
            state: "known" as const,
            enabledCount: enabledComputers.length,
            connectedCount: enabledComputers.filter((member) => member.state === "connected").length,
        };
    return {
        pool: {
            id: stored.id,
            ...(includeLoadLimits ? {
                maximumCpuBusyPercent: stored.maximumCpuBusyPercent,
                minimumFreeMemoryPercent: stored.minimumFreeMemoryPercent,
            } : {}),
            name: projectMachinePoolPrivateLabelForRecipient({
                serialized: stored.name,
                recipientAccountId,
            }),
            description: stored.description === null ? null : projectMachinePoolPrivateLabelForRecipient({
                serialized: stored.description,
                recipientAccountId,
            }),
            revision: stored.revision,
            createdAt: stored.createdAt.getTime(),
            updatedAt: stored.updatedAt.getTime(),
            audience: machinePoolAudience(stored),
            routing: MachinePoolRoutingV1Schema.parse(stored.routing),
            members: access.canViewMembers ? [...members, ...presets] : [],
        },
        availability,
        access,
    };
}

async function readOwnedPool(client: Tx | typeof db, accountId: string, poolId: string): Promise<StoredPool | null> {
    return await client.machinePool.findFirst({
        where: { id: poolId, accountId },
        ...poolAggregate,
    });
}

async function inventoryFor(accountId: string, io: MachineDaemonPresenceSocketServer, pools: readonly StoredPool[]) {
    return await getMachineDaemonPresenceInventory({ accountId, io,
        machineIds: pools.flatMap(pool => [...pool.members.map(member => member.machineId),
            ...pool.presetMembers.flatMap(member => startedPoolMachines(pool, member.presetId).map(machine => machine.machineId))]) });
}

async function publishMachinePoolChangedInTx(
    tx: Tx,
    pool: StoredPool,
    previous?: StoredPool,
): Promise<void> {
    const accountIds = [...new Set([
        ...await readMachinePoolPublicationAudienceInTx(tx, pool),
        ...(previous && (previous.teamId !== pool.teamId || previous.accountId !== pool.accountId)
            ? await readMachinePoolPublicationAudienceInTx(tx, previous)
            : []),
    ])];
    await markAccountsChanged(tx, { accountIds, kind: 'machinePool', entityId: pool.id });
}

export async function listMachinePools(params: Readonly<{
    includeLoadLimits?: boolean;
    accountId: string;
    sharedWithTeamId?: string;
    authentication?: MachinePoolActor['authentication'];
    io: MachineDaemonPresenceSocketServer;
}>): Promise<MachinePoolListOutputV1> {
    const { stored, teamUnavailable } = await inReadSnapshot(async tx => {
        if (params.sharedWithTeamId) {
            const scope = await readScopedMachinePoolRelationInTx(tx, params, params.sharedWithTeamId);
            const stored = await tx.machinePool.findMany({
                where: scope.where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], ...poolAggregate,
            });
            return { stored, teamUnavailable: scope.teamUnavailable };
        }
        const teamIds = await readableMachinePoolTeamsInTx(tx, params);
        const [firstTeamIds, ...remainingTeamChunks] = portableQueryChunks({ values: teamIds, bindingsPerValue: 1, fixedBindings: 2 });
        const ownedScope = { accountId: params.accountId };
        const firstRows = await tx.machinePool.findMany({
            where: firstTeamIds ? { OR: [ownedScope, { teamId: { in: [...firstTeamIds] } }] } : ownedScope,
            ...poolAggregate,
        });
        const owned: StoredPool[] = [];
        const shared: StoredPool[] = [];
        for (const pool of firstRows) {
            (pool.accountId === params.accountId ? owned : shared).push(pool);
        }
        for (const ids of remainingTeamChunks) {
            const rows = await tx.machinePool.findMany({ where: { teamId: { in: [...ids] }, accountId: { not: params.accountId } }, ...poolAggregate });
            shared.push(...rows);
        }
        const activeCustodians = await readActiveTeamMembershipsInTx(tx, { memberships: shared.flatMap(pool => pool.teamId
            ? [{ teamId: pool.teamId, accountId: pool.accountId }] : []) });
        const available = shared.filter(pool => pool.teamId && activeCustodians.get(pool.teamId)?.has(pool.accountId));
        return { stored: [...owned, ...available].sort((left, right) => left.createdAt.getTime() - right.createdAt.getTime() || left.id.localeCompare(right.id)) };
    });
    // Presence belongs to each custodian, even when the viewer may see only aggregate availability.
    const poolsByCustodian = new Map<string, StoredPool[]>();
    for (const pool of stored) {
        const pools = poolsByCustodian.get(pool.accountId);
        if (pools) pools.push(pool);
        else poolsByCustodian.set(pool.accountId, [pool]);
    }
    const inventories = new Map(await Promise.all([...poolsByCustodian].map(async ([accountId, pools]) =>
        [accountId, await inventoryFor(accountId, params.io, pools)] as const)));
    const pools = stored.map(pool => ({ ...projectPool(pool, inventories.get(pool.accountId)!, pool.accountId === params.accountId
        ? CUSTODIAN_POOL_ACCESS : TEAM_POOL_ACCESS, params.accountId, params.includeLoadLimits),
        ...(params.sharedWithTeamId ? { sharedWithTeamScope: 'team' as const } : {}),
    }));
    return { pools, ...(params.includeLoadLimits ? { loadLimitsSupported: true } : {}),
        ...(teamUnavailable ? { teamUnavailable } : {}) };
}

/** Team overview reads the same pool relation without members, labels or presence. */
export async function countScopedTeamMachinePoolsInTx(tx: Tx, params: Readonly<{
    actorAccountId: string; sharedWithTeamId: string;
    authentication?: MachinePoolActor['authentication'];
    admittedTeamActor?: MachinePoolActor['admittedTeamActor'];
}>): Promise<Readonly<{ ok: true; count: number }> | Readonly<{ ok: false; error: 'not_found' }>> {
    if (!await isServerFeatureEnabledForHome('machines.pools', { tx, env: params.authentication?.env })) {
        return { ok: false, error: 'not_found' };
    }
    const { where } = await readScopedMachinePoolRelationInTx(tx, { accountId: params.actorAccountId,
        authentication: params.authentication, admittedTeamActor: params.admittedTeamActor }, params.sharedWithTeamId);
    return { ok: true, count: await tx.machinePool.count({ where }) };
}

export async function getMachinePool(params: Readonly<{
    includeLoadLimits?: boolean;
    accountId: string;
    authentication?: MachinePoolActor['authentication'];
    poolId: string;
    io: MachineDaemonPresenceSocketServer;
}>): Promise<PoolResult<MachinePoolPrivateViewV1>> {
    const result = await inReadSnapshot(async tx => {
        const stored = await tx.machinePool.findUnique({ where: { id: params.poolId }, ...poolAggregate });
        if (!stored) return null;
        const access = await resolveMachinePoolAccessInTx(tx, params, stored);
        if (access && 'error' in access) return { error: access.error };
        return access ? { stored, access } : null;
    });
    if (result?.error !== undefined) return { ok: false, error: { code: result.error } };
    return result
        ? { ok: true, value: projectPool(result.stored,
            await inventoryFor(result.stored.accountId, params.io, [result.stored]), result.access, params.accountId, params.includeLoadLimits) }
        : { ok: false, error: { code: "pool_not_found" } };
}

async function settleCreateCollision(params: Readonly<{
    includeLoadLimits?: boolean;
    accountId: string;
    input: MachinePoolCreateInputV1;
    io: MachineDaemonPresenceSocketServer;
}>): Promise<PoolResult<MachinePoolPrivateViewV1>> {
    const owned = await readOwnedPool(db, params.accountId, params.input.poolId);
    if (!owned) return { ok: false, error: { code: "pool_changed" } };
    const current = projectPool(owned, await inventoryFor(params.accountId, params.io, [owned]), CUSTODIAN_POOL_ACCESS, params.accountId, params.includeLoadLimits);
    return sameDefinition(owned, params.input)
        ? { ok: true, value: current }
        : { ok: false, error: { code: "pool_changed", current } };
}

export async function createMachinePool(params: Readonly<{
    includeLoadLimits?: boolean;
    accountId: string;
    authentication?: MachinePoolActor['authentication'];
    input: MachinePoolCreateInputV1;
    io: MachineDaemonPresenceSocketServer;
}>): Promise<PoolResult<MachinePoolPrivateViewV1>> {
    let stored: StoredPool;
    try {
        const result = await inTx(async (tx) => {
            const lockAudience = await readMachinePoolPublicationAudienceInTx(tx, {
                accountId: params.accountId, teamId: params.input.audience?.kind === 'team' ? params.input.audience.teamId : null,
            });
            await acquireAccountChangePublicationLocksInTx(tx, lockAudience, { includeSingleAccount: true });
            const existing = await tx.machinePool.findUnique({ where: { id: params.input.poolId }, ...poolAggregate });
            if (existing) return { kind: "collision" as const };
            if (!await canSetMachinePoolAudienceInTx(tx, params, params.input.audience)) return { kind: 'not_found' as const };
            const labels = await prepareMachinePoolPrivateLabelsForWriteInTx({
                tx,
                authorAccountId: params.accountId,
                teamId: params.input.audience?.kind === 'team' ? params.input.audience.teamId : null,
                name: params.input.name,
                description: params.input.description,
            });
            if (labels.kind !== 'ready') return { kind: 'invalid_labels' as const, labels };
            const { machines, presets } = splitMembers(params.input.members);
            const invalid = await validateMachinePoolMembersInTx({ tx, accountId: params.accountId, members: machines });
            if (invalid.length > 0) return { kind: "invalid" as const, machineIds: invalid };
            const invalidPresets = await validateMachinePoolPresetMembersInTx(tx, { accountId: params.accountId,
                authentication: params.authentication, members: presets });
            if (invalidPresets.length > 0) return { kind: 'invalid_presets' as const, presetIds: invalidPresets };
            await tx.machinePool.create({
                data: {
                    id: params.input.poolId,
                    accountId: params.accountId,
                    teamId: params.input.audience?.kind === 'team' ? params.input.audience.teamId : null,
                    name: labels.name,
                    description: labels.description,
                    ...(params.input.routing ? { routing: params.input.routing } : {}),
                    ...(params.input.maximumCpuBusyPercent === undefined ? {} : { maximumCpuBusyPercent: params.input.maximumCpuBusyPercent }),
                    ...(params.input.minimumFreeMemoryPercent === undefined ? {} : { minimumFreeMemoryPercent: params.input.minimumFreeMemoryPercent }),
                },
            });
            if (presets.length > 0) {
                await tx.machinePoolPresetMember.createMany({
                    data: normalizedPresets(presets).map(member => ({ poolId: params.input.poolId, ...member })),
                });
            }
            if (machines.length > 0) {
                // Use the provider's bulk-write path instead of issuing one nested write per
                // member. The enclosing transaction still makes the Pool, members and
                // AccountChange atomic.
                await tx.machinePoolMember.createMany({
                    data: normalizedMembers(machines).map((member) => ({
                        poolId: params.input.poolId,
                        ...member,
                    })),
                });
            }
            const created = await readOwnedPool(tx, params.accountId, params.input.poolId);
            if (!created) throw new Error("machine_pool_create_missing");
            await publishMachinePoolChangedInTx(tx, created);
            return { kind: "created" as const, stored: created };
        });
        if (result.kind === "collision") return await settleCreateCollision(params);
        if (result.kind === 'not_found') return { ok: false, error: { code: 'pool_not_found' } };
        if (result.kind === 'invalid_labels') {
            return { ok: false, error: { code: 'invalid_request', message: result.labels.kind === 'invalid_mode'
                ? 'Machine Pool labels do not match the Account encryption mode.'
                : 'Machine Pool label recipients are not current.' } };
        }
        if (result.kind === "invalid") {
            return { ok: false, error: { code: "member_machine_not_eligible", machineIds: [...result.machineIds] } };
        }
        if (result.kind === 'invalid_presets') return { ok: false, error: { code: 'member_preset_not_eligible', presetIds: [...result.presetIds] } };
        stored = result.stored;
    } catch (error) {
        if (!isPrismaUniqueConstraintError(error)) throw error;
        return await settleCreateCollision(params);
    }
    return { ok: true, value: projectPool(stored, await inventoryFor(params.accountId, params.io, [stored]), CUSTODIAN_POOL_ACCESS, params.accountId, params.includeLoadLimits) };
}

export async function updateMachinePool(params: Readonly<{
    includeLoadLimits?: boolean;
    accountId: string;
    authentication?: MachinePoolActor['authentication'];
    input: MachinePoolUpdateInputV1;
    io: MachineDaemonPresenceSocketServer;
}>): Promise<PoolResult<MachinePoolPrivateViewV1>> {
    const result = await inTx(async (tx) => {
        const current = await readOwnedPool(tx, params.accountId, params.input.poolId);
        if (!current) return { kind: "not_found" as const };
        const nextTeamId = params.input.audience === undefined
            ? current.teamId
            : params.input.audience.kind === 'team' ? params.input.audience.teamId : null;
        const lockAudience = [...new Set([
            ...await readMachinePoolPublicationAudienceInTx(tx, current),
            ...(nextTeamId && nextTeamId !== current.teamId
                ? await readMachinePoolPublicationAudienceInTx(tx, { accountId: params.accountId, teamId: nextTeamId })
                : []),
        ])];
        await acquireAccountChangePublicationLocksInTx(tx, lockAudience, { includeSingleAccount: true });
        if (params.input.audience?.kind === 'team' && params.input.audience.teamId !== current.teamId
            && !await canSetMachinePoolAudienceInTx(tx, params, params.input.audience)) return { kind: 'not_found' as const };
        const labels = await prepareMachinePoolPrivateLabelsForWriteInTx({
            tx,
                authorAccountId: params.accountId,
            teamId: params.input.audience === undefined
                ? current.teamId
                : params.input.audience.kind === 'team' ? params.input.audience.teamId : null,
            name: params.input.name,
            description: params.input.description,
        });
        if (labels.kind !== 'ready') return { kind: 'invalid_labels' as const, labels };
        if (sameDefinition(current, params.input)) return { kind: "settled" as const, stored: current };
        if (current.revision !== params.input.expectedRevision) return { kind: "conflict" as const, stored: current };
        const { machines, presets } = splitMembers(params.input.members);
        const invalid = await validateMachinePoolMembersInTx({
            tx,
            accountId: params.accountId,
            members: machines,
            current,
        });
        if (invalid.length > 0) return { kind: "invalid" as const, machineIds: invalid };
        const invalidPresets = await validateMachinePoolPresetMembersInTx(tx, { accountId: params.accountId,
            authentication: params.authentication, members: presets, current: current.presetMembers });
        if (invalidPresets.length > 0) return { kind: 'invalid_presets' as const, presetIds: invalidPresets };
        const updated = await tx.machinePool.updateMany({
            where: { id: current.id, accountId: params.accountId, revision: params.input.expectedRevision },
            data: {
                name: labels.name,
                description: labels.description,
                ...(params.input.routing ? { routing: params.input.routing } : {}),
                ...(params.input.maximumCpuBusyPercent === undefined ? {} : { maximumCpuBusyPercent: params.input.maximumCpuBusyPercent }),
                ...(params.input.minimumFreeMemoryPercent === undefined ? {} : { minimumFreeMemoryPercent: params.input.minimumFreeMemoryPercent }),
                ...(params.input.audience === undefined ? {} : { teamId: params.input.audience.kind === 'team' ? params.input.audience.teamId : null }),
                revision: { increment: 1 },
            },
        });
        if (updated.count !== 1) return { kind: "cas_lost" as const };
        await tx.machinePoolPresetMember.deleteMany({ where: { poolId: current.id } });
        if (presets.length > 0) {
            await tx.machinePoolPresetMember.createMany({
                data: normalizedPresets(presets).map(member => ({ poolId: current.id, ...member })),
            });
        }
        await tx.machinePoolMember.deleteMany({ where: { poolId: current.id } });
        if (machines.length > 0) {
            await tx.machinePoolMember.createMany({
                data: normalizedMembers(machines).map((member) => ({ poolId: current.id, ...member })),
            });
        }
        const stored = await readOwnedPool(tx, params.accountId, current.id);
        if (!stored) throw new Error("machine_pool_update_missing");
        await publishMachinePoolChangedInTx(tx, stored, current);
        return { kind: "updated" as const, stored };
    });
    if (result.kind === "not_found") return { ok: false, error: { code: "pool_not_found" } };
    if (result.kind === 'invalid_labels') {
        return { ok: false, error: { code: 'invalid_request', message: result.labels.kind === 'invalid_mode'
            ? 'Machine Pool labels do not match the Account encryption mode.'
            : 'Machine Pool label recipients are not current.' } };
    }
    if (result.kind === "invalid") return { ok: false, error: { code: "member_machine_not_eligible", machineIds: [...result.machineIds] } };
    if (result.kind === 'invalid_presets') return { ok: false, error: { code: 'member_preset_not_eligible', presetIds: [...result.presetIds] } };
    if (result.kind === "cas_lost") {
        const current = await getMachinePool({ accountId: params.accountId, poolId: params.input.poolId, io: params.io, includeLoadLimits: params.includeLoadLimits });
        return current.ok
            ? { ok: false, error: { code: "pool_changed", current: current.value } }
            : current;
    }
    const current = projectPool(result.stored, await inventoryFor(params.accountId, params.io, [result.stored]), CUSTODIAN_POOL_ACCESS, params.accountId, params.includeLoadLimits);
    return result.kind === "conflict"
        ? { ok: false, error: { code: "pool_changed", current } }
        : { ok: true, value: current };
}

export async function prepareMachinePoolDelete(params: Readonly<{
    accountId: string;
    poolId: string;
}>): Promise<PoolResult<MachinePoolDeleteReviewV1>> {
    return await inReadSnapshot(async tx => {
        if (!await readOwnedPool(tx, params.accountId, params.poolId)) {
            return { ok: false, error: { code: "pool_not_found" } };
        }
        const { witness, assignmentCount, visibleTeamNames } = await readTeamCredentialBrokerPoolReferenceSummaryInTx(tx, {
            custodianAccountId: params.accountId, poolId: params.poolId,
        });
        return { ok: true, value: {
            witness,
            ...(assignmentCount > 0 ? { teamCredentialBrokerAssignments: { assignmentCount, visibleTeamNames: [...visibleTeamNames] } } : {}),
        } };
    });
}

export async function deleteMachinePool(params: Readonly<{
    accountId: string;
    input: MachinePoolDeleteInputV1;
    io: MachineDaemonPresenceSocketServer;
}>): Promise<PoolResult<MachinePoolDeleteOutputV1>> {
    const result = await inTx(async (tx) => {
        const current = await readOwnedPool(tx, params.accountId, params.input.poolId);
        if (!current) return { kind: 'not_found' as const };
        await acquireAccountChangePublicationLocksInTx(tx, await readMachinePoolPublicationAudienceInTx(tx, current), { includeSingleAccount: true });
        const resourceScope = { custodianAccountId: params.accountId, poolId: params.input.poolId };
        const recheckAdmission = await acquireTeamCredentialBrokerPoolAdmissionInTx(tx, resourceScope);
        if (current.revision !== params.input.expectedRevision) return { kind: "conflict" as const, stored: current };
        if (!await acquireMachinePoolMutationFenceInTx({
            tx,
            accountId: params.accountId,
            poolId: current.id,
        })) return { kind: "not_found" as const };
        await recheckAdmission();
        const expectedBrokerReferencesWitness = params.input.expectedBrokerReferencesWitness;
        if (expectedBrokerReferencesWitness !== undefined) {
            const { witness } = await readTeamCredentialBrokerPoolReferenceSummaryInTx(tx, resourceScope);
            if (witness !== expectedBrokerReferencesWitness) return { kind: "conflict" as const, stored: current };
        }
        await clearTeamCredentialBrokerPoolReferencesInTx(tx, {
            custodianAccountId: params.accountId,
            poolId: current.id,
        });
        const deleted = await tx.machinePool.deleteMany({
            where: { id: current.id, accountId: params.accountId, revision: params.input.expectedRevision },
        });
        // Returning would commit the resource invalidations above. Throwing is
        // the transaction boundary's rollback signal; map it back to the
        // established optimistic-concurrency result outside the transaction.
        if (deleted.count !== 1) throw new MachinePoolDeleteCasLost();
        await publishMachinePoolChangedInTx(tx, current);
        return { kind: "deleted" as const };
    }).catch((error: unknown) => {
        if (error instanceof MachinePoolDeleteCasLost) return { kind: "cas_lost" as const };
        throw error;
    });
    if (result.kind === "deleted") {
        return { ok: true, value: { poolId: params.input.poolId, deleted: true } };
    }
    if (result.kind === "not_found") return { ok: false, error: { code: "pool_not_found" } };
    const current = result.kind === "cas_lost"
        ? await readOwnedPool(db, params.accountId, params.input.poolId)
        : result.stored;
    if (!current) return { ok: false, error: { code: "pool_not_found" } };
    return {
        ok: false,
        error: { code: "pool_changed", current: projectPool(current, await inventoryFor(params.accountId, params.io, [current]), CUSTODIAN_POOL_ACCESS, params.accountId) },
    };
}

async function readMachinePoolCandidateSnapshot(
    client: Tx | typeof db,
    params: MachinePoolCandidateSnapshotInput,
): Promise<PoolResult<MachinePoolCandidateSnapshot>> {
    const stored = await readOwnedCandidatePool(client, params.accountId, params.poolId);
    if (!stored) return { ok: false, error: { code: "pool_not_found" } };
    return { ok: true, value: projectMachinePoolCandidateSnapshot(stored, params.presence) };
}

async function readOwnedCandidatePool(client: Tx | typeof db, accountId: string, poolId: string): Promise<StoredCandidatePool | null> {
    return await client.machinePool.findFirst({ where: { id: poolId, accountId }, ...poolCandidateAggregate });
}

function projectMachinePoolCandidateSnapshot(
    stored: StoredCandidatePool,
    presence: MachineDaemonPresenceInventory,
): MachinePoolCandidateSnapshot {
    const queriedMachineIds = presence.state === 'known' ? presence.queriedMachineIds : undefined;
    const availableMachineIds = new Set(stored.members.flatMap((member) => (
        classifyPoolMemberState(member, presence) === "connected" ? [member.machineId] : []
    )));
    return Object.freeze({
        poolId: stored.id,
        revision: stored.revision,
        members: Object.freeze(stored.members.map((member) => Object.freeze({
            machineId: member.machineId,
            priorityTier: member.priorityTier,
            enabled: member.enabled,
        }))),
        availableMachineIds,
        restrictedMachineIds: new Set(stored.members.flatMap(member => member.machine.accessClass === 'restricted' ? [member.machineId] : [])),
        machineOperationProtocolCapabilities: new Map(stored.members.map(member => [member.machineId, member.machine.operationProtocolCapabilities])),
        machineEndpointIds: new Map(stored.members.map(member => [member.machineId, readMachineIrohEndpointAuthorityV1({
            capabilities: member.machine.operationProtocolCapabilities,
            revision: member.machine.operationProtocolCapabilitiesRevision,
        })?.endpointId ?? null])),
        presenceState: queriedMachineIds
            && stored.members.some(member => member.enabled && !queriedMachineIds.has(member.machineId))
            ? 'partial' : presence.state,
    });
}

type ManagedPresetPoolScope = Readonly<{ actorAccountId: string; teamId?: string }>;

/** A Team preset's Pool must belong to its exact Team, including when its custodian is the caller. */
export function readManagedPresetPoolCustodian(pool: MachinePoolIdentity | undefined,
    scope: ManagedPresetPoolScope): string | undefined {
    if (!pool || (scope.teamId ? pool.teamId !== scope.teamId : pool.accountId !== scope.actorAccountId)) return undefined;
    return pool.accountId;
}

/** Envelope custody needs only the Pool identity. Candidate hydration belongs to acquire. */
export async function readMachinePoolCustodyInTx(tx: Tx, poolIds: readonly string[]): Promise<ReadonlyMap<string, MachinePoolIdentity>> {
    const custody = new Map<string, MachinePoolIdentity>();
    for (const ids of portableQueryChunks({ values: [...new Set(poolIds)], bindingsPerValue: 1, fixedBindings: 1 })) {
        const pools = await tx.machinePool.findMany({
            where: { id: { in: [...ids] } },
            select: { id: true, accountId: true, teamId: true },
        });
        for (const pool of pools) custody.set(pool.id, pool);
    }
    return custody;
}

async function qualifyManagedPresetPoolCustodyInTx(tx: Tx, pool: MachinePoolIdentity | undefined,
    scope: ManagedPresetPoolScope & Readonly<{ authentication?: MachinePoolActor['authentication'] }>): Promise<string | undefined> {
    const custodian = readManagedPresetPoolCustodian(pool, scope);
    if (custodian === undefined) return undefined;
    if (scope.teamId && !await canReadMachinePoolTeamInTx(tx, {
        accountId: scope.actorAccountId, authentication: scope.authentication,
    }, scope.teamId)) return undefined;
    return custodian;
}

export async function readManagedPresetPoolCustodianInTx(tx: Tx, params: ManagedPresetPoolScope & Readonly<{
    poolId: string;
    authentication?: MachinePoolActor['authentication'];
}>): Promise<string | undefined> {
    const pools = await readMachinePoolCustodyInTx(tx, [params.poolId]);
    return await qualifyManagedPresetPoolCustodyInTx(tx, pools.get(params.poolId), params);
}

/** Internal preset admission reads candidates without granting the requester controller access. */
export async function resolveMachinePoolForManagedPresetInTx(tx: Tx, params: Readonly<{
    actorAccountId: string;
    teamId?: string;
    poolId: string;
    authentication?: MachinePoolActor['authentication'];
}>): Promise<PoolResult<Readonly<{
    custodianAccountId: string;
    enabledMachineIds: readonly string[];
    projectSnapshot: (presence: MachineDaemonPresenceInventory) => MachinePoolCandidateSnapshot;
}>>> {
    const stored = await tx.machinePool.findUnique({ where: { id: params.poolId }, ...poolCandidateAggregate });
    const custodianAccountId = await qualifyManagedPresetPoolCustodyInTx(tx, stored ?? undefined, params);
    if (!stored || custodianAccountId === undefined) return { ok: false, error: { code: 'pool_not_found' } };
    return { ok: true, value: {
        custodianAccountId,
        enabledMachineIds: stored.members.filter(member => member.enabled).map(member => member.machineId),
        projectSnapshot: presence => projectMachinePoolCandidateSnapshot(stored, presence),
    } };
}

async function readOwnedPools(accountId: string, poolIds: readonly string[]): Promise<StoredCandidatePool[]> {
    const stored: StoredCandidatePool[] = [];
    // The native aggregate query binds the Account and OFFSET in addition to IDs.
    for (const ids of portableQueryChunks({ values: poolIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        stored.push(...await db.machinePool.findMany({
            where: { accountId, id: { in: [...ids] } },
            ...poolCandidateAggregate,
        }));
    }
    return stored;
}

/** Acquires one request's owned Pool candidates and shared presence demand. */
export async function getMachinePoolCandidateSnapshots(params: Readonly<{
    accountId: string;
    poolIds: readonly string[];
} & (
    | { io: MachineDaemonPresenceSocketServer; presence?: never }
    | { presence: MachineDaemonPresenceInventory; io?: never }
)>): Promise<ReadonlyMap<string, MachinePoolCandidateSnapshot>> {
    const poolIds = [...new Set(params.poolIds)];
    if (poolIds.length === 0) return new Map();
    const stored = await readOwnedPools(params.accountId, poolIds);
    if (params.presence) {
        const inventory = params.presence;
        return new Map(stored.map(pool => [pool.id, projectMachinePoolCandidateSnapshot(pool, inventory)]));
    }
    const machineIds = [...new Set(stored.flatMap(pool => pool.members.flatMap(member => (
        member.enabled ? [member.machineId] : []
    ))))];
    const inventory = await getMachineDaemonPresenceInventory({ accountId: params.accountId, io: params.io, machineIds });
    return new Map(stored.map(pool => [pool.id, projectMachinePoolCandidateSnapshot(pool, inventory)]));
}

/** Projects the owned Pool's addressable presence targets without reading Machine state. */
export async function readOwnedMachinePoolPresenceTargets(params: Readonly<{
    accountId: string;
    poolId: string;
}>): Promise<readonly string[]> {
    const pool = await db.machinePool.findFirst({
        where: { id: params.poolId, accountId: params.accountId },
        select: { members: { where: { enabled: true }, select: { machineId: true } } },
    });
    return pool?.members.map(member => member.machineId) ?? [];
}

/** Transaction-scoped read used by broker admission after presence is captured. */
export async function getMachinePoolCandidateSnapshotInTx(
    tx: Tx,
    params: MachinePoolCandidateSnapshotInput,
): Promise<PoolResult<MachinePoolCandidateSnapshot>> {
    return await readMachinePoolCandidateSnapshot(tx, params);
}

export async function getMachinePoolCandidateSnapshot(params: Readonly<{
    accountId: string;
    poolId: string;
} & (
    | { io: MachineDaemonPresenceSocketServer; presence?: never }
    | { presence: MachineDaemonPresenceInventory; io?: never }
)>): Promise<PoolResult<MachinePoolCandidateSnapshot>> {
    const initial = await readOwnedCandidatePool(db, params.accountId, params.poolId);
    if (!initial) return { ok: false, error: { code: "pool_not_found" } };
    if (!initial.members.some((member) => member.enabled)) {
        return {
            ok: true,
            value: projectMachinePoolCandidateSnapshot(initial, { state: 'known', machineIds: new Set() }),
        };
    }
    if (params.presence) {
        return { ok: true, value: projectMachinePoolCandidateSnapshot(initial, params.presence) };
    }
    const machineIds = initial.members.filter(member => member.enabled).map(member => member.machineId);
    const inventory = await getMachineDaemonPresenceInventory({ accountId: params.accountId, io: params.io, machineIds });
    return { ok: true, value: projectMachinePoolCandidateSnapshot(initial, inventory) };
}

type MachinePoolPlacementCaller = Readonly<{
    accountId: string;
    authentication?: MachinePoolActor['authentication'];
    request?: object;
}> & MachineDaemonPresenceSource;
type MachinePoolResolveRequest = MachinePoolPlacementCaller & Readonly<{
    input: MachinePoolResolveInputV1;
    existingOnly?: boolean;
    waitForWorkflowComputers?: boolean;
    workflowRunId?: string;
    workflowFunding?: AdmittedWorkflowPoolFunding;
    wakeTargets?: Map<string, ManagedWakeTargetV1>;
}>;

export async function resolveMachinePool(params: MachinePoolResolveRequest): Promise<PoolResult<MachinePoolResolveResultV1>> {
    const result = await resolveMachinePoolComputers({ ...params, requestKeys: [params.input.requestKey] });
    return result.ok ? { ok: true, value: result.value[0]! } : result;
}

/** Advisory Session placement on an Account's own Pool. */
export async function resolveOwnedMachinePoolSessionComputers(params: MachineDaemonPresenceSource & Readonly<{
    accountId: string;
    poolId: string;
    requestKeys: readonly string[];
    existingOnly: boolean;
    waitForWorkflowComputers: boolean;
}>): Promise<PoolResult<MachinePoolResolveResultV1[]>> {
    const [requestKey] = params.requestKeys;
    if (requestKey === undefined) return { ok: true, value: [] };
    return await resolveMachinePoolComputers({
        ...params, input: { poolId: params.poolId, requestKey }, continueAfterUnplaced: true,
    });
}

export async function placeWorkflowPoolSessions(params: MachinePoolPlacementCaller & Readonly<{
    input: MachinePoolWorkflowPlacementInputV1;
    io: MachineDaemonPresenceSocketServer;
    signal: AbortSignal;
}>): Promise<PoolResult<{ kind: 'changed' } | { kind: 'server_shutdown' }
    | { kind: 'selected'; results: MachinePoolWorkflowPlacementChoiceV1[] }>> {
    const { input, signal } = params;
    const workflowWorker = { runId: input.runId, machineId: input.publisherMachineId };
    const run = await db.automationRun.findFirst({
        where: workflowRunSandboxClaimWhere(workflowWorker.runId, params.accountId, workflowWorker.machineId),
        select: { admittedPresetPlacement: true },
    });
    if (!run) return { ok: false, error: { code: 'pool_not_found' } };
    const admittedFunding = readAdmittedWorkflowPoolFunding(run.admittedPresetPlacement);
    const workflowFunding = admittedFunding?.poolId === input.poolId && input.allowedMachineIds === undefined ? admittedFunding : undefined;
    const reselecting = input.operation === 'select' && Boolean(input.unavailableMachineIds?.length);
    while (!signal.aborted) {
        const wakeTargets = new Map<string, ManagedWakeTargetV1>();
        const placement = {
            ...params, wakeTargets,
            input: { purpose: 'workflow', startOrigin: 'automatic', poolId: input.poolId, requestKey: 'workflow-placement',
                ...(input.allowedMachineIds !== undefined ? { allowedMachineIds: input.allowedMachineIds } : {}) },
            existingOnly: !workflowFunding || reselecting,
            workflowRunId: workflowWorker.runId,
            workflowFunding,
            requestKeys: input.operation === 'select' ? input.requestKeys : [],
            unavailableMachineIds: input.unavailableMachineIds,
            ...(input.operation === 'wait' ? { wait: { blockers: input.blockers, code: input.code, committed: input.committed, signal } } : {}),
        } satisfies Parameters<typeof resolveMachinePoolComputers>[0];
        let result: PoolResult<MachinePoolWorkflowPlacementChoiceV1[]> = await resolveMachinePoolComputers(placement);
        // Reuse a free peer before replaying a funded allocation that could return the refused computer.
        if (result.ok && input.operation === 'select' && workflowFunding && !reselecting) {
            const index = result.value.findIndex(choice => choice.kind !== 'resolved');
            // A committed allocation is looked up by the same step key even when
            // the pool has since gained room, or a preset's revision has changed.
            const retained = await db.managedMachine.findMany({
                where: { homeId: workflowFunding.homeId, machinePoolId: input.poolId, custodianAccountId: params.accountId,
                    admittedActionRequestId: { in: input.requestKeys.slice(0, index === -1 ? result.value.length : index + 1) } },
                select: { id: true, admittedInput: true, admittedActionRequestId: true },
            });
            const retainedByKey = new Map(retained.flatMap(row =>
                readManagedAdmissionState(row.admittedInput).workflowRunId === workflowWorker.runId
                    ? [[row.admittedActionRequestId, row.id] as const] : []));
            const replayIndex = input.requestKeys.findIndex(requestId => retainedByKey.has(requestId));
            const chosenIndex = replayIndex === -1 ? index : replayIndex;
            const choice = result.value[chosenIndex];
            const requestId = input.requestKeys[chosenIndex];
            let managedId = retainedByKey.get(requestId);
            if (!managedId && choice?.kind === 'start_preset') {
                try {
                    const admitted = await admitWorkflowPoolWorker({
                        ...workflowWorker, accountId: params.accountId, requestId, poolId: input.poolId, preset: choice.preset,
                    });
                    managedId = admitted.machine.id;
                } catch (error) {
                    if (!(error instanceof ManagedMachineError || error instanceof SandboxCreditError)) throw error;
                    result = await resolveMachinePoolComputers({ ...placement, existingOnly: true, capacityRefusal: error.code });
                }
            }
            if (managedId && result.ok) {
                const worker = await waitForWorkflowPoolWorker(params.io, params.accountId, managedId, signal);
                if (signal.aborted) break;
                if (worker && 'code' in worker) {
                    result = { ok: true, value: [...result.value.slice(0, chosenIndex),
                        { kind: 'unavailable', poolId: input.poolId, reason: 'managed_setup_failed', code: worker.code }] };
                } else {
                    result = await resolveMachinePoolComputers({ ...placement, existingOnly: true,
                        ...(worker ? { admittedWorker: { requestId, machineId: worker.machineId } } : {}) });
                }
            }
        }
        if (result.ok && input.operation === 'select' && wakeTargets.size > 0) {
            for (const choice of result.value) {
                const target = choice.kind === 'resolved' ? wakeTargets.get(choice.machineId) : undefined;
                if (!target) continue;
                const wake = await startHomeRunMachine(target, params.accountId, signal);
                const worker = wake?.kind === 'ready' ? await waitForWorkflowPoolWorker(params.io, params.accountId, target.managedId, signal, true) : undefined;
                if (worker && 'machineId' in worker) continue;
                const connected = await resolveMachinePoolComputers({ ...placement, existingOnly: true, wakeTargets: undefined });
                if (!connected.ok) return connected;
                result = connected;
                break;
            }
        }
        if (signal.aborted) break;
        if (!result.ok) {
            // A committed hold reopens at Home after a Pool/access change, so the lead
            // never treats removal or a definition edit as room on its recorded computer.
            if (input.operation === 'wait' && input.committed && result.error.code === 'pool_changed') continue;
            return result;
        }
        return { ok: true, value: input.operation === 'wait'
            ? { kind: 'changed' } : { kind: 'selected', results: result.value } };
    }
    return { ok: true, value: { kind: 'server_shutdown' } };
}

async function waitForWorkflowPoolWorker(io: MachineDaemonPresenceSocketServer, accountId: string, managedId: string,
    signal: AbortSignal, waking?: true): Promise<{ machineId: string } | { code: string } | undefined> {
    let wake = Promise.withResolvers<void>();
    let observedMachineId: string | null = null;
    let releaseJoin: (() => void) | undefined;
    const changed = () => wake.resolve();
    const releaseChanges = eventRouter.onAccountChangeDelivery(accountId, delivery => {
        const { entityIds } = delivery.payload.body;
        if (delivery.rows?.some(row => row.entityId === managedId || row.entityId === observedMachineId)
            ?? (Array.isArray(entityIds) && entityIds.some(id => id === managedId || id === observedMachineId))) changed();
    });
    signal.addEventListener('abort', changed, { once: true });
    try {
        while (!signal.aborted) {
            const next = wake.promise;
            const row = await db.managedMachine.findUnique({ where: { id: managedId }, select: {
                creationState: true, desired: true, enrolledMachineId: true, admittedInput: true,
            } });
            if (!row || row.creationState === 'canceled') return;
            const { homeCreation, refusedStart } = readManagedAdmissionState(row.admittedInput);
            if (!waking && homeCreation?.errorCode) return { code: homeCreation.errorCode };
            if (row.creationState !== 'active' || row.desired !== 'start') {
                return waking ? undefined : { code: refusedStart?.errorCode ?? 'provider_unavailable' };
            }
            const machineId = row.enrolledMachineId;
            if (machineId && machineId !== observedMachineId) {
                observedMachineId = machineId;
                releaseJoin?.();
                releaseJoin = subscribeToSocketRoomJoins(io, getMachineSocketRoom(accountId, machineId), changed);
            }
            if (machineId && classifyMachineDaemonPresence(await getMachineDaemonPresenceInventory({
                io, accountId, machineIds: [machineId],
            }), machineId) === 'connected') return { machineId };
            if (!homeCreation?.pending && !machineId) return;
            await next;
            wake = Promise.withResolvers<void>();
        }
    } finally {
        releaseJoin?.();
        releaseChanges();
        signal.removeEventListener('abort', changed);
    }
}

async function resolveMachinePoolComputers(params: MachinePoolResolveRequest & Readonly<{
    requestKeys: readonly string[];
    continueAfterUnplaced?: true;
    unavailableMachineIds?: readonly string[];
    admittedWorker?: Readonly<{ requestId: string; machineId: string }>;
    capacityRefusal?: ManagedMachineError['code'];
    checkFunding?: true;
    wait?: Readonly<Pick<Extract<MachinePoolWorkflowPlacementInputV1, { operation: 'wait' }>, 'blockers' | 'code' | 'committed'> & { signal: AbortSignal }>;
}>): Promise<PoolResult<MachinePoolResolveResultV1[]>> {
    // Connected workers need exact target status from the Action caller.
    if (params.input.purpose === 'service-start' || params.input.purpose === 'managed-preset') {
        return { ok: false, error: { code: "unsupported_action", message: "Worker placement requires the Action resolver." } };
    }
    const purpose = params.input.purpose;
    const pressPurpose = purpose === 'workflow' || purpose === 'run' || purpose === 'review' ? purpose : undefined;
    const outcome = (value: MachinePoolResolveResultV1) => ({
        ok: true as const, value: params.continueAfterUnplaced ? params.requestKeys.map(() => value) : [value],
    });
    const stored = pressPurpose === undefined ? await readOwnedPool(db, params.accountId, params.input.poolId)
        : await inReadSnapshot(async tx => {
            const pool = await tx.machinePool.findUnique({ where: { id: params.input.poolId }, ...poolAggregate });
            if (!pool) return null;
            const access = await resolveMachinePoolAccessInTx(tx, params, pool);
            return access && 'error' in access ? access : access ? pool : null;
        });
    if (!stored) return { ok: false, error: { code: "pool_not_found" } };
    if ('error' in stored) return { ok: false, error: { code: stored.error } };
    const poolId = stored.id;
    const allowedMachineIds = 'allowedMachineIds' in params.input ? new Set(params.input.allowedMachineIds) : undefined;
    const connectedOnly = allowedMachineIds !== undefined;
    const existingOnly = connectedOnly || params.existingOnly || (pressPurpose !== undefined
        && (pressPurpose !== 'workflow' || stored.accountId !== params.accountId));
    const presets = stored.presetMembers.filter(member => member.enabled);
    const machines = stored.members.filter(member => member.enabled);
    if (!params.wait && machines.length === 0 && presets.length === 0) {
        return outcome({ kind: "unavailable", poolId,
            reason: pressPurpose ? "no_available_machine" : "empty" });
    }
    const scopedWorkers = new Map(stored.startedMachines.flatMap(row => {
        const runId = readMachinePoolWorkerRunId(row.admittedInput);
        return row.enrolledMachine && runId ? [[row.enrolledMachine.id, runId] as const] : [];
    }));
    const computers = [
        ...machines.map(({ machineId, priorityTier, enabled, machine }) => ({ machineId, priorityTier, enabled, machine, deleting: false, presetId: undefined })),
        ...presets.flatMap(({ presetId, priorityTier, enabled }) => startedPoolMachines(stored, presetId)
            .map(started => ({ ...started, presetId, priorityTier, enabled }))),
        // One that serves only the Run it was made for takes no other work. Its place still counts toward the maximum.
    ].filter(({ machineId, machine }) => (!scopedWorkers.has(machineId) || scopedWorkers.get(machineId) === params.workflowRunId)
        && (!allowedMachineIds || allowedMachineIds.has(machineId))
        && (pressPurpose ? machine.accountId === stored.accountId : takesMachinePoolWork(params.accountId, machine)));
    const pressAccess = pressPurpose === undefined ? undefined : await inReadSnapshot(async tx => {
        const ids = computers.filter(({ machine, deleting }) => !deleting && !readPoolMemberIneligibility(machine)).map(member => member.machineId);
        const access = await resolveEffectiveMachineAccessClassesInTx(tx, ids, params.accountId);
        // The class projection already derives a current Use or Manage grant. A Run-only computer never takes another press.
        for (const id of await readMachineIdsMadeForOneRunInTx(tx, [...access.keys()])) access.delete(id);
        return access;
    });
    const eligibleComputers = computers.filter(({ machineId, machine }) =>
        pressAccess ? pressAccess.has(machineId) : !readPoolMemberIneligibility(machine));
    const presenceTarget = {
        accountId: stored.accountId,
        machineIds: eligibleComputers.filter(member => !member.deleting).map(member => member.machineId),
    };
    const pressureLimits = {
        ...(stored.maximumCpuBusyPercent === null ? {} : { maximumCpuBusyPercent: stored.maximumCpuBusyPercent }),
        ...(stored.minimumFreeMemoryPercent === null ? {} : { minimumFreeMemoryPercent: stored.minimumFreeMemoryPercent }),
    };
    const readWorkflowWakeable = async (tx: Tx, machineIds: readonly string[]) => {
        const funding = params.workflowFunding;
        const { targets, fundedMachineIds } = await readAdmittedWorkflowPoolWakeTargetsInTx(tx, {
            accountId: params.accountId, funding: funding && { homeId: funding.homeId, teamId: funding.presets[0]?.funding.teamId },
            machineIds, requestId: params.requestKeys[0] ?? params.input.requestKey,
        });
        for (const [machineId, target] of targets) params.wakeTargets?.set(machineId, target);
        const existing = await readWakeablePressMachineIdsInTx(tx, params.accountId,
            machineIds.filter(machineId => !fundedMachineIds.has(machineId)), 'workflow');
        return new Set([...targets.keys(), ...existing]);
    };
    if (params.wait && 'io' in params) {
        const { wait, io } = params;
        const eligibleIds = new Set(presenceTarget.machineIds);
        // Capacity hints cannot add a computer to the set admitted for this requester.
        const withdrawn = wait.blockers.filter(blocker => !eligibleIds.has(blocker.machineId));
        if (withdrawn.length > 0) {
            return wait.committed
                ? { ok: false, error: { code: 'member_machine_not_eligible', machineIds: withdrawn.map(blocker => blocker.machineId) } }
                : { ok: true, value: [] };
        }
        const blockerIds = new Set(wait.blockers.map(blocker => blocker.machineId));
        const otherIds = presenceTarget.machineIds.filter(machineId => !blockerIds.has(machineId));
        const presetLimits = new Map(presets.map(preset => [preset.presetId, preset.sessionsPerMachine]));
        const sessionLimits = new Map(eligibleComputers.flatMap(member => {
            const limit = member.presetId === undefined ? undefined : presetLimits.get(member.presetId);
            return limit === undefined ? [] : [[member.machineId, limit] as const];
        }));
        const sessionBlockers = wait.blockers.filter(blocker => blocker.reason === 'session_target_reached');
        const refusedMachines = new Set(params.unavailableMachineIds);
        const pressureIds = wait.blockers.filter(blocker => blocker.reason === 'machine_busy' && !refusedMachines.has(blocker.machineId))
            .map(blocker => blocker.machineId);
        const canReachAny = async (presence: MachineDaemonPresenceInventory, machineIds: readonly string[]) => {
            if (machineIds.some(machineId => classifyMachineDaemonPresence(presence, machineId) === 'connected')) return true;
            // Before committing, scoped placement can only use a connected computer.
            return (!connectedOnly || wait.committed) && pressPurpose !== undefined && machineIds.length > 0 && (await inReadSnapshot(tx =>
                params.workflowRunId ? readWorkflowWakeable(tx, machineIds)
                    : readWakeablePressMachineIdsInTx(tx, params.accountId, machineIds, pressPurpose))).size > 0;
        };
        let recheckEligibility = false;
        let pendingChange: 'machine' | 'session' | undefined = 'machine';
        let finished = false;
        let wake = Promise.withResolvers<void>();
        const done = () => {
            finished = true;
            wake.resolve();
        };
        const eligibilityChanged = () => {
            recheckEligibility = true;
            done();
        };
        const releaseChanges = eventRouter.onAccountChangeDelivery(params.accountId, delivery => {
            if (wait.code) done();
            const { body } = delivery.payload;
            if (delivery.rows?.some(row => row.kind === 'machinePool' && row.entityId === poolId)
                ?? (Array.isArray(body.changeKinds) && body.changeKinds.includes('machinePool'))) eligibilityChanged();
            const blockerChanged = delivery.rows?.some(row => row.kind === 'machine' && blockerIds.has(row.entityId))
                ?? (Array.isArray(body.changeKinds) && body.changeKinds.includes('machine')
                    && Array.isArray(body.entityIds) && body.entityIds.some(id => blockerIds.has(id)));
            const sessionChanged = sessionBlockers.length > 0 && (delivery.rows?.some(row => row.kind === 'session')
                ?? (Array.isArray(body.changeKinds) && body.changeKinds.includes('session')));
            if (blockerChanged || sessionChanged) {
                if (blockerChanged) pendingChange = 'machine';
                else pendingChange ??= 'session';
                wake.resolve();
            }
        });
        const releaseAccess = eventRouter.onMachineAccessLoss(event => {
            if ((event.accountId === params.accountId || event.accountId === stored.accountId)
                && eligibleIds.has(event.machineId)) eligibilityChanged();
        });
        const releaseJoins = presenceTarget.machineIds.map(machineId =>
            subscribeToSocketRoomJoins(io, getMachineSocketRoom(presenceTarget.accountId, machineId), done));
        wait.signal.addEventListener('abort', done, { once: true });
        let observation: Awaited<ReturnType<typeof observeMachinePoolPressure>> | undefined;
        try {
            if (wait.signal.aborted) return { ok: true, value: [] };
            if (wait.code && !finished) {
                // A hold or pool slot may have been released while the coordinator was opening the wait.
                const probe = await resolveMachinePoolComputers({ ...params, wait: undefined,
                    wakeTargets: undefined, requestKeys: [params.input.requestKey], checkFunding: true });
                if (!probe.ok || probe.value[0]?.kind !== 'waiting_for_capacity' || probe.value[0].code !== wait.code) done();
            }
            if (otherIds.length > 0 && !wait.code) {
                // A computer may have joined between selection and subscribing.
                const presence = await getMachineDaemonPresenceInventory({ ...presenceTarget, io, machineIds: otherIds });
                if (presence.state !== 'unavailable' && presence.machineIds.size > 0) done();
            }
            while (!finished) {
                const recheckPressure = pendingChange === 'machine';
                pendingChange = undefined;
                if (recheckPressure && pressureIds.length > 0) {
                    const { presence, fullMachineIds } = observation ? await observation.read()
                        : (observation = await observeMachinePoolPressure({ ...presenceTarget, machineIds: pressureIds,
                            io, policy: { poolId, ...pressureLimits }, onRoom: done }));
                    if (await canReachAny(presence, pressureIds.filter(machineId => !fullMachineIds.has(machineId)))) break;
                }
                if (!finished && sessionBlockers.length > 0) {
                    const counts = await inReadSnapshot(tx => readActiveSessionCountsInTx(tx, params.accountId));
                    const machineIds = sessionBlockers.flatMap(({ machineId }) => (counts.get(machineId) ?? 0)
                        < (sessionLimits.get(machineId) ?? Infinity) ? [machineId] : []);
                    if (machineIds.length > 0) {
                        const presence = await getMachineDaemonPresenceInventory({ ...presenceTarget, io, machineIds });
                        if (await canReachAny(presence, machineIds)) break;
                    }
                }
                if (finished) break;
                if (pendingChange !== undefined) continue;
                wake = Promise.withResolvers<void>();
                await wake.promise;
            }
        } finally {
            observation?.release();
            for (const release of releaseJoins) release();
            releaseChanges();
            releaseAccess();
            wait.signal.removeEventListener('abort', done);
        }
        return wait.committed && recheckEligibility
            ? { ok: false, error: { code: 'pool_changed' } }
            : { ok: true, value: [] };
    }
    const pressure = 'io' in params && !('workspace' in params.input) ? await observeMachinePoolPressure({
        ...presenceTarget, io: params.io, policy: { poolId, ...pressureLimits },
    }) : undefined;
    pressure?.release();
    const inventory: MachineDaemonPresenceInventory = pressure?.presence
        ?? (presenceTarget.machineIds.length === 0 ? { state: 'known', machineIds: new Set() }
            : await ('io' in params ? getMachineDaemonPresenceInventory({ ...presenceTarget, io: params.io }) : params.readMachinePresence(presenceTarget)));
    const unavailableMachineIds = new Set(params.unavailableMachineIds);
    const placementComputers = eligibleComputers.filter(member => !unavailableMachineIds.has(member.machineId));
    const refused = eligibleComputers.flatMap(member => !member.deleting && unavailableMachineIds.has(member.machineId)
        ? [{ machineId: member.machineId, reason: 'machine_busy' as const }] : []);
    const availableMachineIds = new Set(placementComputers.flatMap(member =>
        !member.deleting && classifyMachineDaemonPresence(inventory, member.machineId) === 'connected' ? [member.machineId] : []));
    if (inventory.state !== 'known' && availableMachineIds.size === 0) {
        return outcome({ kind: "unavailable", poolId, reason: "presence_unavailable" });
    }
    const disconnectedWorkflowMemberIds = params.waitForWorkflowComputers || (pressPurpose === 'workflow' && 'startOrigin' in params.input && params.input.startOrigin === 'automatic')
        ? new Set(placementComputers.flatMap(member => !member.deleting && member.presetId === undefined
            && classifyMachineDaemonPresence(inventory, member.machineId) === 'disconnected' ? [member.machineId] : []))
        : undefined;
    if (availableMachineIds.size === 0 && !disconnectedWorkflowMemberIds?.size && refused.length === 0
        && (connectedOnly || (presets.length === 0 && pressPurpose === undefined))) {
        return outcome({ kind: "unavailable", poolId, reason: "no_available_machine" });
    }
    const placement = {
        accountId: params.accountId, authentication: params.authentication,
        poolId, requestKey: params.input.requestKey, routing: MachinePoolRoutingV1Schema.parse(stored.routing),
        computers: placementComputers, availableMachineIds, presets, pressPurpose, pressureLimits,
    };
    if ('workspace' in params.input) {
        // The finite caller already checked connected workers. If one reconnected, its
        // worker status belongs to that same caller on retry.
        if (availableMachineIds.size > 0) {
            return outcome({ kind: 'unavailable', poolId, reason: 'no_available_machine' });
        }
        const value = await inReadSnapshot(tx => selectMachinePoolSessionComputerInTx(tx, { ...placement, existingOnly: true, sleepingProjectWorkers: true }));
        return outcome(value);
    }
    let locality = params.input.localRepositoryMachineIds;
    if (locality === undefined && params.input.repository) {
        const serverId = await initializeServerIdentityCache();
        const observation = serverId === null ? null : await inReadSnapshot(tx => listProjectAccountRowsInTx(tx, {
            accountId: params.accountId, serverId, kinds: ['workspace-ref'],
        }));
        // Home can consume plain requester rows only. E2EE locality is carried by the Account host.
        if (observation?.status === 'listed' && !observation.rows.some(row => row.content?.t === 'encrypted')) {
            locality = deriveLocalRepositoryMachineIdsForRepositoryV1(observation.rows.flatMap(row =>
                row.content?.t === 'plain' && 'rootPath' in row.content.v.value ? [row.content.v.value] : []), params.input.repository);
        }
    }
    const localRepositoryMachineIds = locality === undefined ? undefined
        : new Set(locality);
    const env = presets.length > 0 && !existingOnly && (!params.workflowFunding || params.checkFunding) ? await readHomeEffectiveEnv({ request: params.request }) : undefined;
    const home = env ? await loadHomeCompute(env, true).catch((error: unknown) => {
        // Invalid provider settings leave the funded start decision to admission. Own computers remain usable.
        if (error instanceof core.$ZodError) return undefined;
        throw error;
    }) : undefined;
    const homeCompute = home && env ? { env, home } : undefined;
    const { startOrigin, repository } = params.input;
    const selected = await inReadSnapshot(tx => selectMachinePoolSessionComputersInTx(tx, {
        ...placement, requestKeys: params.requestKeys, admittedWorker: params.admittedWorker,
        continueAfterUnplaced: params.continueAfterUnplaced,
        repositoryPresentMachineIds: localRepositoryMachineIds,
        startOrigin, fullMachineIds: pressure?.fullMachineIds, disconnectedWorkflowMemberIds,
        existingOnly, homeCompute, connectedOnly,
        workflowWakeable: params.workflowRunId ? machineIds => params.wakeTargets || params.checkFunding
            ? readWorkflowWakeable(tx, machineIds) : Promise.resolve(new Set<string>()) : undefined,
        fundedPresetIds: params.workflowFunding && new Set(params.workflowFunding.presets.map(member => member.presetId)),
        fundingCheck: params.checkFunding ? params.workflowFunding : undefined,
        capacityRefusal: params.capacityRefusal,
    }));
    return { ok: true, value: selected.map(choice => {
        if (refused.length && (choice.kind === 'waiting_for_capacity'
            || choice.kind === 'unavailable' && choice.reason === 'no_available_machine' && !choice.code)) {
            return { kind: 'waiting_for_capacity', poolId,
                blockers: [...refused, ...(choice.kind === 'waiting_for_capacity' ? choice.blockers : [])],
                ...(choice.kind === 'waiting_for_capacity' && choice.code ? { code: choice.code } : {}) };
        }
        if (choice.kind !== 'resolved') return choice;
        return { ...choice,
            ...(localRepositoryMachineIds !== undefined
                ? { repositoryLocality: localRepositoryMachineIds.has(choice.machineId) ? 'matched' as const : 'none' as const }
                : repository ? { repositoryLocality: 'unavailable' as const } : {}) };
    }) };
}
