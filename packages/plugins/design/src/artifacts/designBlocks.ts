import { PluginError } from '@happier-dev/plugin-sdk/errors';
import valueParser from 'postcss-value-parser';
import { z } from 'zod';
import { designBlockProvenanceAttribute, designBlockProvenanceAttributes, DesignLayerTreeV1Schema, mapDesignSvgPresentationAttributes, renameDesignCssVariables,
    type DesignLayerTreeV1, type DesignLayerV1 } from './designMarkup.js';
import { DESIGN_GRADIENT_VECTOR_ATTRIBUTE } from '../render/designGradients.js';
import type { DesignParameterV1 } from './designParameterSchema.js';
import type { DesignBlockV1, DesignTokenModeV1 } from './designSystemV1.js';
import { projectDesignSceneTokenModes } from '../render/resolveDesignRenderScene.js';
import { inlineDesignCascade } from './designCode.js';
import { DESIGN_MEDIA_CREDIT_ATTRIBUTES, readDesignMediaAttribution, setDesignMediaAttribution } from './designUnsplashPhoto.js';
import { projectDesignFrameHandoff } from './designExport.js';
import { advanceDesignFrameRevisions, collectDesignFrameAssetIds, collectDesignLayerCopy, collectDesignSceneAssetIds, collectDesignLayerSubtree, copyDesignLayerParameters, designLayerLocation, designPlacementScopedKey, remapDesignLayerCopy, remapDesignLayerIds, type DesignFrameV1, type DesignLayerEditV1, type DesignWorkV1 } from './designWorkV1.js';

const { system: systemAttribute, block: blockAttribute, revision: revisionAttribute, base: baseAttribute } = designBlockProvenanceAttribute;
const parameterAttribute = 'data-design-param';
const mediaAttributionAttributes: ReadonlySet<string> = new Set(DESIGN_MEDIA_CREDIT_ATTRIBUTES);
type Provenance = { systemId: string; blockId: string; revision: number };

export function readDesignBlockProvenance(layer: DesignLayerV1 | undefined): Provenance | undefined {
    if (layer?.kind !== 'element') return undefined;
    const systemId = layer.attributes[systemAttribute];
    const blockId = layer.attributes[blockAttribute];
    const revision = Number(layer.attributes[revisionAttribute]);
    if (systemId && blockId && Number.isSafeInteger(revision) && revision > 0) return { systemId, blockId, revision };
}

export function stampDesignBlockProvenance(layerTree: DesignLayerTreeV1, provenance: Provenance): DesignLayerTreeV1 {
    const nodes = { ...layerTree.nodes };
    for (const id of layerTree.roots) {
        const node = nodes[id]!;
        if (node.kind === 'element') {
            nodes[id] = { ...node, attributes: { ...node.attributes, [systemAttribute]: provenance.systemId,
                [blockAttribute]: provenance.blockId, [revisionAttribute]: String(provenance.revision) } };
        }
    }
    return { roots: [...layerTree.roots], nodes };
}

export function collectDesignBlockLayer(tree: DesignLayerTreeV1, nodeId: string): DesignLayerTreeV1 {
    const copy = collectDesignLayerCopy(tree, nodeId);
    const layer = tree.nodes[nodeId];
    if (layer?.kind !== 'element' || layer.namespace !== 'svg' || layer.tag === 'svg') return copy;
    // A shape and any copied definitions need their SVG viewport when saved as a block.
    for (let id = designLayerLocation(tree, nodeId)?.parentId; id; id = designLayerLocation(tree, id)?.parentId) {
        const viewport = tree.nodes[id];
        if (viewport?.kind === 'element' && viewport.tag === 'svg') return designBlockInstanceTree(copy, viewport);
    }
    return copy;
}

