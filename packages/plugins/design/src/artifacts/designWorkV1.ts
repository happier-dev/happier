import { z } from 'zod/v4';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { CanvasEditOperationV1Schema, CanvasInsertLayersV1Schema, DESIGN_LAYER_EDIT_BATCH_LIMIT_V1 } from '@happier-dev/plugin-sdk/resources';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { designId, DesignLayerTreeV1Schema, DesignStylesV1Schema, DesignStylesheetV1Schema, importDesignHtml, isDesignForest, replaceDesignCssValue,
    type DesignLayerTreeV1, type DesignLayerV1 } from './designMarkup.js';
import { DesignBreakpointsV1Schema, DesignTokenModesV1Schema, DesignTokensV1Schema, type DesignTokenModeV1 } from './designSystemV1.js';
import { inlineDesignCascade } from './designCode.js';

export { DesignLayerTreeV1Schema, type DesignLayerTreeV1, type DesignLayerV1 } from './designMarkup.js';

export const DesignPageNodeV1Schema = z.strictObject({
    kind: z.enum(['screen', 'variant', 'state', 'frame']), title: z.string(), children: z.array(designId),
});

export const DesignViewportV1Schema = z.strictObject({
    id: designId, name: z.string(), width: z.number().int().positive(), height: z.number().int().positive(),
    minWidth: z.number().int().positive().optional(), maxWidth: z.number().int().positive().optional(),
}).refine(value => value.minWidth === undefined || value.maxWidth === undefined || value.minWidth <= value.maxWidth);

export const DesignFrameV1Schema = z.strictObject({
    frameId: designId, frameRevision: z.number().int().positive(), layerTree: DesignLayerTreeV1Schema,
    stylesheet: DesignStylesheetV1Schema, styles: DesignStylesV1Schema,
    viewportId: z.optional(designId), modeId: z.optional(designId),
});
export type DesignFrameV1 = z.infer<typeof DesignFrameV1Schema>;

export const DesignWorkV1Schema = z.strictObject({
    v: z.literal(1), kind: z.literal(DESIGN_WORK_ARTIFACT_KIND_V1),
    roots: z.array(designId), nodes: z.record(designId, DesignPageNodeV1Schema),
    frames: z.record(designId, DesignFrameV1Schema), viewports: z.array(DesignViewportV1Schema),
    themeModes: DesignTokenModesV1Schema, breakpoints: z.optional(DesignBreakpointsV1Schema),
    designSystem: z.strictObject({ serverId: designId, artifactId: designId, bodyVersion: z.number().int().positive() }).optional(),
    assets: z.array(designId),
}).refine(work => {
    if (!isDesignForest(work.roots, work.nodes, node => node.children)) return false;
    const viewportIds = new Set(work.viewports.map(viewport => viewport.id));
    const modeIds = new Set(work.themeModes.map(mode => mode.id));
    const assetIds = new Set(work.assets);
    return viewportIds.size === work.viewports.length && assetIds.size === work.assets.length
        && Object.entries(work.nodes).every(([id, node]) => (node.kind === 'frame') === Object.hasOwn(work.frames, id))
        && Object.entries(work.frames).every(([id, frame]) => work.nodes[id]?.kind === 'frame' && frame.frameId === id
            && (frame.viewportId === undefined || viewportIds.has(frame.viewportId))
            && (frame.modeId === undefined || modeIds.has(frame.modeId))
            && Object.values(frame.layerTree.nodes).every(node =>
                node.kind === 'text' || node.assetId === undefined || assetIds.has(node.assetId)));
}, { message: 'Invalid Design scene tree or frame references' });
export type DesignWorkV1 = z.infer<typeof DesignWorkV1Schema>;

export function advanceDesignFrameRevisions(work: DesignWorkV1, bodyVersion: number, affected: (frame: DesignFrameV1) => boolean): DesignWorkV1 {
    return { ...work, frames: Object.fromEntries(Object.entries(work.frames).map(([id, frame]) =>
        [id, affected(frame) ? { ...frame, frameRevision: Math.max(frame.frameRevision, bodyVersion) } : frame])) };
}

