import { z } from 'zod/v4';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { decodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { DESIGN_TARGET_ATTRIBUTE, designId, isDesignCssProperty, isDesignCssValue } from './designMarkup.js';
import { isDesignColorValue } from './designParameterSchema.js';
import { createDesignPackageAssetV1, type DesignPackageAssetV1, type DesignPackageFontFaceV1 } from './designPackageV1.js';
import { DESIGN_RASTER_MIME_TYPES, isRasterImage } from './designMediaImport.js';
import {
    designLayerLocks, isDesignLayerEditLocked, isDesignParameterRangeValue,
    type DesignFrameV1, type DesignLayerTreeV1, type DesignParameterV1, type DesignWorkV1,
} from './designWorkV1.js';

const assetInput = z.strictObject({ kind: z.literal('asset'), assetId: designId, alt: z.string().optional() });
const inlineAssetInput = z.strictObject({ kind: z.literal('base64'), mime: z.enum(DESIGN_RASTER_MIME_TYPES),
    data: z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/u), alt: z.string().optional() });

const parameterRow = z.strictObject({
    title: z.string().min(1).optional(),
    // Validate the value against its declaration after opening the Work, so errors carry the row and key.
    values: z.record(z.string(), z.json().describe('Text, number, boolean, or an image value.')),
    modeId: z.optional(designId),
});

export const DesignParameterBatchInputSchema = z.strictObject({
    rows: z.array(parameterRow).min(1),
    frameIds: z.array(designId).min(1).optional(),
    output: z.enum(['single-work', 'per-row']).optional(),
});

type DesignParameterBatchInput = z.input<typeof DesignParameterBatchInputSchema>;
type ParameterRow = z.infer<typeof parameterRow>;
export type DesignParameterMedia = Readonly<{
    assets: ReadonlyMap<string, DesignPackageAssetV1>;
    fontFaces: readonly DesignPackageFontFaceV1[];
}>;

type DesignParameterAssets = ReadonlyMap<string, Pick<DesignPackageAssetV1, 'mime'>>;

type DesignParameterFrame = Pick<DesignFrameV1, 'frameId' | 'frameRevision' | 'viewportId' | 'modeId'> & {
    rowIndex: number;
    sourceFrameId: string;
};

type DesignParameterWork = {
    title?: string;
    work: DesignWorkV1;
    media?: DesignParameterMedia;
    frames: DesignParameterFrame[];
};

type Binding =
    | { kind: 'text'; text: string }
    | { kind: 'image'; assetId: string; alt?: string }
    | { kind: 'boolean'; visible: boolean }
    | { kind: 'style'; property: string; value: string; placementScoped: boolean; replaceText: boolean };

function invalidValue(rowIndex: number, key: string, reason: string): never {
    throw new PluginError({
        code: 'design_template_invalid_values',
        message: `Design parameter "${key}" in row ${rowIndex + 1}: ${reason}`,
        details: { rowIndex, key, reason },
    });
}

function defaultValue(parameter: DesignParameterV1): string | number | boolean | { kind: 'asset'; assetId: string } | undefined {
    if (parameter.kind === 'image') {
        return parameter.defaultAssetId === undefined ? undefined : { kind: 'asset', assetId: parameter.defaultAssetId };
    }
    return parameter.kind === 'mode' ? parameter.defaultModeId : parameter.defaultValue;
}

