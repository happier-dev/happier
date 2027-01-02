import { z } from 'zod';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { decodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import type { RenderGeometryObservationV1 } from '@happier-dev/plugin-sdk/ui/client';
import { designFrameViewports, designViewports } from '../ui/editor/designWorkProjection.js';
import { designBlockParameterKey, directParameterTextIds, readDesignBlockBaseline, readDesignBlockProvenance, readLocallyRenamedTextParameter, slotTextNodes } from './designBlocks.js';
import { DESIGN_TARGET_ATTRIBUTE, designId, isDesignCssProperty, isDesignCssValue, remapDesignFrameLink } from './designMarkup.js';
import { DesignParameterV1Schema, isDesignColorValue } from './designParameterSchema.js';
import { createDesignPackageAssetV1, type DesignPackageAssetV1, type DesignPackageFontFaceV1 } from './designPackageV1.js';
import { DESIGN_RASTER_MIME_TYPES, isRasterImage } from './designMediaImport.js';
import { designMediaAttributionPatch, matchesDesignCutoutAttribution, readDesignMediaAttribution, setDesignMediaAttribution } from './designUnsplashPhoto.js';
import {
    collectDesignLayerSubtree, copyDesignLayerParameters, designImageBindingEdit, designLayerLocks, designPlacementScopedKey,
    isDesignLayerEditLocked, isDesignParameterRangeValue, remapDesignFrameParameter, remapDesignLayerCopy,
    type DesignFrameV1, type DesignLayerEditV1, type DesignLayerTreeV1, type DesignParameterV1, type DesignWorkV1,
} from './designWorkV1.js';

const DISPLAY_BEFORE_FILL = 'data-design-param-display';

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
    viewportId: z.optional(designId),
    output: z.enum(['single-work', 'per-row']).optional(),
    destination: z.literal('copy').optional(),
});

export type DesignParameterBatchInput = z.input<typeof DesignParameterBatchInputSchema>;
export function designParameterBatchUpdatesWork(batch: {
    rows: readonly unknown[];
    output?: DesignParameterBatchInput['output'];
    destination?: DesignParameterBatchInput['destination'];
}) {
    return batch.rows.length === 1 && batch.output !== 'per-row' && batch.destination !== 'copy';
}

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

export type DesignFillTargets = Readonly<Record<string, readonly string[]>>;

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

export function designParameterDefaultValue(parameter: DesignParameterV1): string | number | boolean | { kind: 'asset'; assetId: string } | undefined {
    if (parameter.kind === 'image') {
        return parameter.defaultAssetId === undefined ? undefined : { kind: 'asset', assetId: parameter.defaultAssetId };
    }
    return parameter.kind === 'mode' ? parameter.defaultModeId : parameter.defaultValue;
}

/** Declare a value a row has already been checked against as the field's default. */
function withDefaultValue(parameter: DesignParameterV1, value: unknown): DesignParameterV1 {
    if (parameter.kind === 'image') return { ...parameter, defaultAssetId: value as string };
    if (parameter.kind === 'mode') return { ...parameter, defaultModeId: value as string };
    return { ...parameter, defaultValue: value } as DesignParameterV1;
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
        replaceText: isContentParameter(parameter),
        value: `${value}${parameter.kind === 'range' ? parameter.unit ?? '' : ''}`,
    };
}

function resolveFrameRow(workAssets: ReadonlySet<string>, existingAssets: DesignParameterAssets | undefined,
    row: ParameterRow, rowIndex: number, parameters: ReadonlyMap<string, DesignParameterV1>, modes: ReadonlySet<string>,
    start: ReturnType<typeof planFrameFill>, added: Map<string, DesignPackageAssetV1>, filled: Map<string, DesignParameterV1>,
    resolvedBindings: Map<string, Binding>) {
    const bindings = new Map<string, Binding>();
    const fallbackKeys = new Set<string>();
    let modeId = row.modeId;
    for (const [key, field] of start.fields) {
        const { parameter, missing } = field;
        if (!designParameterIsShown(parameter, parameters, row.values, start.values)) continue;
        const supplied = Object.hasOwn(row.values, key);
        const rowMode = parameter.kind === 'mode' ? row.modeId : undefined;
        if (!supplied && rowMode === undefined && !missing) continue;
        const value = supplied ? row.values[key] : rowMode ?? designParameterDefaultValue(parameter);
        if (value === undefined) {
            if ('required' in parameter && parameter.required) invalidValue(rowIndex, key, 'A value is required.');
            continue;
        }
        if (parameter.kind === 'mode') {
            if (typeof value !== 'string' || !modes.has(value)) invalidValue(rowIndex, key, 'The theme mode is missing.');
            modeId = value;
            if (supplied || rowMode !== undefined) filled.set(key, withDefaultValue(parameter, value));
        } else {
            let binding = resolvedBindings.get(key);
            if (!binding) {
                binding = resolveBinding(parameter, value, existingAssets, added, rowIndex);
                if (binding.kind === 'image' && !added.has(binding.assetId) && !workAssets.has(binding.assetId)) {
                    invalidValue(rowIndex, key, 'The raster image is absent from the template assets.');
                }
                resolvedBindings.set(key, binding);
            }
            bindings.set(key, binding);
            if (supplied) filled.set(key, withDefaultValue(parameter, binding.kind === 'image' ? binding.assetId : value));
            else fallbackKeys.add(key);
        }
    }
    return { bindings, modeId, fallbackKeys };
}

type DesignElement = Extract<DesignLayerTreeV1['nodes'][string], { kind: 'element' }>;
type PlacementParameter = Exclude<DesignParameterV1, { kind: 'mode' }>;
type PlacementParameterTarget = readonly [id: string, layer: DesignElement, original: DesignElement | undefined];
type ParameterBindingMismatch = NonNullable<RenderGeometryObservationV1['parameterBindings']>[number];

type LayerBindingEffect =
    | Extract<Binding, { kind: 'text' | 'image' }>
    | { kind: 'style'; property: string; value: string | null };

function mismatchedParameterLayer(layer: DesignElement, kind: DesignParameterV1['kind']) {
    if (kind !== 'text' && kind !== 'image') return;
    const image = layer.namespace === 'html' && layer.tag === 'img';
    if ((kind === 'image') !== image) return kind;
}

