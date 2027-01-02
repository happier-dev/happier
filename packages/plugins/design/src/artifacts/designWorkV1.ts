import { z } from 'zod';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { CanvasEditOperationV1Schema, CanvasInsertLayersV1Schema } from '@happier-dev/plugin-sdk/resources';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { DESIGN_BLOCK_BASE_ATTRIBUTE, designCssPropertyNames, designId, designLayerCanContainChildren, designTreeHasBlockProvenance, DesignLayerTreeV1Schema, DesignLayerV1Schema, DesignStylesV1Schema, DesignStylesheetV1Schema, importDesignHtml, isDesignCssValue, isDesignForest, mapDesignSvgPresentationAttributes, renameDesignCssVariables, replaceDesignCssValue, sameDesignInlineStyles, sameDesignLayer, sameDesignLayerTree,
    type DesignLayerTreeV1, type DesignLayerV1 } from './designMarkup.js';
import { DESIGN_MEDIA_CREDIT_ATTRIBUTES, remapDesignMediaAsset } from './designUnsplashPhoto.js';
import { DesignBreakpointsV1Schema, DesignTokenModesV1Schema, DesignTokensV1Schema, type DesignTokenModeV1 } from './designSystemV1.js';
import { DesignParameterKeyV1Schema, DesignParametersV1Schema, type DesignParameterV1 } from './designParameterSchema.js';
export { DesignParameterV1Schema, DesignParametersV1Schema, isDesignParameterRangeValue, type DesignParameterV1 } from './designParameterSchema.js';
import { inlineDesignCascade, projectDesignStylesheetForLocks } from './designCode.js';
import { designDefinitionSvg, designGradeId, designGradeReference, isDesignGradeId, readDesignLayerMaskReferenceIds, remapDesignCopyMasks, remapDesignGradeReference, resolveDesignCopyMasks } from './designReferences.js';

export { DesignLayerTreeV1Schema, type DesignLayerTreeV1, type DesignLayerV1 } from './designMarkup.js';

export const DesignPageNodeV1Schema = z.strictObject({
    kind: z.enum(['screen', 'variant', 'state', 'frame']), title: z.string(), children: z.array(designId),
});

export const DesignViewportV1Schema = z.strictObject({
    id: designId, name: z.string(), width: z.number().int().positive(), height: z.number().int().positive(),
    minWidth: z.number().int().positive().optional(), maxWidth: z.number().int().positive().optional(),
    /** The size came with one frame: frames that follow the Work's sizes don't draw at it. */
    frameOnly: z.literal(true).optional(),
}).refine(value => value.minWidth === undefined || value.maxWidth === undefined || value.minWidth <= value.maxWidth,
    { message: 'The minimum viewport width must be at most the maximum width.' });

export const DesignFrameV1Schema = z.strictObject({
    frameId: designId, frameRevision: z.number().int().positive(), layerTree: DesignLayerTreeV1Schema,
    stylesheet: DesignStylesheetV1Schema, styles: DesignStylesV1Schema,
    viewportId: z.optional(designId), modeId: z.optional(designId),
});
export type DesignFrameV1 = z.infer<typeof DesignFrameV1Schema>;

/** Parameter defaults that name an image or a mode the Work doesn't have. */
export function findMissingDesignParameterDefaults(work: Readonly<{
    parameters?: readonly DesignParameterV1[] | undefined; assets: readonly string[]; themeModes: readonly Readonly<{ id: string }>[];
}>) {
    const missing: { index: number; field: 'defaultAssetId' | 'defaultModeId'; message: string }[] = [];
    if (!work.parameters) return missing;
    const assets = new Set(work.assets);
    const modes = new Set(work.themeModes.map(mode => mode.id));
    for (const [index, parameter] of work.parameters.entries()) {
        if (parameter.kind === 'image' && parameter.defaultAssetId !== undefined && !assets.has(parameter.defaultAssetId)) {
            missing.push({ index, field: 'defaultAssetId', message: 'The default Design asset is missing.' });
        }
        if (parameter.kind === 'mode' && parameter.defaultModeId !== undefined && !modes.has(parameter.defaultModeId)) {
            missing.push({ index, field: 'defaultModeId', message: 'The default Design mode is missing.' });
        }
    }
    return missing;
}

export const DesignWorkV1Schema = z.strictObject({
    v: z.literal(1), kind: z.literal(DESIGN_WORK_ARTIFACT_KIND_V1),
    roots: z.array(designId), nodes: z.record(designId, DesignPageNodeV1Schema),
    frames: z.record(designId, DesignFrameV1Schema), viewports: z.array(DesignViewportV1Schema),
    themeModes: DesignTokenModesV1Schema, breakpoints: z.optional(DesignBreakpointsV1Schema),
    designSystem: z.strictObject({ serverId: designId, artifactId: designId, bodyVersion: z.number().int().positive() }).optional(),
    assets: z.array(designId), parameters: DesignParametersV1Schema.optional(),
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
}, { message: 'Invalid Design scene tree or frame references' }).superRefine((work, context) => {
    for (const { index, field, message } of findMissingDesignParameterDefaults(work)) {
        context.addIssue({ code: 'custom', path: ['parameters', index, field], message });
    }
});
export type DesignWorkV1 = z.infer<typeof DesignWorkV1Schema>;

export function collectDesignFrameAssetIds(frame: Pick<DesignFrameV1, 'layerTree'>): string[] {
    const ids = new Set<string>();
    for (const node of Object.values(frame.layerTree.nodes)) {
        if (node.kind === 'element' && node.assetId !== undefined) ids.add(node.assetId);
    }
    return [...ids];
}

/** Byte operands directly referenced by the Work's frames, defaults or registered font faces. */
export function collectDesignSceneAssetIds(work: DesignWorkV1, fontFaces: readonly Readonly<{ assetId: string }>[] = []) {
    const assets = new Set(fontFaces.map(face => face.assetId));
    for (const frame of Object.values(work.frames)) {
        for (const id of collectDesignFrameAssetIds(frame)) assets.add(id);
    }
    for (const parameter of work.parameters ?? []) {
        if (parameter.kind === 'image' && parameter.defaultAssetId) assets.add(parameter.defaultAssetId);
    }
    return assets;
}

/** Newly frozen previews carry the Work scene without editable source operands. */
export const DesignPreviewV1Schema = DesignWorkV1Schema.safeExtend({
    designSystem: z.never().optional(),
    parameters: z.never().optional(),
}).refine(preview => !Object.values(preview.frames).some(frame => designTreeHasBlockProvenance(frame.layerTree)), {
    message: 'A frozen Design preview cannot contain source block provenance.',
});
export type DesignPreviewV1 = z.infer<typeof DesignPreviewV1Schema>;

/** The frame a new design starts with. */
export const DESIGN_STARTER_FRAME_ID = 'frame-1';

/** Nobody has drawn in it or named it: both would advance its revision. */
export function isUntouchedDesignStarterFrame(frame: DesignFrameV1): boolean {
    return frame.frameId === DESIGN_STARTER_FRAME_ID && frame.frameRevision === 1 && frame.layerTree.roots.length === 0;
}

export function advanceDesignFrameRevisions(work: DesignWorkV1, bodyVersion: number, affected: (frame: DesignFrameV1) => boolean): DesignWorkV1 {
    return { ...work, frames: Object.fromEntries(Object.entries(work.frames).map(([id, frame]) =>
        [id, affected(frame) ? { ...frame, frameRevision: Math.max(frame.frameRevision, bodyVersion) } : frame])) };
}

export function setDesignWorkPages(work: DesignWorkV1, { roots, nodes }: Pick<DesignWorkV1, 'roots' | 'nodes'>): DesignWorkV1 {
    const frames = Object.fromEntries(Object.entries(work.frames).filter(([id]) => nodes[id]?.kind === 'frame'));
    return { ...work, roots, nodes, frames };
}

