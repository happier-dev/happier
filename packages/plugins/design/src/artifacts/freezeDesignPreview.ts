import { collectDesignFontFaces } from './designFontClosure.js';
import { stripDesignTreeBlockProvenance } from './designMarkup.js';
import type { DesignParameterMedia } from './designParameters.js';
import type { DesignPreviewV1, DesignWorkV1 } from './designWorkV1.js';

/** Freeze the scene and the media it can draw across its frames, widths, and modes. */
export function freezeDesignPreview(work: DesignWorkV1, media: DesignParameterMedia | undefined) {
    const { designSystem: _system, parameters: _parameters, ...scene } = work;
    const assetIds = new Set<string>();
    const frames = { ...scene.frames };

    const sourceFrames = Object.values(work.frames);
    for (const frame of sourceFrames) {
        for (const layer of Object.values(frame.layerTree.nodes)) {
            if (layer.kind === 'element' && layer.assetId !== undefined) assetIds.add(layer.assetId);
        }
        const layerTree = stripDesignTreeBlockProvenance(frame.layerTree);
        if (layerTree !== frame.layerTree) frames[frame.frameId] = { ...frame, layerTree };
    }

    const fontFaces = collectDesignFontFaces(media?.fontFaces, sourceFrames, work.themeModes.map(mode => mode.tokens));
    for (const face of fontFaces) assetIds.add(face.assetId);
    const assets = new Map([...media?.assets ?? []].filter(([id]) => assetIds.has(id)));
    return {
        snapshot: JSON.stringify({ ...scene, frames, assets: [...assetIds] } satisfies DesignPreviewV1),
        media: assets.size > 0 ? { assets, fontFaces } : undefined,
    };
}