export function describeDesignParameterBindingMismatch(expected: ParameterBindingMismatch['expected']): string {
    return expected === 'text' ? 'Text parameters require a text-bearing layer.' : 'Image parameters require an HTML image layer.';
}

/** Inspect retained assignments without applying defaults, creating assets, or editing the Work. */
export function inspectDesignParameterBindings(work: DesignWorkV1, frame: DesignFrameV1) {
    const mismatches: ParameterBindingMismatch[] = [];
    if (!work.parameters?.length) return mismatches;
    const declarations = new Map(work.parameters.map(parameter => [parameter.key, parameter]));
    for (const [nodeId, layer] of Object.entries(frame.layerTree.nodes)) {
        if (layer.kind !== 'element') continue;
        const key = designBlockParameterKey(layer);
        if (key === undefined) continue;
        const parameter = declarations.get(key);
        const expected = parameter && mismatchedParameterLayer(layer, parameter.kind);
        if (expected) mismatches.push({ nodeId, key, expected });
    }
    return mismatches;
}

function layerBindingEffect(tree: DesignLayerTreeV1, layer: DesignElement, binding: Binding,
    lock: Parameters<typeof isDesignLayerEditLocked>[0],
    key: string, rowIndex: number, baseline?: DesignLayerTreeV1['nodes'][string]): LayerBindingEffect | undefined {
    if (binding.kind === 'text' || binding.kind === 'image') {
        if (isDesignLayerEditLocked(lock, true)) return;
        const expected = mismatchedParameterLayer(layer, binding.kind);
        if (expected) invalidValue(rowIndex, key, describeDesignParameterBindingMismatch(expected));
        return binding;
    }
    if (binding.kind === 'boolean') {
        if (isDesignLayerEditLocked(lock, false)) return;
        const display = layer.styles.display;
        if (binding.visible && display === 'none') {
            const authoredDisplay = layer.attributes[DISPLAY_BEFORE_FILL]
                ?? (baseline?.kind === 'element' ? baseline.styles.display : undefined);
            return { kind: 'style', property: 'display', value: authoredDisplay && authoredDisplay !== 'none'
                && isDesignCssValue(authoredDisplay) ? authoredDisplay : null };
        }
        if (!binding.visible && display !== 'none') return { kind: 'style', property: 'display', value: 'none' };
        return;
    }
    if (binding.placementScoped) {
        if (isDesignLayerEditLocked(lock, false)) return;
        if (!isDesignCssProperty(binding.property) || !isDesignCssValue(binding.value)) {
            invalidValue(rowIndex, key, 'The frame does not support this CSS property or value.');
        }
        return binding;
    }
    if (binding.replaceText && !isDesignLayerEditLocked(lock, true) && directParameterTextIds(tree, layer).length > 0) {
        return { kind: 'text', text: binding.value };
    }
}

function placementParameterTargets(work: DesignWorkV1, frameId: string, rootId: string) {
    const frame = work.frames[frameId];
    if (!frame || !readDesignBlockProvenance(frame.layerTree.nodes[rootId]) || !work.parameters?.length) return;
    const suffix = designPlacementScopedKey('', rootId);
    const declarations = new Map(work.parameters.map(parameter => [parameter.key, parameter]));
    const fields = new Map<string, { parameter: PlacementParameter; targets: PlacementParameterTarget[] }>();
    for (const parameter of work.parameters) {
        if (parameter.kind !== 'mode' && (parameter.key.endsWith(suffix) || parameter.kind === 'text')) {
            fields.set(parameter.key, { parameter, targets: [] });
        }
    }
    if (!fields.size) return;
    const locks = designLayerLocks(frame.layerTree);
    const tree = collectDesignLayerSubtree(frame.layerTree, rootId);
    const base = readDesignBlockBaseline(tree.nodes[rootId]!);
    for (const [nodeId, layer] of Object.entries(tree.nodes)) {
        if (layer.kind !== 'element') continue;
        const key = designBlockParameterKey(layer);
        const field = key === undefined ? undefined : fields.get(key);
        if (!field) continue;
        const original = base?.tree.nodes[nodeId];
        const renamed = readLocallyRenamedTextParameter(base, nodeId, layer, declarations);
        if (!field.parameter.key.endsWith(suffix) && !renamed) continue;
        const authored = original?.kind === 'element' && (designBlockParameterKey(original) === key || renamed) ? original : undefined;
        field.targets.push([nodeId, layer, authored]);
    }
    return { fields, tree, locks, baseline: base?.tree };
}

function isContentParameter(parameter: DesignParameterV1): boolean {
    return parameter.kind === 'text' || parameter.kind === 'image'
        || ((parameter.kind === 'enum' || parameter.kind === 'range') && parameter.token === undefined);
}

function readPlacementParameterReset(placement: NonNullable<ReturnType<typeof placementParameterTargets>>,
    baseline: DesignLayerTreeV1, parameter: PlacementParameter, nodeId: string, layer: DesignElement,
    original: DesignElement | undefined) {
    if (!original || isDesignLayerEditLocked(placement.locks.get(nodeId), isContentParameter(parameter))) return;
    if (parameter.kind === 'image') {
        const operations: DesignLayerEditV1[] = [];
        const attributes: Record<string, string | null> = layer.assetId === original.assetId ? {} : designMediaAttributionPatch(layer, readDesignMediaAttribution(original));
        if (layer.assetId !== original.assetId) operations.push(designImageBindingEdit(nodeId, original.assetId));
        if (layer.attributes.alt !== original.attributes.alt) attributes.alt = original.attributes.alt ?? null;
        if (Object.keys(attributes).length) operations.push({ op: 'set_attributes', nodeId, attributes });
        if (operations.length > 0) return { operations };
    } else if (isContentParameter(parameter)) {
        const textChildren = (tree: DesignLayerTreeV1, element: DesignElement) => element.children.flatMap((id, index) => {
            const child = tree.nodes[id];
            return child?.kind === 'text' ? [{ id, index, text: child.text }] : [];
        });
        const current = textChildren(placement.tree, layer);
        const expected = textChildren(baseline, original);
        if (current.length !== expected.length || current.some(({ text }, index) => text !== expected[index]?.text)) {
            return { text: { current, expected } };
        }
    } else {
        const property = parameter.kind === 'boolean' ? 'display'
            : 'token' in parameter ? parameter.token ?? `--param-${parameter.key}` : `--param-${parameter.key}`;
        const current = layer.styles[property];
        const value = original.styles[property];
        const edited = parameter.kind === 'boolean' ? (current === 'none') !== (value === 'none') : current !== value;
        if (edited) return { operations: [{ op: 'set_styles', nodeId, styles: { [property]: value ?? null } }] satisfies DesignLayerEditV1[] };
    }
}