export function setDesignWorkViewports(work: DesignWorkV1, viewports: DesignWorkV1['viewports'], bodyVersion: number): DesignWorkV1 {
    const previous = new Map(work.viewports.map(viewport => [viewport.id, viewport]));
    const changed = new Set(viewports.filter(viewport => !pluginJsonValuesEqual(viewport, previous.get(viewport.id)))
        .map(viewport => viewport.id));
    return {
        ...advanceDesignFrameRevisions(work, bodyVersion, frame => frame.viewportId !== undefined && changed.has(frame.viewportId)),
        viewports,
    };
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
    z.strictObject({ ...CanvasInsertLayersV1Schema.shape, layerTree: DesignLayerTreeV1Schema,
        parameterCopies: z.record(DesignParameterKeyV1Schema, DesignParameterKeyV1Schema).optional(),
        copiedParameters: DesignParametersV1Schema.optional() }),
    z.strictObject({ op: z.literal('duplicate'), ...addressed, ...position }),
    z.strictObject({ op: z.literal('replace_html'), ...addressed, html: z.string() }),
    z.strictObject({ op: z.literal('set_stylesheet'), stylesheet: z.string() }),
    z.strictObject({ op: z.literal('set_frame_mode'), modeId: z.union([designId, z.null()]) }),
    z.strictObject({ op: z.literal('set_parameters'), parameters: DesignParametersV1Schema }),
    z.strictObject({ op: z.literal('rename_parameter'), from: DesignParameterKeyV1Schema, to: DesignParameterKeyV1Schema }),
    z.strictObject({ op: z.literal('make_token'), ...addressed, modeId: designId,
        token: DesignTokensV1Schema.keyType, value: DesignTokensV1Schema.valueType }),
    z.strictObject({ op: z.literal('restore_token_binding'), modeId: designId, token: DesignTokensV1Schema.keyType,
        value: DesignTokensV1Schema.valueType.nullable(), layers: z.record(designId, z.record(z.string(), z.string().nullable())) }),
    ...CanvasEditOperationV1Schema.def.options.filter(
        (operation): operation is Exclude<typeof operation, typeof CanvasInsertLayersV1Schema> =>
            operation !== CanvasInsertLayersV1Schema,
    ),
]);
export type DesignLayerEditV1 = z.infer<typeof DesignLayerEditV1Schema>;

export function designImageBindingEdit(nodeId: string, assetId: string | undefined) {
    return assetId === undefined
        ? { op: 'clear_asset', nodeId } as const
        : { op: 'set_asset', nodeId, assetId } as const;
}

/** The explicit Action batch size comes from the approved Design input contract. */
export const DesignLayerEditBatchV1Schema = z.array(DesignLayerEditV1Schema).min(1);

export function designLayerEditUsesMode(edit: DesignLayerEditV1): boolean {
    return edit.op === 'set_frame_mode' || edit.op === 'make_token' || edit.op === 'restore_token_binding';
}

export function designLayerEditRemovesToken(edit: DesignLayerEditV1):
    edit is Extract<DesignLayerEditV1, { op: 'restore_token_binding' }> & { value: null } {
    return edit.op === 'restore_token_binding' && edit.value === null;
}

export function designLayerEditUsesParameters(edit: DesignLayerEditV1): boolean {
    return edit.op === 'set_parameters' || edit.op === 'rename_parameter';
}

/** These edits use the Work as their basis even when sent through a single frame. */
export function designLayerEditRequiresWorkRevision(edit: DesignLayerEditV1): boolean {
    return designLayerEditUsesMode(edit) || designLayerEditUsesParameters(edit);
}

/** The mistake furthest inside the input: a union reports its own place, which says nothing about the layer or field to correct. */
export function deepestIssue(issues: readonly z.core.$ZodIssue[]): Readonly<{ path: readonly PropertyKey[]; message: string }> | undefined {
    return issues.map((issue) => {
        const nested = issue.code === 'invalid_union' ? deepestIssue(issue.errors.flat()) : undefined;
        return nested ? { path: [...issue.path, ...nested.path], message: nested.message } : issue;
    }).reduce<ReturnType<typeof deepestIssue>>((deepest, issue) => deepest && deepest.path.length >= issue.path.length ? deepest : issue, undefined);
}

function invalidEdit(message: string): never {
    throw new PluginError({ code: 'design_invalid_edit', message });
}

/** A caller that guessed a frame reads which ones there are, so the next edit can name one of them. */
export function readDesignFrame(work: DesignWorkV1, frameId: string): DesignFrameV1 {
    const frame = Object.hasOwn(work.frames, frameId) ? work.frames[frameId] : undefined;
    if (frame) return frame;
    const frames = Object.keys(work.frames).map(id => `${id} (${work.nodes[id]?.title ?? id})`);
    return invalidEdit(frames.length ? `This design has no frame "${frameId}". Its frames: ${frames.join(', ')}.` : 'This design has no frames yet.');
}

type TreeLocationIndex = {
    roots: readonly string[];
    byId: Map<string, { parentId: string | null; index: number }>;
};
const treeLocationIndexCache = new WeakMap<DesignLayerTreeV1['nodes'], TreeLocationIndex>();

function buildTreeLocationIndex(tree: DesignLayerTreeV1): TreeLocationIndex {
    const byId = new Map<string, { parentId: string | null; index: number }>();
    const { roots, nodes } = tree;
    for (let index = 0; index < roots.length; index += 1) {
        byId.set(roots[index]!, { parentId: null, index });
    }
    for (const parentId in nodes) {
        if (!Object.hasOwn(nodes, parentId)) continue;
        const parent = nodes[parentId]!;
        if (parent.kind !== 'element') continue;
        const { children } = parent;
        for (let index = 0; index < children.length; index += 1) {
            byId.set(children[index]!, { parentId, index });
        }
    }
    const entry: TreeLocationIndex = { roots, byId };
    treeLocationIndexCache.set(nodes, entry);
    return entry;
}

function verifyTreeLocation(tree: DesignLayerTreeV1, nodeId: string, loc: { parentId: string | null; index: number }): boolean {
    if (loc.parentId === null) return tree.roots[loc.index] === nodeId;
    const parent = tree.nodes[loc.parentId];
    return parent?.kind === 'element' && parent.children[loc.index] === nodeId;
}