/** Store matched declarations and referenced variables with the block so a placement is portable to another Work. */
export function projectDesignBlockLayer(work: DesignWorkV1, frame: DesignFrameV1, nodeId: string): DesignLayerTreeV1 {
    const cascade = frame.stylesheet ? inlineDesignCascade(frame) : undefined;
    const sourceTree = cascade ? {
        ...frame.layerTree,
        nodes: Object.fromEntries(Object.entries(frame.layerTree.nodes).map(([id, layer]) => {
            const styles = cascade.get(id);
            return [id, layer.kind === 'element' && styles !== undefined && styles !== layer.styles ? { ...layer, styles } : layer];
        })),
    } : frame.layerTree;
    const tree = collectDesignBlockLayer(sourceTree, nodeId);
    const mode = frame.modeId === undefined ? work.themeModes[0] : work.themeModes.find(entry => entry.id === frame.modeId);
    const inherited = { ...mode?.tokens };
    const ancestors: DesignLayerV1[] = [];
    for (let id = designLayerLocation(sourceTree, nodeId)?.parentId; id; id = designLayerLocation(sourceTree, id)?.parentId) {
        ancestors.push(sourceTree.nodes[id]!);
    }
    const inheritedStyles = [frame.styles, ...ancestors.reverse().flatMap(layer => layer.kind === 'element' ? [layer.styles] : [])];
    for (const styles of inheritedStyles) {
        for (const [name, value] of Object.entries(styles)) {
            if (name.startsWith('--')) inherited[name] = value;
        }
    }
    if (Object.keys(inherited).length === 0) return tree;

    const selected = { ...frame, layerTree: tree, styles: {}, stylesheet: '' };
    const effectiveMode = { id: 'block', name: 'Block', kind: 'custom' as const, tokens: inherited };
    const { bundle } = projectDesignFrameHandoff({ ...work, themeModes: [effectiveMode] }, selected);
    const tokens = bundle.tokens[0]!.tokens;
    if (Object.keys(tokens).length === 0) return tree;
    // Keep source values under block-local names so the destination's cascade can supply the original names.
    const fallbackNames = new Map(Object.keys(tokens).map(name => [name, `--sc-block-default-${name.slice(2)}`]));
    const withFallbacks = (css: string) => {
        if (!/var\(/iu.test(css)) return css;
        const parsed = valueParser(css);
        parsed.walk(part => {
            if (part.type !== 'function' || part.value.toLowerCase() !== 'var') return;
            const name = part.nodes.find(node => node.type !== 'space');
            const fallback = name?.type === 'word' ? fallbackNames.get(name.value) : undefined;
            if (fallback !== undefined && !part.nodes.some(node => node.type === 'div' && node.value === ',')) {
                part.nodes.push(...valueParser(`, var(${fallback})`).nodes);
                return false;
            }
        });
        return parsed.toString();
    };
    const defaults = Object.fromEntries([...fallbackNames].map(([name, fallback]) => [fallback, withFallbacks(tokens[name]!)]));
    const roots = new Set(tree.roots);
    const nodes = Object.fromEntries(Object.entries(tree.nodes).map(([id, layer]) => {
        if (layer.kind !== 'element') return [id, layer];
        const styles = Object.fromEntries(Object.entries(layer.styles).map(([name, value]) => [name, withFallbacks(value)]));
        const attributes = mapDesignSvgPresentationAttributes(layer.namespace, layer.attributes, withFallbacks);
        return [id, { ...layer, attributes, styles: roots.has(id) ? { ...defaults, ...styles } : styles }];
    }));
    return { ...tree, nodes };
}

/** A reusable instance has one placement and one refresh address, even for a forest template. */
export function designBlockInstanceTree(tree: DesignLayerTreeV1, viewport?: Element): DesignLayerTreeV1 {
    if (!viewport && tree.roots.length === 1 && tree.nodes[tree.roots[0]!]!.kind === 'element') return tree;
    let id = 'block-root';
    while (Object.hasOwn(tree.nodes, id)) id += '-root';
    const wrapper: Element = viewport ? {
        kind: 'element', namespace: 'svg', tag: 'svg', children: tree.roots,
        attributes: Object.fromEntries(Object.entries(viewport.attributes)
            .filter(([name]) => name === 'viewBox' || name === 'preserveAspectRatio' || name === 'width' || name === 'height')),
        styles: Object.fromEntries(Object.entries(viewport.styles).filter(([name]) => name === 'width' || name === 'height')),
    } : {
        kind: 'element', namespace: 'html', tag: 'div', children: tree.roots, attributes: {}, styles: {},
    };
    return { roots: [id], nodes: { ...tree.nodes, [id]: wrapper } };
}

type Element = Extract<DesignLayerV1, { kind: 'element' }>;
type PictureSlot = { kind: 'image'; assetId?: string; alt?: string; objectPosition?: string; attribution: Record<string, string> };
type SlotValue = { kind: 'text'; texts: string[] } | PictureSlot;
type TextParameter = Extract<DesignParameterV1, { kind: 'text' }>;

function samePictureAttribution(left: PictureSlot, right: PictureSlot) {
    return DESIGN_MEDIA_CREDIT_ATTRIBUTES.every(name => left.attribution[name] === right.attribution[name]);
}

function mergePictureAsset(baseline: PictureSlot, local: PictureSlot, upstream: PictureSlot) {
    return local.assetId !== baseline.assetId
        || (local.assetId === upstream.assetId && !samePictureAttribution(local, baseline)) ? local : upstream;
}

function sameSlotValue(left: SlotValue | undefined, right: SlotValue | undefined): boolean {
    if (left === right) return true;
    if (!left || !right || left.kind !== right.kind) return false;
    if (left.kind === 'text' && right.kind === 'text') return left.texts.length === right.texts.length && left.texts.every((text, index) => text === right.texts[index]);
    if (left.kind === 'image' && right.kind === 'image') {
        return left.assetId === right.assetId && left.alt === right.alt && left.objectPosition === right.objectPosition
            && samePictureAttribution(left, right);
    }
    return false;
}

export function designBlockParameterKey(layer: DesignLayerV1): string | undefined {
    return layer.kind === 'element' ? layer.attributes[parameterAttribute]?.trim() || undefined : undefined;
}

/** A local text rename retains the placed element; the saved Library baseline retains the authored key. */
export function readLocallyRenamedTextParameter(base: ReturnType<typeof readDesignBlockBaseline>, id: string,
    layer: DesignLayerV1, fields: ReadonlyMap<string, DesignParameterV1>): TextParameter | undefined {
    const original = base?.tree.nodes[id];
    if (original?.kind !== 'element' || original.tag === 'img' || layer.kind !== 'element' || layer.tag === 'img'
        || base?.sourceIds[id] === undefined) return;
    const authored = designBlockParameterKey(original);
    const current = designBlockParameterKey(layer);
    if (authored === undefined || current === undefined || fields.has(authored)) return;
    const field = fields.get(current);
    if (field?.kind === 'text') return field;
}

export function designBlockParameters(tree: DesignLayerTreeV1, parameters?: readonly DesignParameterV1[]) {
    const keys = new Set(Object.values(tree.nodes).map(designBlockParameterKey));
    return parameters?.filter(field => keys.has(field.key));
}

export function selectDesignBlockParameters(tree: DesignLayerTreeV1, selectedKeys: readonly string[]): DesignLayerTreeV1 {
    const selected = new Set(selectedKeys);
    const nodes = { ...tree.nodes };
    for (const [id, layer] of Object.entries(nodes)) {
        if (layer.kind !== 'element') continue;
        const key = designBlockParameterKey(layer);
        if (!key || selected.has(key)) continue;
        const attributes = { ...layer.attributes };
        delete attributes[parameterAttribute];
        nodes[id] = { ...layer, attributes };
    }
    return { ...tree, nodes };
}

const baseSchema = z.strictObject({ tree: DesignLayerTreeV1Schema, sourceIds: z.record(z.string(), z.string()) });

/** Fill missing Design tokens used by the block from the Library's token modes. */
export function prepareDesignBlockTokens(work: DesignWorkV1, frame: DesignFrameV1, block: DesignBlockV1,
    libraryModes: readonly DesignTokenModeV1[], revision: number,
) {
    const libraryTokens = new Set(libraryModes.flatMap(mode => Object.keys(mode.tokens)));
    if (!libraryTokens.size) return { work, libraryTokens };
    const effectiveModes = projectDesignSceneTokenModes(work, libraryModes);
    const { bundle } = projectDesignFrameHandoff({ ...work, themeModes: effectiveModes },
        { ...frame, layerTree: block.layerTree, styles: {}, stylesheet: '' });
    let changed = false;
    const themeModes = bundle.tokens.map((mode, index) => {
        const original = work.themeModes[index];
        const missing = Object.entries(mode.tokens).filter(([name]) => !Object.hasOwn(original?.tokens ?? {}, name));
        if (missing.length === 0 && original) return original;
        changed ||= missing.length > 0;
        return { ...mode, tokens: { ...original?.tokens, ...Object.fromEntries(missing) } };
    });
    return { work: changed ? { ...advanceDesignFrameRevisions(work, revision, () => true), themeModes } : work, libraryTokens };
}

/** Keep the placed revision locally so refresh can distinguish overrides from library defaults in one read. */
export function placeDesignBlock(block: DesignBlockV1, systemId: string, allocate: (sourceId: string, isRoot: boolean) => string,
    libraryTokens?: ReadonlySet<string>,
) {
    const source = designBlockInstanceTree(block.layerTree);
    const ids = Object.keys(source.nodes);
    const sourceIds: Record<string, string> = Object.create(null);
    const tree = remapDesignLayerIds(source, index => {
        const sourceId = ids[index]!;
        const id = allocate(sourceId, sourceId === source.roots[0]);
        sourceIds[id] = sourceId;
        return id;
    });
    const rootId = tree.roots[0]!;
    const keys = new Map(block.parameters?.map(field => [field.key, designPlacementScopedKey(field.key, rootId)]));
    const cssKeys = new Map<string, string>();
    const unboundTokensToCheck = new Set<string>();
    for (const field of block.parameters ?? []) {
        if (field.kind === 'color' || field.kind === 'enum' || field.kind === 'range') {
            const from = field.token ?? `--param-${field.key}`;
            const to = `--param-${keys.get(field.key)!}`;
            cssKeys.set(from, to);
            if (field.kind !== 'color' && field.token === undefined) {
                unboundTokensToCheck.add(from);
            }
        }
    }
    const boundTokens = new Set<string>();
    for (const nodeId in tree.nodes) {
        if (!Object.hasOwn(tree.nodes, nodeId)) continue;
        const layer = tree.nodes[nodeId]!;
        if (layer.kind !== 'element') continue;
        delete layer.attributes[baseAttribute];
        const key = designBlockParameterKey(layer);
        const placedKey = key === undefined ? undefined : keys.get(key);
        if (placedKey !== undefined) layer.attributes[parameterAttribute] = placedKey;
        if (cssKeys.size === 0) continue;
        const read = (name: string) => {
            if (unboundTokensToCheck.has(name)) boundTokens.add(name);
            return cssKeys.get(name) ?? name;
        };
        const remapValue = (value: string) => renameDesignCssVariables(value, read, name => libraryTokens?.has(name) ?? false);
        layer.styles = Object.fromEntries(Object.entries(layer.styles).map(([name, value]) => [read(name), remapValue(value)]));
        layer.attributes = mapDesignSvgPresentationAttributes(layer.namespace, layer.attributes, remapValue);
    }
    const base = JSON.stringify({ tree, sourceIds });
    const layerTree = stampDesignBlockProvenance(tree, { systemId, blockId: block.id, revision: block.revision });
    const root = layerTree.nodes[rootId]!;
    if (root.kind === 'element') root.attributes[baseAttribute] = base;
    const parameters = new Map(copyDesignLayerParameters(block.parameters, Object.fromEntries(keys)).map(field => [field.key, field]));
    return { layerTree, sourceIds, parameters: (block.parameters ?? []).map(source => {
        const field = { ...parameters.get(keys.get(source.key)!)! };
        // A field saved without its switch is always shown; the switch's key can mean something else in this Work.
        if (field.showWhen !== undefined && !keys.has(source.showWhen!)) delete field.showWhen;
        if (field.kind === 'color' || field.kind === 'enum' || field.kind === 'range') {
            const token = 'token' in source && source.token !== undefined ? source.token : `--param-${source.key}`;
            const hasBoundStyle = field.kind === 'color' || 'token' in source && source.token !== undefined || boundTokens.has(token);
            return { ...field, ...(hasBoundStyle ? { token: `--param-${field.key}` } : {}) };
        }
        return field;
    }) };
}

export function detachDesignBlockInstance(nodeId: string): DesignLayerEditV1 {
    return { op: 'set_attributes', nodeId, attributes: Object.fromEntries([...designBlockProvenanceAttributes].map(name => [name, null])) };
}

export function readDesignBlockBaseline(root: DesignLayerV1) {
    const value = root.kind === 'element' ? root.attributes[baseAttribute] : undefined;
    if (!value) return;
    try { return baseSchema.parse(JSON.parse(value)); }
    catch { return undefined; }
}

/** Pictures that a placed field can restore even when its current picture is different. */
export function* designPlacementResetAssetIds(tree: DesignLayerTreeV1) {
    for (const root of Object.values(tree.nodes)) {
        const baseline = readDesignBlockBaseline(root);
        if (!baseline) continue;
        for (const [id, original] of Object.entries(baseline.tree.nodes)) {
            if (original.kind !== 'element' || original.tag !== 'img' || original.assetId === undefined) continue;
            const key = designBlockParameterKey(original);
            const current = tree.nodes[id];
            if (key !== undefined && current?.kind === 'element' && designBlockParameterKey(current) === key) yield original.assetId;
        }
    }
}

export function collectEditableDesignFrameAssetIds(frame: Pick<DesignFrameV1, 'layerTree'>): Set<string> {
    return new Set([...collectDesignFrameAssetIds(frame), ...designPlacementResetAssetIds(frame.layerTree)]);
}

export function collectEditableDesignSceneAssetIds(work: DesignWorkV1, fontFaces?: readonly Readonly<{ assetId: string }>[]): Set<string> {
    const ids = collectDesignSceneAssetIds(work, fontFaces);
    for (const { layerTree } of Object.values(work.frames)) {
        for (const id of designPlacementResetAssetIds(layerTree)) ids.add(id);
    }
    return ids;
}

/**
 * A placed copy, turned back into its block's own content so it can be saved there again: the block's layer ids and
 * parameter keys instead of this placement's, no library link, and the block's position rather than this copy's.
 */
export function releaseDesignBlockInstance(tree: DesignLayerTreeV1, parameters: DesignParameterV1[] | undefined) {
    const rootId = tree.roots.at(-1)!;
    const root = tree.nodes[rootId]!;
    const base = readDesignBlockBaseline(root);
    const placed = base?.tree.nodes[rootId];
    if (root.kind !== 'element' || placed?.kind !== 'element') return { tree, parameters };
    const suffix = designPlacementScopedKey('', rootId);
    const unscope = (name: string) => name.endsWith(suffix) ? name.slice(0, -suffix.length) : name;
    const unscopeToken = (name: string) => name.startsWith('--param-') ? unscope(name) : name;
    const nodes = Object.fromEntries(Object.entries(tree.nodes).map(([id, layer]) => {
        if (layer.kind !== 'element') return [id, layer];
        const attributes = Object.fromEntries(Object.entries(layer.attributes)
            .filter(([name]) => id !== rootId || !designBlockProvenanceAttributes.has(name)));
        if (attributes[parameterAttribute] !== undefined) attributes[parameterAttribute] = unscope(attributes[parameterAttribute]);
        const styles = Object.fromEntries(Object.entries(layer.styles)
            .filter(([name]) => id !== rootId || !placement(name))
            .map(([name, value]) => [unscopeToken(name), renameDesignCssVariables(value, unscopeToken)]));
        if (id === rootId) {
            for (const [name, value] of Object.entries(placed.styles)) if (placement(name)) styles[name] = value;
        }
        return [id, { ...layer, styles, attributes: mapDesignSvgPresentationAttributes(layer.namespace, attributes,
            value => renameDesignCssVariables(value, unscopeToken)) }];
    }));
    const ids = Object.keys(nodes);
    return {
        tree: remapDesignLayerIds({ roots: tree.roots, nodes }, index => base!.sourceIds[ids[index]!] ?? ids[index]!),
        parameters: parameters && copyDesignLayerParameters(parameters, Object.fromEntries(parameters.map(({ key }) => [key, unscope(key)]))),
    };
}

function nodePaths(tree: DesignLayerTreeV1) {
    const result = new Map<string, string>();
    const pending = tree.roots.map((id, index) => ({ id, path: `${index}` }));
    while (pending.length) {
        const { id, path } = pending.pop()!;
        result.set(path, id);
        const layer = tree.nodes[id]!;
        if (layer.kind === 'element') layer.children.forEach((child, index) => pending.push({ id: child, path: `${path}/${index}` }));
    }
    return result;
}

function keepLocalProperties(base: DesignLayerV1, local: DesignLayerV1, next: DesignLayerV1,
    keepDisplay: boolean, keepPictureFields: boolean, isPlacementRoot: boolean) {
    if (base.kind === 'text' && local.kind === 'text' && next.kind === 'text') {
        if (base.text === local.text) return 0;
        next.text = local.text;
        return 1;
    }
    if (base.kind !== 'element' || local.kind !== 'element' || next.kind !== 'element') return 0;
    let changes = 0;
    const picture = next.tag === 'img';
    for (const field of ['attributes', 'styles'] as const) {
        for (const key of new Set([...Object.keys(base[field]), ...Object.keys(local[field])])) {
            if (field === 'attributes' && (designBlockProvenanceAttributes.has(key) || key === parameterAttribute
                || (picture && mediaAttributionAttributes.has(key)))) continue;
            if (!keepPictureFields && (field === 'attributes' ? key === 'alt' : key === 'object-position')) continue;
            if (field === 'styles' && ((key === 'display' && !keepDisplay) || (isPlacementRoot && placement(key)))) continue;
            if (base[field][key] === local[field][key]) continue;
            setOptionalValue(next[field], key, local[field][key]);
            // Moved with its gradient, which is counted as a style.
            if (key !== DESIGN_GRADIENT_VECTOR_ATTRIBUTE) changes++;
        }
    }
    if (keepPictureFields && picture) {
        const localPicture = readPictureSlot(local);
        if (mergePictureAsset(readPictureSlot(base), localPicture, readPictureSlot(next)) === localPicture) {
            if (localPicture.assetId === undefined) delete next.assetId;
            else next.assetId = localPicture.assetId;
            setDesignMediaAttribution(next, localPicture.attribution);
            changes++;
        }
    }
    return changes;
}

export function directParameterTextIds(tree: DesignLayerTreeV1, layer: Element): string[] {
    return layer.children.filter(child => tree.nodes[child]?.kind === 'text');
}

export function slotTextNodes(tree: DesignLayerTreeV1, node: Element): string[] {
    const textIds: string[] = [];
    const pending = [...node.children].reverse();
    while (pending.length) {
        const id = pending.pop()!;
        const child = tree.nodes[id]!;
        if (child.kind === 'text') textIds.push(id);
        else if (designBlockParameterKey(child) === undefined) {
            for (let i = child.children.length - 1; i >= 0; i--) pending.push(child.children[i]!);
        }
    }
    return textIds;
}

function appendedBindingText(before: string, next: string): string {
    if (!before.trimEnd() || next.length <= before.length || !next.startsWith(before)) return '';
    const suffix = next.slice(before.trimEnd().length);
    return /^\s/u.test(suffix) ? suffix : '';
}

function matchReplacementBindingText(
    base: DesignLayerTreeV1, original: { elementId: string; textIds: ReadonlySet<string>; sourceId: string; before: string },
    next: DesignLayerTreeV1, replacement: { elementId: string; textIds: ReadonlySet<string> },
    claimedNextIds: ReadonlySet<string | undefined>,
): string | undefined {
    const unclaimed = [...replacement.textIds].filter(id => !claimedNextIds.has(id));
    // Republishing can replace the whole tree and change a default in the same edit.
    if (original.textIds.size === 1 && replacement.textIds.size === 1) return unclaimed[0];
    // Match direct text against the binding's direct text, independently of nested content like a badge.
    const originalElement = base.nodes[original.elementId];
    const nextElement = next.nodes[replacement.elementId];
    const direct = originalElement?.kind === 'element' && originalElement.children.includes(original.sourceId)
        && nextElement?.kind === 'element';
    const oldIds = direct ? originalElement.children.filter(id => original.textIds.has(id)) : [...original.textIds];
    const nextIds = direct ? nextElement.children.filter(id => replacement.textIds.has(id)) : [...replacement.textIds];
    if (direct && oldIds.length === 1 && nextIds.length === 1) {
        const nextId = nextIds[0]!;
        const target = next.nodes[nextId];
        if (target?.kind === 'text' && target.text.trim() && !claimedNextIds.has(nextId)) return nextId;
    }
    // Multiple leaves need a unique matching default on both sides.
    const matchesDefault = (candidate: string, text: string) => candidate === text || Boolean(appendedBindingText(text, candidate));
    const candidates = nextIds.filter(id => {
        if (claimedNextIds.has(id)) return false;
        const node = next.nodes[id];
        return node?.kind === 'text' && matchesDefault(node.text, original.before);
    });
    if (candidates.length !== 1) return;
    const candidate = next.nodes[candidates[0]!]!;
    if (candidate.kind !== 'text') return;
    const matchingDefaults = oldIds.filter(id => {
        const node = base.nodes[id];
        return node?.kind === 'text' && matchesDefault(candidate.text, node.text);
    });
    if (matchingDefaults.length === 1) return candidates[0];
}

function readTextBindings(tree: DesignLayerTreeV1, visibility: ReadonlySet<string>) {
    const byKey = new Map<string, Map<string, Set<string>>>();
    const boundTextIds = new Set<string>();
    for (const [elementId, layer] of Object.entries(tree.nodes)) {
        if (layer.kind !== 'element' || layer.tag === 'img') continue;
        const key = designBlockParameterKey(layer);
        if (key === undefined || visibility.has(key)) continue;
        const textIds = new Set(slotTextNodes(tree, layer));
        for (const id of textIds) boundTextIds.add(id);
        const occurrences = byKey.get(key);
        if (occurrences) occurrences.set(elementId, textIds);
        else byKey.set(key, new Map([[elementId, textIds]]));
    }
    return { byKey, boundTextIds };
}

function readTextBindingEdits(base: DesignLayerTreeV1, baselineIds: ReadonlySet<string>,
    local: DesignLayerTreeV1, localIds: ReadonlySet<string> | undefined, baseElementId: string, localElementId: string) {
    const edits: { sourceId: string | undefined; before: string; text: string }[] = [];
    if (!localIds) return { edits, removed: [], inserted: undefined, unmatched: false };
    const baseElement = base.nodes[baseElementId];
    const localElement = local.nodes[localElementId];
    const baseDirect = baseElement?.kind === 'element' ? directParameterTextIds(base, baseElement) : [];
    const localDirect = localElement?.kind === 'element' ? directParameterTextIds(local, localElement) : [];
    // The field editor can insert direct wording in front of existing nested content.
    const newDirect = baselineIds.size > 0 && baseDirect.length === 0 && localDirect.length === 1
        && !Object.hasOwn(base.nodes, localDirect[0]!) ? localDirect[0] : undefined;
    const inserted = newDirect === undefined ? undefined : local.nodes[newDirect];
    const soleLocalId = localIds.size === 1 ? localIds.values().next().value : undefined;
    // The field editor can create a text node in an empty field or after a reset.
    const recreatedId = newDirect === undefined && baselineIds.size <= 1 && soleLocalId !== undefined && !Object.hasOwn(base.nodes, soleLocalId)
        ? soleLocalId : undefined;
    const sourceIds = baselineIds.size > 0 ? baselineIds : [undefined];
    for (const sourceId of sourceIds) {
        const localId = sourceId !== undefined && localIds.has(sourceId) ? sourceId : recreatedId;
        if (localId === undefined) continue;
        const before = sourceId === undefined ? undefined : base.nodes[sourceId];
        const node = local.nodes[localId];
        const original = before?.kind === 'text' ? before.text : '';
        if (node?.kind === 'text' && node.text !== original) edits.push({ sourceId, before: original, text: node.text });
    }
    const removed = recreatedId === undefined ? baseDirect.filter(id => !localIds.has(id)) : [];
    const unmatched = [...localIds].some(id => id !== recreatedId && id !== newDirect && !baselineIds.has(id));
    return { edits, removed, inserted: inserted?.kind === 'text' ? inserted.text : undefined, unmatched };
}

function pictureBindingCounts(tree: DesignLayerTreeV1, visibility: ReadonlySet<string>) {
    const counts = new Map<string, number>();
    for (const layer of Object.values(tree.nodes)) {
        if (layer.kind !== 'element' || layer.tag !== 'img') continue;
        const key = designBlockParameterKey(layer);
        if (key !== undefined && !visibility.has(key)) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
}

function readPictureSlot(layer: Element): PictureSlot {
    return { kind: 'image', assetId: layer.assetId, alt: layer.attributes.alt, objectPosition: layer.styles['object-position'],
        attribution: readDesignMediaAttribution(layer) };
}

function readSlots(tree: DesignLayerTreeV1, includeLegacyText: boolean, visibility: ReadonlySet<string> = new Set()): Map<string, SlotValue> {
    const slots = new Map<string, SlotValue>();
    for (const layer of Object.values(tree.nodes)) {
        if (layer.kind !== 'element') continue;
        const name = designBlockParameterKey(layer);
        if (name === undefined || slots.has(name) || visibility.has(name)) continue;
        if (!includeLegacyText && layer.tag !== 'img') continue;
        const value: SlotValue = layer.tag === 'img'
                ? readPictureSlot(layer)
                : { kind: 'text', texts: slotTextNodes(tree, layer).map(id => {
                    const child = tree.nodes[id]!;
                    return child.kind === 'text' ? child.text : '';
                }) };
        slots.set(name, value);
    }
    return slots;
}

function setOptionalValue(object: Record<string, string>, key: string, value: string | undefined) {
    if (value === undefined) delete object[key];
    else object[key] = value;
}

function applySlots(tree: DesignLayerTreeV1, slots: ReadonlyMap<string, SlotValue>, visibility: ReadonlySet<string>,
    allocateId: () => string): Set<string> {
    const preserved = new Set<string>();
    for (const layer of Object.values(tree.nodes)) {
        if (layer.kind !== 'element') continue;
        const name = designBlockParameterKey(layer);
        if (name === undefined) continue;
        const value = slots.get(name);
        if (visibility.has(name) || value?.kind !== (layer.tag === 'img' ? 'image' : 'text')) continue;
        if (value.kind === 'image') {
            if (value.assetId === undefined) delete layer.assetId;
            else layer.assetId = value.assetId;
            setDesignMediaAttribution(layer, value.attribution);
            setOptionalValue(layer.attributes, 'alt', value.alt);
            setOptionalValue(layer.styles, 'object-position', value.objectPosition);
        } else {
            const ids = slotTextNodes(tree, layer);
            if (ids.length === 0) {
                const id = allocateId();
                layer.children.push(id);
                ids.push(id);
            }
            // Older placements have no baseline to identify which text was edited.
            ids.forEach((id, index) => {
                tree.nodes[id] = { kind: 'text', text: index === 0 ? value.texts.join('') : '' };
            });
        }
        preserved.add(name);
    }
    return preserved;
}

const placement = (property: string) => /^(?:position|left|top|right|bottom|grid-area|margin(?:-.+)?)$/u.test(property);

export function refreshDesignBlockInstance(
    workTree: DesignLayerTreeV1,
    oldRootId: string,
    latestBlock: DesignBlockV1,
    systemId: string,
    { preserveParameters = true, previousParameters = [], separateParameters = false, libraryTokens }: {
        preserveParameters?: boolean; previousParameters?: readonly DesignParameterV1[] | undefined; separateParameters?: boolean;
        libraryTokens?: ReadonlySet<string>;
    } = {},
) {
    const location = designLayerLocation(workTree, oldRootId);
    if (!location) throw new PluginError({ code: 'design_invalid_edit', message: 'The selected block instance is missing.' });
    const oldTree = collectDesignLayerSubtree(workTree, oldRootId);
    const oldRoot = oldTree.nodes[oldRootId]!;
    let next = 0;
    function allocateId() {
        let id: string;
        do id = `${oldRootId}-block-${++next}`;
        while (Object.hasOwn(workTree.nodes, id));
        return id;
    }
    const { layerTree: replacement, sourceIds, parameters } = placeDesignBlock(latestBlock, systemId,
        (_, isRoot) => isRoot ? oldRootId : allocateId(), libraryTokens);
    const newRoot = replacement.nodes[oldRootId]!;
    const base = readDesignBlockBaseline(oldRoot);
    const visibility = new Set(parameters.filter(parameter => parameter.kind === 'boolean').map(parameter => parameter.key));
    const oldVisibility = new Set(previousParameters.length
        ? previousParameters.filter(parameter => parameter.kind === 'boolean').map(parameter => parameter.key)
        : visibility);
    const oldPictureCounts = pictureBindingCounts(oldTree, oldVisibility);
    const basePictureCounts = base ? pictureBindingCounts(base.tree, oldVisibility) : oldPictureCounts;
    const nextPictureCounts = pictureBindingCounts(replacement, visibility);
    const sharedPictureKeys = new Set<string>();
    for (const [key, count] of oldPictureCounts) {
        if (count === 1 && basePictureCounts.get(key) === 1 && nextPictureCounts.get(key) === 1) sharedPictureKeys.add(key);
    }
    let localChangesKept = 0;
    const keptLocalSlots = new Set<string>();
    const droppedLocalSlots = new Set<string>();
    const localTextAliases = new Map<string, TextParameter>();
    if (base && preserveParameters) {
        const { byKey: textBindings, boundTextIds } = readTextBindings(base.tree, visibility);
        const { byKey: localTextBindings, boundTextIds: localBoundTextIds } = readTextBindings(oldTree, visibility);
        const { byKey: nextTextBindings, boundTextIds: nextBoundTextIds } = readTextBindings(replacement, visibility);
        const basePaths = nodePaths(base.tree);
        const localPaths = nodePaths(oldTree);
        const nextBySource = new Map(Object.entries(sourceIds).map(([id, sourceId]) => [sourceId, id]));
        const claimedNextIds = new Set(Object.values(base.sourceIds).map(sourceId => nextBySource.get(sourceId)));
        const matchedNextIds = new Map<string, string>();
        const visibilityCounts = new Map<string, number>();
        const movedVisibility = new Map<string, string | undefined>();
        for (const [path, baseId] of basePaths) {
            const lastSlash = path.lastIndexOf('/');
            const parentPath = lastSlash === -1 ? null : path.slice(0, lastSlash);
            const baseParentId = parentPath === null ? undefined : basePaths.get(parentPath);
            const nextParentId = baseParentId === undefined ? undefined : matchedNextIds.get(baseParentId);
            const nextParent = nextParentId === undefined ? undefined : replacement.nodes[nextParentId];
            const positionalNextId = parentPath === null
                ? replacement.roots[Number(path)]
                : nextParent?.kind === 'element' ? nextParent.children[Number(path.slice(lastSlash + 1))] : undefined;
            // A positional replacement must be unclaimed and descend from the matched parent.
            const stableNextId = nextBySource.get(base.sourceIds[baseId] ?? '');
            const nextId = stableNextId ?? (claimedNextIds.has(positionalNextId) ? undefined : positionalNextId);
            if (nextId !== undefined) matchedNextIds.set(baseId, nextId);
            const directLocal = oldTree.nodes[baseId];
            let local = directLocal;
            if (!local) {
                const positionalLocalId = localPaths.get(path);
                // Never attribute a surviving sibling from base.tree to a deleted base node.
                if (positionalLocalId && !localBoundTextIds.has(positionalLocalId) && !Object.hasOwn(base.tree.nodes, positionalLocalId)) {
                    const candidate = oldTree.nodes[positionalLocalId];
                    if (!baseParentId || Object.hasOwn(oldTree.nodes, baseParentId)) {
                        local = candidate;
                    }
                }
            }
            const own = base.tree.nodes[baseId]!;
            const next = nextId === undefined ? undefined : replacement.nodes[nextId];
            const key = designBlockParameterKey(own);
            const sameBinding = next !== undefined && designBlockParameterKey(next) === key;
            const visibilityBinding = key !== undefined && oldVisibility.has(key);
            if (visibilityBinding) {
                visibilityCounts.set(key, (visibilityCounts.get(key) ?? 0) + 1);
                if (own.kind === 'element' && directLocal?.kind === 'element'
                    && designBlockParameterKey(directLocal) === key && own.styles.display !== directLocal.styles.display) {
                    if (stableNextId !== undefined && sameBinding && visibility.has(key) && next?.kind === 'element') {
                        setOptionalValue(next.styles, 'display', directLocal.styles.display);
                        keptLocalSlots.add(key);
                        localChangesKept++;
                    } else {
                        movedVisibility.set(key, directLocal.styles.display);
                    }
                }
            }
            // Position alone only identifies a named picture when the binding is unique.
            const keepPictureFields = own.kind !== 'element' || own.tag !== 'img' || key === undefined || visibility.has(key)
                || (stableNextId !== undefined ? sameBinding || !nextPictureCounts.has(key) : sameBinding && sharedPictureKeys.has(key));
            if (own.kind === 'element' && own.tag === 'img' && local?.kind === 'element' && local.tag === 'img'
                && key !== undefined && !visibility.has(key) && !sharedPictureKeys.has(key)
                && !sameSlotValue(readPictureSlot(own), readPictureSlot(local))) {
                if (keepPictureFields && next?.kind === 'element' && next.tag === 'img') keptLocalSlots.add(key);
                else droppedLocalSlots.add(key);
            }
            if (nextId === undefined || !local || !next
                || boundTextIds.has(baseId) || localBoundTextIds.has(baseId) || nextBoundTextIds.has(nextId)
                || (path !== '0' && own.kind === 'element' && next.kind === 'element'
                && own.tag !== next.tag && own.attributes[parameterAttribute] !== next.attributes[parameterAttribute])) continue;
            localChangesKept += keepLocalProperties(own, local, next, !visibilityBinding, keepPictureFields, next === newRoot);
        }
        if (movedVisibility.size) {
            const destinations = new Map<string, Element[]>();
            for (const layer of Object.values(replacement.nodes)) {
                if (layer.kind !== 'element') continue;
                const key = designBlockParameterKey(layer);
                if (key === undefined || !movedVisibility.has(key) || !visibility.has(key)) continue;
                const matches = destinations.get(key) ?? [];
                matches.push(layer);
                destinations.set(key, matches);
            }
            for (const [key, display] of movedVisibility) {
                const matches = destinations.get(key);
                if (visibilityCounts.get(key) === 1 && matches?.length === 1) {
                    setOptionalValue(matches[0]!.styles, 'display', display);
                    keptLocalSlots.add(key);
                    localChangesKept++;
                } else droppedLocalSlots.add(key);
            }
        }
        const textChanges = new Map<string, string>();
        function keepText(key: string, elementId: string, id: string | undefined, text: string) {
            if (id === undefined) {
                const element = replacement.nodes[elementId];
                if (element?.kind !== 'element') return;
                id = allocateId();
                element.children.unshift(id);
            }
            textChanges.set(id, text);
            localChangesKept++;
            keptLocalSlots.add(key);
        }
        const previousFields = new Map(previousParameters.map(parameter => [parameter.key, parameter]));
        const nextFields = new Map(parameters.map(parameter => [parameter.key, parameter]));
        for (const [key, occurrences] of textBindings) {
            const nextOccurrences = nextTextBindings.get(key);
            let localOccurrences = localTextBindings.get(key);
            const aliases = [...occurrences.keys()].flatMap(id => {
                const layer = oldTree.nodes[id];
                const field = layer && readLocallyRenamedTextParameter(base, id, layer, previousFields);
                return field ? [field] : [];
            });
            const alias = aliases[0];
            if (alias) {
                const renamed = localTextBindings.get(alias.key);
                const sameOccurrences = renamed?.size === occurrences.size && [...occurrences.keys()].every(id => {
                    const destination = nextBySource.get(base.sourceIds[id] ?? '');
                    return renamed.has(id) && destination !== undefined && nextOccurrences?.has(destination);
                });
                if (!sameOccurrences || nextFields.get(key)?.kind !== 'text' || nextFields.has(alias.key)) {
                    for (const field of aliases) droppedLocalSlots.add(field.key);
                    continue;
                }
                localTextAliases.set(key, alias);
                localOccurrences = renamed;
            }
            const newLocal = [...(localOccurrences ?? [])].filter(([id]) => !occurrences.has(id));
            const missingLocal = newLocal.length > 0 ? [...occurrences.keys()].filter(id => !localOccurrences?.has(id)) : [];
            // An Agent can replace the bound element while retaining its parameter key.
            const recreated = missingLocal.length === 1 && newLocal.length === 1 ? newLocal[0] : undefined;
            if (newLocal.length > 0 && recreated === undefined) droppedLocalSlots.add(key);
            const changes = [...occurrences].map(([baseElementId, baselineIds]) => {
                const nextElementId = nextBySource.get(base.sourceIds[baseElementId] ?? '');
                const stable = nextElementId !== undefined && nextOccurrences?.has(nextElementId) ? nextElementId : undefined;
                const localElementId = baseElementId === missingLocal[0] && recreated ? recreated[0] : baseElementId;
                const localIds = localOccurrences?.get(localElementId);
                const textEdits = readTextBindingEdits(base.tree, baselineIds, oldTree, localIds, baseElementId, localElementId);
                return { baseElementId, stable, baselineIds, ...textEdits };
            });
            const shared = changes[0]?.edits[0]?.text;
            // A fresh tree can carry a shared edit only if every old occurrence had that edit.
            if (nextOccurrences && changes.length > 1 && shared !== undefined
                && changes.every(({ stable, baselineIds, edits, removed, inserted, unmatched }) => stable === undefined && baselineIds.size <= 1
                    && !unmatched && removed.length === 0 && inserted === undefined && edits.length === 1 && edits[0]!.text === shared
                    && !nextBySource.has(base.sourceIds[edits[0]!.sourceId ?? ''] ?? ''))) {
                for (const [elementId, textIds] of nextOccurrences) {
                    const id = textIds.values().next().value;
                    if (textIds.size > 1 || (id !== undefined && claimedNextIds.has(id))) droppedLocalSlots.add(key);
                    else keepText(key, elementId, id, shared);
                }
                continue;
            }

            // A unique explicit binding can identify a moved or replaced element.
            const moved = occurrences.size === 1 && nextOccurrences?.size === 1 ? nextOccurrences.entries().next().value : undefined;
            for (const { baseElementId, stable, baselineIds, edits, removed, inserted, unmatched } of changes) {
                if (unmatched) droppedLocalSlots.add(key);
                const elementId = stable ?? moved?.[0];
                const target = stable === undefined ? moved?.[1] : nextOccurrences?.get(stable);
                if (inserted !== undefined) {
                    if (elementId === undefined) droppedLocalSlots.add(key);
                    else keepText(key, elementId, undefined, inserted);
                }
                for (const { sourceId, before, text } of edits) {
                    if (elementId === undefined || target === undefined) {
                        droppedLocalSlots.add(key);
                        continue;
                    }
                    const nextTextId = nextBySource.get(base.sourceIds[sourceId ?? ''] ?? '');
                    if (nextTextId === undefined && target.size === 0 && baselineIds.size <= 1) {
                        keepText(key, elementId, undefined, text);
                        continue;
                    }
                    let targetId: string | undefined;
                    if (nextTextId !== undefined) {
                        if (target.has(nextTextId)) targetId = nextTextId;
                    } else if (sourceId === undefined && target.size === 1) {
                        const id = target.values().next().value;
                        if (!claimedNextIds.has(id)) targetId = id;
                    } else if (sourceId !== undefined) {
                        targetId = matchReplacementBindingText(base.tree,
                            { elementId: baseElementId, textIds: baselineIds, sourceId, before },
                            replacement, { elementId, textIds: target }, claimedNextIds);
                    }
                    const next = targetId === undefined ? undefined : replacement.nodes[targetId];
                    if (targetId === undefined || next?.kind !== 'text') {
                        droppedLocalSlots.add(key);
                        continue;
                    }
                    const suffix = appendedBindingText(before, next.text);
                    keepText(key, elementId, targetId, text + (/\s$/u.test(text) ? suffix.trimStart() : suffix));
                }
                if (removed.length === 0 || elementId === undefined || !target) continue;
                const element = replacement.nodes[elementId];
                if (element?.kind !== 'element') continue;
                const directTargets = new Set(directParameterTextIds(replacement, element));
                const discarded = new Set<string>();
                for (const sourceId of removed) {
                    const original = base.tree.nodes[sourceId];
                    if (original?.kind !== 'text') continue;
                    const stableId = nextBySource.get(base.sourceIds[sourceId] ?? '');
                    const id = stableId ?? matchReplacementBindingText(base.tree,
                        { elementId: baseElementId, textIds: baselineIds, sourceId, before: original.text },
                        replacement, { elementId, textIds: target }, claimedNextIds);
                    if (id === undefined || !directTargets.has(id) || textChanges.has(id)) continue;
                    const next = replacement.nodes[id];
                    if (next?.kind !== 'text' || next.text !== original.text) continue;
                    delete replacement.nodes[id];
                    discarded.add(id);
                    keptLocalSlots.add(key);
                    localChangesKept++;
                }
                if (discarded.size > 0) element.children = element.children.filter(id => !discarded.has(id));
            }
        }
        for (const [id, text] of textChanges) replacement.nodes[id] = { kind: 'text', text };
    }
    // The copy owns its root placement, including the absence of a library positioning style.
    if (oldRoot.kind === 'element' && newRoot.kind === 'element') {
        for (const key of Object.keys(newRoot.styles).filter(placement)) delete newRoot.styles[key];
        for (const [key, value] of Object.entries(oldRoot.styles)) if (placement(key)) newRoot.styles[key] = value;
    }
    const oldValues = readSlots(oldTree, !base, oldVisibility);
    const baseValues = base && readSlots(base.tree, false, oldVisibility);
    const slots = preserveParameters ? new Map([...oldValues].filter(([key, value]) => {
        const initial = baseValues?.get(key);
        return !initial || !sameSlotValue(initial, value);
    })) : new Map<string, SlotValue>();
    const alreadyMerged = base ? readSlots(replacement, false, visibility) : undefined;
    const merged = new Set<string>();
    for (const [key, value] of slots) {
        if (value.kind === 'image' && !sharedPictureKeys.has(key)) {
            slots.delete(key);
            if (!base) droppedLocalSlots.add(key);
            continue;
        }
        const initial = baseValues?.get(key);
        const next = alreadyMerged?.get(key);
        // A moved image binding carries only the edited fields. Unchanged fields come from the replacement.
        if (value.kind === 'image' && initial?.kind === 'image' && next?.kind === 'image') {
            slots.set(key, {
                ...mergePictureAsset(initial, value, next),
                alt: value.alt === initial.alt ? next.alt : value.alt,
                objectPosition: value.objectPosition === initial.objectPosition ? next.objectPosition : value.objectPosition,
            });
        }
        if (sameSlotValue(next, slots.get(key))) merged.add(key);
    }
    const preserved = applySlots(replacement, new Map([...slots].filter(([key]) => !merged.has(key))), visibility, allocateId);
    for (const key of merged) preserved.add(key);
    const carriedSlotCount = preserved.size - merged.size;
    const labels = new Map([...previousParameters, ...parameters].map(parameter => [parameter.key, parameter.label]));
    const droppedSlots = new Set([...droppedLocalSlots].map(key => localTextAliases.get(key)?.label ?? labels.get(key) ?? key));
    for (const key of slots.keys()) if (!preserved.has(key)) droppedSlots.add(key);
    for (const key of keptLocalSlots) preserved.add(localTextAliases.get(key)?.key ?? key);
    let replacementTree = replacement;
    let nextParameters = parameters;
    let parameterCopies: Record<string, string> | undefined;
    if (separateParameters && parameters.length) {
        // Existing Works can have several frame copies with this root's placement keys.
        const root = globalThis.crypto.randomUUID();
        const ids = Object.keys(replacement.nodes);
        replacementTree = remapDesignLayerCopy(replacement, index => {
            const id = ids[index];
            return id === oldRootId ? root : id ?? allocateId();
        }).layerTree;
        const oldSuffix = designPlacementScopedKey('', oldRootId);
        parameterCopies = Object.fromEntries(parameters.map(({ key }) =>
            [key, designPlacementScopedKey(key.slice(0, -oldSuffix.length), root)]));
        nextParameters = copyDesignLayerParameters(parameters, parameterCopies);
    }
    if (localTextAliases.size) {
        const renamed = new Map<string, TextParameter>();
        for (const [authored, personal] of localTextAliases) {
            const scoped = parameterCopies?.[authored];
            if (parameterCopies && scoped !== undefined) parameterCopies[personal.key] = scoped;
            renamed.set(scoped ?? authored, scoped === undefined ? personal : { ...personal, key: scoped });
        }
        for (const layer of Object.values(replacementTree.nodes)) {
            if (layer.kind !== 'element') continue;
            const key = designBlockParameterKey(layer);
            const field = key === undefined ? undefined : renamed.get(key);
            if (field) layer.attributes[parameterAttribute] = field.key;
        }
        nextParameters = nextParameters.map(parameter => {
            const field = renamed.get(parameter.key);
            const showWhen = parameter.showWhen === undefined ? undefined : renamed.get(parameter.showWhen)?.key;
            // Keep the new Library definition until a saved local value is matched to the merged text.
            const result = field && parameter.kind === 'text' ? { ...parameter, key: field.key, label: field.label } : parameter;
            return showWhen === undefined ? result : { ...result, showWhen };
        });
    }
    const operations: DesignLayerEditV1[] = [
        { op: 'delete', nodeId: oldRootId },
        { op: 'insert_layers', ...location, layerTree: replacementTree },
    ];
    return {
        operations, parameters: nextParameters, parameterCopies, refreshedRootIds: replacementTree.roots,
        localChangesKept: localChangesKept + carriedSlotCount,
        preservedSlots: [...preserved].sort(),
        retainedLocalSlots: [...keptLocalSlots].filter(key => !droppedLocalSlots.has(key)).map(key => localTextAliases.get(key)?.key ?? key),
        droppedSlots: [...droppedSlots].sort(),
    };
}