function replacePlacementDefault(work: DesignWorkV1, parameter: PlacementParameter,
    operations: DesignLayerEditV1[], value: string | boolean) {
    if (parameter.kind !== 'text' && parameter.kind !== 'boolean') return;
    if (!operations.length || parameter.defaultValue === undefined || parameter.defaultValue === value) return;
    const updated = withDefaultValue(parameter,
        parameter.kind === 'text' && parameter.required && typeof value === 'string' && !value.trim() ? undefined : value);
    operations.push({ op: 'set_parameters', parameters: work.parameters!.map(field =>
        field.key === parameter.key ? updated : field) });
}

/** Reset only this binding's properties and direct text, through the ordinary reversible layer writer. */
export function planDesignPlacementParameterReset(work: DesignWorkV1, frameId: string, rootId: string, key: string) {
    const placement = placementParameterTargets(work, frameId, rootId);
    const field = placement?.fields.get(key);
    if (!placement || !field?.targets.length) invalidValue(0, key, 'The parameter is no longer editable on this placement.');
    const operations: DesignLayerEditV1[] = [];
    const { baseline } = placement;
    if (!baseline) return { operations };
    for (const [nodeId, layer, original] of field.targets) {
        const reset = readPlacementParameterReset(placement, baseline, field.parameter, nodeId, layer, original);
        if (reset?.operations) operations.push(...reset.operations);
        if (!reset?.text) continue;
        const { current, expected } = reset.text;
        const expectedById = new Map(expected.map(child => [child.id, child]));
        const currentIds = new Set(current.map(child => child.id));
        for (const child of current) {
            const original = expectedById.get(child.id);
            if (!original) operations.push({ op: 'delete', nodeId: child.id });
            else if (original.text !== child.text) operations.push({ op: 'set_text', nodeId: child.id, text: original.text });
        }
        for (const child of expected) {
            if (currentIds.has(child.id)) continue;
            const id = globalThis.crypto.randomUUID();
            operations.push({ op: 'insert_layers', parentId: nodeId, index: child.index,
                layerTree: { roots: [id], nodes: { [id]: { kind: 'text', text: child.text } } } });
        }
    }
    const { parameter } = field;
    if (operations.length && (parameter.kind === 'text' || parameter.kind === 'boolean') && parameter.defaultValue !== undefined) {
        const originalValues = new Set(field.targets
            .filter(([nodeId]) => !isDesignLayerEditLocked(placement.locks.get(nodeId), isContentParameter(parameter)))
            .map(([, , original]) => original && readPlacementValue(baseline, original, parameter)));
        const [original] = originalValues;
        if (originalValues.size === 1 && (typeof original === 'string' || typeof original === 'boolean')) {
            replacePlacementDefault(work, parameter, operations, original);
        }
    }
    return { operations };
}

function fillParameterTextIds(tree: DesignLayerTreeV1, layer: DesignElement, locks: ReturnType<typeof designLayerLocks>) {
    const direct = directParameterTextIds(tree, layer);
    return direct.length ? direct : slotTextNodes(tree, layer).filter(id => !isDesignLayerEditLocked(locks.get(id), true));
}

function readPlacementValue(tree: DesignLayerTreeV1, layer: DesignElement, parameter: PlacementParameter,
    fillLocks?: ReturnType<typeof designLayerLocks>) {
    const readText = () => {
        const ids = fillLocks ? fillParameterTextIds(tree, layer, fillLocks) : directParameterTextIds(tree, layer);
        if (fillLocks && !ids.length) return undefined;
        return ids.map(id => {
            const node = tree.nodes[id];
            return node?.kind === 'text' ? node.text : '';
        }).join('');
    };
    if (parameter.kind === 'text') return readText();
    if (parameter.kind === 'image') return layer.assetId ? { kind: 'asset' as const, assetId: layer.assetId } : undefined;
    if (parameter.kind === 'boolean') return layer.styles.display !== 'none';
    const raw = layer.styles[parameter.token ?? `--param-${parameter.key}`]
        ?? (parameter.kind === 'color' ? undefined : readText());
    return readParameterStyle(parameter, raw, fillLocks !== undefined);
}

function readParameterStyle(parameter: Extract<PlacementParameter, { kind: 'range' | 'color' | 'enum' }>,
    raw: string | undefined, readCanvas: boolean) {
    if (parameter.kind !== 'range') return raw || undefined;
    const unit = parameter.unit ?? '';
    const number = raw && raw.endsWith(unit) ? Number(unit ? raw.slice(0, -unit.length) : raw) : NaN;
    if (readCanvas) return Number.isFinite(number) ? number : raw || undefined;
    return isDesignParameterRangeValue(parameter, number) ? number : undefined;
}

export function projectDesignPlacementParameters(work: DesignWorkV1, frameId: string, rootId: string) {
    const placement = placementParameterTargets(work, frameId, rootId);
    if (!placement) return [];
    const { baseline } = placement;
    return [...placement.fields.values()].flatMap(({ parameter, targets }) => {
        const content = isContentParameter(parameter);
        const layer = targets.find(([id]) => !isDesignLayerEditLocked(placement.locks.get(id), content))?.[1];
        if (!layer) return [];
        const actual = readPlacementValue(placement.tree, layer, parameter);
        const value = parameter.kind === 'image' ? actual : actual ?? designParameterDefaultValue(parameter);
        const edited = baseline !== undefined
            && targets.some(([id, target, original]) => readPlacementParameterReset(placement, baseline, parameter, id, target, original) !== undefined);
        return [{ parameter, value, edited }];
    });
}