function resolveBinding(parameter: Exclude<DesignParameterV1, { kind: 'mode' }>, value: unknown,
    existingAssets: DesignParameterAssets | undefined, added: Map<string, DesignPackageAssetV1>, rowIndex: number): Binding {
    const { key } = parameter;
    switch (parameter.kind) {
        case 'text':
            if (typeof value !== 'string') invalidValue(rowIndex, key, 'Expected text.');
            if (parameter.required && value.trim() === '') invalidValue(rowIndex, key, 'A value is required.');
            return { kind: 'text', text: value };
        case 'boolean':
            if (typeof value !== 'boolean') invalidValue(rowIndex, key, 'Expected true or false.');
            return { kind: 'boolean', visible: value };
        case 'image': {
            const inline = inlineAssetInput.safeParse(value);
            if (inline.success) {
                const { mime, data, alt } = inline.data;
                const bytes = decodeBase64(data);
                if (!isRasterImage(mime, bytes)) invalidValue(rowIndex, key, 'The image does not match its file type.');
                const asset = createDesignPackageAssetV1(mime, bytes);
                added.set(asset.assetId, asset);
                return { kind: 'image', assetId: asset.assetId, alt };
            }
            const parsed = assetInput.safeParse(value);
            if (!parsed.success) invalidValue(rowIndex, key, 'Expected an existing raster image asset.');
            const { assetId, alt } = parsed.data;
            const asset = existingAssets?.get(assetId);
            if (!asset || !DESIGN_RASTER_MIME_TYPES.some(mime => mime === asset.mime)) {
                invalidValue(rowIndex, key, 'The raster image asset is missing.');
            }
            return { kind: 'image', assetId, alt };
        }
        case 'range':
            if (typeof value !== 'number' || !isDesignParameterRangeValue(parameter, value)) {
                invalidValue(rowIndex, key, 'The number is outside the configured range or step.');
            }
            break;
        case 'color':
            if (typeof value !== 'string' || !isDesignColorValue(value)) {
                invalidValue(rowIndex, key, 'Expected a valid CSS color or token.');
            }
            break;
        case 'enum':
            if (typeof value !== 'string' || !parameter.options.includes(value)) {
                invalidValue(rowIndex, key, 'The value is absent from the configured options.');
            }
            break;
    }
    const implicit = `--param-${key}`;
    return {
        kind: 'style', property: parameter.token ?? implicit, placementScoped: parameter.token === implicit,
        replaceText: parameter.token === undefined && parameter.kind !== 'color',
        value: `${value}${parameter.kind === 'range' ? parameter.unit ?? '' : ''}`,
    };
}

function resolveRow(workAssets: ReadonlySet<string>, existingAssets: DesignParameterAssets | undefined, row: ParameterRow, rowIndex: number,
    parameters: ReadonlyMap<string, DesignParameterV1>, modes: ReadonlySet<string>) {
    const bindings = new Map<string, Binding>();
    const added = new Map<string, DesignPackageAssetV1>();
    for (const key of Object.keys(row.values)) {
        if (!parameters.has(key)) invalidValue(rowIndex, key, 'The parameter is undeclared.');
    }
    let modeId = row.modeId;
    if (modeId !== undefined && !modes.has(modeId)) invalidValue(rowIndex, 'modeId', 'The theme mode is missing.');
    for (const [key, parameter] of parameters) {
        const supplied = Object.hasOwn(row.values, key);
        const value = supplied ? row.values[key] : parameter.kind === 'mode' && row.modeId !== undefined
            ? row.modeId : defaultValue(parameter);
        if (value === undefined) {
            if ('required' in parameter && parameter.required) invalidValue(rowIndex, key, 'A value is required.');
            continue;
        }
        if (parameter.kind === 'mode') {
            if (typeof value !== 'string' || !modes.has(value)) invalidValue(rowIndex, key, 'The theme mode is missing.');
            modeId = value;
        } else {
            const binding = resolveBinding(parameter, value, existingAssets, added, rowIndex);
            if (binding.kind === 'image' && !added.has(binding.assetId) && !workAssets.has(binding.assetId)) {
                invalidValue(rowIndex, key, 'The raster image is absent from the template assets.');
            }
            bindings.set(key, binding);
        }
    }
    return { bindings, modeId, added };
}

type DesignElement = Extract<DesignLayerTreeV1['nodes'][string], { kind: 'element' }>;

type TemplateFramePlan = Readonly<{
    source: DesignFrameV1;
    locks: ReturnType<typeof designLayerLocks>;
    activeNodeIds: readonly string[];
}>;

