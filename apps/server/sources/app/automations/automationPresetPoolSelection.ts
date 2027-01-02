import { WORKFLOW_PRESET_MANAGED_BY_OTHER_MEMBER } from '@happier-dev/protocol/workflows/workflowOperationErrorCodeV1';
import { parseAutomationStoredWorkflowDefinitionRecipeV2,
    type AutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { canManagedControllerAcquirePresetForRequesterV1 } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import type { WorkflowOperationErrorCodeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { MachineDaemonPresenceSource } from '@/app/machines/machineDaemonPresence';
import { readMachineAudienceAccountIdsForMachinesInTx } from '@/app/machines/machineRecipientWork';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { ManagedMachineError } from '@/app/machines/managed/managedRows';

/** A Run whose computer is chosen or made when it starts, so its definition assigns none. */
export function choosesComputerAtAdmission(recipe: Pick<AutomationStoredWorkflowDefinitionRecipeV2, 'presetTarget' | 'poolTarget'>): boolean {
    return recipe.presetTarget !== undefined || recipe.poolTarget !== undefined;
}

type PresetControllerSelection = Readonly<{
    kind: 'resolved';
    homeId: string;
    presetId: string;
    presetRevision: number;
    poolId: string;
    controllerMachineId: string;
    controllerInstallationId: string;
}> | Readonly<{
    kind: 'unavailable';
    homeId: string;
    presetId: string;
    code: ManagedMachineError['code'];
}>;

type PoolIdentity = Readonly<{ homeId: string; poolId: string }>;

/** What the Pool itself answers, where a setup's own refusal would name the wrong thing. */
const MACHINE_POOL_REFUSAL_CODES = ['pool_not_found', 'maximum_reached'] as const;
export type AutomationMachinePoolRefusalCode = ManagedMachineError['code'] | (typeof MACHINE_POOL_REFUSAL_CODES)[number];

export function isMachinePoolRefusalCode(code: string): boolean {
    return (MACHINE_POOL_REFUSAL_CODES as readonly string[]).includes(code);
}

/** What the person's own Machine Pool chose for a Run: a computer it has, a setup to make one from, or why neither. */
export type AutomationMachinePoolSelection = PoolIdentity & (
    | Readonly<{ kind: 'pool_computer'; machineIds: readonly string[] }>
    | Readonly<{ kind: 'pool_start'; presetId: string; controller?: PresetControllerSelection }>
    | Readonly<{ kind: 'pool_unavailable'; code: AutomationMachinePoolRefusalCode }>);

export type AutomationPresetPoolSelection = PresetControllerSelection | AutomationMachinePoolSelection;

export function readAutomationMachinePoolSelection(selection: AutomationPresetPoolSelection | undefined,
    target: PoolIdentity): AutomationMachinePoolSelection | undefined {
    return selection && 'poolId' in selection && selection.kind !== 'resolved'
        && selection.homeId === target.homeId && selection.poolId === target.poolId ? selection : undefined;
}

/** The stored controller target may be a computer or a Pool. */
async function readPresetControllerTargetsInTx(tx: Tx, presetIds: readonly string[]) {
    const machineByPreset = new Map<string, string>();
    const poolByPreset = new Map<string, string>();
    for (const ids of portableQueryChunks({ values: [...new Set(presetIds)], bindingsPerValue: 1, fixedBindings: 1 })) {
        for (const { id, launch, controllerMachineId } of await tx.managedMachinePreset.findMany({ where: { id: { in: [...ids] } },
            select: { id: true, launch: true, controllerMachineId: true } })) {
            const poolId = launch && typeof launch === 'object' ? Reflect.get(launch, 'controllerPoolId') : undefined;
            if (typeof poolId === 'string') poolByPreset.set(id, poolId);
            if (controllerMachineId) machineByPreset.set(id, controllerMachineId);
        }
    }
    return { machineByPreset, poolByPreset };
}

/** The Account of each Preset's controller: its own computer, or the owner of the Pool it is chosen from. */
async function readPresetControllerAccountsInTx(tx: Tx, presetIds: readonly string[]): Promise<Map<string, string>> {
    const { machineByPreset, poolByPreset } = await readPresetControllerTargetsInTx(tx, presetIds);
    const accountById = new Map<string, string>();
    for (const ids of portableQueryChunks({ values: [...new Set(machineByPreset.values())], bindingsPerValue: 1, fixedBindings: 1 })) {
        for (const { id, accountId } of await tx.machine.findMany({ where: { id: { in: [...ids] } }, select: { id: true, accountId: true } })) accountById.set(id, accountId);
    }
    for (const ids of portableQueryChunks({ values: [...new Set(poolByPreset.values())], bindingsPerValue: 1, fixedBindings: 1 })) {
        for (const { id, accountId } of await tx.machinePool.findMany({ where: { id: { in: [...ids] } }, select: { id: true, accountId: true } })) accountById.set(id, accountId);
    }
    return new Map([...machineByPreset, ...poolByPreset].flatMap(([presetId, id]) => {
        const accountId = accountById.get(id);
        return accountId ? [[presetId, accountId] as const] : [];
    }));
}

export const PRESET_MANAGED_BY_OTHER_MEMBER = WORKFLOW_PRESET_MANAGED_BY_OTHER_MEMBER satisfies WorkflowOperationErrorCodeV1;

/**
 * The Team Presets of this Account whose controller belongs to somebody else. When nobody is there to start by hand, that
 * controller acts for its own Account only, so a Run would wait for it for ever. A Preset the Account can't see is not named.
 */
export async function readPresetsManagedByOtherMembersInTx(tx: Tx, input: Readonly<{ accountId: string;
    presetIds: readonly string[] }>): Promise<ReadonlySet<string>> {
    const managedByOthers = [...await readPresetControllerAccountsInTx(tx, input.presetIds)].flatMap(([presetId, controllerAccountId]) =>
        canManagedControllerAcquirePresetForRequesterV1(input.accountId, controllerAccountId) ? [] : [presetId]);
    if (managedByOthers.length === 0) return new Set();
    return new Set((await tx.managedMachinePreset.findMany({ where: { id: { in: managedByOthers },
        team: { memberships: { some: { accountId: input.accountId } } } }, select: { id: true } })).map(({ id }) => id));
}

/**
 * The Accounts whose computer can take or start a Run, plus the ordinary publication audience of its
 * possible controllers. Admission can publish to those Accounts, so they are locked at entry.
 */
export async function readAutomationComputerChoiceAccountIdsInTx(tx: Tx, input: Readonly<{
    automationIds: readonly string[];
    /** Definitions that this transaction is about to write. */
    recipes?: readonly object[];
}>): Promise<string[]> {
    const recipes: Partial<Pick<AutomationStoredWorkflowDefinitionRecipeV2, 'presetTarget' | 'poolTarget'>>[] = [...(input.recipes ?? [])];
    for (const ids of portableQueryChunks({ values: [...new Set(input.automationIds)], bindingsPerValue: 1, fixedBindings: 1 })) {
        for (const { templateCiphertext } of await tx.automation.findMany({ where: { id: { in: [...ids] } }, select: { templateCiphertext: true } })) {
            const parsed = parseAutomationStoredWorkflowDefinitionRecipeV2(templateCiphertext);
            if (parsed.kind === 'available') recipes.push(parsed.recipe);
        }
    }
    const presetIds = new Set(recipes.flatMap(recipe => recipe.presetTarget ? [recipe.presetTarget.presetId] : []));
    const poolIds = [...new Set(recipes.flatMap(recipe => recipe.poolTarget ? [recipe.poolTarget.poolId] : []))];
    const accountIds = new Set<string>();
    for (const ids of portableQueryChunks({ values: poolIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        for (const pool of await tx.machinePool.findMany({ where: { id: { in: [...ids] } }, select: {
            members: { select: { machine: { select: { accountId: true } } } }, presetMembers: { select: { presetId: true } },
        } })) {
            for (const { machine } of pool.members) accountIds.add(machine.accountId);
            for (const { presetId } of pool.presetMembers) presetIds.add(presetId);
        }
    }
    const { machineByPreset, poolByPreset } = await readPresetControllerTargetsInTx(tx, [...presetIds]);
    const controllerMachineIds = new Set(machineByPreset.values());
    for (const ids of portableQueryChunks({ values: [...new Set(poolByPreset.values())], bindingsPerValue: 1, fixedBindings: 2 })) {
        for (const pool of await tx.machinePool.findMany({ where: { id: { in: [...ids] } }, select: {
            accountId: true, members: { where: { enabled: true }, select: {
                machine: { select: { id: true, accountId: true } },
            } },
        } })) {
            accountIds.add(pool.accountId);
            for (const { machine } of pool.members) {
                if (machine.accountId === pool.accountId) controllerMachineIds.add(machine.id);
            }
        }
    }
    const controllerAudience = await readMachineAudienceAccountIdsForMachinesInTx(tx, [...controllerMachineIds]);
    for (const audience of controllerAudience.values()) {
        for (const accountId of audience) accountIds.add(accountId);
    }
    return [...accountIds].sort();
}

/** Read current preset or Pool topology and select eligible machines before entering Run admission's write transaction. */
export async function resolveAutomationPresetPoolSelections(params: Readonly<{
    accountId: string;
    startOrigin?: 'press';
    scheduled?: true;
    requests: readonly Readonly<{ automationId: string; requestKey: string;
        /** A just-authored Session birth has not inserted its Automation row yet. */
        executionRecipe?: AutomationStoredWorkflowDefinitionRecipeV2 }>[];
}> & MachineDaemonPresenceSource): Promise<ReadonlyMap<string, AutomationPresetPoolSelection>> {
    const requestKeys = new Map<string, (typeof params.requests)[number]>();
    for (const request of params.requests) {
        if (!requestKeys.has(request.automationId)) requestKeys.set(request.automationId, request);
    }
    const selected = new Map<string, AutomationPresetPoolSelection>();
    if (requestKeys.size === 0) return selected;
    const persistedIds = [...requestKeys].flatMap(([automationId, request]) => request.executionRecipe ? [] : [automationId]);
    const automations = (await Promise.all(portableQueryChunks({ values: persistedIds,
        bindingsPerValue: 1, fixedBindings: 1 }).map(ids => db.automation.findMany({
        where: { accountId: params.accountId, id: { in: [...ids] } },
        select: { id: true, templateCiphertext: true },
    })))).flat();
    const recipes = new Map(automations.flatMap(automation => {
        const parsed = parseAutomationStoredWorkflowDefinitionRecipeV2(automation.templateCiphertext);
        return parsed.kind === 'available' ? [[automation.id, parsed.recipe] as const] : [];
    }));
    if (![...requestKeys].some(([automationId, request]) => {
        const recipe = request.executionRecipe ?? recipes.get(automationId);
        return recipe !== undefined && choosesComputerAtAdmission(recipe);
    })) return selected;
    // Machine admission imports the Automation lifecycle. Defer this owner import
    // until preflight runs so Session birth can import the selector without a cycle.
    const [{ prepareManagedPresetPoolPlacement }, { resolveOwnedMachinePoolSessionComputers }] = await Promise.all([
        import('@/app/machines/managed/machinePresetPool'),
        import('@/app/machines/pools/machinePoolService'),
    ]);
    const presence = 'io' in params ? { io: params.io } : { readMachinePresence: params.readMachinePresence };
    const directSchedulePresets = new Map<string, Awaited<ReturnType<typeof prepareManagedPresetPoolPlacement>>>();
    const selectController = async ({ homeId, presetId }: Readonly<{ homeId: string; presetId: string }>,
        requestKey: string, shareDirectSchedulePreset = false): Promise<PresetControllerSelection | undefined> => {
        const key = JSON.stringify([homeId, presetId]);
        const prepare = () => prepareManagedPresetPoolPlacement({
            accountId: params.accountId, preset: { homeId, id: presetId }, ...presence,
        });
        // Keep placement in caller order. Only top-level direct schedules share
        // the routing read. A Pool's start-preset decision still starts fresh.
        if (shareDirectSchedulePreset && !directSchedulePresets.has(key)) {
            directSchedulePresets.set(key, await prepare());
        }
        const prepared = shareDirectSchedulePreset ? directSchedulePresets.get(key) : await prepare();
        if (!prepared) return undefined;
        const { poolId, revision } = prepared;
        const { value } = await prepared.select(requestKey);
        return value.kind === 'resolved' && value.managedPreset
            ? { kind: 'resolved', homeId, presetId, presetRevision: revision,
                poolId, controllerMachineId: value.machineId,
                controllerInstallationId: value.managedPreset.controller.installationId }
            : { kind: 'unavailable', homeId, presetId,
                code: value.kind === 'unavailable' ? value.code ?? 'controller_unavailable' : 'controller_unavailable' };
    };
    type PoolRequest = Readonly<{ automationId: string; requestKey: string; target: PoolIdentity }>;
    const poolRequests: PoolRequest[] = [];
    for (const [automationId, { executionRecipe, requestKey }] of requestKeys) {
        const recipe = executionRecipe ?? recipes.get(automationId);
        if (recipe?.poolTarget) poolRequests.push({ automationId, requestKey, target: recipe.poolTarget });
        else if (recipe?.presetTarget) {
            const controller = await selectController(recipe.presetTarget, requestKey, params.scheduled);
            if (controller) selected.set(automationId, controller);
        }
    }
    if (poolRequests.length === 0) return selected;
    const home = await readCurrentServerIdentityId(process.env);
    const groups = new Map<string, PoolRequest[]>();
    const unavailable = ({ homeId, poolId }: PoolIdentity, code: AutomationMachinePoolRefusalCode): AutomationMachinePoolSelection =>
        ({ kind: 'pool_unavailable', homeId, poolId, code });
    for (const request of poolRequests) {
        if (request.target.homeId !== home) {
            selected.set(request.automationId, unavailable(request.target, 'pool_no_available_machine'));
            continue;
        }
        const key = params.scheduled ? request.target.poolId : request.automationId;
        const group = groups.get(key);
        if (group) group.push(request);
        else groups.set(key, [request]);
    }
    if (groups.size === 0) return selected;
    const { encryptionMode } = await db.account.findUniqueOrThrow({ where: { id: params.accountId }, select: { encryptionMode: true } });
    for (const group of groups.values()) {
        const { target } = group[0]!;
        // Scheduled preflight only selects from this Account's own Pool. Encrypted Accounts
        // need a device to sign in a new computer, so preflight only uses their existing computers.
        const resolved = await resolveOwnedMachinePoolSessionComputers({ accountId: params.accountId,
            poolId: target.poolId, requestKeys: group.map(({ requestKey }) => requestKey),
            existingOnly: encryptionMode !== 'plain', waitForWorkflowComputers: params.startOrigin !== 'press', ...presence });
        for (const [index, { automationId, requestKey }] of group.entries()) {
            const value = resolved.ok ? resolved.value[index] : undefined;
            if (value?.kind === 'resolved') {
                selected.set(automationId, { kind: 'pool_computer', ...target, machineIds: [value.machineId] });
            } else if (value?.kind === 'waiting_for_capacity' && value.blockers.length > 0) {
                selected.set(automationId, { kind: 'pool_computer', ...target,
                    machineIds: value.blockers.map(({ machineId }) => machineId) });
            } else if (value?.kind === 'start_preset') {
                const presetId = value.preset.id;
                const controller = await selectController({ homeId: target.homeId, presetId }, requestKey);
                selected.set(automationId, { kind: 'pool_start', ...target, presetId, ...(controller ? { controller } : {}) });
            } else {
                const code = !resolved.ok && resolved.error.code === 'pool_not_found' ? 'pool_not_found'
                    : value?.kind === 'unavailable' && value.reason === 'maximum_reached' ? 'maximum_reached'
                    : (value?.kind === 'unavailable' ? value.code : undefined) ?? 'pool_no_available_machine';
                selected.set(automationId, unavailable(target, code));
            }
        }
    }
    return selected;
}
