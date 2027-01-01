import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { buildPluginProjectionFamilyV2, definePluginProjectionFamilyV2, type PluginProjectionFamilyContextV2 } from '@/plugins/projection/families';
import type { PluginProjectionBrandAssetV2, PluginProjectionInstalledPackageV2 } from '@happier-dev/protocol';
import { projectPluginContributionSource } from './projection/sourceMetadata';

function selectMachineRecipes({ registry, machineRecipeRefs }: PluginProjectionFamilyContextV2) {
    const entries = registry.machineRecipes ?? [];
    if (machineRecipeRefs === undefined) return entries;
    if (machineRecipeRefs.length === 0) return [];
    return entries.filter(entry => entry.pluginVersion && machineRecipeRefs.some(ref => (
        ref.pluginId === entry.pluginId && ref.recipeId === entry.identity.localId
        && ref.revision === entry.definition.revision
    )));
}

function defineMachineRecipesProjection(selected?: ReturnType<typeof selectMachineRecipes>) {
    return definePluginProjectionFamilyV2({
        family: 'machineRecipes',
        project: (context) => {
            const { registry, pluginExecutionOriginsByPluginId, readPluginBrandAsset } = context;
            const metadataByPluginId = new Map<string, Pick<PluginProjectionInstalledPackageV2, 'source' | 'brand'>>();
            const entriesById = Object.fromEntries((selected ?? selectMachineRecipes(context)).flatMap(entry => {
                if (!entry.pluginVersion) return [];
                const key = buildQualifiedPluginContributionKey(entry.identity);
                let metadata = metadataByPluginId.get(entry.pluginId);
                if (!metadata) {
                    const declaration = registry.pluginDeclarations?.find(candidate => candidate.pluginId === entry.pluginId);
                    const source = projectPluginContributionSource({ pluginId: entry.pluginId, sourceKind: entry.source.kind,
                        manifestPath: entry.manifestPath, sourceSpec: declaration?.sourceSpec });
                    const brand = readPluginBrandAsset?.(entry.pluginId);
                    metadata = { source, ...(brand ? { brand } : {}) };
                    metadataByPluginId.set(entry.pluginId, metadata);
                }
                const origin = pluginExecutionOriginsByPluginId?.[entry.pluginId];
                return [[key, Object.freeze({ id: key, pluginId: entry.pluginId,
                    pluginVersion: entry.pluginVersion, ...metadata, definition: entry.definition,
                    ...(origin ? { executionOrigin: origin } : {}) })]];
            }));
            return { family: 'machineRecipes', entriesById: Object.freeze(entriesById) };
        },
    });
}

/** Cold immutable setup data follows its supplying occurrence's normal retirement. */
export const machineRecipesProjectionFamily = defineMachineRecipesProjection();

export async function buildRuntimeMachineRecipesProjection(input: Readonly<{
    registry: PluginProjectionFamilyContextV2['registry'];
    generation: number;
    machineRecipeRefs?: PluginProjectionFamilyContextV2['machineRecipeRefs'];
    readPluginBrandAsset: (pluginId: string) => Promise<PluginProjectionBrandAssetV2 | undefined> | undefined;
}>) {
    const { registry, generation, machineRecipeRefs, readPluginBrandAsset } = input;
    const machineRecipes = selectMachineRecipes({ registry, generation, machineRecipeRefs });
    const pluginIds = new Set(machineRecipes.filter(entry => entry.pluginVersion).map(entry => entry.pluginId));
    const brands = new Map<string, PluginProjectionBrandAssetV2>();
    for (const pluginId of pluginIds) {
        const brand = await readPluginBrandAsset(pluginId);
        if (brand) brands.set(pluginId, brand);
    }
    return buildPluginProjectionFamilyV2({
        registry: input.registry,
        generation: input.generation,
        readPluginBrandAsset: pluginId => brands.get(pluginId),
    }, defineMachineRecipesProjection(machineRecipes));
}

export const machineSetupPresetsProjectionFamily = definePluginProjectionFamilyV2({
    family: 'machineSetupPresets',
    project: ({ registry, pluginExecutionOriginsByPluginId }) => ({
        family: 'machineSetupPresets',
        entriesById: Object.freeze(Object.fromEntries((registry.machineSetupPresets ?? []).flatMap(entry => {
            if (!entry.pluginVersion) return [];
            const key = buildQualifiedPluginContributionKey(entry.identity);
            const origin = pluginExecutionOriginsByPluginId?.[entry.pluginId];
            return [[key, Object.freeze({ id: key, pluginId: entry.pluginId,
                pluginVersion: entry.pluginVersion, definition: entry.definition,
                ...(origin ? { executionOrigin: origin } : {}) })]];
        }))),
    }),
});
