import { PluginError } from '@happier-dev/plugin-sdk/errors';
import valueParser from 'postcss-value-parser';
import { z } from 'zod/v4';
import { designBlockProvenanceAttribute, designBlockProvenanceAttributes, DesignLayerTreeV1Schema, designSvgPresentationAttributes, renameDesignCssVariables,
    type DesignLayerTreeV1, type DesignLayerV1 } from './designMarkup.js';
import { DESIGN_GRADIENT_VECTOR_ATTRIBUTE } from '../render/designGradients.js';
import type { DesignParameterV1 } from './designParameterSchema.js';
import type { DesignBlockV1 } from './designSystemV1.js';
import { inlineDesignCascade } from './designCode.js';
import { projectDesignFrameHandoff } from './designExport.js';
import { collectDesignLayerCopy, collectDesignLayerSubtree, copyDesignLayerParameters, designLayerLocation, designPlacementScopedKey, remapDesignLayerCopy, remapDesignLayerIds, type DesignFrameV1, type DesignLayerEditV1, type DesignWorkV1 } from './designWorkV1.js';

const { system: systemAttribute, block: blockAttribute, revision: revisionAttribute, base: baseAttribute } = designBlockProvenanceAttribute;
const parameterAttribute = 'data-design-param';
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
    if (copy.roots.length === 1 || layer?.kind !== 'element' || layer.namespace !== 'svg' || layer.tag === 'svg') return copy;
    // The primitive and its copied sibling filter need an SVG viewport when saved as one block.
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
        const attributes = layer.namespace === 'svg'
            ? Object.fromEntries(Object.entries(layer.attributes).map(([name, value]) =>
                [name, designSvgPresentationAttributes.has(name) ? withFallbacks(value) : value]))
            : layer.attributes;
        return [id, { ...layer, attributes, styles: roots.has(id) ? { ...defaults, ...styles } : styles }];
    }));
    return { ...tree, nodes };
}

