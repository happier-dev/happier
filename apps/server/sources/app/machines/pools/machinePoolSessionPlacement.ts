import { EXECUTION_RUN_START_ACTION_ID_V1, REVIEW_START_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { MachinePoolCapacityWaitCodeV1Schema, type MachinePoolCapacityBlockerV1, type MachinePoolPressPurposeV1, type MachinePoolPressureWatchV1, type MachinePoolResolveResultV1, type MachinePoolRoutingV1, type MachinePoolStartOriginV1 } from '@happier-dev/protocol/machines/pools/v1';
import { machinePoolMembersByTier, selectMachinePoolCandidate, type MachinePoolSelectableMemberV1 } from '@happier-dev/protocol/machines/pools/machinePoolPlacement';
import { resolveManagedMachineWakeStateV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';

import { projectManagedMachine } from '@/app/machines/managed/managedMachineProjection';
import type { AdmittedWorkflowPoolFunding } from '@/app/automations/automationRunPresetPlacement';
import type { ManagedMachineError } from '@/app/machines/managed/managedRows';
import { hasManagedWakeAuthority, readManagedWakeTargetBindingsInTx, readWakeableProjectPoolMachineIdsInTx } from '@/app/machines/managed/managedWakeBinding';
import { withManagedWakeAvailabilityInTx } from '@/app/machines/managed/managedWakeAvailability';
import { readRetainedSessionMachineBinding } from '@/app/session/messages/sessionInputAdmission';
import type { Tx } from '@/storage/inTx';
import type { MachinePoolActor } from './machinePoolAccess';
import { readMachinePoolPresetStartsInTx } from './machinePoolPresetMembers';

type PoolPreset = Readonly<{ presetId: string; priorityTier: number; sessionsPerMachine: number; maximumMachines: number }>;

const pressActionIds = {
    workflow: WORKFLOW_RUN_START_ACTION_ID_V1,
    run: EXECUTION_RUN_START_ACTION_ID_V1,
    review: REVIEW_START_ACTION_ID_V1,
} satisfies Record<MachinePoolPressPurposeV1, string>;

/** The person's running Sessions per Machine, from the placement each Session already carries. */
export async function readActiveSessionCountsInTx(tx: Tx, accountId: string): Promise<Map<string, number>> {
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

export async function readWakeablePressMachineIdsInTx(tx: Tx, actorAccountId: string, machineIds: readonly string[],
    purpose: MachinePoolPressPurposeV1): Promise<ReadonlySet<string>> {
    const bindings = await readManagedWakeTargetBindingsInTx(tx, machineIds.map(machineId => ({ machineId, actorAccountId })),
        { requireWakeAvailability: true });
    return new Set(bindings.flatMap(binding => binding?.wakeState
        && hasManagedWakeAuthority(binding.controllerRole, binding.wakeOnAcceptedMessage, 'finite-command', pressActionIds[purpose])
        ? [binding.binding.enrolledMachineId] : []));
}

type SessionPoolPlacement = MachinePoolActor & Readonly<{
    poolId: string;
    routing: MachinePoolRoutingV1;
    computers: readonly MachinePoolSelectableMemberV1[];
    availableMachineIds: ReadonlySet<string>;
    presets: readonly PoolPreset[];
    fundedPresetIds?: ReadonlySet<string>;
    admittedWorker?: Readonly<{ requestId: string; machineId: string }>;
    workflowWakeable?: (machineIds: readonly string[]) => Promise<ReadonlySet<string>>;
    fundingCheck?: AdmittedWorkflowPoolFunding;
    capacityRefusal?: ManagedMachineError['code'];
    homeCompute?: Parameters<typeof readMachinePoolPresetStartsInTx>[2]['homeCompute'];
    repositoryPresentMachineIds?: ReadonlySet<string>;
    startOrigin?: MachinePoolStartOriginV1;
    pressureLimits?: Omit<MachinePoolPressureWatchV1, 'poolId' | 'reportRoom'>;
    /** Full observations from the eligible machines for this Pool's policy. */
    fullMachineIds?: ReadonlySet<string>;
    /** Existing Pool members that can take Workflow work when they reconnect. */
    disconnectedWorkflowMemberIds?: ReadonlySet<string>;
    /** Nobody can sign a new computer in for this work, so only those that exist count. */
    existingOnly?: boolean;
    /** Scoped placement uses only a connected Computer within its Session target. */
    connectedOnly?: boolean;
    sleepingProjectWorkers?: boolean;
    pressPurpose?: MachinePoolPressPurposeV1;
}>;

export async function selectMachinePoolSessionComputerInTx(tx: Tx, params: SessionPoolPlacement & Readonly<{
    requestKey: string;
}>): Promise<MachinePoolResolveResultV1> {
    const { requestKey, ...placement } = params;
    const [result] = await selectMachinePoolSessionComputersInTx(tx, { ...placement, requestKeys: [requestKey] });
    return result!;
}

/**
 * Select against one admitted Pool snapshot and count each selected Session before the next.
 * A preset start, wait or refusal ends the batch so the caller can act on that outcome.
 */
export async function selectMachinePoolSessionComputersInTx(tx: Tx, params: SessionPoolPlacement & Readonly<{
    requestKeys: readonly string[];
    continueAfterUnplaced?: true;
}>): Promise<MachinePoolResolveResultV1[]> {
    if (params.requestKeys.length === 0) return [];
    const { poolId, presets, pressPurpose } = params;
    const automatic = params.startOrigin === 'automatic';
    const { fullMachineIds } = params;
    const sessionCounts = await readActiveSessionCountsInTx(tx, params.accountId);
    const sessionLimit = new Map(presets.map(preset => [preset.presetId, preset.sessionsPerMachine]));
    const hasRoom = ({ machineId, presetId }: MachinePoolSelectableMemberV1) => presetId === undefined
        || (sessionCounts.get(machineId) ?? 0) < (sessionLimit.get(presetId) ?? 0);
    const select = (requestKey: string, members: readonly MachinePoolSelectableMemberV1[], overfull = false) => selectMachinePoolCandidate({
        purpose: 'session', members, availableMachineIds: new Set(members.map(member => member.machineId)),
        requestKey, repositoryPresentMachineIds: params.repositoryPresentMachineIds, sessionCounts, routing: params.routing, overfull,
    });
    const computers = params.computers.filter(member => member.enabled);
    const running = computers.filter(member => params.availableMachineIds.has(member.machineId));
    const stoppedIds = computers.filter(member => (pressPurpose !== undefined || member.presetId !== undefined)
        && !params.availableMachineIds.has(member.machineId))
        .map(member => member.machineId);
    const tiers = [...new Set(machinePoolMembersByTier([...computers, ...presets.map(preset => ({ ...preset, machineId: '', enabled: true }))])
        .map(([first]) => first!.priorityTier))];
    let resolvePresetStart: Awaited<ReturnType<typeof readMachinePoolPresetStartsInTx>> | undefined;
    let wakeable: ReadonlySet<string> | undefined;
    const selectExisting = async (requestKey: string, tier: number, avoid?: ReadonlySet<string>, admittedMachineId?: string) => {
        const eligible = (member: MachinePoolSelectableMemberV1) => member.priorityTier === tier && hasRoom(member)
            && !avoid?.has(member.machineId) && (admittedMachineId ? member.machineId === admittedMachineId
                : member.machineId !== params.admittedWorker?.machineId || requestKey === params.admittedWorker.requestId);
        const ready = select(requestKey, running.filter(eligible));
        if (ready || params.connectedOnly || (pressPurpose === undefined && !presets.some(preset => preset.priorityTier === tier))) return ready;
        if (wakeable === undefined) {
            if (params.workflowWakeable) wakeable = await params.workflowWakeable(stoppedIds);
            else if (pressPurpose) wakeable = await readWakeablePressMachineIdsInTx(tx, params.accountId, stoppedIds, pressPurpose);
            else if (params.sleepingProjectWorkers) wakeable = await readWakeableProjectPoolMachineIdsInTx(tx, params.accountId, stoppedIds);
            else wakeable = await readWakeableMachineIdsInTx(tx, stoppedIds);
        }
        return select(requestKey, computers.filter(member => eligible(member) && wakeable!.has(member.machineId)));
    };

    const choose = async (requestKey: string): Promise<MachinePoolResolveResultV1> => {
        if (automatic) {
            const admittedWorker = params.admittedWorker?.requestId === requestKey ? params.admittedWorker.machineId : undefined;
            const admittedTier = admittedWorker === undefined ? undefined
                : computers.find(member => member.machineId === admittedWorker)?.priorityTier;
            const preferred = admittedTier === undefined ? undefined
                : await selectExisting(requestKey, admittedTier, fullMachineIds, admittedWorker);
            for (const tier of tiers) {
                const existing = preferred ?? await selectExisting(requestKey, tier, fullMachineIds);
                if (existing) {
                    const presetId = computers.find(member => member.machineId === existing.machineId && member.presetId !== undefined)?.presetId;
                    const sessionsPerMachine = presetId === undefined ? undefined : sessionLimit.get(presetId);
                    return {
                        kind: 'resolved', poolId, ...existing,
                        poolWorkerStart: {
                            ...params.pressureLimits, poolId, startOrigin: 'automatic',
                            ...(sessionsPerMachine === undefined ? {} : { sessionsPerMachine }),
                        },
                    };
                }
            }
        }

        let maximumReached = false;
        let refusal = params.capacityRefusal;
        let capacityCode = MachinePoolCapacityWaitCodeV1Schema.safeParse(refusal).data;
        for (const priorityTier of tiers) {
            if (!automatic) {
                const existing = await selectExisting(requestKey, priorityTier);
                if (existing) {
                    if (!fullMachineIds?.has(existing.machineId)) return { kind: 'resolved', poolId, ...existing };
                    for (const tier of tiers) {
                        if (tier < priorityTier) continue;
                        const alternative = await selectExisting(requestKey, tier, fullMachineIds);
                        if (alternative) return { kind: 'resolved', poolId, ...alternative };
                    }
                    break;
                }
            }
            if (params.existingOnly) continue;
            for (const { presetId, maximumMachines } of presets.filter(preset => preset.priorityTier === priorityTier)) {
                if (params.fundedPresetIds && !params.fundedPresetIds.has(presetId)) continue;
                resolvePresetStart ??= await readMachinePoolPresetStartsInTx(tx, params, {
                    poolId, homeCompute: params.homeCompute, fundingCheck: params.fundingCheck,
                    presetIds: presets.filter(preset => !params.fundedPresetIds || params.fundedPresetIds.has(preset.presetId)).map(preset => preset.presetId),
                });
                const start = await resolvePresetStart(presetId, maximumMachines);
                if (start === 'maximum_reached') maximumReached = true;
                else if (typeof start === 'string') {
                    refusal ??= start;
                    capacityCode ??= MachinePoolCapacityWaitCodeV1Schema.safeParse(start).data;
                }
                else {
                    return { kind: 'start_preset', poolId, priorityTier,
                        preset: { homeId: start.homeId, id: start.id, revision: start.revision } };
                }
            }
        }
        if (automatic) {
            const blockers = computers.flatMap<MachinePoolCapacityBlockerV1>(member => {
                const { machineId } = member;
                if (params.disconnectedWorkflowMemberIds?.has(machineId)) return [{ machineId, reason: 'machine_busy' }];
                if (!params.availableMachineIds.has(machineId) && !wakeable?.has(machineId)) return [];
                if (!hasRoom(member)) return [{ machineId, reason: 'session_target_reached' as const }];
                return fullMachineIds?.has(machineId) ? [{ machineId, reason: 'machine_busy' as const }] : [];
            });
            const code = params.fundedPresetIds
                ? capacityCode ?? (maximumReached ? 'maximum_reached' : undefined) : undefined;
            if (blockers.length > 0 || code !== undefined) {
                return { kind: 'waiting_for_capacity', poolId, blockers, ...(code === undefined ? {} : { code }) };
            }
        } else {
            const fallback = select(requestKey, running, true);
            if (fallback) return { kind: 'resolved', poolId, ...fallback, overfull: true };
            if (params.disconnectedWorkflowMemberIds?.size) {
                return { kind: 'waiting_for_capacity', poolId,
                    blockers: Array.from(params.disconnectedWorkflowMemberIds, machineId => ({ machineId, reason: 'machine_busy' })) };
            }
        }
        return maximumReached ? { kind: 'unavailable', poolId, reason: 'maximum_reached' }
            : { kind: 'unavailable', poolId, reason: 'no_available_machine', ...(refusal ? { code: refusal } : {}) };
    };

    const results: MachinePoolResolveResultV1[] = [];
    for (const requestKey of params.requestKeys) {
        const outcome = await choose(requestKey);
        results.push(outcome);
        if (outcome.kind === 'resolved') {
            sessionCounts.set(outcome.machineId, (sessionCounts.get(outcome.machineId) ?? 0) + 1);
        } else if (!params.continueAfterUnplaced) {
            // A Workflow press handles the blocked head before placing its remaining Sessions.
            break;
        }
    }
    return results;
}