/** Projections of an accepted token write use the same scene revision rules as the writer. */
export function setDesignWorkModeTokens(work: DesignWorkV1, modeId: string, tokens: Record<string, string>, bodyVersion: number): DesignWorkV1 {
    if (!work.themeModes.some(mode => mode.id === modeId)) invalidEdit('The selected Design mode is missing.');
    return {
        ...advanceDesignFrameRevisions(work, bodyVersion, frame => frame.modeId === modeId),
        themeModes: work.themeModes.map(mode => mode.id === modeId ? { ...mode, tokens } : mode),
    };
}

const position = { parentId: z.union([designId, z.null()]), index: z.number().int().nonnegative().optional() };
const addressed = { nodeId: designId };

export const DesignLayerEditV1Schema = z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('insert_html'), ...position, html: z.string() }),
    z.strictObject({ ...CanvasInsertLayersV1Schema.shape, layerTree: DesignLayerTreeV1Schema }),
    z.strictObject({ op: z.literal('duplicate'), ...addressed, ...position }),
    z.strictObject({ op: z.literal('replace_html'), ...addressed, html: z.string() }),
    z.strictObject({ op: z.literal('set_stylesheet'), stylesheet: z.string() }),
    z.strictObject({ op: z.literal('make_token'), ...addressed, modeId: designId,
        token: DesignTokensV1Schema.keyType, value: DesignTokensV1Schema.valueType }),
    z.strictObject({ op: z.literal('restore_token_binding'), modeId: designId, token: DesignTokensV1Schema.keyType,
        value: DesignTokensV1Schema.valueType.nullable(), layers: z.record(designId, z.record(z.string(), z.string().nullable())) }),
    ...CanvasEditOperationV1Schema.def.options.filter(operation => operation !== CanvasInsertLayersV1Schema),
]);
export type DesignLayerEditV1 = z.infer<typeof DesignLayerEditV1Schema>;

/** The explicit Action batch size comes from the approved Design input contract. */
export const DesignLayerEditBatchV1Schema = z.array(DesignLayerEditV1Schema).min(1).max(DESIGN_LAYER_EDIT_BATCH_LIMIT_V1);

export function designLayerEditUsesMode(edit: DesignLayerEditV1): boolean {
    return edit.op === 'make_token' || edit.op === 'restore_token_binding';
}

function invalidEdit(message: string): never {
    throw new PluginError({ code: 'design_invalid_edit', message });
}

export function designLayerLocation(tree: DesignLayerTreeV1, nodeId: string): { parentId: string | null; index: number } | null {
    const root = tree.roots.indexOf(nodeId);
    if (root >= 0) return { parentId: null, index: root };
    for (const [parentId, parent] of Object.entries(tree.nodes)) {
        if (parent.kind !== 'element') continue;
        const index = parent.children.indexOf(nodeId);
        if (index >= 0) return { parentId, index };
    }
    return null;
}

export function collectDesignLayerSubtree(tree: DesignLayerTreeV1, root: string): DesignLayerTreeV1 {
    const pending = [root];
    const nodes: DesignLayerTreeV1['nodes'] = {};
    while (pending.length) {
        const id = pending.pop()!;
        if (!Object.hasOwn(tree.nodes, id)) invalidEdit('The selected layer is missing.');
        const layer = tree.nodes[id]!;
        nodes[id] = layer;
        if (layer.kind === 'element') pending.push(...layer.children);
    }
    return { roots: [root], nodes };
}

export function remapDesignLayerIds(subtree: DesignLayerTreeV1, nextId: (index: number) => string): DesignLayerTreeV1 {
    const ids = new Map(Object.keys(subtree.nodes).map((id, index) => [id, nextId(index)]));
    return {
        roots: subtree.roots.map(id => ids.get(id)!),
        nodes: Object.fromEntries(Object.entries(subtree.nodes).map(([id, layer]) => [ids.get(id)!,
            layer.kind === 'text' ? { ...layer } : { ...structuredClone(layer), children: layer.children.map(child => ids.get(child)!) },
        ])),
    };
}

function updateProperties(target: Record<string, string>, patch: Record<string, string | null>) {
    const inverse: Record<string, string | null> = Object.create(null);
    for (const [key, value] of Object.entries(patch)) {
        inverse[key] = Object.hasOwn(target, key) ? target[key]! : null;
        if (value === null) delete target[key];
        else Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
    }
    return inverse;
}