/** A saved Fill default follows a successful, unambiguous placement merge. */
export function retainDesignPlacementFillDefaults(tree: DesignLayerTreeV1, parameters: readonly DesignParameterV1[],
    edits: ReturnType<typeof projectDesignPlacementParameters>, retainedSlots: readonly string[], copies?: Readonly<Record<string, string>>) {
    const scalar = (value: ReturnType<typeof designParameterDefaultValue>) => typeof value === 'object' ? value.assetId : value;
    const merged = new Set(retainedSlots);
    const saved = new Map(edits.flatMap(({ parameter, value }) => {
        const prior = scalar(designParameterDefaultValue(parameter));
        return prior !== undefined && prior === scalar(value) ? [[copies?.[parameter.key] ?? parameter.key,
            { kind: parameter.kind, value: prior, mergedText: parameter.kind === 'text' && merged.has(parameter.key) }] as const] : [];
    }));
    if (!saved.size) return parameters;
    const locks = designLayerLocks(tree);
    const candidates = new Map(parameters.flatMap(parameter => {
        const prior = saved.get(parameter.key);
        return parameter.kind !== 'mode' && prior?.kind === parameter.kind ? [[parameter.key, { parameter, prior }] as const] : [];
    }));
    const retained = new Map<string, string | number | boolean>();
    for (const [id, layer] of Object.entries(tree.nodes)) {
        const key = designBlockParameterKey(layer);
        const candidate = key === undefined ? undefined : candidates.get(key);
        if (!candidate || layer.kind !== 'element' || isDesignLayerEditLocked(locks.get(id), isContentParameter(candidate.parameter))) continue;
        const { parameter, prior } = candidate;
        const value = scalar(readPlacementValue(tree, layer, parameter));
        const previous = retained.get(parameter.key);
        if (!mismatchedParameterLayer(layer, parameter.kind) && value !== undefined
            && (value === prior.value || (prior.mergedText && typeof value === 'string'))
            && (previous === undefined || previous === value)) {
            retained.set(parameter.key, value);
        } else {
            candidates.delete(parameter.key);
        }
    }
    return parameters.map(parameter => {
        const value = retained.get(parameter.key);
        if (!candidates.has(parameter.key) || value === undefined
            || (parameter.kind === 'text' && parameter.required && typeof value === 'string' && !value.trim())) return parameter;
        const replacement = DesignParameterV1Schema.safeParse(withDefaultValue(parameter, value));
        return replacement.success ? replacement.data : parameter;
    });
}

function imageBindingAttribution(assetId: string, original?: DesignLayerTreeV1['nodes'][string]) {
    return readDesignMediaAttribution(original?.kind === 'element' && original.assetId === assetId ? original : undefined);
}

/** Use the same typed binding as Fill, applied to this placement's layers through the regular Undo-capable edit. */
export function planDesignPlacementParameterEdit(work: DesignWorkV1, frameId: string, rootId: string, key: string,
    value: unknown, media?: DesignParameterMedia) {
    const placement = placementParameterTargets(work, frameId, rootId);
    const field = placement?.fields.get(key);
    if (!placement || !field?.targets.length) invalidValue(0, key, 'The parameter is no longer editable on this placement.');
    const added = new Map<string, DesignPackageAssetV1>();
    const binding = resolveBinding(field.parameter, value, media?.assets, added, 0);
    const operations: DesignLayerEditV1[] = [];
    for (const [nodeId, layer, original] of field.targets) {
        const baseline = binding.kind === 'boolean' ? placement.baseline?.nodes[nodeId] : original;
        const effect = layerBindingEffect(placement.tree, layer, binding, placement.locks.get(nodeId), key, 0, baseline);
        if (!effect) continue;
        if (effect.kind === 'style') {
            if ((layer.styles[effect.property] ?? null) !== effect.value) {
                operations.push({ op: 'set_styles', nodeId, styles: { [effect.property]: effect.value } });
            }
        } else if (effect.kind === 'image') {
            const attributes: Record<string, string | null> = effect.assetId === layer.assetId ? {} : designMediaAttributionPatch(layer,
                imageBindingAttribution(effect.assetId, original));
            if (effect.assetId !== layer.assetId) operations.push(designImageBindingEdit(nodeId, effect.assetId));
            if (effect.alt !== undefined && effect.alt !== layer.attributes.alt) attributes.alt = effect.alt;
            if (Object.keys(attributes).length) operations.push({ op: 'set_attributes', nodeId, attributes });
        } else {
            const [first, ...others] = directParameterTextIds(placement.tree, layer);
            if (first === undefined) {
                const id = globalThis.crypto.randomUUID();
                operations.push({ op: 'insert_layers', parentId: nodeId, index: 0,
                    layerTree: { roots: [id], nodes: { [id]: { kind: 'text', text: effect.text } } } });
            } else {
                const text = placement.tree.nodes[first];
                if (text?.kind === 'text' && text.text !== effect.text) operations.push({ op: 'set_text', nodeId: first, text: effect.text });
                for (const id of others) operations.push({ op: 'delete', nodeId: id });
            }
        }
    }
    if (binding.kind === 'text' || binding.kind === 'boolean') {
        replacePlacementDefault(work, field.parameter, operations, binding.kind === 'text' ? binding.text : binding.visible);
    }
    return { operations, asset: added.values().next().value };
}

type TemplateFramePlan = Readonly<{
    source: DesignFrameV1;
    locks: ReturnType<typeof designLayerLocks>;
    activeNodeIds: readonly string[];
}>;

function planTemplateFrame(source: DesignFrameV1): TemplateFramePlan {
    const activeNodeIds: string[] = [];
    const pending = [...source.layerTree.roots].reverse();
    while (pending.length) {
        const id = pending.pop()!;
        const layer = source.layerTree.nodes[id]!;
        if (layer.kind !== 'element') continue;
        for (let index = layer.children.length - 1; index >= 0; index--) pending.push(layer.children[index]!);
        if (layer.attributes[DESIGN_TARGET_ATTRIBUTE] !== undefined || layer.attributes['data-design-param'] !== undefined) {
            activeNodeIds.push(id);
        }
    }
    return { source, locks: designLayerLocks(source.layerTree), activeNodeIds };
}

