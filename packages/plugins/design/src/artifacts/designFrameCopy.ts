/**
 * Copy frames from one Work into another, the way a template is inserted: the copies get new frame ids, bring the
 * images, fonts, tokens and parameters they use, and otherwise adopt what the receiving Work already defines.
 */
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import { designBlockParameterKey, designPlacementResetAssetIds } from './designBlocks.js';
import { projectDesignFrameHandoff } from './designExport.js';
import { collectDesignFontFaces } from './designFontClosure.js';
import { DESIGN_TARGET_ATTRIBUTE } from './designMarkup.js';
import { includeDesignWorkAssetIds, type DesignPackageAssetV1, type DesignPackageFontFaceV1 } from './designPackageV1.js';
import { designCopiedFrameParameters } from './designParameters.js';
import type { DesignWorkV1 } from './designWorkV1.js';
import { designViewports, designWithFrameViewport, frameIdsUnder } from '../ui/editor/designWorkProjection.js';

type Media = Readonly<{ assets: ReadonlyMap<string, DesignPackageAssetV1>; fontFaces: readonly DesignPackageFontFaceV1[] }>;

function invalid(message: string): never {
    throw new PluginError({ code: 'design_invalid_edit', message });
}

export function copyDesignFrames(
    target: DesignWorkV1,
    source: Readonly<{ work: DesignWorkV1; media?: Media }>,
    input: Readonly<{ frameIds?: readonly string[]; parentId?: string | null; frameRevision: number }>,
) {
    const selected = input.frameIds ? [...new Set(input.frameIds)] : source.work.roots.flatMap(id => frameIdsUnder(source.work, id));
    if (!selected.length) invalid('This design has no frames to insert.');
    const work = structuredClone(target);
    const parent = input.parentId == null ? null : work.nodes[input.parentId];
    if (parent === undefined) invalid('The parent Design page is missing.');
    const ids = new Map(selected.map(id => [id, globalThis.crypto.randomUUID()]));
    const sourceBundles = new Map(selected.map(id => {
        const frame = Object.hasOwn(source.work.frames, id) ? source.work.frames[id] : undefined;
        if (!frame) invalid('The selected frame is missing.');
        return [id, projectDesignFrameHandoff(source.work, frame)] as const;
    }));
    const sourceParameters = new Map(source.work.parameters?.map(parameter => [parameter.key, parameter]));
    const copiedParameters = designCopiedFrameParameters(source.work.parameters,
        Array.from(sourceBundles.values(), ({ bundle, tokenNames }) => ({ frame: bundle.frame, tokenNames })));
    const assetIds = new Set<string>();
    const fontFaces = new Map<string, DesignPackageFontFaceV1>();
    const parameters = new Map(work.parameters?.map(parameter => [parameter.key, parameter]));
    const shared = source.work.viewports.filter(item => !item.frameOnly);
    // An empty design takes the sizes its first frames are drawn at.
    if (!work.viewports.length && !Object.keys(target.frames).length && shared.length > 1) work.viewports = structuredClone(shared);
    const addViewport = (viewport: DesignWorkV1['viewports'][number]) => {
        const same = work.viewports.find(item => item.width === viewport.width && item.height === viewport.height);
        if (same) return same.id;
        // A Work without its own viewports draws at inherited widths; keep those before adding a fixed one.
        if (!work.viewports.length && Object.keys(target.frames).length) {
            work.viewports = designViewports(target).map(({ id, name, width, height }) => ({ id, name, width, height }));
            return addViewport(viewport);
        }
        const id = work.viewports.some(item => item.id === viewport.id) ? globalThis.crypto.randomUUID() : viewport.id;
        work.viewports = designWithFrameViewport(work.viewports, { ...viewport, id });
        return id;
    };

    for (const [sourceId, frameId] of ids) {
        const { frame: original, tokens, assetIds: used, viewport: pinned } = sourceBundles.get(sourceId)!.bundle;
        // A design in one size (a square post) keeps it; one that draws at several widths takes the receiving Work's.
        const viewport = pinned ?? (shared.length === 1 ? shared[0] : undefined);
        const { modeId: sourceModeId, viewportId: _viewportId, ...frame } = structuredClone(original);
        for (const id of used) assetIds.add(id);
        for (const face of collectDesignFontFaces(source.media?.fontFaces, [frame], tokens.map(mode => mode.tokens))) {
            assetIds.add(face.assetId);
            fontFaces.set(JSON.stringify(face), face);
        }
        if (!target.themeModes.length) {
            for (const mode of tokens) {
                const present = work.themeModes.find(item => item.id === mode.id);
                if (present) present.tokens = { ...mode.tokens, ...present.tokens };
                else work.themeModes.push(mode);
            }
        } else {
            const fallback = tokens.find(mode => mode.id === sourceModeId) ?? tokens[0];
            for (const mode of work.themeModes) {
                mode.tokens = { ...(tokens.find(item => item.id === mode.id) ?? fallback)?.tokens, ...mode.tokens };
            }
        }
        for (const parameter of copiedParameters) {
            if (parameters.has(parameter.key)) continue;
            if (parameter.kind === 'mode' && target.themeModes.length && parameter.defaultModeId
                && !target.themeModes.some(mode => mode.id === parameter.defaultModeId)) {
                const { defaultModeId: _defaultModeId, ...withoutDefault } = parameter;
                parameters.set(parameter.key, withoutDefault);
            } else parameters.set(parameter.key, parameter);
            if (parameter.kind === 'image' && parameter.defaultAssetId) assetIds.add(parameter.defaultAssetId);
        }
        for (const layer of Object.values(frame.layerTree.nodes)) {
            if (layer.kind !== 'element') continue;
            const link = layer.attributes[DESIGN_TARGET_ATTRIBUTE];
            if (link !== undefined) {
                const copied = ids.get(link);
                if (copied) layer.attributes[DESIGN_TARGET_ATTRIBUTE] = copied;
                else delete layer.attributes[DESIGN_TARGET_ATTRIBUTE];
            }
            // A binding to a field of another kind cannot be filled here; the layer keeps its own content.
            const key = designBlockParameterKey(layer);
            const declared = key === undefined ? undefined : sourceParameters.get(key);
            if (declared && parameters.get(declared.key)?.kind !== declared.kind) delete layer.attributes['data-design-param'];
        }
        for (const id of designPlacementResetAssetIds(frame.layerTree)) assetIds.add(id);
        work.frames[frameId] = {
            ...frame, frameId, frameRevision: input.frameRevision,
            ...(viewport ? { viewportId: addViewport(viewport) } : {}),
            ...(sourceModeId && work.themeModes.some(mode => mode.id === sourceModeId) ? { modeId: sourceModeId } : {}),
        };
        work.nodes[frameId] = { kind: 'frame', title: source.work.nodes[sourceId]!.title, children: [] };
        (parent?.children ?? work.roots).push(frameId);
    }
    const assets = new Map([...assetIds].map(id => {
        const asset = source.media?.assets.get(id);
        if (!asset) invalid('The template uses an image that is missing from its Design package.');
        return [id, asset] as const;
    }));
    return {
        work: includeDesignWorkAssetIds({ ...work, ...(parameters.size ? { parameters: [...parameters.values()] } : {}) }, assets.keys()),
        media: assets.size || fontFaces.size ? { assets, fontFaces: [...fontFaces.values()] } : undefined,
        frameIds: [...ids.values()],
    };
}