function planTemplateFrame(source: DesignFrameV1): TemplateFramePlan {
    const activeNodeIds: string[] = [];
    for (const [id, layer] of Object.entries(source.layerTree.nodes)) {
        if (layer.kind !== 'element') continue;
        if (layer.attributes[DESIGN_TARGET_ATTRIBUTE] !== undefined || layer.attributes['data-design-param'] !== undefined) {
            activeNodeIds.push(id);
        }
    }
    return { source, locks: designLayerLocks(source.layerTree), activeNodeIds };
}

function replaceText(tree: DesignLayerTreeV1, layer: DesignElement, text: string) {
    const existing = layer.children.filter(child => tree.nodes[child]?.kind === 'text');
    const first = existing[0];
    if (first === undefined) {
        const id = globalThis.crypto.randomUUID();
        tree.nodes[id] = { kind: 'text', text };
        layer.children.unshift(id);
    } else {
        tree.nodes[first] = { kind: 'text', text };
        if (existing.length > 1) {
            const extra = new Set(existing.slice(1));
            for (const id of extra) delete tree.nodes[id];
            layer.children = layer.children.filter(id => !extra.has(id));
        }
    }
}

function fillFrame(plan: TemplateFramePlan, frameId: string, row: ReturnType<typeof resolveRow>, rowIndex: number,
    frameIds: ReadonlyMap<string, string>): DesignFrameV1 {
    const { source, locks, activeNodeIds } = plan;
    const nodes: DesignLayerTreeV1['nodes'] = { ...source.layerTree.nodes };
    const tree: DesignLayerTreeV1 = { roots: [...source.layerTree.roots], nodes };
    const styles: Record<string, string> = { ...source.styles };
    const frame: DesignFrameV1 = {
        ...source,
        frameId,
        frameRevision: 1,
        ...(row.modeId !== undefined ? { modeId: row.modeId } : {}),
        styles,
        layerTree: tree,
    };
    const textBindings = new Set<string>();
    for (const id of activeNodeIds) {
        const original = nodes[id] as DesignElement;
        const lock = locks.get(id);
        let cloned: DesignElement | undefined;
        const mutable = () => {
            if (!cloned) {
                cloned = {
                    ...original,
                    attributes: { ...original.attributes },
                    styles: { ...original.styles },
                    children: [...original.children],
                };
                nodes[id] = cloned;
            }
            return cloned;
        };

        const link = original.attributes[DESIGN_TARGET_ATTRIBUTE];
        const destination = link === undefined ? undefined : frameIds.get(link);
        if (destination !== undefined && !isDesignLayerEditLocked(lock, false)) {
            mutable().attributes[DESIGN_TARGET_ATTRIBUTE] = destination;
        }

        const key = original.attributes['data-design-param'];
        if (key === undefined) continue;
        const binding = row.bindings.get(key);
        if (binding === undefined) continue;
        const image = original.namespace === 'html' && original.tag === 'img';
        switch (binding.kind) {
            case 'text':
                if (isDesignLayerEditLocked(lock, true)) break;
                if (image) invalidValue(rowIndex, key, 'Text parameters require a text-bearing layer.');
                replaceText(tree, mutable(), binding.text);
                break;
            case 'image': {
                if (isDesignLayerEditLocked(lock, true)) break;
                if (!image) invalidValue(rowIndex, key, 'Image parameters require an HTML image layer.');
                const nextLayer = mutable();
                nextLayer.assetId = binding.assetId;
                if (binding.alt !== undefined) nextLayer.attributes.alt = binding.alt;
                break;
            }
            case 'boolean':
                if (isDesignLayerEditLocked(lock, false)) break;
                if (!binding.visible) mutable().styles.display = 'none';
                else if (original.styles.display === 'none') delete mutable().styles.display;
                break;
            case 'style':
                if (binding.placementScoped) {
                    if (!isDesignLayerEditLocked(lock, false)) {
                        if (!isDesignCssProperty(binding.property) || !isDesignCssValue(binding.value)) {
                            invalidValue(rowIndex, key, 'The frame does not support this CSS property or value.');
                        }
                        mutable().styles[binding.property] = binding.value;
                    }
                } else if (binding.replaceText && original.children.some(child => nodes[child]?.kind === 'text')) {
                    if (!isDesignLayerEditLocked(lock, true)) replaceText(tree, mutable(), binding.value);
                    textBindings.add(key);
                }
                break;
        }
    }
    for (const [key, binding] of row.bindings) {
        if (binding.kind !== 'style' || binding.placementScoped || textBindings.has(key)) continue;
        if (!isDesignCssProperty(binding.property) || !isDesignCssValue(binding.value)) {
            invalidValue(rowIndex, key, 'The frame does not support this CSS property or value.');
        }
        styles[binding.property] = binding.value;
    }
    return frame;
}

