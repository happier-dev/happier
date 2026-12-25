import { z } from 'zod/v4';
import type { JsonValue, PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';

import { designId } from '../artifacts/designMarkup.js';
import { createDesignPackageAssetV1, encodeDesignPackageV1, prepareDesignWorkMedia } from '../artifacts/designPackageV1.js';
import { prepareDesignWorkAssetReplacement } from '../artifacts/designWorkV1.js';
import { DESIGN_ACTION_IDS } from './designActionIds.js';
import { conflict, designActionJsonSchema, designArtifactRef, designArtifactRevision, openDesignWorkContent, saveDesignPackageContent } from './designActions.js';

const inputSchema = z.strictObject({
    ref: designArtifactRef,
    expectedRevision: designArtifactRevision,
    frameId: designId,
    nodeId: designId,
    model: z.string().trim().min(1).optional(),
});

export const designBackgroundRemovalActions = {
    [DESIGN_ACTION_IDS.assetsRemoveBackground]: {
        title: { key: 'plugins.design.actions.assets.remove-background', fallback: 'Remove image background' },
        execution: { target: 'daemon' },
        cli: { path: ['design', 'assets', 'remove-background'] },
        scopes: ['global', 'session'],
        surfaces: ['ui', 'cli', 'mcp', 'agent', 'plugin'],
        // The picture changes in the person's own design and Undo brings it back: their press on Remove background is the answer.
        dangerLevel: 'writesLocal',
        confirmation: { title: { key: 'plugins.design.text.removeImageBackgroundQuestion', fallback: 'Remove image background?' }, body: { key: 'plugins.design.text.saveTheCutoutInThisDesignWork', fallback: 'Save the cutout in this Design Work.' }, confirmLabel: { key: 'plugins.design.text.removeBackground', fallback: 'Remove background' } },
        confirmationWhen: { presentUserUi: false },
        operation: { version: 1, cancellation: 'supported', visibility: 'activity', progress: 'reported', presentation: { onStart: 'current' } },
        inputSchema: designActionJsonSchema(inputSchema),
        async run(value: JsonValue, context: PluginInvocationContext) {
            const { ref, expectedRevision, frameId, nodeId, model } = inputSchema.parse(value);
            const { localInference } = context.services;
            if (!localInference) {
                throw new PluginError({ code: 'local_inference_unavailable', message: 'Local inference is unavailable on this Machine.' });
            }
            const { artifact, work, media } = await openDesignWorkContent(context, ref.artifactId, undefined, ref.serverId);
            if (!pluginJsonValuesEqual(artifact.revision, expectedRevision)) conflict(expectedRevision, artifact.revision);
            if (artifact.access !== 'edit' && artifact.access !== 'owner') {
                throw new PluginError({ code: 'forbidden', message: 'You do not have edit access to this Design Work.' });
            }
            const node = work.frames[frameId]?.layerTree.nodes[nodeId];
            const source = node?.kind === 'element' && node.namespace === 'html' && node.tag === 'img' && node.assetId
                ? media?.assets.get(node.assetId) : undefined;
            if (!source) {
                throw new PluginError({ code: 'design_invalid_edit', message: 'Select an image with an asset in this Design Work.' });
            }
            const replaceAdmittedAsset = prepareDesignWorkAssetReplacement(work, frameId, nodeId, artifact.revision.bodyVersion + 1);
            const { signal, operation } = context;
            const throwIfCancelledBeforeSave = () => {
                if (signal.aborted) {
                    throw new PluginError({ code: 'cancelled', message: 'Background removal was cancelled.' });
                }
            };
            const { image } = await localInference.run({
                task: 'background-removal', input: { image: { mimeType: source.mime, bytes: source.bytes } },
                ...(model === undefined ? {} : { model }),
            }, {
                signal,
                onProgress: ({ phase, current, total, modelName }) => {
                    const label = phase === 'needs_runtime'
                        ? 'Installing local ML runtime'
                        : modelName ? `Downloading ${modelName}` : 'Downloading background removal model';
                    if (phase === 'needs_download' && current !== undefined && current === total) {
                        // The model is there: what takes time now is the picture.
                        operation?.update({ phase: 'removing', label: 'Removing background' });
                    } else if (current !== undefined && total !== undefined && total > 0) {
                        operation?.update({ current, total, label });
                    } else {
                        operation?.update({ phase, label });
                    }
                },
            }).catch((error: unknown) => {
                if (isPluginError(error) && error.code === 'plugin_operation_aborted') throwIfCancelledBeforeSave();
                throw error;
            });
            throwIfCancelledBeforeSave();
            const cutout = createDesignPackageAssetV1(image.mimeType, image.bytes);
            const latest = await openDesignWorkContent(context, ref.artifactId, undefined, ref.serverId);
            throwIfCancelledBeforeSave();
            const currentNode = latest.work.frames[frameId]?.layerTree.nodes[nodeId];
            if (currentNode?.kind !== 'element' || currentNode.namespace !== 'html'
                || currentNode.tag !== 'img' || currentNode.assetId !== source.assetId) {
                conflict(artifact.revision, latest.artifact.revision);
            }
            const replaceAsset = pluginJsonValuesEqual(artifact.revision, latest.artifact.revision) ? replaceAdmittedAsset
                : prepareDesignWorkAssetReplacement(latest.work, frameId, nodeId, latest.artifact.revision.bodyVersion + 1);
            const prepared = prepareDesignWorkMedia(latest.work, latest.media, { assets: [cutout], faces: [] });
            // Copied credit follows the bytes it describes: the cutout keeps the original's credit.
            const credited = currentNode.attributes['data-design-credit-asset'] !== undefined;
            const next = replaceAsset(cutout.assetId, prepared.snapshot.assets,
                credited ? { 'data-design-credit-asset': cutout.assetId } : undefined);
            const saved = await saveDesignPackageContent(context, latest.artifact, encodeDesignPackageV1({
                snapshot: JSON.stringify(next.work), assets: [...prepared.assets.values()], fontFaces: prepared.fontFaces,
            }), undefined, ref.serverId);
            return { ...saved, frameRevision: next.work.frames[frameId]!.frameRevision, result: { inverse: next.inverse } };
        },
    },
} as const;