/** A condition reads the controlling switch's value or its declared default. */
export function designParameterIsShown(parameter: DesignParameterV1,
    parameters: ReadonlyMap<string, DesignParameterV1>, values: Readonly<Record<string, unknown>>,
    start?: ReadonlyMap<string, unknown>): boolean {
    if (!parameter.showWhen) return true;
    const controller = parameters.get(parameter.showWhen);
    // A component or copied selection can omit the controller from its original Work.
    return controller?.kind !== 'boolean'
        || (Object.hasOwn(values, controller.key) ? values[controller.key] : start?.get(controller.key) ?? controller.defaultValue) === true;
}

function selectTemplateParameters(parameters: readonly DesignParameterV1[], framePlans: ReadonlyMap<string, TemplateFramePlan>,
    frames: Readonly<DesignWorkV1['frames']>) {
    const targets = new Map<string, { frame: TemplateFramePlan; nodeId: string }[]>();
    for (const frame of framePlans.values()) {
        for (const nodeId of frame.activeNodeIds) {
            const node = frame.source.layerTree.nodes[nodeId] as DesignElement;
            const key = designBlockParameterKey(node);
            if (!key) continue;
            const existing = targets.get(key);
            if (existing) existing.push({ frame, nodeId });
            else targets.set(key, [{ frame, nodeId }]);
        }
    }
    const otherBindings = new Set<string>();
    for (const [frameId, frame] of Object.entries(frames)) {
        if (framePlans.has(frameId)) continue;
        for (const layer of Object.values(frame.layerTree.nodes)) {
            const key = designBlockParameterKey(layer);
            if (key !== undefined) otherBindings.add(key);
        }
    }
    const retained = new Set<string>();
    const applicable = new Set<string>();
    for (const parameter of parameters) {
        const bound = targets.get(parameter.key);
        const global = parameter.kind === 'mode'
            || ('token' in parameter && parameter.token && parameter.token !== `--param-${parameter.key}`);
        if (!bound && !global && otherBindings.has(parameter.key)) continue;
        retained.add(parameter.key);
        if (!bound || global || bound.some(({ frame, nodeId }) => !isDesignLayerEditLocked(
            frame.locks.get(nodeId), isContentParameter(parameter),
        ))) applicable.add(parameter.key);
    }
    return {
        targets,
        otherBindings,
        controllers: new Set(parameters.flatMap(parameter => applicable.has(parameter.key) && parameter.showWhen ? [parameter.showWhen] : [])),
        imageAndVisibility: new Set(parameters.filter(parameter => applicable.has(parameter.key)
            && (parameter.kind === 'image' || parameter.kind === 'boolean')).map(parameter => parameter.key)),
        applicable: includeDesignParameterControllers(parameters, applicable),
        retained: includeDesignParameterControllers(parameters, retained),
    };
}

type FillValue = ReturnType<typeof designParameterDefaultValue>;

function planFrameFill(work: DesignWorkV1, frame: TemplateFramePlan, selection: ReturnType<typeof selectTemplateParameters>) {
    const { source } = frame;
    const baselines = readFrameBindingBaselines(frame, selection.imageAndVisibility);
    const values = new Map<string, FillValue>();
    const fields = new Map<string, { parameter: DesignParameterV1; missing: boolean; hasFrameStyle: boolean }>();
    const presentNodes = new Set<string>();
    const declaredMode = selection.applicable.find(parameter => parameter.kind === 'mode')?.defaultModeId;
    const modeId = source.modeId ?? declaredMode ?? work.themeModes[0]?.id;
    const tokens = work.themeModes.find(mode => mode.id === modeId)?.tokens;
    for (const parameter of selection.applicable) {
        const { key } = parameter;
        const fallback = designParameterDefaultValue(parameter);
        if (parameter.kind === 'mode') {
            fields.set(key, { parameter, missing: source.modeId === undefined, hasFrameStyle: false });
            values.set(key, source.modeId ?? fallback ?? modeId);
            continue;
        }
        const bound = selection.targets.get(key);
        const isStyle = parameter.kind === 'color' || parameter.kind === 'enum' || parameter.kind === 'range';
        const implicit = `--param-${key}`;
        const property = isStyle ? parameter.token ?? implicit : undefined;
        const global = isStyle && parameter.token !== undefined && parameter.token !== implicit;
        const frameStyle = property === undefined ? undefined : source.styles[property] ?? tokens?.[property];
        const fromStyle = parameter.kind === 'color' || parameter.kind === 'enum' || parameter.kind === 'range'
            ? readParameterStyle(parameter, frameStyle, true) : undefined;
        let hasPlacement = false;
        let missing = false;
        for (const target of bound ?? []) {
            if (target.frame !== frame) continue;
            const { nodeId } = target;
            const node = source.layerTree.nodes[nodeId] as DesignElement;
            const canvas = readPlacementValue(source.layerTree, node, parameter, frame.locks) ?? fromStyle;
            const authored = baselines.get(nodeId);
            const restoresOriginal = parameter.kind === 'image' && authored?.kind === 'element'
                && authored.assetId === parameter.defaultAssetId && authored.assetId !== node.assetId
                && matchesDesignCutoutAttribution(authored, node);
            const value = restoresOriginal ? undefined : canvas;
            if (value !== undefined) presentNodes.add(nodeId);
            if (isDesignLayerEditLocked(frame.locks.get(nodeId), isContentParameter(parameter))) continue;
            if (!hasPlacement) values.set(key, value ?? fallback);
            hasPlacement = true;
            missing ||= value === undefined;
        }
        if (!hasPlacement) {
            const elsewhere = !global && (bound !== undefined || selection.otherBindings.has(key));
            if (elsewhere && !selection.controllers.has(key)) continue;
            values.set(key, fromStyle ?? fallback);
            missing = !elsewhere && fromStyle === undefined;
        }
        fields.set(key, { parameter, missing, hasFrameStyle: fromStyle !== undefined });
    }
    return { values, fields, presentNodes, baselines };
}

