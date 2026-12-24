import { RAILPACK_RECIPE_REF_V1, type MachineRecipeV1 } from '@happier-dev/plugin-sdk';

export const railpack: Omit<MachineRecipeV1, 'id'> = {
    revision: RAILPACK_RECIPE_REF_V1.revision,
    title: 'Railpack',
    icon: 'desktop',
    description: { key: 'bundledPlugins.machineRecipes.recipes.railpack.description', fallback: 'Prepare builds from repositories on a Linux Docker builder.' },
    software: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    steps: [{
        id: 'install-railpack',
        kind: 'railpackArchive',
        version: 'latest',
        review: {
            title: { key: 'bundledPlugins.machineRecipes.text.installRailpack', fallback: 'Install Railpack' },
            description: { key: 'bundledPlugins.machineRecipes.text.downloadTheLatestStableRailpackReleaseFor', fallback: 'Download the latest stable Railpack release for this Linux builder and install it for the Machine.' },
        },
    }],
};