function applyDesignLayerEdits(frame: DesignFrameV1, operations: readonly DesignLayerEditV1[],
    revision: number, modes?: ReadonlyMap<string, DesignTokenModeV1>) {
    const next = structuredClone(frame);
    const tree = next.layerTree;
    const inverse: DesignLayerEditV1[][] = [];
    const changedModes = new Map<string, DesignTokenModeV1>();

    function modeFor(modeId: string) {
        const mode = changedModes.get(modeId) ?? modes?.get(modeId);
        if (!mode) invalidEdit('The selected Design mode is missing.');
        return mode;
    }
    function applyTokenBinding(edit: Extract<DesignLayerEditV1, { op: 'restore_token_binding' }>): DesignLayerEditV1 {
        const mode = modeFor(edit.modeId);
        const previous = Object.hasOwn(mode.tokens, edit.token) ? mode.tokens[edit.token]! : null;
        if (previous !== edit.value) {
            const tokens = { ...mode.tokens };
            updateProperties(tokens, { [edit.token]: edit.value });
            if (!DesignTokensV1Schema.safeParse(tokens).success) invalidEdit('The batch contains invalid tokens.');
            changedModes.set(mode.id, { ...mode, tokens });
        }
        const layers = Object.fromEntries(Object.entries(edit.layers).map(([id, styles]) =>
            [id, updateProperties(element(id).styles, styles)]));
        return { ...edit, value: previous, layers };
    }

    function node(id: string): DesignLayerV1 {
        if (!Object.hasOwn(tree.nodes, id)) invalidEdit('The selected layer is missing.');
        return tree.nodes[id]!;
    }
    function element(id: string) {
        const selected = node(id);
        if (selected.kind !== 'element') invalidEdit('The selected layer is text.');
        return selected;
    }
    function children(parentId: string | null) {
        return parentId === null ? tree.roots : element(parentId).children;
    }
    function location(id: string) {
        node(id);
        return designLayerLocation(tree, id) ?? invalidEdit('The selected layer has no parent.');
    }
    function remove(id: string) {
        const source = location(id);
        const layerTree = collectDesignLayerSubtree(tree, id);
        children(source.parentId).splice(source.index, 1);
        for (const key of Object.keys(layerTree.nodes)) delete tree.nodes[key];
        return { op: 'insert_layers' as const, ...source, layerTree };
    }
    function insert(at: { parentId: string | null; index?: number }, layers: DesignLayerTreeV1): DesignLayerEditV1[] {
        const list = children(at.parentId);
        const index = at.index ?? list.length;
        if (index > list.length) invalidEdit('The layer position is outside its parent.');
        if (Object.keys(layers.nodes).some(id => Object.hasOwn(tree.nodes, id))) invalidEdit('A layer identity already exists.');
        Object.assign(tree.nodes, layers.nodes);
        list.splice(index, 0, ...layers.roots);
        return layers.roots.map(nodeId => ({ op: 'delete', nodeId }));
    }

    for (const edit of operations) {
        switch (edit.op) {
            case 'set_text': {
                const selected = node(edit.nodeId);
                if (selected.kind !== 'text') invalidEdit('The selected layer has no text value.');
                inverse.push([{ ...edit, text: selected.text }]);
                selected.text = edit.text;
                break;
            }
            case 'set_styles':
                inverse.push([{ ...edit, styles: updateProperties(element(edit.nodeId).styles, edit.styles) }]);
                break;
            case 'set_frame_styles':
                inverse.push([{ ...edit, styles: updateProperties(next.styles, edit.styles) }]);
                break;
            case 'set_stylesheet': {
                const parsed = DesignStylesheetV1Schema.safeParse(edit.stylesheet);
                if (!parsed.success) invalidEdit('The stylesheet is invalid.');
                inverse.push([{ ...edit, stylesheet: next.stylesheet }]);
                next.stylesheet = parsed.data;
                break;
            }
            case 'make_token': {
                const { tokens } = modeFor(edit.modeId);
                if (Object.hasOwn(tokens, edit.token) && tokens[edit.token] !== edit.value) {
                    invalidEdit('This token name is already in use with a different value.');
                }
                const subtree = collectDesignLayerSubtree(tree, edit.nodeId);
                const cascade = inlineDesignCascade(next);
                const layers: Record<string, Record<string, string>> = Object.create(null);
                for (const [id, layer] of Object.entries(subtree.nodes)) {
                    if (layer.kind !== 'element') continue;
                    const styles = Object.fromEntries(Object.entries(cascade.get(id) ?? {}).flatMap(([name, value]) => {
                        const bound = replaceDesignCssValue(value, edit.value, `var(${edit.token})`);
                        return bound === value ? [] : [[name, bound]];
                    }));
                    if (Object.keys(styles).length) layers[id] = styles;
                }
                if (!Object.keys(layers).length) invalidEdit('The token value was not found in the selected layers.');
                inverse.push([applyTokenBinding({ op: 'restore_token_binding', modeId: edit.modeId,
                    token: edit.token, value: edit.value, layers })]);
                break;
            }
            case 'restore_token_binding':
                inverse.push([applyTokenBinding(edit)]);
                break;
            case 'set_attributes':
                inverse.push([{ ...edit, attributes: updateProperties(element(edit.nodeId).attributes, edit.attributes) }]);
                break;
            case 'insert_html':
                inverse.push(insert(edit, importDesignHtml(edit.html)));
                break;
            case 'insert_layers':
                inverse.push(insert(edit, structuredClone(edit.layerTree)));
                break;
            case 'move': {
                const from = location(edit.nodeId);
                if (edit.parentId !== null && Object.hasOwn(collectDesignLayerSubtree(tree, edit.nodeId).nodes, edit.parentId)) {
                    invalidEdit('A layer cannot move inside itself.');
                }
                children(from.parentId).splice(from.index, 1);
                const to = children(edit.parentId);
                const index = edit.index ?? to.length;
                if (index > to.length) invalidEdit('The layer position is outside its parent.');
                to.splice(index, 0, edit.nodeId);
                inverse.push([{ op: 'move', nodeId: edit.nodeId, ...from }]);
                break;
            }
            case 'duplicate': {
                const source = collectDesignLayerSubtree(tree, edit.nodeId);
                inverse.push(insert(edit, remapDesignLayerIds(source, () => globalThis.crypto.randomUUID())));
                break;
            }
            case 'delete':
                inverse.push([remove(edit.nodeId)]);
                break;
            case 'replace_html': {
                const recovery = remove(edit.nodeId);
                inverse.push([...insert(recovery, importDesignHtml(edit.html)), recovery]);
                break;
            }
        }
    }
    // Both scene writes and inverse operations use this same safe frame boundary.
    const parsed = DesignFrameV1Schema.safeParse({ ...next, frameRevision: Math.max(revision, frame.frameRevision + 1) });
    if (!parsed.success) invalidEdit('The batch contains invalid layer properties.');
    return { frame: parsed.data, inverse: inverse.reverse().flat(), changedModes };
}