/** Fill and template/apply share the selected formats' lock and binding decision. */
function selectFillFrames(work: DesignWorkV1, frameIds: readonly string[]) {
    const plans = new Map(frameIds.flatMap(id => {
        const frame = work.frames[id];
        return frame ? [[id, planTemplateFrame(frame)] as const] : [];
    }));
    return { plans, selection: selectTemplateParameters(work.parameters ?? [], plans, work.frames) };
}

export function designFillParameters(work: DesignWorkV1, frameIds: readonly string[] = Object.keys(work.frames)): readonly DesignParameterV1[] {
    return selectFillFrames(work, frameIds).selection.applicable;
}

export function projectDesignFill(work: DesignWorkV1, frameIds: readonly string[] = Object.keys(work.frames)) {
    const { plans, selection } = selectFillFrames(work, frameIds);
    const starts = Array.from(plans.values(), plan => {
        const { fields, values } = planFrameFill(work, plan, selection);
        return { fields, values };
    });
    const values = new Map<string, FillValue>();
    for (const start of starts) {
        for (const [key, value] of start.values) {
            if (!values.has(key)) values.set(key, value);
        }
    }
    const declarations = new Map(work.parameters?.map(parameter => [parameter.key, parameter]));
    const visibleParameters = (answers: Readonly<Record<string, unknown>>) => selection.applicable.filter(parameter =>
        !parameter.showWhen || starts.some(start =>
            start.fields.has(parameter.key) && designParameterIsShown(parameter, declarations, answers, start.values)));
    return { parameters: selection.applicable, values, visibleParameters };
}

/** Copy the selected frames' declarations, including bindings that can be unlocked after insertion. */
export function designCopiedFrameParameters(
    parameters: readonly DesignParameterV1[] | undefined,
    frames: Iterable<Readonly<{ frame: DesignFrameV1; tokenNames: readonly string[] }>>,
): readonly DesignParameterV1[] {
    const bindings = new Set<string>();
    const tokens = new Set<string>();
    for (const { frame, tokenNames } of frames) {
        for (const layer of Object.values(frame.layerTree.nodes)) {
            const key = designBlockParameterKey(layer);
            if (key !== undefined) bindings.add(key);
        }
        for (const name of tokenNames) tokens.add(name);
    }
    parameters ??= [];
    const selected = new Set(parameters.filter(parameter => parameter.kind === 'mode' || bindings.has(parameter.key)
        || ((parameter.kind === 'color' || parameter.kind === 'range' || parameter.kind === 'enum')
            && tokens.has(parameter.token ?? `--param-${parameter.key}`))).map(parameter => parameter.key));
    return includeDesignParameterControllers(parameters, selected);
}

function includeDesignParameterControllers(parameters: readonly DesignParameterV1[], selected: Set<string>) {
    const declarations = new Map(parameters.map(parameter => [parameter.key, parameter]));
    for (const key of selected) {
        const controller = declarations.get(key)?.showWhen;
        if (controller && declarations.has(controller)) selected.add(controller);
    }
    return parameters.filter(parameter => selected.has(parameter.key));
}

function replaceText(tree: DesignLayerTreeV1, layer: DesignElement, text: string, existing: readonly string[]) {
    const [first, ...others] = existing;
    if (first === undefined) {
        const id = globalThis.crypto.randomUUID();
        tree.nodes[id] = { kind: 'text', text };
        layer.children.unshift(id);
    } else {
        tree.nodes[first] = { kind: 'text', text };
        if (others.length && layer.children.includes(first)) {
            const extra = new Set(others);
            for (const id of extra) delete tree.nodes[id];
            layer.children = layer.children.filter(id => !extra.has(id));
        } else {
            // Keep the formatting elements and their children in place.
            for (const id of others) tree.nodes[id] = { kind: 'text', text: '' };
        }
    }
}

function readFrameBindingBaselines(plan: TemplateFramePlan, keys: ReadonlySet<string>) {
    const baselines = new Map<string, DesignLayerTreeV1['nodes'][string]>();
    if (!plan.activeNodeIds.some(id => {
        const layer = plan.source.layerTree.nodes[id] as DesignElement;
        const key = designBlockParameterKey(layer);
        return key !== undefined && keys.has(key) && (layer.tag === 'img'
            || (layer.styles.display === 'none' && !layer.attributes[DISPLAY_BEFORE_FILL]));
    })) return baselines;
    for (const layer of Object.values(plan.source.layerTree.nodes)) {
        const baseline = readDesignBlockBaseline(layer);
        if (!baseline) continue;
        for (const [id, authored] of Object.entries(baseline.tree.nodes)) baselines.set(id, authored);
    }
    return baselines;
}

function fillFrame(plan: TemplateFramePlan, frameId: string, row: ReturnType<typeof resolveFrameRow>, rowIndex: number,
    start: ReturnType<typeof planFrameFill>, copiedFrameIds: ReadonlyMap<string, string> | undefined): DesignFrameV1 {
    const { source, locks, activeNodeIds } = plan;
    const nodes: DesignLayerTreeV1['nodes'] = { ...source.layerTree.nodes };
    const tree: DesignLayerTreeV1 = { roots: [...source.layerTree.roots], nodes };
    const styles: Record<string, string> = { ...source.styles };
    const frame: DesignFrameV1 = {
        ...source,
        frameId,
        frameRevision: copiedFrameIds ? 1 : source.frameRevision,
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

        if (copiedFrameIds && original.attributes[DESIGN_TARGET_ATTRIBUTE] !== undefined) {
            remapDesignFrameLink(mutable().attributes, copiedFrameIds);
        }

        const key = designBlockParameterKey(original);
        if (key === undefined) continue;
        const binding = row.bindings.get(key);
        if (binding === undefined) continue;
        const fallback = row.fallbackKeys.has(key);
        const textStyle = binding.kind === 'style' && !binding.placementScoped && binding.replaceText;
        const textIds = binding.kind === 'text' || textStyle ? fillParameterTextIds(tree, original, locks) : [];
        const text = textStyle && (textIds.length > 0 || fallback);
        if (text) textBindings.add(key);
        if (fallback && start.presentNodes.has(id)) continue;
        const localBinding = text ? { kind: 'text' as const, text: binding.value } : binding;
        const effect = layerBindingEffect(tree, original, localBinding, lock, key, rowIndex, start.baselines.get(id));
        if (effect?.kind === 'text') replaceText(tree, mutable(), effect.text, textIds);
        else if (effect?.kind === 'image') {
            const nextLayer = mutable();
            if (effect.assetId !== original.assetId) {
                setDesignMediaAttribution(nextLayer, imageBindingAttribution(effect.assetId, start.baselines.get(id)));
                nextLayer.assetId = effect.assetId;
            }
            if (effect.alt !== undefined) nextLayer.attributes.alt = effect.alt;
        } else if (effect?.kind === 'style') {
            const nextLayer = mutable();
            if (binding.kind === 'boolean') {
                const display = original.styles.display;
                if (binding.visible) delete nextLayer.attributes[DISPLAY_BEFORE_FILL];
                else if (display) nextLayer.attributes[DISPLAY_BEFORE_FILL] = display;
            }
            if (effect.value === null) delete nextLayer.styles[effect.property];
            else nextLayer.styles[effect.property] = effect.value;
        }
    }
    for (const [key, binding] of row.bindings) {
        if (binding.kind !== 'style' || binding.placementScoped || textBindings.has(key)
            || (row.fallbackKeys.has(key) && start.fields.get(key)?.hasFrameStyle)) continue;
        if (!isDesignCssProperty(binding.property) || !isDesignCssValue(binding.value)) {
            invalidValue(rowIndex, key, 'The frame does not support this CSS property or value.');
        }
        styles[binding.property] = binding.value;
    }
    return frame;
}

