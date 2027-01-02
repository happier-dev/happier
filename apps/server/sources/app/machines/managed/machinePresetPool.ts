import type { ManagedMachinePresetV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import type { ManagedControllerV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { MachinePoolResolveInputV1, MachinePoolResolveResultV1 } from '@happier-dev/protocol/machines/pools/v1';
import { MANAGED_REPOSITORY_PRESENCE_RPC_METHOD_V1, ManagedRepositoryPresenceResponseV1Schema } from '@happier-dev/protocol/machines/managed/repositoryPresenceV1';
import type { ForwardRpcForUser } from '@/app/api/socket/serverRpcForwarder';
import { resolveMachinePoolForManagedPresetInTx, type MachinePoolCandidateSnapshot } from '@/app/machines/pools/machinePoolService';
import { getMachineDaemonPresenceInventory, type MachineDaemonPresenceInventory, type MachineDaemonPresenceSource } from '@/app/machines/machineDaemonPresence';
import type { TeamOperationAuthenticationContext } from '@/app/teams/actorContext';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { MANAGED_CONTROLLER_ACCESS_SELECT, ManagedMachineError, projectManagedControllerAccess, requireManagedControllerFromFacts,
    type ManagedControllerFacts } from './managedRows';
import { getMachinePresetInTx, resolveMachinePresetForAcquireInTx } from './machinePresetService';
import { findReusableManagedRequesterTargetsInTx } from './managedAcquire';

type Context = Readonly<{ accountId: string; authentication?: Partial<TeamOperationAuthenticationContext> }>;
type PoolPreset = Pick<ManagedMachinePresetV1, 'owner' | 'controllerPoolId'>;

async function readPresetPoolInTx(tx: Tx, context: Context, preset: PoolPreset) {
    if (!preset.controllerPoolId) throw new ManagedMachineError('invalid_request');
    const pool = await resolveMachinePoolForManagedPresetInTx(tx, { actorAccountId: context.accountId,
        poolId: preset.controllerPoolId, ...(preset.owner.kind === 'team' ? { teamId: preset.owner.teamId } : {}),
        authentication: context.authentication });
    if (!pool.ok) throw new ManagedMachineError('controller_unavailable');
    return pool.value;
}

/** Pool authority stays internal. The preset reader has already checked the Home in this snapshot. */
export async function readManagedPresetPoolCandidatesInTx(tx: Tx, context: Context, preset: PoolPreset,
    presence: MachineDaemonPresenceInventory = { state: 'unavailable' }) {
    const { custodianAccountId, enabledMachineIds, projectSnapshot } = await readPresetPoolInTx(tx, context, preset);
    const snapshot = projectSnapshot(presence);
    const candidates = await readPoolControllersInTx(tx, custodianAccountId, enabledMachineIds);
    return { custodianAccountId, snapshot, candidates };
}

async function readPoolControllersInTx(tx: Tx, custodianAccountId: string, machineIds: readonly string[]) {
    // No enabled member is the pool's state, which its managers can change; it is not an unavailable controller.
    if (!machineIds.length) throw new ManagedMachineError('pool_no_available_machine');
    const machines: Array<ManagedControllerFacts & NonNullable<Parameters<typeof projectManagedControllerAccess>[0]>> = [];
    // Reserve room for the custodian filter and Prisma's nested Account and pagination bindings.
    for (const ids of portableQueryChunks({ values: machineIds, bindingsPerValue: 1, fixedBindings: 3 })) {
        machines.push(...await tx.machine.findMany({ where: { id: { in: [...ids] }, accountId: custodianAccountId },
            select: { ...MANAGED_CONTROLLER_ACCESS_SELECT, id: true, active: true, account: { select: { status: true } } } }));
    }
    if (!machines.some(machine => machine.installationId)) throw new ManagedMachineError('controller_unavailable');
    const candidates: Array<{
        controller: ManagedControllerV1;
        access: NonNullable<ReturnType<typeof projectManagedControllerAccess>>;
    }> = [];
    let refusal: ConstructorParameters<typeof ManagedMachineError>[0] = 'controller_unavailable';
    for (const machine of machines) {
        if (!machine.installationId) continue;
        const controller = { machineId: machine.id, installationId: machine.installationId };
        try {
            const qualified = requireManagedControllerFromFacts({ custodianAccountId, controller }, machine);
            const access = projectManagedControllerAccess(qualified, controller);
            if (access) candidates.push({ controller, access });
            else refusal = 'controller_unavailable';
        } catch (error) {
            if (!(error instanceof ManagedMachineError)) throw error;
            refusal = error.code;
        }
    }
    if (!candidates.length) throw new ManagedMachineError(refusal);
    return candidates;
}

function readLocalityControllers(snapshot: MachinePoolCandidateSnapshot, candidates: readonly { controller: ManagedControllerV1 }[]) {
    const controllers = new Map(candidates.map(({ controller }) => [controller.machineId, controller]));
    const eligible = snapshot.members.filter(member => member.enabled
        && snapshot.availableMachineIds.has(member.machineId) && controllers.has(member.machineId));
    const tier = eligible.reduce((lowest, member) => Math.min(lowest, member.priorityTier), Number.POSITIVE_INFINITY);
    return eligible.filter(member => member.priorityTier === tier).map(member => controllers.get(member.machineId)!);
}

type ManagedPresetPoolInput = Extract<MachinePoolResolveInputV1, { purpose: 'managed-preset' }>;

type RepositoryLookup = Readonly<{
    repository: NonNullable<ManagedPresetPoolInput['repository']>;
    forwardRpcForUser: ForwardRpcForUser;
}>;
type ManagedPresetPoolResult = Readonly<{ ok: true; value: MachinePoolResolveResultV1 }>;
type PoolPlacementContext = Context & MachineDaemonPresenceSource;
type PreparedManagedPresetPool = Readonly<{
    poolId: string;
    revision: number;
    select: (requestKey: string) => Promise<ManagedPresetPoolResult>;
}>;

function unavailable(poolId: string, code: ConstructorParameters<typeof ManagedMachineError>[0],
    reason: Extract<MachinePoolResolveResultV1, { kind: 'unavailable' }>['reason'] = 'managed_preset_unavailable'): ManagedPresetPoolResult {
    return { ok: true, value: { kind: 'unavailable', poolId, reason, code } };
}

function managePoolRefusal(poolId: string, error: unknown): ManagedPresetPoolResult {
    if (!(error instanceof ManagedMachineError)) throw error;
    return unavailable(poolId, error.code, error.code === 'controller_unavailable' ? 'no_available_machine' : 'managed_preset_unavailable');
}

async function readPlacementSnapshotInTx(tx: Tx, params: Context, preset: ManagedMachinePresetV1, repositoryLookup?: RepositoryLookup) {
    const pool = await readPresetPoolInTx(tx, params, preset);
    let locality:
        | Readonly<{ ok: true; candidates: Awaited<ReturnType<typeof readPoolControllersInTx>>; reusableTargets: Map<string, string> }>
        | Readonly<{ ok: false; error: ManagedMachineError }>
        | undefined;
    if (repositoryLookup && pool.enabledMachineIds.length > 0) {
        try {
            const candidates = await readPoolControllersInTx(tx, pool.custodianAccountId, pool.enabledMachineIds);
            const reusableTargets = await findReusableManagedRequesterTargetsInTx(tx, {
                homeId: preset.homeId,
                custodianAccountId: pool.custodianAccountId,
                controllers: candidates.map(({ controller }) => controller),
                presetId: preset.id,
                presetConfigurationRevision: preset.configurationRevision ?? 0,
                requesterAccountId: params.accountId,
            });
            locality = { ok: true, candidates, reusableTargets };
        } catch (error) {
            if (!(error instanceof ManagedMachineError)) throw error;
            locality = { ok: false, error };
        }
    }
    return { ...pool, locality };
}

type ManagedPresetPoolPlacementInput = ManagedPresetPoolInput & { repository?: never };

/** Read the authorized Preset and its controller Pool together before checking presence. */
export async function prepareManagedPresetPoolPlacement(params: PoolPlacementContext & Readonly<{
    preset: Pick<ManagedPresetPoolInput['preset'], 'homeId' | 'id'>;
}>): Promise<PreparedManagedPresetPool | undefined> {
    return await inReadSnapshot<PreparedManagedPresetPool | undefined>(async tx => {
        const found = await getMachinePresetInTx(tx, {
            accountId: params.accountId, authentication: params.authentication, input: params.preset, includeLastUsedAt: false,
        }).catch((error: unknown) => {
            if (!(error instanceof ManagedMachineError)) throw error;
            return { kind: 'refused' as const, code: error.code };
        });
        if (found.kind !== 'found' || !found.preset.controllerPoolId) return undefined;
        const { homeId, id, revision, controllerPoolId: poolId } = found.preset;
        try {
            const snapshot = await readPlacementSnapshotInTx(tx, params, found.preset);
            return { poolId, revision, select: (requestKey: string) => selectManagedPresetPool({
                ...params, input: { purpose: 'managed-preset', poolId, preset: { homeId, id, revision }, requestKey },
            }, snapshot) };
        } catch (error) {
            const result = managePoolRefusal(poolId, error);
            return { poolId, revision, select: async () => result };
        }
    });
}

/** Read the explicitly named Preset revision and Pool before choosing a controller. */
export async function resolveManagedPresetPool(params: PoolPlacementContext & Readonly<{
    input: ManagedPresetPoolPlacementInput;
    repositoryLookup?: RepositoryLookup;
}>): Promise<ManagedPresetPoolResult> {
    try {
        const initial = await inReadSnapshot(async tx => {
            const found = await getMachinePresetInTx(tx, { ...params, input: params.input.preset, includeLastUsedAt: false });
            if (found.kind === 'refused') throw new ManagedMachineError(found.code);
            const preset = found.preset;
            if (preset.revision !== params.input.preset.revision) throw new ManagedMachineError('request_conflict');
            if (preset.controllerPoolId !== params.input.poolId) throw new ManagedMachineError('permission_denied');
            return await readPlacementSnapshotInTx(tx, params, preset, params.repositoryLookup);
        });
        return await selectManagedPresetPool(params, initial);
    } catch (error) {
        return managePoolRefusal(params.input.poolId, error);
    }
}

async function selectManagedPresetPool(params: PoolPlacementContext & Readonly<{
    input: ManagedPresetPoolPlacementInput;
    repositoryLookup?: RepositoryLookup;
}>, initial: Awaited<ReturnType<typeof readPlacementSnapshotInTx>>): Promise<ManagedPresetPoolResult> {
    const { repositoryLookup } = params;
    const poolId = params.input.poolId;
    try {
        if (initial.enabledMachineIds.length === 0) return unavailable(poolId, 'pool_no_available_machine', 'empty');
        const presenceInput = { accountId: initial.custodianAccountId, machineIds: initial.enabledMachineIds };
        const presence = 'io' in params
            ? await getMachineDaemonPresenceInventory({ ...presenceInput, io: params.io })
            : await params.readMachinePresence(presenceInput);
        if (presence.state === 'unavailable') return unavailable(poolId, 'controller_unavailable', 'presence_unavailable');
        if (presence.machineIds.size === 0) return unavailable(poolId, 'controller_unavailable',
            presence.state === 'known' ? 'no_available_machine' : 'presence_unavailable');
        const repositoryPresentMachineIds = new Set<string>();
        let repositoryLocality: 'matched' | 'not_found' | 'unavailable' | undefined;
        if (repositoryLookup && initial.locality) {
            if (!initial.locality.ok) throw initial.locality.error;
            const snapshot = initial.projectSnapshot(presence);
            // Locality is advisory. Reuse the authorized roster, controller installations,
            // and reusable rows read in the initial snapshot, then resolve placement freshly below.
            const localityMachineIds = new Set(readLocalityControllers(snapshot, initial.locality.candidates).map(controller => controller.machineId));
            const targets = [...initial.locality.reusableTargets].filter(([machineId]) => localityMachineIds.has(machineId));
            const observations = await Promise.all(targets.map(async ([machineId, managedId]) => {
                try {
                    const forwarded = await repositoryLookup.forwardRpcForUser({
                        userId: initial.custodianAccountId,
                        method: `${machineId}:${MANAGED_REPOSITORY_PRESENCE_RPC_METHOD_V1}`,
                        params: { machineId, managedId,
                            requesterAccountId: params.accountId, repository: repositoryLookup.repository },
                    });
                    if (!forwarded.ok) return { machineId, status: 'unavailable' as const };
                    const parsed = ManagedRepositoryPresenceResponseV1Schema.safeParse(forwarded.result);
                    return { machineId,
                        status: parsed.success ? parsed.data.status : 'unavailable' as const };
                } catch {
                    return { machineId, status: 'unavailable' as const };
                }
            }));
            for (const observation of observations) {
                if (observation.status === 'present') repositoryPresentMachineIds.add(observation.machineId);
            }
            repositoryLocality = repositoryPresentMachineIds.size > 0 ? 'matched'
                : observations.some(observation => observation.status === 'unavailable') ? 'unavailable' : 'not_found';
        }
        const selected = await inReadSnapshot(tx => resolveMachinePresetForAcquireInTx(tx, { ...params,
            ...params.input.preset, checkCapacity: false, poolSelection: { requestKey: params.input.requestKey, presence,
                repositoryPresentMachineIds } }));
        if (selected.kind === 'conflict') return unavailable(poolId, 'request_conflict');
        if (selected.kind === 'refused') return unavailable(poolId, selected.code);
        const controller = selected.preset.controller;
        if (!controller || !selected.controllerAccess || selected.poolPriorityTier === undefined) throw new ManagedMachineError('controller_unavailable');
        if (repositoryLocality === 'matched' && !repositoryPresentMachineIds.has(controller.machineId)) {
            repositoryLocality = 'unavailable';
        }
        // The resolved Pool result carries only structural routing. Opaque
        // Preset content, configuration facts, and provisioner choices stay
        // in the admission/context carrier and never cross this projection.
        return { ok: true, value: { kind: 'resolved', poolId: params.input.poolId, machineId: controller.machineId,
            priorityTier: selected.poolPriorityTier,
            ...(repositoryLocality === undefined ? {} : { repositoryLocality }),
            managedPreset: {
                preset: { id: selected.preset.id, revision: selected.preset.revision,
                    contentEncryptionMode: selected.preset.contentEncryptionMode },
                controller,
                controllerAccess: selected.controllerAccess,
                ...(selected.preset.retention ? { retention: selected.preset.retention } : {}),
                ...(selected.preset.wakeOnAcceptedMessage === undefined ? {} : {
                    wakeOnAcceptedMessage: selected.preset.wakeOnAcceptedMessage }),
            } } };
    } catch (error) {
        return managePoolRefusal(poolId, error);
    }
}
