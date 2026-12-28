import { PluginError } from '@happier-dev/plugin-sdk/errors';

import { includeDesignWorkAssetIds } from '../artifacts/designPackageV1.js';
import type { DesignBreakpointProjection, DesignTokenModeV1 } from '../artifacts/designSystemV1.js';
import { editDesignWorkLayers, findMissingDesignParameterDefaults, type DesignLayerEditV1, type DesignWorkV1 } from '../artifacts/designWorkV1.js';
import { resolveDesignRenderScene } from '../render/resolveDesignRenderScene.js';
import { designCheckHint } from './designActionIds.js';

export function applyDesignFrameOperations(work: DesignWorkV1, frameId: string, operations: readonly DesignLayerEditV1[],
    revision: number, allowLocked?: boolean, assetId?: string) {
    const withAsset = assetId ? includeDesignWorkAssetIds(work, [assetId]) : work;
    let assetIds: Set<string> | undefined;
    for (const edit of operations) {
        if (edit.op !== 'insert_layers') continue;
        for (const layer of Object.values(edit.layerTree.nodes)) {
            if (layer.kind === 'element' && layer.assetId !== undefined) {
                assetIds ??= new Set(withAsset.assets);
                if (!assetIds.has(layer.assetId)) {
                    throw new PluginError({ code: 'design_invalid_edit', message: 'The updated work has invalid scene references.' });
                }
            }
        }
    }
    const edited = editDesignWorkLayers(withAsset, frameId, operations, revision, { allowLocked });
    // Only a changed declaration can name something new; an untouched one keeps the frame edit cheap.
    if (edited.work.parameters !== work.parameters && findMissingDesignParameterDefaults(edited.work).length) {
        throw new PluginError({ code: 'design_invalid_edit', message: 'A default image or mode is not in this design. Add it first, or leave out the default.' });
    }
    return edited;
}

export async function checksAfterEdit<T extends object>(address: T, work: DesignWorkV1, frameIds: readonly string[],
    readBreakpoints: () => Promise<DesignBreakpointProjection>, repoTokenModes?: readonly DesignTokenModeV1[]) {
    const hasSharedWidth = work.viewports.some(viewport => !viewport.frameOnly)
        || (work.viewports.length === 0 && work.breakpoints !== undefined);
    const needsProjection = (frameId: string) => !hasSharedWidth && work.frames[frameId]!.viewportId === undefined;
    // The edit is already committed. Skip only the hints that need unavailable preferences.
    const projection = frameIds.some(needsProjection) ? await readBreakpoints().catch(() => undefined) : undefined;
    return frameIds.flatMap(frameId => {
        if (!projection && needsProjection(frameId)) return [];
        const frameRevision = work.frames[frameId]!.frameRevision;
        const scene = resolveDesignRenderScene(work, { frameId, frameRevision }, projection, repoTokenModes);
        return scene.ok ? [designCheckHint({ ...address, frameId, frameRevision, viewportId: scene.viewportId, modeId: scene.modeId })] : [];
    });
}
