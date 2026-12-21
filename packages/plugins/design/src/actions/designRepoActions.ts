import type { JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginActionDeclaration } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { z } from 'zod/v4';

import { createDesignImageAsset, DesignPickedImageV1Schema } from '../artifacts/designMediaImport.js';
import { DesignWorkV1Schema } from '../artifacts/designWorkV1.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { designActionJsonSchema, designArtifactRef, DesignPickedFileSourceV1Schema, openDesignWorkContent } from './designActions.js';
import {
    decodeDesignRepoActionMedia, DesignRepoActionMediaSchema, DesignRepoAddImageInputSchema, DesignRepoAddImageResultSchema,
    DesignRepoAssetChunkRequestSchema, DesignRepoAssetChunkResultSchema,
    DesignRepoAssetDemandSchema, DesignRepoCheckoutAddressSchema, DesignRepoListResultSchema, DesignRepoMarkupConfirmationSchema,
    DesignRepoReadResultSchema, DesignRepoRefSchema, DesignRepoSaveBasisSchema, DesignRepoSaveResultSchema,
    encodeDesignRepoActionMediaForEnvelope,
} from './designRepoContracts.js';
import {
    addDesignRepoMedia, admitDesignRepoCheckout, copyDesignWorkToRepo, listDesignRepoWorks, openDesignRepoWork, readDesignRepoAssetChunk, saveDesignRepoWork,
} from './designRepoWork.js';
import { designCheckoutAccess } from './designSourceActions.js';

export { admitDesignRepoCheckout } from './designRepoWork.js';

function daemonAction<Input extends z.core.$ZodType>(title: string, access: 'read' | 'write', input: Input,
    output: z.core.$ZodType, run: (input: z.output<Input>, context: PluginInvocationContext) => Promise<JsonValue>,
    operation?: PluginActionDeclaration['operation']) {
    return {
        title, execution: { target: 'daemon' }, scopes: ['global', 'session', 'machine'], surfaces: ['plugin'],
        dangerLevel: access === 'read' ? 'safe' : 'writesLocal', readOnly: access === 'read',
        hostAccess: [designCheckoutAccess.id], ...(operation ? { operation } : {}), inputSchema: designActionJsonSchema(input), resultSchema: designActionJsonSchema(output),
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
    assetChunk: DesignRepoAssetChunkRequestSchema.optional(), assetTransferClose: z.string().min(1).optional() });
const repoSaveFields = { ...repoWorkInput, before: DesignWorkV1Schema, title: z.string().optional(), repoSaveBasis: DesignRepoSaveBasisSchema,
    confirmUnsupportedMarkup: DesignRepoMarkupConfirmationSchema.optional() };
const saveInput = z.union([
    z.strictObject(repoSaveFields),
    z.strictObject({ ...repoSaveFields, source: DesignPickedFileSourceV1Schema, pickedImage: DesignPickedImageV1Schema }),
    DesignRepoAddImageInputSchema,
]);
const copyInput = z.union([
    z.strictObject({ ref: DesignRepoRefSchema, source: designArtifactRef, title: z.string().optional() }),
    z.strictObject({ ...repoWorkInput, title: z.string() }),
]);

function decodeMedia(input: z.infer<typeof DesignRepoActionMediaSchema>) {
    const { assets, fontFaces } = decodeDesignRepoActionMedia(input);
    return { assets: [...assets.values()], fontFaces };
}

export const designRepoActions = {
    [DESIGN_ACTION_IDS.repoRead]: { ...daemonAction('Read Design from checkout', 'read', readInput,
        z.union([DesignRepoReadResultSchema, DesignRepoAssetChunkResultSchema, z.strictObject({ closed: z.literal(true) })]),
        async ({ ref, assetChunk, assetTransferClose, ...options }, context): Promise<JsonValue> => {
            if (assetTransferClose) {
                await context.services.worktreeEnvironment?.closeTransfer?.({ id: assetTransferClose });
                return { closed: true };
            }
            if (assetChunk) {
                return readDesignRepoAssetChunk(context, assetChunk);
            }
            const checkout = await admitDesignRepoCheckout(context, ref, 'read');
            const { media, designSystemRef, mediaTransferPaths, ...opened } = await openDesignRepoWork(checkout, ref, options);
            const base = { ...opened, ...(designSystemRef ? { designSystemRef } : {}) };
            let transfer: { id: string; paths: Record<string, string> } | undefined;
            if (media?.assets.size) {
                if (!checkout.openReadTransfer || !context.services.worktreeEnvironment?.readTransfer || !context.services.worktreeEnvironment.closeTransfer) {
                    throw new PluginError({ code: 'source_unavailable', message: 'This Machine does not support finite repository media transfers.' });
                }
                const issued = await checkout.openReadTransfer({ paths: Object.values(mediaTransferPaths) });
                transfer = { id: issued.id, paths: mediaTransferPaths };
            }
            const encoded = media && encodeDesignRepoActionMediaForEnvelope(base, {
                assets: media.assets.values(), fontFaces: media.fontFaces, ...(transfer ? { transfer } : {}),
            });
            return {
                ...base,
                ...(encoded ? { media: encoded } : {}),
            };
        }), returnsContent: 'files' },
    [DESIGN_ACTION_IDS.repoSave]: daemonAction('Save Design to checkout', 'write', saveInput,
        z.union([DesignRepoSaveResultSchema, DesignRepoAddImageResultSchema]),
        async (value, context) => {
            const checkout = await admitDesignRepoCheckout(context, value.ref, 'write');
            if ('image' in value) {
                return addDesignRepoMedia(checkout, value.ref, value.repoSaveBasis,
                    async () => decodeMedia(value.image), { verifyAllObserved: false });
            }
            const { media: encoded, ...basis } = value;
            const media = encoded ? decodeMedia(encoded) : undefined;
            if ('source' in basis) {
                const { source, pickedImage, ...input } = basis;
                const receive = context.services.fs.receiveUpload;
                if (!receive) throw new PluginError({ code: 'filesystem_transfer_custody_required' });
                const bytes = await receive(source);
                const asset = createDesignImageAsset(pickedImage.mime, bytes, pickedImage.svgMode);
                if (!input.work.assets.includes(asset.assetId)) throw new PluginError({ code: 'design_invalid_edit' });
                return saveDesignRepoWork(checkout, { ...input, media: { assets: [...(media?.assets ?? []), asset], fontFaces: media?.fontFaces ?? [] } });
            }
            return saveDesignRepoWork(checkout, { ...basis, ...(media ? { media } : {}) });
        }, { version: 1, visibility: 'activity', progress: 'indeterminate', presentation: { onStart: 'current' } }),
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
    [DESIGN_ACTION_IDS.repoList]: { ...daemonAction('List Designs in checkout', 'read', DesignRepoCheckoutAddressSchema, DesignRepoListResultSchema,
        async (address, context) => ({ works: await listDesignRepoWorks(await admitDesignRepoCheckout(context, address, 'read'), address) })),
        returnsContent: 'none' },
} satisfies Record<string, PluginActionDeclaration>;
