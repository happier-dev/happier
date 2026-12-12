import type { JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginActionDeclaration } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { z } from 'zod/v4';

import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { designActionJsonSchema, designArtifactRef, openDesignWorkContent } from './designActions.js';
import {
    decodeDesignRepoActionMedia, DesignRepoActionMediaSchema, DesignRepoAssetChunkRequestSchema, DesignRepoAssetChunkResultSchema,
    DesignRepoAssetDemandSchema, DesignRepoCheckoutAddressSchema, DesignRepoListResultSchema, DesignRepoMarkupConfirmationSchema,
    DesignRepoReadResultSchema, DesignRepoRefSchema, DesignRepoSaveBasisSchema, DesignRepoSaveResultSchema,
    encodeDesignRepoActionMediaForEnvelope,
} from './designRepoContracts.js';
import {
    admitDesignRepoCheckout, copyDesignWorkToRepo, listDesignRepoWorks, openDesignRepoWork, readDesignRepoAssetChunk, saveDesignRepoWork,
} from './designRepoWork.js';
import { designCheckoutAccess } from './designSourceActions.js';

export { admitDesignRepoCheckout } from './designRepoWork.js';

function daemonAction<Input extends z.core.$ZodType>(title: string, access: 'read' | 'write', input: Input,
    output: z.core.$ZodType, run: (input: z.output<Input>, context: PluginInvocationContext) => Promise<JsonValue>) {
    return {
        title, execution: { target: 'daemon' }, scopes: ['global', 'session', 'machine'], surfaces: ['plugin'],
        dangerLevel: access === 'read' ? 'safe' : 'writesLocal', readOnly: access === 'read',
        hostAccess: [designCheckoutAccess.id], inputSchema: designActionJsonSchema(input), resultSchema: designActionJsonSchema(output),
        run(value: JsonValue, context: PluginInvocationContext) {
            const parsed = z.safeParse(input, value);
            if (!parsed.success) throw new PluginError({ code: 'design_invalid_edit', message: 'Select a valid repo Design Work and save basis.' });
            return run(parsed.data, context);
        },
    } as const satisfies PluginActionDeclaration & { run(value: JsonValue, context: PluginInvocationContext): Promise<JsonValue> };
}

const repoWorkInput = { ref: DesignRepoRefSchema, work: DesignWorkV1Schema, media: DesignRepoActionMediaSchema.optional() };
const readInput = z.strictObject({ ref: DesignRepoRefSchema, includeAssets: DesignRepoAssetDemandSchema.optional(),
    includeAssetMimes: z.literal(true).optional(),
    repoSaveBasis: DesignRepoSaveBasisSchema.optional(), verifyAllObserved: z.boolean().optional(),
    assetChunk: DesignRepoAssetChunkRequestSchema.optional() });
const saveInput = z.strictObject({
    ...repoWorkInput, before: DesignWorkV1Schema, title: z.string().optional(), repoSaveBasis: DesignRepoSaveBasisSchema,
    confirmUnsupportedMarkup: DesignRepoMarkupConfirmationSchema.optional(),
});
const copyInput = z.union([
    z.strictObject({ ref: DesignRepoRefSchema, source: designArtifactRef, title: z.string().optional() }),
    z.strictObject({ ...repoWorkInput, title: z.string() }),
]);

function decodeMedia(input: z.infer<typeof DesignRepoActionMediaSchema>) {
    const { assets, fontFaces } = decodeDesignRepoActionMedia(input);
    return { assets: [...assets.values()], fontFaces };
}

export const designRepoActions = {
    [DESIGN_ACTION_IDS.repoRead]: daemonAction('Read Design from checkout', 'read', readInput,
        z.union([DesignRepoReadResultSchema, DesignRepoAssetChunkResultSchema]),
        async ({ ref, assetChunk, ...options }, context) => {
            const checkout = await admitDesignRepoCheckout(context, ref, 'read');
            if (assetChunk) {
                return readDesignRepoAssetChunk(checkout, ref, assetChunk);
            }
            const { media, designSystemRef, ...opened } = await openDesignRepoWork(checkout, ref, options);
            const base = { ...opened, ...(designSystemRef ? { designSystemRef } : {}) };
            return {
                ...base,
                ...(media ? { media: encodeDesignRepoActionMediaForEnvelope(base, { assets: media.assets.values(), fontFaces: media.fontFaces }) } : {}),
            };
        }),
    [DESIGN_ACTION_IDS.repoSave]: daemonAction('Save Design to checkout', 'write', saveInput, DesignRepoSaveResultSchema,
        async ({ media, ...input }, context) => {
            const checkout = await admitDesignRepoCheckout(context, input.ref, 'write');
            return saveDesignRepoWork(checkout, { ...input, ...(media ? { media: decodeMedia(media) } : {}) });
        }),
    [DESIGN_ACTION_IDS.repoCreate]: daemonAction('Create Design in checkout', 'write', copyInput, DesignRepoSaveResultSchema,
        async (input, context) => {
            const checkout = await admitDesignRepoCheckout(context, input.ref, 'write');
            if ('source' in input) {
                const { artifact, work, media } = await openDesignWorkContent(context, input.source.artifactId, undefined, input.source.serverId);
                const title = input.title ?? (typeof artifact.header.title === 'string' ? artifact.header.title : 'Design Work');
                const { designSystem, ...portableWork } = work;
                return copyDesignWorkToRepo(checkout, { ref: input.ref, title, work: portableWork,
                    ...(media ? { media: { assets: [...media.assets.values()], fontFaces: media.fontFaces } } : {}) });
            }
            const { media, ...work } = input;
            return copyDesignWorkToRepo(checkout, { ...work, ...(media ? { media: decodeMedia(media) } : {}) });
        }),
    [DESIGN_ACTION_IDS.repoList]: daemonAction('List Designs in checkout', 'read', DesignRepoCheckoutAddressSchema, DesignRepoListResultSchema,
        async (address, context) => ({ works: await listDesignRepoWorks(await admitDesignRepoCheckout(context, address, 'read'), address) })),
};
