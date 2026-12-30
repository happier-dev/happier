import { EXECUTION_RUN_START_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { MachinePoolPressPurposeV1, MachinePoolResolveResultV1, MachinePoolRoutingV1 } from '@happier-dev/protocol/machines/pools/v1';
import { machinePoolMembersByTier, selectMachinePoolCandidate, type MachinePoolSelectableMemberV1 } from '@happier-dev/protocol/machines/pools/machinePoolPlacement';
import { resolveManagedMachineWakeStateV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';

import { projectManagedMachine } from '@/app/machines/managed/managedMachineProjection';
import type { ManagedMachineError } from '@/app/machines/managed/managedRows';
import { hasManagedWakeAuthority, readManagedWakeTargetBindingsInTx, readWakeableProjectPoolMachineIdsInTx } from '@/app/machines/managed/managedWakeBinding';
import { withManagedWakeAvailabilityInTx } from '@/app/machines/managed/managedWakeAvailability';
import { readRetainedSessionMachineBinding } from '@/app/session/messages/sessionInputAdmission';
import type { Tx } from '@/storage/inTx';
import type { MachinePoolActor } from './machinePoolAccess';
import { resolveMachinePoolPresetStartInTx } from './machinePoolPresetMembers';

type PoolPreset = Readonly<{ presetId: string; priorityTier: number; sessionsPerMachine: number; maximumMachines: number }>;

const pressActionIds = {
    workflow: WORKFLOW_RUN_START_ACTION_ID_V1,
    run: EXECUTION_RUN_START_ACTION_ID_V1,
    review: REVIEW_START_ACTION_ID_V1,
} satisfies Record<MachinePoolPressPurposeV1, string>;

/** The person's running Sessions per Machine, from the placement each Session already carries. */
async function readActiveSessionCountsInTx(tx: Tx, accountId: string): Promise<ReadonlyMap<string, number>> {
    const sessions = await tx.session.findMany({ where: { accountId, active: true, archivedAt: null },
        select: { id: true, accountId: true, runtimeMachineTarget: true } });
    const counts = new Map<string, number>();
    for (const session of sessions) {
        const machineId = readRetainedSessionMachineBinding(session)?.machineId;
        if (machineId) counts.set(machineId, (counts.get(machineId) ?? 0) + 1);
    }
    return counts;
}

/** Stopped computers a new Session can start again, by the same decision the Machine projection publishes. */
async function readWakeableMachineIdsInTx(tx: Tx, machineIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (machineIds.length === 0) return new Set();
    const rows = await tx.managedMachine.findMany({ where: { enrolledMachineId: { in: [...machineIds] } } });
    const observed = await withManagedWakeAvailabilityInTx(tx, rows.map(row => ({ managedResource: row })));
    return new Set(observed.flatMap(({ managedResource: row, managedWakeAvailability }) =>
        row.enrolledMachineId && managedWakeAvailability.kind === 'available'
            && resolveManagedMachineWakeStateV1(projectManagedMachine(row), row.enrolledMachineId) ? [row.enrolledMachineId] : []));
}

async function readWakeablePressMachineIdsInTx(tx: Tx, actorAccountId: string, machineIds: readonly string[],
    purpose: MachinePoolPressPurposeV1): Promise<ReadonlySet<string>> {
    const bindings = await readManagedWakeTargetBindingsInTx(tx, machineIds.map(machineId => ({ machineId, actorAccountId })),
        { requireWakeAvailability: true });
    return new Set(bindings.flatMap(binding => binding?.wakeState
        && hasManagedWakeAuthority(binding.controllerRole, binding.wakeOnAcceptedMessage, 'finite-command', pressActionIds[purpose])
        ? [binding.binding.enrolledMachineId] : []));
}

/**
 * Where a Session goes, tier by tier: an own Machine, a started computer with room, a stopped one with room,
 * then a new one while both maximums allow it. When everything is full, the least busy started computer.
 */
export async function selectMachinePoolSessionComputerInTx(tx: Tx, params: MachinePoolActor & Readonly<{
    poolId: string;
    requestKey: string;
    routing: MachinePoolRoutingV1;
    computers: readonly MachinePoolSelectableMemberV1[];
    availableMachineIds: ReadonlySet<string>;
    presets: readonly PoolPreset[];
    homeCompute?: Parameters<typeof resolveMachinePoolPresetStartInTx>[2]['homeCompute'];
    repositoryPresentMachineIds?: ReadonlySet<string>;
    busyMachineIds?: ReadonlySet<string>;
    /** Nobody can sign a new computer in for this work, so only those that exist count. */
    existingOnly?: boolean;
    sleepingProjectWorkers?: boolean;
    pressPurpose?: MachinePoolPressPurposeV1;
}>): Promise<MachinePoolResolveResultV1> {
    const { poolId, presets, pressPurpose } = params;
    const sessionCounts = await readActiveSessionCountsInTx(tx, params.accountId);
    const sessionLimit = new Map(presets.map(preset => [preset.presetId, preset.sessionsPerMachine]));
    const hasRoom = ({ machineId, presetId }: MachinePoolSelectableMemberV1) => presetId === undefined
        || (sessionCounts.get(machineId) ?? 0) < (sessionLimit.get(presetId) ?? 0);
    const select = (members: readonly MachinePoolSelectableMemberV1[], overfull = false) => selectMachinePoolCandidate({
        purpose: 'session', members, availableMachineIds: new Set(members.map(member => member.machineId)),
        requestKey: params.requestKey, repositoryPresentMachineIds: params.repositoryPresentMachineIds, sessionCounts, routing: params.routing, overfull,
    });
    const running = params.computers.filter(member => params.availableMachineIds.has(member.machineId));
    const stoppedIds = params.computers.filter(member => (pressPurpose !== undefined || member.presetId !== undefined)
        && !params.availableMachineIds.has(member.machineId))
        .map(member => member.machineId);
    const tiers = [...new Set(machinePoolMembersByTier([...params.computers, ...presets.map(preset => ({ ...preset, machineId: '', enabled: true }))])
        .map(([first]) => first!.priorityTier))];
    let wakeable: ReadonlySet<string> | undefined;
    const selectExisting = async (tier: number, avoid?: ReadonlySet<string>) => {
        const eligible = (member: MachinePoolSelectableMemberV1) => member.priorityTier === tier && hasRoom(member) && !avoid?.has(member.machineId);
        const ready = select(running.filter(eligible));
        if (ready || (pressPurpose === undefined && !presets.some(preset => preset.priorityTier === tier))) return ready;
        if (wakeable === undefined) {
            if (pressPurpose) wakeable = await readWakeablePressMachineIdsInTx(tx, params.accountId, stoppedIds, pressPurpose);
            else if (params.sleepingProjectWorkers) wakeable = await readWakeableProjectPoolMachineIdsInTx(tx, params.accountId, stoppedIds);
            else wakeable = await readWakeableMachineIdsInTx(tx, stoppedIds);
        }
        return select(params.computers.filter(member => eligible(member) && wakeable!.has(member.machineId)));
    };
    let maximumReached = false;
    let refusal: ManagedMachineError['code'] | undefined;
    for (const priorityTier of tiers) {
        const existing = await selectExisting(priorityTier);
        if (existing) {
            if (params.busyMachineIds?.has(existing.machineId)) {
                for (const tier of tiers) {
                    if (tier < priorityTier) continue;
                    const alternative = await selectExisting(tier, params.busyMachineIds);
                    if (alternative) return { kind: 'resolved', poolId, ...alternative };
                }
            }
            return { kind: 'resolved', poolId, ...existing };
        }
        if (params.existingOnly) continue;
        for (const { presetId, maximumMachines } of presets.filter(preset => preset.priorityTier === priorityTier)) {
            const start = await resolveMachinePoolPresetStartInTx(tx, params, { poolId, presetId, maximumMachines, homeCompute: params.homeCompute });
            if (start === 'maximum_reached') maximumReached = true;
            else if (typeof start === 'string') refusal ??= start;
            else {
                return { kind: 'start_preset', poolId, priorityTier,
                    preset: { homeId: start.homeId, id: start.id, revision: start.revision } };
            }
        }
    }
    // Only started computers can be full, so what still runs here is full.
    const full = select(running, true);
    return full ? { kind: 'resolved', poolId, ...full, overfull: true }
        : maximumReached ? { kind: 'unavailable', poolId, reason: 'maximum_reached' }
        : { kind: 'unavailable', poolId, reason: 'no_available_machine', ...(refusal ? { code: refusal } : {}) };
}