/** A reusable instance has one placement and one refresh address, even for a forest template. */
export function designBlockInstanceTree(tree: DesignLayerTreeV1, viewport?: Element): DesignLayerTreeV1 {
    if (tree.roots.length === 1 && tree.nodes[tree.roots[0]!]!.kind === 'element') return tree;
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
type SlotValue = { kind: 'text'; texts: string[] }
    | { kind: 'image'; assetId?: string; alt?: string; objectPosition?: string }
    | { kind: 'boolean'; visible: boolean };
type EditedVisibility = ReadonlyMap<string, { label: string; visible: boolean }>;

function sameSlotValue(left: SlotValue | undefined, right: SlotValue | undefined): boolean {
    if (left === right) return true;
    if (!left || !right || left.kind !== right.kind) return false;
    if (left.kind === 'boolean' && right.kind === 'boolean') return left.visible === right.visible;
    if (left.kind === 'text' && right.kind === 'text') return left.texts.length === right.texts.length && left.texts.every((text, index) => text === right.texts[index]);
    if (left.kind === 'image' && right.kind === 'image') {
        return left.assetId === right.assetId && left.alt === right.alt && left.objectPosition === right.objectPosition;
    }
    return false;
}

export function designBlockParameterKey(layer: DesignLayerV1): string | undefined {
    return layer.kind === 'element' ? layer.attributes[parameterAttribute]?.trim() || undefined : undefined;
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

/** Keep the placed revision locally so refresh can distinguish overrides from library defaults in one read. */
export function placeDesignBlock(block: DesignBlockV1, systemId: string, allocate: (sourceId: string, isRoot: boolean) => string) {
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
        layer.styles = Object.fromEntries(Object.entries(layer.styles)
            .map(([name, value]) => [read(name), renameDesignCssVariables(value, read)]));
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
        return [id, { ...layer, attributes, styles }];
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

function keepLocalProperties(base: DesignLayerV1, local: DesignLayerV1, next: DesignLayerV1, editedVisibility: EditedVisibility) {
    if (base.kind === 'text' && local.kind === 'text' && next.kind === 'text') {
        if (base.text === local.text) return 0;
        next.text = local.text;
        return 1;
    }
    if (base.kind !== 'element' || local.kind !== 'element' || next.kind !== 'element') return 0;
    let changes = 0;
    const binding = designBlockParameterKey(base);
    for (const field of ['attributes', 'styles'] as const) {
        for (const key of new Set([...Object.keys(base[field]), ...Object.keys(local[field])])) {
            if (field === 'attributes' && (designBlockProvenanceAttributes.has(key) || key === parameterAttribute)) continue;
            if (field === 'styles' && key === 'display' && binding !== undefined && editedVisibility.has(binding)
                && (base.styles.display === 'none') !== (local.styles.display === 'none')) continue;
            if (base[field][key] === local[field][key]) continue;
            setOptionalValue(next[field], key, local[field][key]);
            // Moved with its gradient, which is counted as a style.
            if (key !== DESIGN_GRADIENT_VECTOR_ATTRIBUTE) changes++;
        }
    }
    if (next.tag === 'img' && local.assetId !== base.assetId) {
        if (local.assetId === undefined) delete next.assetId;
        else next.assetId = local.assetId;
        changes++;
    }
    return changes;
}

function slotTextNodes(tree: DesignLayerTreeV1, node: Element): string[] {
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

function readSlots(tree: DesignLayerTreeV1, visibility: ReadonlySet<string> = new Set()): Map<string, SlotValue> {
    const slots = new Map<string, SlotValue>();
    for (const layer of Object.values(tree.nodes)) {
        if (layer.kind !== 'element') continue;
        const name = designBlockParameterKey(layer);
        if (name === undefined || slots.has(name)) continue;
        const value: SlotValue = visibility.has(name) ? { kind: 'boolean', visible: layer.styles.display !== 'none' }
            : layer.tag === 'img'
                ? { kind: 'image', assetId: layer.assetId, alt: layer.attributes.alt, objectPosition: layer.styles['object-position'] }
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
    allocateId: () => string, baseValues?: ReadonlyMap<string, SlotValue>): Set<string> {
    const preserved = new Set<string>();
    for (const layer of Object.values(tree.nodes)) {
        if (layer.kind !== 'element') continue;
        const name = designBlockParameterKey(layer);
        if (name === undefined) continue;
        const expectedKind = visibility.has(name) ? 'boolean' : layer.tag === 'img' ? 'image' : 'text';
        const value = slots.get(name);
        if (value?.kind !== expectedKind) continue;
        if (value.kind === 'boolean') {
            if (!value.visible) layer.styles.display = 'none';
            else if (layer.styles.display === 'none') delete layer.styles.display;
        } else if (value.kind === 'image') {
            if (value.assetId === undefined) delete layer.assetId;
            else layer.assetId = value.assetId;
            setOptionalValue(layer.attributes, 'alt', value.alt);
            setOptionalValue(layer.styles, 'object-position', value.objectPosition);
        } else {
            const ids = slotTextNodes(tree, layer);
            if (ids.length === 0 && baseValues?.get(name)?.kind !== 'text') {
                const id = allocateId();
                layer.children.push(id);
                ids.push(id);
            }
            const initial = baseValues?.get(name);
            if (initial?.kind === 'text') {
                value.texts.forEach((text, index) => {
                    const before = initial.texts[index];
                    if (text === before) return;
                    const id = ids[index] ?? allocateId();
                    if (ids[index] === undefined) layer.children.push(id);
                    const next = tree.nodes[id];
                    const suffix = before && next?.kind === 'text' && next.text.startsWith(before)
                        ? next.text.slice(before.length) : '';
                    tree.nodes[id] = { kind: 'text', text: text + suffix };
                });
            } else {
                // Older placements have no baseline to identify which text was edited.
                ids.forEach((id, index) => {
                    tree.nodes[id] = { kind: 'text', text: index === 0 ? value.texts.join('') : '' };
                });
            }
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
    { preserveParameters = true, editedVisibility = new Map(), separateParameters = false }: {
        preserveParameters?: boolean; editedVisibility?: EditedVisibility; separateParameters?: boolean;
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
    const { layerTree: replacement, sourceIds, parameters } = placeDesignBlock(latestBlock, systemId, (_, isRoot) => isRoot ? oldRootId : allocateId());
    const newRoot = replacement.nodes[oldRootId]!;
    const base = readDesignBlockBaseline(oldRoot);
    const visibility = new Set(parameters.filter(parameter => parameter.kind === 'boolean').map(parameter => parameter.key));
    let localChangesKept = 0;
    if (base && preserveParameters) {
        const boundText = new Set(Object.values(base.tree.nodes).flatMap(layer => {
            const key = designBlockParameterKey(layer);
            return layer.kind === 'element' && layer.tag !== 'img' && key !== undefined && !visibility.has(key)
                ? slotTextNodes(base.tree, layer) : [];
        }));
        const basePaths = nodePaths(base.tree);
        const localPaths = nodePaths(oldTree);
        const nextBySource = new Map(Object.entries(sourceIds).map(([id, sourceId]) => [sourceId, id]));
        const claimedNextIds = new Set(Object.values(base.sourceIds).map(sourceId => nextBySource.get(sourceId)));
        const matchedNextIds = new Map<string, string>();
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
            const nextId = nextBySource.get(base.sourceIds[baseId] ?? '')
                ?? (claimedNextIds.has(positionalNextId) ? undefined : positionalNextId);
            if (nextId === undefined) continue;
            matchedNextIds.set(baseId, nextId);
            const directLocal = oldTree.nodes[baseId];
            let local = directLocal;
            if (!local) {
                const positionalLocalId = localPaths.get(path);
                // Never attribute a surviving sibling from base.tree to a deleted base node.
                if (positionalLocalId && !Object.hasOwn(base.tree.nodes, positionalLocalId)) {
                    const candidate = oldTree.nodes[positionalLocalId];
                    if (!baseParentId || Object.hasOwn(oldTree.nodes, baseParentId)) {
                        local = candidate;
                    }
                }
            }
            const own = base.tree.nodes[baseId]!;
            const next = replacement.nodes[nextId];
            if (boundText.has(baseId) || !local || !next || (path !== '0' && own.kind === 'element' && next.kind === 'element'
                && own.tag !== next.tag && own.attributes[parameterAttribute] !== next.attributes[parameterAttribute])) continue;
            localChangesKept += keepLocalProperties(own, local, next, editedVisibility);
        }
    }
    if (!base && oldRoot.kind === 'element' && newRoot.kind === 'element') {
        for (const key of Object.keys(newRoot.styles).filter(placement)) delete newRoot.styles[key];
        for (const [key, value] of Object.entries(oldRoot.styles)) if (placement(key)) newRoot.styles[key] = value;
    }
    const oldValues = readSlots(oldTree);
    const baseValues = base && readSlots(base.tree);
    const slots = preserveParameters ? new Map([...oldValues].filter(([key, value]) => {
        const initial = baseValues?.get(key);
        return !initial || !sameSlotValue(initial, value);
    })) : new Map<string, SlotValue>();
    for (const [key, { visible }] of editedVisibility) slots.set(key, { kind: 'boolean', visible });
    const alreadyMerged = base ? readSlots(replacement, visibility) : undefined;
    const merged = new Set<string>();
    for (const [key, value] of slots) {
        const initial = baseValues?.get(key);
        const next = alreadyMerged?.get(key);
        // A moved image binding carries only the edited fields. Unchanged fields come from the replacement.
        if (value.kind === 'image' && initial?.kind === 'image' && next?.kind === 'image') {
            slots.set(key, {
                kind: 'image',
                assetId: value.assetId === initial.assetId ? next.assetId : value.assetId,
                alt: value.alt === initial.alt ? next.alt : value.alt,
                objectPosition: value.objectPosition === initial.objectPosition ? next.objectPosition : value.objectPosition,
            });
        }
        if (value.kind !== 'boolean' && sameSlotValue(next, slots.get(key))) merged.add(key);
    }
    const preserved = applySlots(replacement, new Map([...slots].filter(([key]) => !merged.has(key))), visibility, allocateId, baseValues);
    for (const key of merged) preserved.add(key);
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
    const operations: DesignLayerEditV1[] = [
        { op: 'delete', nodeId: oldRootId },
        { op: 'insert_layers', ...location, layerTree: replacementTree },
    ];
    return {
        operations, parameters: nextParameters, parameterCopies, refreshedRootIds: replacementTree.roots,
        localChangesKept: base ? localChangesKept + preserved.size - merged.size : preserved.size,
        preservedSlots: [...preserved].sort(),
        droppedSlots: [...slots.keys()].filter(name => !preserved.has(name)).map(name => editedVisibility.get(name)?.label ?? name).sort(),
    };
}
