import { CLOUDFLARED_RECIPE_REF_V1, type MachineRecipeV1 } from '@happier-dev/plugin-sdk';

export const cloudflared: Omit<MachineRecipeV1, 'id'> = {
    revision: CLOUDFLARED_RECIPE_REF_V1.revision,
    title: 'Cloudflare Quick Tunnel',
    icon: 'globe',
    description: { key: 'bundledPlugins.machineRecipes.recipes.cloudflared.description', fallback: 'Create temporary public test URLs for services running on this Machine.' },
    software: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    steps: [{
        id: 'install-cloudflared',
        kind: 'cloudflaredArchive',
        version: 'latest',
        review: {
            title: 'Install the stable cloudflared release',
            description: 'Install the verified native Cloudflare connector for the Happier daemon user.',
        },
    }],
};