/** Instantiate the whole batch before the caller writes any new Artifacts. */
export function applyDesignParameters(work: DesignWorkV1, media: DesignParameterMedia | undefined,
    input: DesignParameterBatchInput, existingAssets: DesignParameterAssets | undefined = media?.assets): DesignParameterWork[] {
    const { rows, frameIds, output } = DesignParameterBatchInputSchema.parse(input);
    const selected = frameIds === undefined ? Object.keys(work.frames) : [...new Set(frameIds)];
    if (!selected.length || selected.some(id => !Object.hasOwn(work.frames, id))) {
        invalidValue(0, 'frameIds', 'Select at least one existing frame.');
    }
    const parameters = new Map(work.parameters?.map(parameter => [parameter.key, parameter]));
    const modes = new Set(work.themeModes.map(mode => mode.id));
    const workAssets = new Set(work.assets);
    const framePlans = new Map(selected.map(id => [id, planTemplateFrame(work.frames[id]!)] as const));
    const perRow = output === 'per-row';
    const group = !perRow && rows.length > 1;
    const outputWorks: DesignParameterWork[] = [];
    function newWork(title?: string): DesignParameterWork {
        const generated = { title, work: { ...work, assets: [...work.assets], roots: [], nodes: {}, frames: {} }, media, frames: [] };
        outputWorks.push(generated);
        return generated;
    }
    const combined = perRow ? undefined : newWork(rows.length === 1 ? rows[0]!.title : undefined);
    for (const [rowIndex, row] of rows.entries()) {
        const resolved = resolveRow(workAssets, existingAssets, row, rowIndex, parameters, modes);
        const result = combined ?? newWork(row.title);
        if (resolved.added.size > 0) {
            const assets = new Map(result.media?.assets);
            for (const [id, asset] of resolved.added) assets.set(id, asset);
            result.media = { assets, fontFaces: result.media?.fontFaces ?? [] };
            result.work.assets = [...new Set([...result.work.assets, ...resolved.added.keys()])];
        }
        const ids = new Map(selected.map(id => [id, globalThis.crypto.randomUUID()]));
        const children = [...ids.values()];
        if (group) {
            const groupId = globalThis.crypto.randomUUID();
            result.work.roots.push(groupId);
            result.work.nodes[groupId] = { kind: 'variant', title: row.title ?? `Item ${rowIndex + 1}`, children };
        } else {
            result.work.roots.push(...children);
        }
        for (const [sourceFrameId, frameId] of ids) {
            const frame = fillFrame(framePlans.get(sourceFrameId)!, frameId, resolved, rowIndex, ids);
            const { frameRevision, viewportId, modeId } = frame;
            result.work.frames[frameId] = frame;
            result.work.nodes[frameId] = { kind: 'frame', title: work.nodes[sourceFrameId]!.title, children: [] };
            result.frames.push({ rowIndex, sourceFrameId, frameId, frameRevision,
                ...(viewportId === undefined ? {} : { viewportId }), ...(modeId === undefined ? {} : { modeId }) });
        }
    }
    return outputWorks;
}