function planPlacementFields(frame: DesignFrameV1, declarations: ReadonlyMap<string, DesignParameterV1>) {
    return Object.entries(frame.layerTree.nodes).flatMap(([rootId, layer]) => {
        if (!readDesignBlockProvenance(layer)) return [];
        const baseline = readDesignBlockBaseline(layer);
        if (!baseline) return [];
        const suffix = designPlacementScopedKey('', rootId);
        const scoped = [...declarations.keys()].filter(key => key.endsWith(suffix));
        const aliases = new Map<string, { key: string; authored: string }>();
        for (const [id, original] of Object.entries(baseline.tree.nodes)) {
            const current = frame.layerTree.nodes[id];
            if (current === undefined) continue;
            const authored = designBlockParameterKey(original);
            const renamed = readLocallyRenamedTextParameter(baseline, id, current, declarations);
            if (authored !== undefined && renamed && !renamed.key.endsWith(suffix)) {
                aliases.set(id, { key: renamed.key, authored });
            }
        }
        return scoped.length || aliases.size ? [{ rootId, suffix, scoped, aliases }] : [];
    });
}

function copyPlacementFields(frame: DesignFrameV1, plans: ReturnType<typeof planPlacementFields>,
    declarations: ReadonlyMap<string, DesignParameterV1>, filled: ReadonlyMap<string, DesignParameterV1> | undefined,
    copiedKeys: Set<string>, copiedFields: DesignParameterV1[]) {
    if (!plans.length) return frame;
    const roots = new Map(plans.map(({ rootId }) => [rootId, globalThis.crypto.randomUUID()]));
    const ids = Object.keys(frame.layerTree.nodes);
    const { layerTree } = remapDesignLayerCopy(frame.layerTree, index => {
        const original = ids[index];
        return original === undefined ? globalThis.crypto.randomUUID() : roots.get(original) ?? original;
    });
    let copy = { ...frame, layerTree };
    for (const { rootId, suffix, scoped, aliases } of plans) {
        const root = roots.get(rootId)!;
        const toScoped = (key: string) => designPlacementScopedKey(key.slice(0, -suffix.length), root);
        const copies = Object.fromEntries(scoped.map(key => [key, toScoped(key)]));
        for (const key of scoped) copy = remapDesignFrameParameter(copy, key, copies[key]!);
        for (const [id, { key, authored }] of aliases) {
            const layer = copy.layerTree.nodes[roots.get(id) ?? id];
            if (layer?.kind !== 'element') continue;
            const scopedKey = toScoped(authored);
            layer.attributes['data-design-param'] = scopedKey;
            copies[key] = scopedKey;
        }
        const keys = Object.keys(copies);
        for (const key of keys) copiedKeys.add(key);
        copiedFields.push(...copyDesignLayerParameters(keys.map(key => filled?.get(key) ?? declarations.get(key)!), copies));
    }
    return copy;
}

/** Inserting an existing placement again gives it independent fields for Inspector edits and Fill. */
export function copyCollidingDesignPlacementFields(frame: DesignFrameV1, declarations: ReadonlyMap<string, DesignParameterV1>,
    target: ReadonlyMap<string, DesignParameterV1>) {
    const plans = planPlacementFields(frame, declarations).filter(({ scoped, aliases }) =>
        scoped.some(key => target.has(key)) || [...aliases.values()].some(({ key }) => target.has(key)));
    const copiedKeys = new Set<string>();
    const copiedFields: DesignParameterV1[] = [];
    const copy = copyPlacementFields(frame, plans, declarations, undefined, copiedKeys, copiedFields);
    return { frame: copy, copiedFields, copiedKeys };
}

