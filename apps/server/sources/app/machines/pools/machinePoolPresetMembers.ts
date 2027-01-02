import type { MachineAccessClassV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { isHomeManagedPreset } from '@happier-dev/protocol/machines/managed/homeCreationV1';
import { ManagedMachinePresetStoredContentV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { POOL_KEEP_READY_MET } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import type { ManagedMachinePresetV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import type { MachinePoolPresetMemberInputV1 } from '@happier-dev/protocol/machines/pools/v1';

import { isManagedMachineObservedAsleep, readManagedAdmissionState } from '@/app/machines/managed/managedMachineProjection';
import { ManagedMachineError } from '@/app/machines/managed/managedRows';
import { readManagedPresetPoolCandidatesInTx } from '@/app/machines/managed/machinePresetPool';
import { getMachinePresetInTx, readMachinePresetPlacementSourcesInTx } from '@/app/machines/managed/machinePresetService';
import { withManagedWakeAvailabilityInTx } from '@/app/machines/managed/managedWakeAvailability';
import { isComputePolicyRefusal, planHomeComputerStartInTx, type HomeCompute } from '@/app/sandboxes/homeComputeProviders';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { AdmittedWorkflowPoolFunding } from '@/app/automations/automationRunPresetPlacement';
import type { MachinePoolActor } from './machinePoolAccess';

/** A saved setup this person can see and that isn't archived: their own, or one of a Team they have a seat in. */
export async function readMachinePoolPresetInTx(tx: Tx, actor: MachinePoolActor, presetId: string): Promise<ManagedMachinePresetV1 | undefined> {
    const homeId = await readCurrentServerIdentityId(process.env, tx);
    if (!homeId) return undefined;
    const read = await getMachinePresetInTx(tx, { accountId: actor.accountId, authentication: actor.authentication,
        input: { homeId, id: presetId }, includeLastUsedAt: false });
    return read.kind === 'found' && read.preset.archivedAt === undefined ? read.preset : undefined;
}

/** A pool owned by the requester can use its own Home-funded presets at Run admission. */
export async function captureWorkflowPoolFundingInTx(tx: Tx, actor: MachinePoolActor,
    placement: Readonly<{ homeId: string; poolId: string }>): Promise<AdmittedWorkflowPoolFunding | undefined> {
    if (placement.homeId !== await readCurrentServerIdentityId(process.env, tx)) return;
    const pool = await tx.machinePool.findFirst({
        where: { id: placement.poolId, accountId: actor.accountId },
        select: { presetMembers: { where: { enabled: true }, orderBy: [{ priorityTier: 'asc' }, { presetId: 'asc' }],
            select: { presetId: true } } },
    });
    const presets: AdmittedWorkflowPoolFunding['presets'] = [];
    for (const member of pool?.presetMembers ?? []) {
        const preset = await readMachinePoolPresetInTx(tx, actor, member.presetId);
        if (!preset || !isHomeManagedPreset(preset) || preset.owner.kind !== 'account' || preset.owner.accountId !== actor.accountId) continue;
        const content = ManagedMachinePresetStoredContentV1Schema.safeParse(preset.content).data;
        if (content?.t !== 'plain' || content.v.funding?.kind !== 'home') continue;
        const funding = content.v.funding;
        const first = presets[0];
        if (first && first.funding.teamId !== funding.teamId) continue;
        presets.push({ presetId: preset.id, funding, effect: preset.workflowRunEndEffect ?? 'keep' });
    }
    if (presets.length > 0) return { ...placement, presets };
}

/** New or re-enabled setups need access now. A saved one keeps its place, so an unrelated edit never drops it. */
export async function validateMachinePoolPresetMembersInTx(tx: Tx, params: MachinePoolActor & Readonly<{
    members: readonly MachinePoolPresetMemberInputV1[];
    current?: readonly Readonly<{ presetId: string; enabled: boolean }>[];
}>): Promise<readonly string[]> {
    const savedEnabled = new Map(params.current?.map(member => [member.presetId, member.enabled]));
    const admitted = params.members.filter(({ presetId, enabled }) => {
        const saved = savedEnabled.get(presetId);
        return saved === undefined || enabled && !saved;
    });
    const refused: string[] = [];
    for (const { presetId } of admitted) {
        if (!await readMachinePoolPresetInTx(tx, params, presetId)) refused.push(presetId);
    }
    return refused;
}

function keptPoolMachines(poolId: string, presetId: string | { in: string[] }) {
    return { machinePoolId: poolId, presetId, archivedAt: null, allocation: { not: 'confirmed-absent' as const } };
}

export async function countMachinePoolPresetMachinesInTx(tx: Tx, poolId: string, presetId: string): Promise<number> {
    return await tx.managedMachine.count({ where: keptPoolMachines(poolId, presetId) });
}

/** A person's own restricted computer gets no work it wasn't given directly, so a Pool offers, counts as connected and keeps ready only the others. */
export function takesMachinePoolWork(accountId: string, machine: Readonly<{ accountId: string; accessClass: MachineAccessClassV1 | null }>): boolean {
    return machine.accountId !== accountId || machine.accessClass !== 'restricted';
}

export function readMachinePoolWorkerRunId(admittedInput: unknown): string | undefined {
    const retention = readManagedAdmissionState(admittedInput).creationScopeRetention;
    const source = retention?.source;
    return retention?.endedAt === undefined && source?.kind === 'run' && source.source.kind === 'workflow_run'
        ? source.source.runId : undefined;
}

/** How many quiet computers of a Pool's setup may stop now: all of them, unless the Pool keeps some ready. */
export async function readMachinePoolSpareComputers(poolId: string, presetId: string): Promise<number> {
    const member = await db.machinePoolPresetMember.findFirst({ where: { poolId, presetId, preset: { archivedAt: null } },
        select: { enabled: true, keepReadyMachines: true, pool: { select: { accountId: true } } } });
    if (!member?.enabled || member.keepReadyMachines === 0) return Number.POSITIVE_INFINITY;
    const started = await db.managedMachine.findMany({ where: { machinePoolId: poolId, presetId, archivedAt: null, allocation: 'bound',
        desired: 'start', enrolledMachine: { active: true } }, select: { observation: true, admittedInput: true,
            enrolledMachine: { select: { accountId: true, accessClass: true } } } });
    const ready = started.filter(row => row.enrolledMachine && takesMachinePoolWork(member.pool.accountId, row.enrolledMachine)
        && !readMachinePoolWorkerRunId(row.admittedInput)
        && !isManagedMachineObservedAsleep(row)
        && readManagedAdmissionState(row.admittedInput).submittedEffect?.intent !== 'stop');
    return ready.length - member.keepReadyMachines;
}

/** The setup when a new computer can start from it now, else the refusal of the owner that decided against it: the Pool's own maximum or the setup's. */
export async function readMachinePoolPresetStartsInTx(tx: Tx, actor: MachinePoolActor, selection: Readonly<{
    poolId: string; presetIds: readonly string[];
    fundingCheck?: AdmittedWorkflowPoolFunding; homeCompute?: Readonly<{ home: HomeCompute; env: NodeJS.ProcessEnv }>;
}>) {
    const homeId = await readCurrentServerIdentityId(process.env, tx);
    const readSource = homeId ? await readMachinePresetPlacementSourcesInTx(tx, { ...actor, homeId, presetIds: selection.presetIds }) : undefined;
    const counts = new Map<string, number>();
    for (const ids of portableQueryChunks({ values: readSource ? selection.presetIds : [], bindingsPerValue: 1, fixedBindings: 2 })) {
        const rows = await tx.managedMachine.groupBy({
            by: ['presetId'], where: keptPoolMachines(selection.poolId, { in: [...ids] }), _count: { _all: true },
        });
        for (const row of rows) {
            if (row.presetId !== null) counts.set(row.presetId, row._count._all);
        }
    }

    return async (presetId: string, maximumMachines: number): Promise<ManagedMachinePresetV1 | ManagedMachineError['code'] | 'maximum_reached'> => {
        const source = readSource?.(presetId);
        if (!source) return 'preset_not_found';
        if ((counts.get(presetId) ?? 0) >= maximumMachines) return 'maximum_reached';
        const { preset } = source;
        try {
            const controllers = preset.controllerPoolId
                ? (await readManagedPresetPoolCandidatesInTx(tx, actor, preset)).candidates.map(({ controller }) => controller)
                : preset.controller ? [preset.controller] : [];
            const boundController = (await withManagedWakeAvailabilityInTx(tx, controllers.map(controller => ({ controller, managedResource: {
                id: preset.id, homeId: preset.homeId, controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
            } })))).find(({ managedWakeAvailability }) => managedWakeAvailability.kind === 'available')?.controller;
            if (controllers.length > 0 && !boundController) return 'controller_unavailable';
            const start = await source.resolveStart(boundController);
            if (start.kind === 'ready') {
                if (selection.homeCompute && isHomeManagedPreset(start.preset)) {
                    const content = ManagedMachinePresetStoredContentV1Schema.safeParse(start.presetContent.content).data;
                    const funding = selection.fundingCheck ? selection.fundingCheck.presets.find(entry => entry.presetId === preset.id)?.funding
                        : content?.t === 'plain' && content.v.funding?.kind === 'home' ? content.v.funding : undefined;
                    if (funding) {
                        const { home, env } = selection.homeCompute;
                        const plan = await planHomeComputerStartInTx(tx, home, { ...funding, accountId: actor.accountId, env,
                            now: new Date(), mode: 'placement' });
                        if (plan.kind === 'count_reached' || (plan.kind === 'refused'
                            && (selection.fundingCheck || isComputePolicyRefusal(plan.error.code)))) return plan.error.code;
                    }
                }
                return start.preset;
            }
            return start.kind === 'refused' ? start.code : 'request_conflict';
        } catch (error) {
            if (error instanceof ManagedMachineError) return error.code;
            throw error;
        }
    };
}

/**
 * Runs inside acquisition's admission transaction, whose requester lock settles two starts for the last place.
 * The Pool must be the requester's own and hold this setup; its maximum counts only the computers it started.
 */
export async function requireMachinePoolPresetPlaceInTx(tx: Tx, input: Readonly<{
    accountId: string; poolId: string; presetId: string; keepReady?: true;
}>): Promise<void> {
    const member = await tx.machinePoolPresetMember.findFirst({
        where: { poolId: input.poolId, presetId: input.presetId, enabled: true, pool: { accountId: input.accountId } },
        select: { maximumMachines: true, keepReadyMachines: true },
    });
    if (!member) throw new ManagedMachineError('preset_not_found');
    if (input.keepReady) {
        if (member.keepReadyMachines === 0) throw new ManagedMachineError(POOL_KEEP_READY_MET);
        const kept = await tx.managedMachine.findMany({
            where: keptPoolMachines(input.poolId, input.presetId),
            select: { admittedInput: true, enrolledMachine: { select: { accountId: true, accessClass: true } } },
        });
        const filling = kept.filter(({ admittedInput, enrolledMachine }) => !readMachinePoolWorkerRunId(admittedInput)
            && (!enrolledMachine || takesMachinePoolWork(input.accountId, enrolledMachine)));
        if (filling.length >= member.keepReadyMachines) throw new ManagedMachineError(POOL_KEEP_READY_MET);
        if (kept.length >= member.maximumMachines) throw new ManagedMachineError('preset_limit_reached');
    } else if (await countMachinePoolPresetMachinesInTx(tx, input.poolId, input.presetId) >= member.maximumMachines) {
        throw new ManagedMachineError('preset_limit_reached');
    }
}
