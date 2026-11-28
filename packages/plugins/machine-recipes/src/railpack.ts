import { RAILPACK_RECIPE_REF_V1, type MachineRecipeV1 } from '@happier-dev/plugin-sdk';

export const railpack: Omit<MachineRecipeV1, 'id'> = {
    revision: RAILPACK_RECIPE_REF_V1.revision,
    title: 'Railpack',
    icon: 'desktop',
    description: 'Prepare builds from repositories on a Linux Docker builder.',
    software: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    steps: [{
        id: 'install-railpack',
        kind: 'railpackArchive',
        version: RAILPACK_RECIPE_REF_V1.revision,
        review: {
            title: `Install Railpack ${RAILPACK_RECIPE_REF_V1.revision}`,
            description: 'Download the checksum-pinned Railpack release for this Linux builder and install it for the Machine.',
        },
    }],
};