export function designLayerLocation(tree: DesignLayerTreeV1, nodeId: string): { parentId: string | null; index: number } | null {
    let index = treeLocationIndexCache.get(tree.nodes);
    if (!index || index.roots !== tree.roots) {
        index = buildTreeLocationIndex(tree);
    }
    let loc = index.byId.get(nodeId);
    if (loc) {
        if (verifyTreeLocation(tree, nodeId, loc)) return { parentId: loc.parentId, index: loc.index };
        index = buildTreeLocationIndex(tree);
        loc = index.byId.get(nodeId);
        return loc ? { parentId: loc.parentId, index: loc.index } : null;
    }
    if (Object.hasOwn(tree.nodes, nodeId)) {
        index = buildTreeLocationIndex(tree);
        loc = index.byId.get(nodeId);
        return loc ? { parentId: loc.parentId, index: loc.index } : null;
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

/** A grade's sibling definition belongs to a copy of the layer that references it. */
export function locateDesignGrade(tree: DesignLayerTreeV1, layerId: string) {
    const layer = tree.nodes[layerId];
    const url = layer?.kind === 'element' ? designGradeReference(layer.styles.filter) : undefined;
    if (!url) return;
    const parentId = designLayerLocation(tree, layerId)?.parentId;
    let fallback: { filterId: string; holderId: string; url: string } | undefined;
    for (const [filterId, definition] of Object.entries(tree.nodes)) {
        if (definition.kind !== 'element' || definition.tag !== 'filter' || definition.attributes.id !== url) continue;
        const holderId = designDefinitionHolder(tree, filterId);
        if (!holderId) continue;
        const located = { filterId, holderId, url };
        if (designLayerLocation(tree, holderId)?.parentId === parentId) return located;
        fallback ??= located;
    }
    return fallback;
}

/** The reusable definition travels with its defs and the zero-size SVG that hosts HTML effects. */
export function designDefinitionHolder(tree: DesignLayerTreeV1, definitionId: string): string | undefined {
    const defsId = designLayerLocation(tree, definitionId)?.parentId;
    const defs = defsId ? tree.nodes[defsId] : undefined;
    if (!defsId || defs?.kind !== 'element' || defs.tag !== 'defs') return;
    const maybeSvg = designLayerLocation(tree, defsId)?.parentId;
    const svg = maybeSvg ? tree.nodes[maybeSvg] : undefined;
    return maybeSvg && svg?.kind === 'element' && svg.tag === 'svg'
        && svg.attributes.width === '0' && svg.attributes.height === '0' ? maybeSvg : defsId;
}

export function collectDesignLayerCopy(tree: DesignLayerTreeV1, root: string): DesignLayerTreeV1 {
    const subtree = collectDesignLayerSubtree(tree, root);
    const pending = Object.keys(subtree.nodes);
    const masks = resolveDesignCopyMasks(tree, subtree);
    const include = (holder: string | undefined) => {
        if (!holder || Object.hasOwn(subtree.nodes, holder)) return;
        const dependency = collectDesignLayerSubtree(tree, holder);
        Object.assign(subtree.nodes, dependency.nodes);
        pending.push(...Object.keys(dependency.nodes));
        const holderLayer = subtree.nodes[holder]!;
        if (holderLayer.kind === 'element' && holderLayer.tag === 'defs') {
            const parentId = designLayerLocation(tree, root)?.parentId;
            const parent = parentId ? tree.nodes[parentId] : undefined;
            if (parent?.kind !== 'element' || parent.namespace !== 'svg') {
                // A bare defs loses its SVG meaning when the copy is placed in HTML.
                const prefix = `${holder}-svg`;
                let svgId = prefix;
                for (let suffix = 2; Object.hasOwn(tree.nodes, svgId) || Object.hasOwn(subtree.nodes, svgId); suffix++) {
                    svgId = `${prefix}-${suffix}`;
                }
                subtree.nodes[svgId] = designDefinitionSvg(holder);
                subtree.roots.unshift(svgId);
                return;
            }
        }
        subtree.roots.unshift(holder);
    };
    for (const layerId of pending) {
        include(locateDesignGrade(tree, layerId)?.holderId);
        if (!masks) continue;
        const refs = readDesignLayerMaskReferenceIds(tree.nodes[layerId]!);
        if (!refs.length) continue;
        const resolve = masks.resolveFrom(layerId);
        for (const id of refs) {
            const definition = resolve(id);
            if (definition !== undefined && !Object.hasOwn(subtree.nodes, definition)) include(designDefinitionHolder(tree, definition));
        }
    }
    return subtree;
}

const designBlockBaseSchema = z.strictObject({
    tree: DesignLayerTreeV1Schema,
    sourceIds: z.record(z.string(), z.string()),
});
const designParameterAttribute = 'data-design-param';
const designParameterTokenPrefix = '--param-';

function sanitizePlacementRootId(rootId: string) {
    return rootId.replace(/[^a-zA-Z0-9_-]/gu, '_');
}

export function designPlacementScopedKey(key: string, rootId: string) {
    return `${key}-${sanitizePlacementRootId(rootId)}`;
}

function remapPlacementSuffix(value: string, oldSuffix: string, newSuffix: string): string {
    return value.endsWith(oldSuffix) ? `${value.slice(0, -oldSuffix.length)}${newSuffix}` : value;
}

function remapPlacementParametersInLayer(layer: DesignLayerV1, oldSuffix: string, newSuffix: string, copies?: Map<string, string>) {
    if (layer.kind !== 'element' || oldSuffix === newSuffix) return;
    const remapBinding = (binding: string, start = 0) => {
        const replacement = remapPlacementSuffix(binding, oldSuffix, newSuffix);
        const key = binding.slice(start);
        if (copies && replacement !== binding && DesignParameterKeyV1Schema.safeParse(key).success) {
            copies.set(key, replacement.slice(start));
        }
        return replacement;
    };
    const param = layer.attributes[designParameterAttribute];
    if (param && param.endsWith(oldSuffix)) {
        layer.attributes[designParameterAttribute] = remapBinding(param);
    }
    const remapValue = (value: string) => renameDesignCssVariables(value, token =>
        token.startsWith(designParameterTokenPrefix) ? remapBinding(token, designParameterTokenPrefix.length) : token);
    layer.attributes = mapDesignSvgPresentationAttributes(layer.namespace, layer.attributes, remapValue);
    const styles: Record<string, string> = {};
    let changed = false;
    for (const [name, rawValue] of Object.entries(layer.styles)) {
        const nextName = name.startsWith(designParameterTokenPrefix) && name.endsWith(oldSuffix)
            ? remapBinding(name, designParameterTokenPrefix.length)
            : name;
        const nextValue = remapValue(rawValue);
        if (nextName !== name || nextValue !== rawValue) changed = true;
        styles[nextName] = nextValue;
    }
    if (changed) layer.styles = styles;
}

export function remapDesignFrameParameter(frame: DesignFrameV1, from: string, to: string): DesignFrameV1 {
    const oldToken = `${designParameterTokenPrefix}${from}`;
    const newToken = `${designParameterTokenPrefix}${to}`;
    const remapCss = (value: string) => value.replace(/--param-[a-zA-Z0-9_-]+/gu,
        token => token === oldToken ? newToken : token);
    function remapStyles(current: Record<string, string>) {
        const entries = Object.entries(current);
        const replacements = entries.map(([name, value]) => [remapCss(name), remapCss(value)] as const);
        return entries.some(([name, value], i) => name !== replacements[i]![0] || value !== replacements[i]![1])
            ? Object.fromEntries(replacements)
            : current;
    }
    let nodes = frame.layerTree.nodes;
    for (const [id, layer] of Object.entries(nodes)) {
        if (layer.kind !== 'element') continue;
        const styles = remapStyles(layer.styles);
        const bindings = layer.attributes[designParameterAttribute] === from
            ? { ...layer.attributes, [designParameterAttribute]: to }
            : layer.attributes;
        const attributes = mapDesignSvgPresentationAttributes(layer.namespace, bindings, remapCss);
        if (attributes === layer.attributes && styles === layer.styles) continue;
        if (nodes === frame.layerTree.nodes) nodes = { ...nodes };
        nodes[id] = { ...layer, attributes, styles };
    }
    const styles = remapStyles(frame.styles);
    const stylesheet = remapCss(frame.stylesheet);
    return nodes !== frame.layerTree.nodes || styles !== frame.styles || stylesheet !== frame.stylesheet
        ? { ...frame, styles, stylesheet, layerTree: { ...frame.layerTree, nodes } }
        : frame;
}

/** Somebody else's save carries the new fields, not how they got there. A field whose layer now has a new one of the same kind was renamed. */
export function observeDesignParameterRenames(previous: DesignWorkV1, next: DesignWorkV1): DesignLayerEditV1[] {
    const before = new Set(previous.parameters?.map(parameter => parameter.key));
    const added = new Map(next.parameters?.filter(parameter => !before.has(parameter.key)).map(parameter => [parameter.key, parameter]));
    const kept = new Set(next.parameters?.map(parameter => parameter.key));
    return (previous.parameters ?? []).flatMap(parameter => {
        if (kept.has(parameter.key) || !added.size) return [];
        const targets = new Set<string>();
        for (const [frameId, frame] of Object.entries(previous.frames)) {
            for (const [nodeId, layer] of Object.entries(frame.layerTree.nodes)) {
                if (layer.kind !== 'element' || layer.attributes[designParameterAttribute] !== parameter.key) continue;
                const current = next.frames[frameId]?.layerTree.nodes[nodeId];
                const key = current?.kind === 'element' ? current.attributes[designParameterAttribute] : undefined;
                if (key !== undefined && added.get(key)?.kind === parameter.kind) targets.add(key);
            }
        }
        // Colours and ranges are bound in the styles, not on a layer: there the label says it.
        if (!targets.size) for (const candidate of added.values()) {
            if (candidate.kind === parameter.kind && candidate.label === parameter.label) targets.add(candidate.key);
        }
        const [to] = targets;
        if (to === undefined || targets.size > 1) return [];
        added.delete(to);
        return [{ op: 'rename_parameter', from: parameter.key, to }];
    });
}

function collectPlacementDescendantIds(tree: DesignLayerTreeV1, rootId: string): string[] {
    const result: string[] = [];
    const pending = [rootId];
    while (pending.length) {
        const id = pending.pop()!;
        const layer = tree.nodes[id];
        if (!layer) continue;
        result.push(id);
        if (layer.kind === 'element') {
            for (const child of layer.children) pending.push(child);
        }
    }
    return result;
}

export function copyDesignLayerParameters(parameters: readonly DesignParameterV1[] | undefined,
    copies: Readonly<Record<string, string>> | undefined): DesignParameterV1[] {
    if (!copies || !parameters) return [];
    return parameters.flatMap(parameter => {
        if (!Object.hasOwn(copies, parameter.key)) return [];
        const key = copies[parameter.key]!;
        return [{ ...parameter, key,
            ...(parameter.showWhen !== undefined && Object.hasOwn(copies, parameter.showWhen)
                ? { showWhen: copies[parameter.showWhen]! } : {}),
            ...('token' in parameter && parameter.token !== undefined
                ? { token: `${designParameterTokenPrefix}${key}` } : {}),
        }];
    });
}

export function remapDesignLayerIds(subtree: DesignLayerTreeV1, nextId: (index: number) => string): DesignLayerTreeV1 {
    return remapDesignLayerCopy(subtree, nextId).layerTree;
}

export function remapDesignLayerCopy(
    subtree: DesignLayerTreeV1,
    // Media-only transfers keep the existing layer IDs and their local mask and grade references.
    nextId: ((index: number) => string) | undefined,
    mapAssetId?: (assetId: string) => string,
) {
    const ids = new Map(Object.keys(subtree.nodes).map((id, index) => [id, nextId?.(index) ?? id]));
    let nextExtraIndex = ids.size;
    const grades = new Map<string, string>();
    for (const [id, layer] of Object.entries(subtree.nodes)) {
        if (!nextId || layer.kind !== 'element' || layer.tag !== 'filter' || !isDesignGradeId(layer.attributes.id)) continue;
        grades.set(id, designGradeId(ids.get(id)!));
    }
    const remapMasks = nextId && remapDesignCopyMasks(subtree, ids);
    const placements = new Map<string, { oldSuffix: string; newSuffix: string; base: z.infer<typeof designBlockBaseSchema> }>();
    const nodeSuffixRemaps = new Map<string, Array<{ oldSuffix: string; newSuffix: string }>>();
    for (const [id, layer] of Object.entries(subtree.nodes)) {
        if (layer.kind !== 'element') continue;
        const rawBase = layer.attributes[DESIGN_BLOCK_BASE_ATTRIBUTE];
        if (!rawBase) continue;
        let parsedBase: z.infer<typeof designBlockBaseSchema>;
        try {
            parsedBase = designBlockBaseSchema.parse(JSON.parse(rawBase));
        } catch {
            continue;
        }
        const newRootId = ids.get(id)!;
        const oldSuffix = `-${sanitizePlacementRootId(id)}`;
        const newSuffix = `-${sanitizePlacementRootId(newRootId)}`;
        placements.set(id, { oldSuffix, newSuffix, base: parsedBase });
        for (const descendantId of collectPlacementDescendantIds(subtree, id)) {
            const list = nodeSuffixRemaps.get(descendantId) ?? [];
            list.push({ oldSuffix, newSuffix });
            nodeSuffixRemaps.set(descendantId, list);
        }
    }
    const parameterCopies = new Map<string, string>();
    const layerTree: DesignLayerTreeV1 = {
        roots: subtree.roots.map(id => ids.get(id)!),
        nodes: Object.fromEntries(Object.entries(subtree.nodes).map(([id, layer]) => {
            const copy = structuredClone(layer);
            if (copy.kind === 'element') {
                copy.children = copy.children.map(child => ids.get(child)!);
                if (mapAssetId && copy.assetId !== undefined) remapDesignMediaAsset(copy, mapAssetId(copy.assetId));
                remapMasks?.(id, copy);
                const definition = grades.get(id);
                if (definition) copy.attributes.id = definition;
                const grade = grades.size ? locateDesignGrade(subtree, id) : undefined;
                const replacement = grade ? grades.get(grade.filterId) : undefined;
                if (grade && replacement)
                    copy.styles.filter = remapDesignGradeReference(copy.styles.filter!, grade.url, replacement);
                const remaps = nodeSuffixRemaps.get(id);
                if (remaps) {
                    for (const { oldSuffix, newSuffix } of remaps) {
                        remapPlacementParametersInLayer(copy, oldSuffix, newSuffix, parameterCopies);
                    }
                }
                const placement = placements.get(id);
                if (placement) {
                    const { oldSuffix, newSuffix, base } = placement;
                    const baseIds = new Map<string, string>();
                    for (const baseNodeId of Object.keys(base.tree.nodes)) {
                        baseIds.set(baseNodeId, ids.get(baseNodeId) ?? nextId?.(nextExtraIndex++) ?? baseNodeId);
                    }
                    const remapBaseMasks = nextId && remapDesignCopyMasks(base.tree, baseIds);
                    const remappedBaseTree: DesignLayerTreeV1 = {
                        roots: base.tree.roots.map(rootId => baseIds.get(rootId)!),
                        nodes: Object.fromEntries(Object.entries(base.tree.nodes).map(([baseNodeId, baseLayer]) => {
                            const baseCopy = structuredClone(baseLayer);
                            if (baseCopy.kind === 'element') {
                                baseCopy.children = baseCopy.children.map(child => baseIds.get(child)!);
                                if (mapAssetId && baseCopy.assetId !== undefined && ids.has(baseNodeId)) {
                                    remapDesignMediaAsset(baseCopy, mapAssetId(baseCopy.assetId));
                                }
                                remapBaseMasks?.(baseNodeId, baseCopy);
                                const baseGradeDef = grades.get(baseNodeId);
                                if (baseGradeDef) baseCopy.attributes.id = baseGradeDef;
                                const baseGrade = grades.size ? locateDesignGrade(base.tree, baseNodeId) : undefined;
                                const baseGradeRepl = baseGrade ? grades.get(baseGrade.filterId) : undefined;
                                if (baseGrade && baseGradeRepl) {
                                    baseCopy.styles.filter = remapDesignGradeReference(baseCopy.styles.filter!, baseGrade.url, baseGradeRepl);
                                }
                                remapPlacementParametersInLayer(baseCopy, oldSuffix, newSuffix);
                            }
                            return [baseIds.get(baseNodeId)!, baseCopy];
                        })),
                    };
                    const remappedSourceIds: Record<string, string> = Object.create(null);
                    for (const [baseNodeId, sourceId] of Object.entries(base.sourceIds)) {
                        remappedSourceIds[baseIds.get(baseNodeId) ?? baseNodeId] = sourceId;
                    }
                    copy.attributes[DESIGN_BLOCK_BASE_ATTRIBUTE] = JSON.stringify({
                        tree: remappedBaseTree,
                        sourceIds: remappedSourceIds,
                    });
                }
            }
            return [ids.get(id)!, copy];
        })),
    };
    if (parameterCopies.size === 0) return { layerTree };
    return { layerTree, parameterCopies: Object.fromEntries(parameterCopies) };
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

function applyInlineStyleEdit(
    target: Record<string, string>, edit: Extract<DesignLayerEditV1, { op: 'set_styles' | 'set_frame_styles' }>,
): DesignLayerEditV1[] {
    const patch = designCssPropertyNames(edit.styles);
    const removesDeclaration = Object.entries(patch).some(([name, value]) => value === null && Object.hasOwn(target, name));
    const original = removesDeclaration ? Object.entries(target) : [];
    const firstRemoved = original.findIndex(([name]) => Object.hasOwn(patch, name) && patch[name] === null);
    const restore = updateProperties(target, patch);
    if (firstRemoved === -1) return [{ ...edit, styles: restore }];

    // Reinserting a removed declaration appends it. Replay the affected suffix in its original cascade order.
    const clear: Record<string, null> = Object.create(null);
    const suffix = original.slice(firstRemoved);
    for (const [name] of suffix) {
        if (Object.hasOwn(target, name)) clear[name] = null;
        delete restore[name];
    }
    for (const [name, value] of suffix) restore[name] = value;
    return [
        ...(Object.keys(clear).length ? [{ ...edit, styles: clear }] : []),
        { ...edit, styles: restore },
    ];
}

export const designLockAttribute = 'data-design-lock';
/** What an image shows and credits is content, which a Style lock leaves editable. */
const contentAttributes: ReadonlySet<string> = new Set(['alt', ...DESIGN_MEDIA_CREDIT_ATTRIBUTES]);
type DesignLayerLock = 'full' | 'content';

export function designLayerEditChangesBrandLock(edit: DesignLayerEditV1): boolean {
    return edit.op === 'set_attributes' && Object.hasOwn(edit.attributes, designLockAttribute);
}

function ownLayerLock(layer: DesignLayerV1): DesignLayerLock | undefined {
    const value = layer.kind === 'element' ? layer.attributes[designLockAttribute] : undefined;
    return value === 'full' || value === 'content' ? value : undefined;
}

/** A lock protects the layer subtree, including text nodes without attributes. */
export function designLayerLocks(tree: DesignLayerTreeV1): ReadonlyMap<string, DesignLayerLock> {
    const locks = new Map<string, DesignLayerLock>();
    if (!Object.values(tree.nodes).some(ownLayerLock)) return locks;
    const pending = tree.roots.map(id => ({ id, parentLock: undefined as DesignLayerLock | undefined }));
    while (pending.length) {
        const { id, parentLock } = pending.pop()!;
        const layer = tree.nodes[id]!;
        const lock = parentLock === 'full' ? parentLock : ownLayerLock(layer) ?? parentLock;
        if (lock) locks.set(id, lock);
        if (layer.kind === 'element') {
            for (const child of layer.children) pending.push({ id: child, parentLock: lock });
        }
    }
    return locks;
}

/** The lock covering one layer and the layer that holds it (the layer itself or a group around it). */
export function designLayerLockHolder(tree: DesignLayerTreeV1, layerId: string): { layerId: string; lock: DesignLayerLock } | undefined {
    if (!Object.hasOwn(tree.nodes, layerId)) return undefined;
    const chain: string[] = [];
    const seen = new Set<string>();
    let at: string | null = layerId;
    while (at !== null && !seen.has(at)) {
        seen.add(at);
        chain.push(at);
        const loc = designLayerLocation(tree, at);
        if (!loc) break;
        at = loc.parentId;
    }
    let held: { layerId: string; lock: DesignLayerLock } | undefined;
    for (let i = chain.length - 1; i >= 0; i -= 1) {
        const id = chain[i]!;
        const layer = tree.nodes[id];
        if (!layer) continue;
        const lock = ownLayerLock(layer);
        if (lock === 'full') return { layerId: id, lock };
        if (lock) held = { layerId: id, lock };
    }
    return held;
}

/** Effective covering lock for one layer (`full` or `content`), walking only its ancestor chain. */
export function designLayerLockFor(tree: DesignLayerTreeV1, layerId: string): DesignLayerLock | undefined {
    return designLayerLockHolder(tree, layerId)?.lock;
}

type DesignLayerEditOptions = { allowLocked?: boolean };

export function isDesignLayerEditLocked(lock: DesignLayerLock | undefined, changesContent: boolean): boolean {
    return lock === 'full' || (lock === 'content' && !changesContent);
}

function assertDesignLockAllows(lock: DesignLayerLock | undefined, id: string, changesContent: boolean, operationIndex?: number) {
    if (isDesignLayerEditLocked(lock, changesContent)) {
        throw new PluginError({ code: 'design_layer_locked', message: `Design layer "${id}" is locked.`,
            details: { nodeId: id, ...(operationIndex === undefined ? {} : { operationIndex }) } });
    }
}

function assertDesignLayerUnlocked(tree: DesignLayerTreeV1, id: string, changesContent: boolean, operationIndex?: number) {
    assertDesignLockAllows(designLayerLockFor(tree, id), id, changesContent, operationIndex);
}

/** A whole-frame write cannot remove or change layers that direct editing protects. */
export function assertDesignFrameReplacementPreservesLocks(
    before: DesignLayerTreeV1, after: DesignLayerTreeV1, locks = designLayerLocks(before),
) {
    if (!locks.size) return;
    const lockedDescendants = new Map<string, string>();
    for (const [id, lock] of locks) {
        const previous = before.nodes[id]!;
        const replacement = after.nodes[id];
        let ancestor: string | null = id;
        while (ancestor !== null) {
            const previousLocation = designLayerLocation(before, ancestor);
            if (!previousLocation || designLayerLocation(after, ancestor)?.parentId !== previousLocation.parentId) {
                assertDesignLockAllows(lock, id, false);
                break;
            }
            lockedDescendants.set(ancestor, locks.has(ancestor) ? ancestor : id);
            ancestor = previousLocation.parentId;
        }
        if (sameDesignLayer(previous, replacement)) continue;
        if (previous.kind === 'text' && replacement?.kind === 'text') {
            assertDesignLockAllows(lock, id, true);
        } else if (previous.kind === 'element' && replacement?.kind === 'element') {
            const { assetId: _previousAsset, attributes: previousAttributes, ...previousShape } = previous;
            const { assetId: _nextAsset, attributes: nextAttributes, ...nextShape } = replacement;
            const shapeAttributes = (attributes: Record<string, string>) =>
                Object.fromEntries(Object.entries(attributes).filter(([name]) => !contentAttributes.has(name)));
            const contentOnly = sameDesignInlineStyles(previous.styles, replacement.styles)
                && pluginJsonValuesEqual(previousShape, nextShape)
                && pluginJsonValuesEqual(shapeAttributes(previousAttributes), shapeAttributes(nextAttributes));
            assertDesignLockAllows(lock, id, contentOnly);
        } else {
            assertDesignLockAllows(lock, id, false);
        }
    }
    // Branches containing a lock keep their relative order; other siblings may still move between them.
    const siblings = Object.values(before.nodes).flatMap(layer => layer.kind === 'element' ? [layer.children] : []);
    for (const children of [before.roots, ...siblings]) {
        let last = -1;
        for (const id of children) {
            const lockedId = lockedDescendants.get(id);
            if (lockedId === undefined) continue;
            const index = designLayerLocation(after, id)!.index;
            if (index < last) assertDesignLockAllows(locks.get(lockedId), lockedId, false);
            last = index;
        }
    }
}

function assertDesignStylesheetPreservesLocks(
    before: DesignFrameV1, after: DesignFrameV1, locks?: ReadonlyMap<string, DesignLayerLock>,
) {
    if ((!before.stylesheet && !after.stylesheet) || (before.stylesheet === after.stylesheet && before.layerTree === after.layerTree)) return;
    const lockedLayers = locks ?? designLayerLocks(before.layerTree);
    if (!lockedLayers.size) return;
    const beforeStyles = projectDesignStylesheetForLocks(before, lockedLayers);
    const afterStyles = projectDesignStylesheetForLocks(after, lockedLayers);
    for (const [id, lock] of lockedLayers) {
        const previous = beforeStyles.get(id);
        const replacement = afterStyles.get(id);
        if (previous && replacement && !pluginJsonValuesEqual(previous, replacement)) {
            assertDesignLockAllows(lock, id, false);
        }
    }
}

/** A frame write protects both its locked layers and the styles authored for them. */
export function assertDesignFrameWritePreservesLocks(before: DesignFrameV1, after: DesignFrameV1) {
    const locks = designLayerLocks(before.layerTree);
    if (!locks.size) return;
    const sameTree = sameDesignLayerTree(before.layerTree, after.layerTree);
    if (!sameTree) assertDesignFrameReplacementPreservesLocks(before.layerTree, after.layerTree, locks);
    if (!sameTree || before.stylesheet !== after.stylesheet) assertDesignStylesheetPreservesLocks(before, after, locks);
}

type DesignLayerEditForLock = Pick<Extract<DesignLayerEditV1, { op: 'set_attributes' }>, 'op' | 'attributes'>
    | { op: Exclude<DesignLayerEditV1['op'], 'set_attributes'> };

function designLayerEditChangesContent(edit: DesignLayerEditForLock) {
    return edit.op === 'set_text' || edit.op === 'set_asset' || edit.op === 'clear_asset'
        || (edit.op === 'set_attributes' && Object.keys(edit.attributes).every(name => contentAttributes.has(name)));
}

function applyDesignLayerEdits(frame: DesignFrameV1, operations: readonly DesignLayerEditV1[],
    revision: number, options?: DesignLayerEditOptions, modes?: ReadonlyMap<string, DesignTokenModeV1>, assets?: readonly string[],
    workParameters?: readonly DesignParameterV1[]) {
    const nodes: DesignLayerTreeV1['nodes'] = { ...frame.layerTree.nodes };
    const tree: DesignLayerTreeV1 = { roots: frame.layerTree.roots, nodes };
    let rootsCloned = false;
    let frameStyles = frame.styles;
    let modeId = frame.modeId;
    let nextParameters = workParameters ? [...workParameters] : undefined;
    let parametersChanged = false;
    let frameStylesDirty = false;
    let stylesheet = frame.stylesheet;
    let structuralChanged = false;
    const clonedNodes = new Set<string>();
    const dirtyNodes = new Set<string>();
    const insertedIds = new Set<string>();
    const allowLocked = options?.allowLocked === true;
    let operationIndex = 0;

    function checkLock(id: string | null, allowsContent = false) {
        if (allowLocked || id === null) return;
        assertDesignLayerUnlocked(tree, id, allowsContent, operationIndex);
    }
    function checkSubtree(rootId: string, layers: DesignLayerTreeV1) {
        if (allowLocked) return;
        checkLock(rootId);
        for (const id in layers.nodes) {
            if (!Object.hasOwn(layers.nodes, id)) continue;
            assertDesignLockAllows(ownLayerLock(layers.nodes[id]!), id, false, operationIndex);
        }
    }
    const inverse: DesignLayerEditV1[][] = [];
    const changedModes = new Map<string, DesignTokenModeV1>();
    const parameterRenames: Array<{ from: string; to: string }> = [];

    function modeFor(modeId: string) {
        const mode = changedModes.get(modeId) ?? modes?.get(modeId);
        if (!mode) invalidEdit('The selected Design mode is missing.');
        return mode;
    }
    function node(id: string): DesignLayerV1 {
        if (!Object.hasOwn(nodes, id)) invalidEdit('The selected layer is missing.');
        return nodes[id]!;
    }
    function mutableNode(id: string): DesignLayerV1 {
        const current = node(id);
        if (!clonedNodes.has(id)) {
            const copy: DesignLayerV1 = current.kind === 'text'
                ? { kind: 'text', text: current.text }
                : {
                    ...current,
                    attributes: { ...current.attributes },
                    styles: { ...current.styles },
                    children: [...current.children],
                };
            nodes[id] = copy;
            clonedNodes.add(id);
        }
        dirtyNodes.add(id);
        return nodes[id]!;
    }
    function mutableElement(id: string) {
        const selected = mutableNode(id);
        if (selected.kind !== 'element') invalidEdit('The selected layer is text.');
        return selected;
    }
    function mutableChildren(parentId: string | null) {
        if (parentId === null) {
            if (!rootsCloned) {
                tree.roots = [...tree.roots];
                rootsCloned = true;
            }
            return tree.roots;
        }
        return mutableElement(parentId).children;
    }
    function insertionChildren(parentId: string | null) {
        if (parentId !== null && !designLayerCanContainChildren(node(parentId))) {
            invalidEdit('The selected layer cannot contain children.');
        }
        return mutableChildren(parentId);
    }
    function applyTokenBinding(edit: Extract<DesignLayerEditV1, { op: 'restore_token_binding' }>): DesignLayerEditV1 {
        for (const id of Object.keys(edit.layers)) checkLock(id);
        const mode = modeFor(edit.modeId);
        const previous = Object.hasOwn(mode.tokens, edit.token) ? mode.tokens[edit.token]! : null;
        if (previous !== edit.value) {
            const tokens = { ...mode.tokens };
            updateProperties(tokens, { [edit.token]: edit.value });
            if (!DesignTokensV1Schema.safeParse(tokens).success) invalidEdit('The batch contains invalid tokens.');
            changedModes.set(mode.id, { ...mode, tokens });
        }
        const layers = Object.fromEntries(Object.entries(edit.layers).map(([id, styles]) =>
            [id, updateProperties(mutableElement(id).styles, styles)]));
        return { ...edit, value: previous, layers };
    }
    function location(id: string) {
        node(id);
        return designLayerLocation(tree, id) ?? invalidEdit('The selected layer has no parent.');
    }
    function remove(id: string) {
        const source = location(id);
        const layerTree = collectDesignLayerSubtree(tree, id);
        checkSubtree(id, layerTree);
        mutableChildren(source.parentId).splice(source.index, 1);
        for (const key of Object.keys(layerTree.nodes)) {
            delete nodes[key];
            clonedNodes.delete(key);
            dirtyNodes.delete(key);
            insertedIds.delete(key);
        }
        structuralChanged = true;
        return { op: 'insert_layers' as const, ...source, layerTree };
    }
    const hasExplicitParametersEdit = operations.some(edit => edit.op === 'set_parameters');
    function reconcileCopiedPlacementParameters(parameterCopies: Readonly<Record<string, string>> | undefined,
        copiedParameters: readonly DesignParameterV1[] = []): DesignLayerEditV1 | undefined {
        if (hasExplicitParametersEdit) return undefined;
        const previous = nextParameters ?? [];
        const existingKeys = new Set(previous.map(parameter => parameter.key));
        const added: DesignParameterV1[] = [];
        for (const parameter of [...copiedParameters, ...copyDesignLayerParameters(previous, parameterCopies)]) {
            if (existingKeys.has(parameter.key)) continue;
            existingKeys.add(parameter.key);
            added.push(parameter);
        }
        if (added.length === 0) return undefined;
        nextParameters = [...previous, ...added];
        parametersChanged = true;
        return { op: 'set_parameters', parameters: previous };
    }
    function insert(at: { parentId: string | null; index?: number }, layers: DesignLayerTreeV1,
        parameterCopies?: Readonly<Record<string, string>>, copiedParameters?: readonly DesignParameterV1[]): DesignLayerEditV1[] {
        checkLock(at.parentId);
        const list = insertionChildren(at.parentId);
        const index = at.index ?? list.length;
        if (index > list.length) invalidEdit('The layer position is outside its parent.');
        for (const id of Object.keys(layers.nodes)) {
            if (Object.hasOwn(nodes, id)) invalidEdit('A layer identity already exists.');
        }
        for (const [id, layer] of Object.entries(layers.nodes)) {
            nodes[id] = layer;
            clonedNodes.add(id);
            dirtyNodes.add(id);
            insertedIds.add(id);
        }
        list.splice(index, 0, ...layers.roots);
        structuralChanged = true;
        const parameterInverse = reconcileCopiedPlacementParameters(parameterCopies, copiedParameters);
        const deleteInverse: DesignLayerEditV1[] = layers.roots.map(nodeId => ({ op: 'delete', nodeId }));
        return parameterInverse ? [...deleteInverse, parameterInverse] : deleteInverse;
    }

    for (; operationIndex < operations.length; operationIndex++) {
        const edit = operations[operationIndex]!;
        if ('nodeId' in edit && edit.op !== 'duplicate') {
            checkLock(edit.nodeId, designLayerEditChangesContent(edit));
        }
        switch (edit.op) {
            case 'set_text': {
                const selected = mutableNode(edit.nodeId);
                if (selected.kind !== 'text') invalidEdit('The selected layer has no text value.');
                inverse.push([{ ...edit, text: selected.text }]);
                selected.text = edit.text;
                break;
            }
            case 'set_asset':
            case 'clear_asset': {
                const selected = mutableNode(edit.nodeId);
                if (selected.kind !== 'element' || selected.namespace !== 'html' || selected.tag !== 'img') {
                    invalidEdit('The selected layer is not an HTML image.');
                }
                inverse.push([designImageBindingEdit(edit.nodeId, selected.assetId)]);
                if (edit.op === 'clear_asset') {
                    delete selected.assetId;
                } else {
                    if (!assets?.includes(edit.assetId)) invalidEdit('The replacement asset is missing from the Design work.');
                    selected.assetId = edit.assetId;
                }
                break;
            }
            case 'set_styles':
                inverse.push(applyInlineStyleEdit(mutableElement(edit.nodeId).styles, edit));
                break;
            case 'set_frame_styles':
                if (!frameStylesDirty) {
                    frameStyles = { ...frameStyles };
                    frameStylesDirty = true;
                }
                inverse.push(applyInlineStyleEdit(frameStyles, edit));
                break;
            case 'set_frame_mode':
                if (edit.modeId !== null) modeFor(edit.modeId);
                inverse.push([{ op: 'set_frame_mode', modeId: modeId ?? null }]);
                modeId = edit.modeId ?? undefined;
                break;
            case 'set_stylesheet': {
                const parsed = DesignStylesheetV1Schema.safeParse(edit.stylesheet);
                if (!parsed.success) invalidEdit('The stylesheet is invalid.');
                if (!allowLocked) {
                    const current = { ...frame, stylesheet, layerTree: tree };
                    assertDesignStylesheetPreservesLocks(current, { ...current, stylesheet: parsed.data });
                }
                inverse.push([{ ...edit, stylesheet }]);
                stylesheet = parsed.data;
                break;
            }
            case 'make_token': {
                const { tokens } = modeFor(edit.modeId);
                if (Object.hasOwn(tokens, edit.token) && tokens[edit.token] !== edit.value) {
                    invalidEdit('This token name is already in use with a different value.');
                }
                const subtree = collectDesignLayerSubtree(tree, edit.nodeId);
                const cascade = inlineDesignCascade({ ...frame, styles: frameStyles, stylesheet, layerTree: tree });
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
            case 'set_parameters': {
                const previous = nextParameters ? [...nextParameters] : [];
                nextParameters = edit.parameters.length ? [...edit.parameters] : undefined;
                parametersChanged = true;
                inverse.push([{ op: 'set_parameters', parameters: previous }]);
                break;
            }
            case 'rename_parameter': {
                const previous = nextParameters ?? [];
                if (!previous.some(parameter => parameter.key === edit.from)
                    || previous.some(parameter => parameter.key === edit.to)) {
                    invalidEdit('Choose a declared parameter and an unused key.');
                }
                nextParameters = previous.map(parameter => ({
                    ...parameter,
                    key: parameter.key === edit.from ? edit.to : parameter.key,
                    ...(parameter.showWhen === edit.from ? { showWhen: edit.to } : {}),
                    ...('token' in parameter && parameter.token === `${designParameterTokenPrefix}${edit.from}`
                        ? { token: `${designParameterTokenPrefix}${edit.to}` } : {}),
                }));
                parametersChanged = true;
                parameterRenames.push(edit);
                inverse.push([{ op: 'rename_parameter', from: edit.to, to: edit.from }]);
                break;
            }
            case 'set_attributes':
                inverse.push([{ ...edit, attributes: updateProperties(mutableElement(edit.nodeId).attributes, edit.attributes) }]);
                break;
            case 'insert_html':
                inverse.push(insert(edit, importDesignHtml(edit.html)));
                break;
            case 'insert_layers':
                inverse.push(insert(edit, structuredClone(edit.layerTree), edit.parameterCopies, edit.copiedParameters));
                break;
            case 'move': {
                const from = location(edit.nodeId);
                checkLock(edit.parentId);
                if (edit.parentId !== null || !allowLocked) {
                    const subtree = collectDesignLayerSubtree(tree, edit.nodeId);
                    checkSubtree(edit.nodeId, subtree);
                    if (edit.parentId !== null && Object.hasOwn(subtree.nodes, edit.parentId)) invalidEdit('A layer cannot move inside itself.');
                }
                mutableChildren(from.parentId).splice(from.index, 1);
                const to = insertionChildren(edit.parentId);
                const index = edit.index ?? to.length;
                if (index > to.length) invalidEdit('The layer position is outside its parent.');
                to.splice(index, 0, edit.nodeId);
                structuralChanged = true;
                inverse.push([{ op: 'move', nodeId: edit.nodeId, ...from }]);
                break;
            }
            case 'duplicate': {
                const source = collectDesignLayerCopy(tree, edit.nodeId);
                const { layerTree, parameterCopies } = remapDesignLayerCopy(source, () => globalThis.crypto.randomUUID());
                inverse.push(insert(edit, layerTree, parameterCopies));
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
    // Validate only what changed against the same canonical schemas; unchanged layers keep their admitted object identity.
    const frameRevision = Math.max(revision, frame.frameRevision + 1);
    if (!Number.isSafeInteger(frameRevision) || frameRevision <= 0) invalidEdit('The batch contains invalid layer properties.');
    if (frameStylesDirty) {
        const parsedStyles = DesignStylesV1Schema.safeParse(frameStyles);
        if (!parsedStyles.success) invalidEdit(`The batch contains invalid layer properties. ${deepestIssue(parsedStyles.error.issues)?.message}`);
        frameStyles = parsedStyles.data;
    }
    for (const id of insertedIds) {
        if (!designId.safeParse(id).success) invalidEdit('The batch contains invalid layer properties.');
    }
    for (const id of dirtyNodes) {
        if (!Object.hasOwn(nodes, id)) continue;
        const parsedLayer = DesignLayerV1Schema.safeParse(nodes[id]);
        if (!parsedLayer.success) invalidEdit(`The batch contains invalid layer properties. ${deepestIssue(parsedLayer.error.issues)?.message}`);
        nodes[id] = parsedLayer.data;
    }
    if (structuralChanged && !isDesignForest(tree.roots, nodes, layer => layer.kind === 'element' ? layer.children : [])) {
        invalidEdit('The batch contains invalid layer properties.');
    }
    const replacement = { ...frame, frameRevision, styles: frameStyles, stylesheet, layerTree: tree };
    if (modeId === undefined) delete replacement.modeId;
    else replacement.modeId = modeId;
    if (!allowLocked && (structuralChanged || operations.some(edit => edit.op === 'set_attributes' || edit.op === 'set_text'))) {
        assertDesignStylesheetPreservesLocks(frame, replacement);
    }
    return {
        frame: replacement,
        inverse: inverse.reverse().flat(),
        changedModes,
        parametersChanged,
        nextParameters,
        parameterRenames,
    };
}

export function editLayers(frame: DesignFrameV1, operations: readonly DesignLayerEditV1[], revision: number, options?: DesignLayerEditOptions) {
    const edited = applyDesignLayerEdits(frame, operations, revision, options);
    return { frame: edited.frame, inverse: edited.inverse };
}

export function editDesignWorkLayers(work: DesignWorkV1, frameId: string, operations: readonly DesignLayerEditV1[], revision: number, options?: DesignLayerEditOptions) {
    const frame = readDesignFrame(work, frameId);
    const { frame: replacement, inverse, changedModes, parametersChanged, nextParameters, parameterRenames } = applyDesignLayerEdits(frame, operations, revision, options,
        operations.some(designLayerEditUsesMode) ? new Map(work.themeModes.map(mode => [mode.id, mode])) : undefined, work.assets, work.parameters);
    const affected = changedModes.size
        ? advanceDesignFrameRevisions(work, revision, frame => frame.modeId !== undefined && changedModes.has(frame.modeId))
        : work;
    const nextWork: DesignWorkV1 = {
        ...affected,
        frames: { ...affected.frames, [frameId]: replacement },
        themeModes: changedModes.size ? work.themeModes.map(mode => changedModes.get(mode.id) ?? mode) : work.themeModes,
    };
    if (parameterRenames.length) {
        nextWork.frames = Object.fromEntries(Object.entries(nextWork.frames).map(([id, original]) => {
            const renamed = parameterRenames.reduce((frame, edit) => remapDesignFrameParameter(frame, edit.from, edit.to), original);
            return [id, renamed === original || id === frameId ? renamed
                : { ...renamed, frameRevision: Math.max(revision, original.frameRevision + 1) }];
        }));
    }
    if (parametersChanged) {
        if (nextParameters && nextParameters.length > 0) nextWork.parameters = nextParameters;
        else delete nextWork.parameters;
    }
    return {
        work: nextWork,
        inverse,
    };
}

/** Revision numbers order saves but do not describe the content of a frame. */
export function sameDesignFrameContent(before: DesignFrameV1, after: DesignFrameV1): boolean {
    const { frameRevision: _beforeRevision, styles: beforeStyles, layerTree: beforeTree, ...beforeFrame } = before;
    const { frameRevision: _afterRevision, styles: afterStyles, layerTree: afterTree, ...afterFrame } = after;
    return pluginJsonValuesEqual(beforeFrame, afterFrame) && sameDesignInlineStyles(beforeStyles, afterStyles)
        && sameDesignLayerTree(beforeTree, afterTree);
}

export function designLayerInversePassesLock(inverse: readonly DesignLayerEditV1[], tree?: DesignLayerTreeV1): boolean {
    return inverse.some(edit => designLayerEditChangesBrandLock(edit)
        || (edit.op === 'delete' && tree && Object.hasOwn(tree.nodes, edit.nodeId)
            && designLayerLocks(collectDesignLayerSubtree(tree, edit.nodeId)).size > 0));
}

/** Recover an ordinary layer inverse only when it can restore a single saved frame exactly. */
export function deriveObservedDesignLayerUndo(previous: DesignWorkV1, saved: DesignWorkV1) {
    return deriveObservedDesignLayerUndoSteps(previous, saved, { singleFrame: true })?.[0];
}

/** Recover a group only when every changed frame can be restored by layer edits. */
export function deriveObservedDesignLayerUndoSteps(previous: DesignWorkV1, saved: DesignWorkV1,
    options?: { singleFrame: true }) {
    const { frames: beforeFrames, assets: beforeAssets, ...beforeWork } = previous;
    const { frames: afterFrames, assets: afterAssets, ...afterWork } = saved;
    if (!pluginJsonValuesEqual(beforeWork, afterWork) || Object.keys(beforeFrames).length !== Object.keys(afterFrames).length) return;
    const changed = Object.keys(afterFrames).filter(id => !beforeFrames[id] || !sameDesignFrameContent(beforeFrames[id], afterFrames[id]));
    if ((options?.singleFrame && changed.length !== 1) || changed.some(id => !beforeFrames[id])) return;
    const originalAssets = new Set(beforeAssets);
    if (!pluginJsonValuesEqual(afterAssets.filter(id => originalAssets.has(id)), beforeAssets)) return;
    if (afterAssets.length > beforeAssets.length) {
        const used = new Set(changed.flatMap(id => Object.values(afterFrames[id]!.layerTree.nodes)
            .flatMap(node => node.kind === 'element' && node.assetId ? [node.assetId] : [])));
        if (afterAssets.some(id => !originalAssets.has(id) && !used.has(id))) return;
    }

    const steps = changed.map(id => deriveObservedDesignFrameUndo(beforeFrames[id]!, afterFrames[id]!, saved));
    if (steps.every(step => step !== undefined)) return steps;
}

function deriveObservedDesignFrameUndo(before: DesignFrameV1, after: DesignFrameV1, work: Pick<DesignWorkV1, 'assets' | 'themeModes'>) {
    const { layerTree: wanted } = before;
    const { layerTree: current } = after;
    const inverse: DesignLayerEditV1[] = [];
    function patchStyles(original: Record<string, string>, savedStyles: Record<string, string>,
        target: { op: 'set_frame_styles' } | { op: 'set_styles'; nodeId: string }) {
        if (sameDesignInlineStyles(original, savedStyles)) return;
        // Restoring the declaration order matters for shorthand/longhand pairs.
        if (!pluginJsonValuesEqual(Object.keys(original), Object.keys(savedStyles)) && Object.keys(savedStyles).length) {
            inverse.push({ ...target, styles: Object.fromEntries(Object.keys(savedStyles).map(key => [key, null])) });
        }
        if (Object.keys(original).length) inverse.push({ ...target, styles: original });
    }
    function restoreChildren(parentId: string | null, children: readonly string[], savedChildren: readonly string[]) {
        const siblings = savedChildren.filter(id => Object.hasOwn(wanted.nodes, id));
        for (const nodeId of savedChildren) {
            if (!Object.hasOwn(wanted.nodes, nodeId)) inverse.push({ op: 'delete', nodeId });
        }
        for (const [index, nodeId] of children.entries()) {
            if (!Object.hasOwn(current.nodes, nodeId)) {
                inverse.push({ op: 'insert_layers', parentId, index, layerTree: collectDesignLayerSubtree(wanted, nodeId) });
                siblings.splice(index, 0, nodeId);
            } else if (siblings[index] !== nodeId) {
                const from = siblings.indexOf(nodeId);
                // A reparented layer can fall back to the existing whole-version step.
                if (from === -1) return false;
                inverse.push({ op: 'move', nodeId, parentId, index });
                siblings.splice(from, 1);
                siblings.splice(index, 0, nodeId);
            }
        }
        return true;
    }
    if (!restoreChildren(null, wanted.roots, current.roots)) return;
    patchStyles(before.styles, after.styles, { op: 'set_frame_styles' });
    if (before.stylesheet !== after.stylesheet) inverse.push({ op: 'set_stylesheet', stylesheet: before.stylesheet });
    if (before.modeId !== after.modeId) inverse.push({ op: 'set_frame_mode', modeId: before.modeId ?? null });
    for (const [nodeId, original] of Object.entries(wanted.nodes)) {
        const layer = current.nodes[nodeId];
        if (!layer || sameDesignLayer(original, layer)) continue;
        if (original.kind === 'text' && layer.kind === 'text') inverse.push({ op: 'set_text', nodeId, text: original.text });
        if (original.kind !== 'element' || layer.kind !== 'element') continue;
        if (!restoreChildren(nodeId, original.children, layer.children)) return;
        patchStyles(original.styles, layer.styles, { op: 'set_styles', nodeId });
        if (original.assetId !== layer.assetId) inverse.push(designImageBindingEdit(nodeId, original.assetId));
        const attributes = Object.fromEntries([...new Set([...Object.keys(original.attributes), ...Object.keys(layer.attributes)])]
            .filter(name => original.attributes[name] !== layer.attributes[name])
            .map(name => [name, original.attributes[name] ?? null]));
        if (Object.keys(attributes).length) inverse.push({ op: 'set_attributes', nodeId, attributes });
    }
    if (!inverse.length) return;
    const allowLocked = designLayerInversePassesLock(inverse, current);
    try {
        const modes = before.modeId !== after.modeId ? new Map(work.themeModes.map(mode => [mode.id, mode])) : undefined;
        const { frame: restored } = applyDesignLayerEdits(after, inverse, after.frameRevision + 1, { allowLocked }, modes, work.assets);
        if (sameDesignFrameContent(before, restored)) return { frameId: after.frameId, inverse, allowLocked, frameRevision: after.frameRevision };
    } catch (error) {
        if (!(error instanceof PluginError)) throw error;
    }
}

/** Admit the asset edit on the opened Work before the replacement bytes are available. */
export function prepareDesignWorkAssetReplacement(work: DesignWorkV1, frameId: string, nodeId: string, revision: number) {
    const frame = readDesignFrame(work, frameId);
    const edit = { op: 'set_asset', nodeId } as const;
    assertDesignLayerUnlocked(frame.layerTree, nodeId, designLayerEditChangesContent(edit));
    return (assetId: string, assets: DesignWorkV1['assets'], attributes?: Readonly<Record<string, string | null>>) =>
        editDesignWorkLayers({ ...work, assets }, frameId, [{ ...edit, assetId },
            ...(attributes ? [{ op: 'set_attributes', nodeId, attributes } as const] : [])], revision, { allowLocked: true });
}

/** A restored scene is a new Artifact head, including any reintroduced frames. */
export function restoreDesignWork(current: DesignWorkV1, historical: DesignWorkV1, revision: number): DesignWorkV1 {
    return {
        ...historical,
        frames: Object.fromEntries(Object.entries(historical.frames).map(([id, frame]) =>
            [id, { ...frame, frameRevision: Math.max(revision, (current.frames[id]?.frameRevision ?? 0) + 1) }])),
    };
}
