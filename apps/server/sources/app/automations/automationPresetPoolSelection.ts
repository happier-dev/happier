import { parseAutomationStoredWorkflowDefinitionRecipeV2,
    type AutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import type { MachineDaemonPresenceSource } from '@/app/machines/machineDaemonPresence';
import { db } from '@/storage/db';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { Fastify } from '@/app/api/types';
import type { ManagedMachineError } from '@/app/machines/managed/managedRows';

export type AutomationPresetPoolSelection = Readonly<{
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

/** Read current preset topology and select a live Pool controller before entering Run admission's write transaction. */
export async function resolveAutomationPresetPoolSelections(params: Readonly<{
    accountId: string;
    requests: readonly Readonly<{ automationId: string; requestKey: string;
        /** A just-authored Session birth has not inserted its Automation row yet. */
        executionRecipe?: AutomationStoredWorkflowDefinitionRecipeV2 }>[];
    forwardRpcForUser: Fastify['forwardRpcForUser'];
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
    if (![...requestKeys].some(([automationId, request]) =>
        (request.executionRecipe ?? recipes.get(automationId))?.presetTarget !== undefined)) return selected;
    // Machine admission imports the Automation lifecycle. Defer this owner import
    // until preflight runs so Session birth can import the selector without a cycle.
    const [{ getMachinePreset }, { resolveManagedPresetPool }] = await Promise.all([
        import('@/app/machines/managed/machinePresetService'),
        import('@/app/machines/managed/machinePresetPool'),
    ]);
    for (const [automationId, request] of requestKeys) {
        const recipe = request.executionRecipe ?? recipes.get(automationId);
        if (!recipe?.presetTarget) continue;
        const { homeId, presetId } = recipe.presetTarget;
        const found = await getMachinePreset({ accountId: params.accountId, input: { homeId, id: presetId } });
        if (found.kind !== 'found' || !found.preset.controllerPoolId) continue;
        const poolId = found.preset.controllerPoolId;
        const resolved = await resolveManagedPresetPool({ accountId: params.accountId,
            input: { purpose: 'managed-preset', poolId, requestKey: request.requestKey,
                preset: { homeId, id: presetId, revision: found.preset.revision } },
            ...('io' in params ? { io: params.io } : { readMachinePresence: params.readMachinePresence }),
            forwardRpcForUser: params.forwardRpcForUser });
        const value = resolved.value;
        selected.set(automationId, value.kind === 'resolved' && value.managedPreset
            ? { kind: 'resolved', homeId, presetId, presetRevision: found.preset.revision,
                poolId, controllerMachineId: value.machineId,
                controllerInstallationId: value.managedPreset.controller.installationId }
            : { kind: 'unavailable', homeId, presetId,
                code: value.kind === 'unavailable' ? value.code ?? 'controller_unavailable' : 'controller_unavailable' });
    }
    return selected;
}