export function editLayers(frame: DesignFrameV1, operations: readonly DesignLayerEditV1[], revision: number) {
    const edited = applyDesignLayerEdits(frame, operations, revision);
    return { frame: edited.frame, inverse: edited.inverse };
}

export function editDesignWorkLayers(work: DesignWorkV1, frameId: string, operations: readonly DesignLayerEditV1[], revision: number) {
    const frame = work.frames[frameId];
    if (!frame) invalidEdit('The selected frame is missing.');
    const { frame: replacement, inverse, changedModes } = applyDesignLayerEdits(frame, operations, revision,
        operations.some(designLayerEditUsesMode) ? new Map(work.themeModes.map(mode => [mode.id, mode])) : undefined);
    const affected = changedModes.size
        ? advanceDesignFrameRevisions(work, revision, frame => frame.modeId !== undefined && changedModes.has(frame.modeId))
        : work;
    return {
        work: { ...affected, frames: { ...affected.frames, [frameId]: replacement },
            themeModes: work.themeModes.map(mode => changedModes.get(mode.id) ?? mode) },
        inverse,
    };
}

/** A restored scene is a new Artifact head, including any reintroduced frames. */
export function restoreDesignWork(current: DesignWorkV1, historical: DesignWorkV1, revision: number): DesignWorkV1 {
    return {
        ...historical,
        frames: Object.fromEntries(Object.entries(historical.frames).map(([id, frame]) =>
            [id, { ...frame, frameRevision: Math.max(revision, (current.frames[id]?.frameRevision ?? 0) + 1) }])),
    };
}