/** Instantiate the whole batch before the caller writes any new Artifacts. */
export function applyDesignParameters(work: DesignWorkV1, media: DesignParameterMedia | undefined,
    input: DesignParameterBatchInput, existingAssets: DesignParameterAssets | undefined = media?.assets,
    projectedViewports?: readonly DesignWorkV1['viewports'][number][], { inPlace = false, onTargets }: {
        inPlace?: boolean;
        onTargets?: (targets: DesignFillTargets) => void;
    } = {}): DesignParameterWork[] {
    const { rows, frameIds, viewportId: selectedViewportId, output } = DesignParameterBatchInputSchema.parse(input);
    const selected = frameIds === undefined ? Object.keys(work.frames) : [...new Set(frameIds)];
    if (!selected.length || selected.some(id => !Object.hasOwn(work.frames, id))) {
        invalidValue(0, 'frameIds', 'Select at least one existing frame.');
    }
    let viewport: DesignWorkV1['viewports'][number] | undefined;
    if (selectedViewportId !== undefined) {
        const viewports = projectedViewports ?? designViewports(work);
        viewport = viewports.find(candidate => candidate.id === selectedViewportId);
        if (!viewport || selected.some(id => !designFrameViewports(work, id, viewports).some(size => size.id === selectedViewportId))) {
            invalidValue(0, 'viewportId', 'Select a size available on the selected frames.');
        }
    }
    const outputViewports = !inPlace && viewport && !work.viewports.some(candidate => candidate.id === viewport.id)
        ? [...work.viewports, viewport] : work.viewports;
    const parameters = new Map(work.parameters?.map(parameter => [parameter.key, parameter]));
    const modes = new Set(work.themeModes.map(mode => mode.id));
    const workAssets = new Set(work.assets);
    const { plans: framePlans, selection } = selectFillFrames(work, selected);
    if (onTargets) {
        const keys = new Set(rows.flatMap(row => Object.keys(row.values)));
        const targets = Object.fromEntries([...keys].map(key => [
            key, (selection.targets.get(key) ?? []).map(({ frame, nodeId }) => JSON.stringify([frame.source.frameId, nodeId])).sort(),
        ]));
        onTargets(targets);
    }
    const { retained } = selection;
    const starts = new Map([...framePlans].map(([id, plan]) => [id, planFrameFill(work, plan, selection)]));
    const perRow = output === 'per-row';
    const group = !perRow && rows.length > 1;
    const retainedFields = new Map(retained.map(parameter => [parameter.key, parameter]));
    const bulkPlacements = group && retained.length ? new Map([...framePlans].map(([id, plan]) =>
        [id, planPlacementFields(plan.source, retainedFields)] as const)) : undefined;
    const copiedKeys = new Set<string>();
    const copiedFields: DesignParameterV1[] = [];
    const outputWorks: DesignParameterWork[] = [];
    function newWork(title?: string): DesignParameterWork {
        const generated: DesignParameterWork = {
            title, media, frames: [],
            work: { ...work, viewports: outputViewports, assets: [...work.assets],
                roots: inPlace ? work.roots : [],
                nodes: inPlace ? work.nodes : {},
                frames: inPlace ? { ...work.frames } : {},
                ...(work.parameters ? { parameters: inPlace ? work.parameters : retained } : {}) },
        };
        outputWorks.push(generated);
        return generated;
    }
    const combined = perRow ? undefined : newWork(rows.length === 1 ? rows[0]!.title : undefined);
    for (const [rowIndex, row] of rows.entries()) {
        for (const key of Object.keys(row.values)) {
            if (!parameters.has(key)) invalidValue(rowIndex, key, 'The parameter is undeclared.');
        }
        if (row.modeId !== undefined && !modes.has(row.modeId)) invalidValue(rowIndex, 'modeId', 'The theme mode is missing.');
        const added = new Map<string, DesignPackageAssetV1>();
        const filled = new Map<string, DesignParameterV1>();
        const resolvedBindings = new Map<string, Binding>();
        const result = combined ?? newWork(row.title);
        const copiedFrameIds = inPlace ? undefined : new Map(selected.map(id => [id, globalThis.crypto.randomUUID()]));
        if (copiedFrameIds) {
            const children = [...copiedFrameIds.values()];
            if (group) {
                const groupId = globalThis.crypto.randomUUID();
                result.work.roots.push(groupId);
                result.work.nodes[groupId] = { kind: 'variant', title: row.title ?? `Item ${rowIndex + 1}`, children };
            } else {
                result.work.roots.push(...children);
            }
        }
        for (const sourceFrameId of selected) {
            const frameId = copiedFrameIds?.get(sourceFrameId) ?? sourceFrameId;
            const start = starts.get(sourceFrameId)!;
            const resolved = resolveFrameRow(workAssets, existingAssets, row, rowIndex, parameters, modes, start, added, filled, resolvedBindings);
            let frame = fillFrame(framePlans.get(sourceFrameId)!, frameId, resolved, rowIndex, start, copiedFrameIds);
            const placements = bulkPlacements?.get(sourceFrameId);
            if (placements?.length) {
                frame = copyPlacementFields(frame, placements, retainedFields, filled, copiedKeys, copiedFields);
            }
            if (!inPlace && viewport) frame.viewportId = viewport.id;
            const { frameRevision, viewportId, modeId } = frame;
            result.work.frames[frameId] = frame;
            if (copiedFrameIds) {
                result.work.nodes[frameId] = { kind: 'frame', title: work.nodes[sourceFrameId]!.title, children: [] };
            }
            result.frames.push({ rowIndex, sourceFrameId, frameId, frameRevision,
                ...(viewportId === undefined ? {} : { viewportId }), ...(modeId === undefined ? {} : { modeId }) });
        }
        if (!group && work.parameters) {
            result.work.parameters = (inPlace ? work.parameters : retained).map(parameter => filled.get(parameter.key) ?? parameter);
        }
        if (added.size > 0) {
            const assets = new Map(result.media?.assets);
            for (const [id, asset] of added) assets.set(id, asset);
            result.media = { assets, fontFaces: result.media?.fontFaces ?? [] };
            result.work.assets = [...new Set([...result.work.assets, ...added.keys()])];
        }
    }
    if (combined && copiedFields.length) {
        const selected = new Set([...retained.map(field => field.key).filter(key => !copiedKeys.has(key)),
            ...copiedFields.map(field => field.key)]);
        for (const frame of Object.values(combined.work.frames)) {
            for (const layer of Object.values(frame.layerTree.nodes)) {
                const key = designBlockParameterKey(layer);
                if (key !== undefined && copiedKeys.has(key)) selected.add(key);
            }
        }
        combined.work.parameters = includeDesignParameterControllers([...retained, ...copiedFields], selected);
    }
    return outputWorks;
}

/** The Work with these frames filled under their own ids, before a new design is made of it: what Fill shows. */
export function fillDesignFrames(work: DesignWorkV1, media: DesignParameterMedia | undefined,
    values: DesignParameterBatchInput['rows'][number]['values'], frameIds?: readonly string[]): DesignParameterWork {
    const [filled] = applyDesignParameters(work, media, { rows: [{ values }], ...(frameIds ? { frameIds: [...frameIds] } : {}) },
        undefined, undefined, { inPlace: true });
    return filled!;
}
