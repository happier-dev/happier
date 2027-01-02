import type { JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { PluginActionDeclaration } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { z } from 'zod';

import { createDesignImageAsset, decodeDesignImageAsset, DesignPickedImageV1Schema, DesignUploadedImageV1Schema } from '../artifacts/designMediaImport.js';
import { designPackageAssetIdFromSha256 } from '../artifacts/designPackageV1.js';
import { DesignWorkV1Schema, type DesignWorkV1 } from '../artifacts/designWorkV1.js';
import { projectDesignBreakpoints } from '../artifacts/designSystemV1.js';
import { applyDesignParameters, DesignParameterBatchInputSchema } from '../artifacts/designParameters.js';
import { designWorkWithEffectiveTokens, editDesignWithLinkedTokens, resolveDesignRenderScene } from '../render/resolveDesignRenderScene.js';
import { designViewports } from '../ui/editor/designWorkProjection.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { createDesignBulkRows, designAccountStorageAccess, designActionJsonSchema, designArtifactRef, designArtifactRevision, DesignPickedFileSourceV1Schema, openDesignWorkContent, readWorkBaseWidths, readWorkBreakpoints } from './designActions.js';
import {
    decodeDesignRepoActionMedia, DesignRepoActionMediaSchema, DesignRepoAddImageInputSchema, DesignRepoAddImageResultSchema,
    DesignReadRenderTargetSchema, DesignRepoAssetChunkRequestSchema, DesignRepoAssetChunkResultSchema,
    DesignRepoAssetDemandSchema, DesignRepoCheckoutAddressSchema, DesignRepoListResultSchema, DesignRepoMarkupConfirmationSchema,
    DesignRepoFrameEditInputSchema, DesignRepoFrameEditResultSchema, DesignRepoPagesInputSchema, DesignRepoPagesResultSchema,
    DESIGN_REPO_DIRECTORY, DESIGN_REPO_MANIFEST, DesignRepoBulkCreatedSchema, DesignRepoReadResultSchema, DesignRepoRefSchema, DesignRepoSaveBasisSchema, DesignRepoSaveResultSchema,
    DesignRepoWorkReadResultSchema, encodeDesignRepoActionMediaForEnvelope, fitDesignRepoActionMediaForEnvelope,
} from './designRepoContracts.js';
import { DesignPreferencesSchema } from './designWorkBreakpoints.js';
import {
    addDesignRepoMedia, admitDesignRepoCheckout, copyDesignWorkToRepo, editDesignRepoFrame, listDesignRepoWorks, openDesignRepoWork, readDesignRepoAssetChunk, saveDesignRepoWork, updateDesignRepoPages,
} from './designRepoWork.js';
import { designCheckoutAccess } from './designSourceActions.js';

export { admitDesignRepoCheckout } from './designRepoWork.js';

function daemonAction<Input extends z.core.$ZodType>(title: PluginActionDeclaration['title'], access: 'read' | 'write', input: Input,
    output: z.core.$ZodType, run: (input: z.output<Input>, context: PluginInvocationContext) => Promise<JsonValue>,
    operation?: PluginActionDeclaration['operation']) {
    return {
        title, execution: { target: 'daemon' }, scopes: ['global', 'session', 'machine'], surfaces: ['plugin'],
        dangerLevel: access === 'read' ? 'safe' : 'writesLocal', readOnly: access === 'read',
        // Their own edit in the Studio saves by itself, as a Home design does; a question would interrupt every stroke.
        ...(access === 'write' ? { confirmationWhen: { presentUserUi: false } } : {}),
        hostAccess: [designCheckoutAccess.id], ...(operation ? { operation } : {}), inputSchema: designActionJsonSchema(input), resultSchema: designActionJsonSchema(output),
        run(value: JsonValue, context: PluginInvocationContext) {
            const parsed = z.safeParse(input, value);
            if (!parsed.success) throw new PluginError({ code: 'design_invalid_edit', message: 'Select a valid repo Design Work and save basis.' });
            return run(parsed.data, context);
        },
    } as const satisfies PluginActionDeclaration & { run(value: JsonValue, context: PluginInvocationContext): Promise<JsonValue> };
}

const repoWorkInput = { ref: DesignRepoRefSchema, work: DesignWorkV1Schema, media: DesignRepoActionMediaSchema.optional() };
const workReadPreferences = DesignPreferencesSchema.pick({ breakpoints: true, alwaysIncludePersonalBreakpoints: true }).optional();
function repoBreakpointProjection(work: DesignWorkV1, prefs: z.infer<typeof workReadPreferences>) {
    return projectDesignBreakpoints({ work: work.breakpoints, account: prefs?.breakpoints,
        alwaysIncludePersonal: prefs?.alwaysIncludePersonalBreakpoints });
}

const readInput = z.strictObject({ ref: DesignRepoRefSchema, includeAssets: DesignRepoAssetDemandSchema.optional(),
    includeAssetMimes: z.literal(true).optional(),
    repoSaveBasis: DesignRepoSaveBasisSchema.optional(), verifyAllObserved: z.boolean().optional(),
    requireSceneBasis: z.literal(true).optional(), linkedTokens: z.literal(true).optional(),
    workReadPreferences, renderTarget: DesignReadRenderTargetSchema.optional(),
    assetChunk: DesignRepoAssetChunkRequestSchema.optional(), assetTransferClose: z.string().min(1).optional() });
const repoSaveFields = { ...repoWorkInput, before: DesignWorkV1Schema, title: z.string().optional(), repoSaveBasis: DesignRepoSaveBasisSchema,
    linkedTokens: z.literal(true).optional(), preserveTokenBindings: z.literal(true).optional(),
    repoTokenModes: DesignRepoReadResultSchema.shape.repoTokenModes,
    confirmUnsupportedMarkup: DesignRepoMarkupConfirmationSchema.optional() };
const saveInput = z.union([
    z.strictObject(repoSaveFields),
    DesignRepoPagesInputSchema,
    DesignRepoAddImageInputSchema,
    DesignRepoFrameEditInputSchema.extend({ image: DesignUploadedImageV1Schema.optional() }),
    DesignRepoFrameEditInputSchema.extend({ source: DesignPickedFileSourceV1Schema, pickedImage: DesignPickedImageV1Schema }),
]);
const copyInput = z.union([
    z.strictObject({ ref: DesignRepoRefSchema, source: designArtifactRef, revision: designArtifactRevision.optional(), title: z.string().optional() }),
    z.strictObject({ ...repoWorkInput, title: z.string() }),
    z.strictObject({ ref: DesignRepoRefSchema, repoSaveBasis: DesignRepoSaveBasisSchema, title: z.string().min(1),
        bulk: DesignParameterBatchInputSchema, workReadPreferences }),
]);

function decodeMedia(input: z.infer<typeof DesignRepoActionMediaSchema>) {
    const { assets, fontFaces } = decodeDesignRepoActionMedia(input);
    return { assets: [...assets.values()], fontFaces };
}

export const designRepoActions = {
    [DESIGN_ACTION_IDS.repoRead]: { ...daemonAction('Read Design from checkout', 'read', readInput,
        z.union([DesignRepoReadResultSchema, DesignRepoWorkReadResultSchema, DesignRepoAssetChunkResultSchema, z.strictObject({ closed: z.literal(true) })]),
        async ({ ref, assetChunk, assetTransferClose, workReadPreferences, renderTarget: requested, ...options }, context): Promise<JsonValue> => {
            if (assetTransferClose) {
                await context.services.worktreeEnvironment?.closeTransfer?.({ id: assetTransferClose });
                return { closed: true };
            }
            if (assetChunk) {
                return readDesignRepoAssetChunk(context, assetChunk);
            }
            if (typeof options.includeAssets === 'object' && (requested || options.repoSaveBasis)) {
                throw new PluginError({ code: 'design_invalid_edit' });
            }
            const checkout = await admitDesignRepoCheckout(context, ref, 'read');
            // A render target pins the scene's assets even when the caller only wants the Work and address.
            const { media, designSystemRef, mediaTransferPaths, ...opened } = await openDesignRepoWork(checkout, ref,
                requested && !options.includeAssets ? { ...options, includeAssets: 'scene' } : options);
            const breakpointProjection = (workReadPreferences || requested) && repoBreakpointProjection(opened.work, workReadPreferences);
            const renderTarget = requested && (() => {
                const frame = Object.hasOwn(opened.work.frames, requested.frameId) ? opened.work.frames[requested.frameId] : undefined;
                if (!frame) throw new PluginError({ code: 'design_frame_not_found', message: 'The selected frame is unavailable.' });
                const scene = resolveDesignRenderScene(opened.work, frame, breakpointProjection, opened.repoTokenModes);
                if (!scene.ok) throw new PluginError({ code: scene.code, message: 'The selected frame cannot be rendered.' });
                return { ref, repoSaveBasis: opened.repoSaveBasis, frameId: frame.frameId, frameRevision: frame.frameRevision,
                    viewportId: scene.viewportId, modeId: scene.modeId };
            })();
            // Size the same response the viewer receives, including its exact breakpoint projection.
            const base = { ...opened, ...(renderTarget ? { renderTarget } : {}), ...(designSystemRef ? { designSystemRef } : {}), ...(breakpointProjection ? {
                header: { kind: opened.work.kind, title: opened.title },
                breakpoints: [...new Set([...breakpointProjection.breakpoints, ...breakpointProjection.personalBreakpoints])],
                breakpointProjection: { breakpoints: [...breakpointProjection.breakpoints], personalBreakpoints: [...breakpointProjection.personalBreakpoints] },
            } : {}) };
            if (!media || (requested && !options.includeAssets)) return base;
            const encoded = encodeDesignRepoActionMediaForEnvelope(base, { assets: media.assets.values(), fontFaces: media.fontFaces });
            if (encoded.assets.every(asset => 'base64' in asset)) return { ...base, media: encoded };

            if (!checkout.openReadTransfer || !context.services.worktreeEnvironment?.readTransfer || !context.services.worktreeEnvironment.closeTransfer) {
                throw new PluginError({ code: 'source_unavailable', message: 'This Machine does not support finite repository media transfers.' });
            }
            const issued = await checkout.openReadTransfer({ paths: Object.values(mediaTransferPaths) });
            const transfer = { id: issued.id, paths: mediaTransferPaths };
            return { ...base, media: fitDesignRepoActionMediaForEnvelope(base, { ...encoded, transfer }) };
        }), returnsContent: 'files' },
    [DESIGN_ACTION_IDS.repoSave]: { ...daemonAction('Save Design to checkout', 'write', saveInput,
        z.union([DesignRepoSaveResultSchema, DesignRepoAddImageResultSchema, DesignRepoFrameEditResultSchema, DesignRepoPagesResultSchema]),
        async (value, context) => {
            const checkout = await admitDesignRepoCheckout(context, value.ref, 'write');
            if ('pages' in value) return updateDesignRepoPages(checkout, value);
            if ('edit' in value) {
                const readBreakpoints = (work: DesignWorkV1) => readWorkBreakpoints(context, '', { artifact: {}, work });
                if ('source' in value) {
                    const { source, pickedImage, ...input } = value;
                    return editDesignRepoFrame(checkout, input, readBreakpoints, {
                        assetId: designPackageAssetIdFromSha256(pickedImage.mime, source.sha256),
                        acquire: async () => {
                            const receive = context.services.fs.receiveUpload;
                            if (!receive) throw new PluginError({ code: 'filesystem_transfer_custody_required' });
                            return createDesignImageAsset(pickedImage.mime, await receive(source), pickedImage.svgMode);
                        },
                    });
                }
                const { image, ...input } = value;
                const asset = image && decodeDesignImageAsset(image);
                return editDesignRepoFrame(checkout, input, readBreakpoints, asset && { assetId: asset.assetId, acquire: async () => asset });
            }
            if ('image' in value) {
                return addDesignRepoMedia(checkout, value.ref, value.repoSaveBasis,
                    async () => decodeMedia(value.image), { verifyAllObserved: false });
            }
            const { media: encoded, ...basis } = value;
            const media = encoded ? decodeMedia(encoded) : undefined;
            return saveDesignRepoWork(checkout, { ...basis, ...(media ? { media } : {}) });
        }, { version: 1, visibility: 'activity', progress: 'indeterminate', presentation: { onStart: 'current' } }),
        hostAccess: [designCheckoutAccess.id, designAccountStorageAccess.id] },
    [DESIGN_ACTION_IDS.repoCreate]: daemonAction('Create Design in checkout', 'write', copyInput,
        z.union([DesignRepoSaveResultSchema, DesignRepoBulkCreatedSchema]), async (input, context) => {
            const checkout = await admitDesignRepoCheckout(context, input.ref, 'write');
            if ('bulk' in input) {
                const { work, media, repoTokenModes, designSystemRef, repoSaveBasis } =
                    await openDesignRepoWork(checkout, input.ref, { repoSaveBasis: input.repoSaveBasis });
                const viewportId = input.bulk.viewportId;
                const viewports = viewportId !== undefined && !work.viewports.some(viewport => viewport.id === viewportId)
                    ? designViewports(work, repoBreakpointProjection(work, input.workReadPreferences)) : undefined;
                const rows = applyDesignParameters(designWorkWithEffectiveTokens(work, repoTokenModes), media, input.bulk, media?.assets, viewports);
                const create = async (row: typeof rows[number], title: string) => {
                    const ref = { ...input.ref, path: `${DESIGN_REPO_DIRECTORY}/${globalThis.crypto.randomUUID()}/${DESIGN_REPO_MANIFEST}` };
                    const saved = await copyDesignWorkToRepo(checkout, { ref, title,
                        sourceSystem: { ref: designSystemRef, files: repoSaveBasis.systemFiles },
                        work: editDesignWithLinkedTokens(work, repoTokenModes, () => row).work,
                        ...(row.media ? { media: { assets: [...row.media.assets.values()], fontFaces: row.media.fontFaces } } : {}) })
                        .catch((error: unknown) => {
                            // The manifest is written last. A refused write has not published the Design.
                            if (error instanceof PluginError) throw new PluginError({ ...error.data, effectAttempted: false });
                            throw error;
                        });
                    return { pin: { ref, repoSaveBasis: saved.repoSaveBasis }, frames: row.frames.map(frame => ({
                        ...frame, frameRevision: saved.frameRevisions[frame.frameId] ?? frame.frameRevision,
                    })) };
                };
                if (input.bulk.output === 'per-row') return createDesignBulkRows(rows, input.title, create);
                const { pin, frames } = await create(rows[0]!, input.title);
                const outcomes = input.bulk.destination === 'copy' && input.bulk.rows.length === 1
                    ? [{ ...pin, title: input.title, rowIndex: 0, status: 'created' as const }] : [];
                return { works: [{ ...pin, title: input.title, frames }], outcomes };
            }
            if ('source' in input) {
                const opened = await openDesignWorkContent(context, input.source.artifactId, undefined, input.source.serverId, input.revision);
                const { artifact, work, media } = opened;
                const breakpoints = await readWorkBaseWidths(context, input.source.serverId, opened);
                const title = input.title ?? (typeof artifact.header.title === 'string' ? artifact.header.title : 'Design Work');
                const { designSystem, ...portableWork } = work;
                return copyDesignWorkToRepo(checkout, { ref: input.ref, title,
                    work: breakpoints === undefined ? portableWork : { ...portableWork, breakpoints: [...breakpoints] },
                    ...(media ? { media: { assets: [...media.assets.values()], fontFaces: media.fontFaces } } : {}) });
            }
            const { media, ...work } = input;
            return copyDesignWorkToRepo(checkout, { ...work, ...(media ? { media: decodeMedia(media) } : {}) });
        }),
    [DESIGN_ACTION_IDS.repoList]: { ...daemonAction('List Designs in checkout', 'read', DesignRepoCheckoutAddressSchema, DesignRepoListResultSchema,
        async (address, context) => ({ works: await listDesignRepoWorks(await admitDesignRepoCheckout(context, address, 'read'), address) })),
        returnsContent: 'none' },
} satisfies Record<string, PluginActionDeclaration>;
