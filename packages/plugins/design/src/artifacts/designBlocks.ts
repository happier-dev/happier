import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { z } from 'zod/v4';
import { designBlockProvenanceAttribute, designBlockProvenanceAttributes, DesignLayerTreeV1Schema, replaceDesignCssValue,
    type DesignLayerTreeV1, type DesignLayerV1 } from './designMarkup.js';
import type { DesignParameterV1 } from './designParameterSchema.js';
import type { DesignBlockV1 } from './designSystemV1.js';
import { collectDesignLayerCopy, collectDesignLayerSubtree, copyDesignLayerParameters, designLayerLocation, designPlacementScopedKey, remapDesignLayerIds, type DesignLayerEditV1 } from './designWorkV1.js';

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
type SlotValue = { kind: 'text'; text: string } | { kind: 'image'; assetId?: string; alt?: string; objectPosition?: string };

function sameSlotValue(left: SlotValue | undefined, right: SlotValue | undefined): boolean {
    if (left === right) return true;
    if (!left || !right || left.kind !== right.kind) return false;
    if (left.kind === 'text' && right.kind === 'text') return left.text === right.text;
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
    const cssKeyList: Array<readonly [from: string, fromVar: string, toVar: string]> = [];
    for (const [from, to] of cssKeys) {
        cssKeyList.push([from, `var(${from})`, `var(${to})`]);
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
        const styles = layer.styles;
        let nextStyles: Record<string, string> | null = null;
        for (const name in styles) {
            if (!Object.hasOwn(styles, name)) continue;
            const rawValue = styles[name]!;
            if (unboundTokensToCheck.size > boundTokens.size) {
                if (unboundTokensToCheck.has(name)) boundTokens.add(name);
                if (rawValue.includes('var(--param-')) {
                    for (const token of unboundTokensToCheck) {
                        if (!boundTokens.has(token) && rawValue.includes(`var(${token}`)) {
                            boundTokens.add(token);
                        }
                    }
                }
            }
            const nextName = cssKeys.get(name) ?? name;
            let nextValue = rawValue;
            if (rawValue.includes('var(')) {
                for (let i = 0; i < cssKeyList.length; i += 1) {
                    const [from, fromVar, toVar] = cssKeyList[i]!;
                    if (nextValue.includes(from)) {
                        nextValue = replaceDesignCssValue(nextValue, fromVar, toVar);
                    }
                }
            }
            if (nextStyles !== null) {
                nextStyles[nextName] = nextValue;
            } else if (nextName !== name || nextValue !== rawValue) {
                nextStyles = {};
                for (const prevName in styles) {
                    if (!Object.hasOwn(styles, prevName)) continue;
                    if (prevName === name) break;
                    nextStyles[prevName] = styles[prevName]!;
                }
                nextStyles[nextName] = nextValue;
            }
        }
        if (nextStyles !== null) layer.styles = nextStyles;
    }
    const base = JSON.stringify({ tree, sourceIds });
    const layerTree = stampDesignBlockProvenance(tree, { systemId, blockId: block.id, revision: block.revision });
    const root = layerTree.nodes[rootId]!;
    if (root.kind === 'element') root.attributes[baseAttribute] = base;
    const parameters = new Map(copyDesignLayerParameters(block.parameters, Object.fromEntries(keys)).map(field => [field.key, field]));
    return { layerTree, sourceIds, parameters: (block.parameters ?? []).map(source => {
        const field = parameters.get(keys.get(source.key)!)!;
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

function keepLocalProperties(base: DesignLayerV1, local: DesignLayerV1, next: DesignLayerV1) {
    if (base.kind === 'text' && local.kind === 'text' && next.kind === 'text') {
        if (base.text === local.text) return 0;
        next.text = local.text;
        return 1;
    }
    if (base.kind !== 'element' || local.kind !== 'element' || next.kind !== 'element') return 0;
    let changes = 0;
    for (const field of ['attributes', 'styles'] as const) {
        for (const key of new Set([...Object.keys(base[field]), ...Object.keys(local[field])])) {
            if (field === 'attributes' && (designBlockProvenanceAttributes.has(key) || key === parameterAttribute)) continue;
            if (base[field][key] === local[field][key]) continue;
            setOptionalValue(next[field], key, local[field][key]);
            changes++;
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

function readSlots(tree: DesignLayerTreeV1): Map<string, SlotValue> {
    const slots = new Map<string, SlotValue>();
    for (const layer of Object.values(tree.nodes)) {
        if (layer.kind !== 'element') continue;
        const name = designBlockParameterKey(layer);
        if (name === undefined || slots.has(name)) continue;
        const value: SlotValue = layer.tag === 'img'
            ? { kind: 'image', assetId: layer.assetId, alt: layer.attributes.alt, objectPosition: layer.styles['object-position'] }
            : { kind: 'text', text: slotTextNodes(tree, layer).map(id => {
                const child = tree.nodes[id]!;
                return child.kind === 'text' ? child.text : '';
            }).join('') };
        slots.set(name, value);
    }
    return slots;
}

function setOptionalValue(object: Record<string, string>, key: string, value: string | undefined) {
    if (value === undefined) delete object[key];
    else object[key] = value;
}

function applySlots(tree: DesignLayerTreeV1, slots: ReadonlyMap<string, SlotValue>, allocateId: () => string): Set<string> {
    const preserved = new Set<string>();
    for (const layer of Object.values(tree.nodes)) {
        if (layer.kind !== 'element') continue;
        const expectedKind = layer.tag === 'img' ? 'image' : 'text';
        const name = designBlockParameterKey(layer);
        if (name === undefined) continue;
        const value = slots.get(name);
        if (value?.kind !== expectedKind) continue;
        if (value.kind === 'image') {
            if (value.assetId === undefined) delete layer.assetId;
            else layer.assetId = value.assetId;
            setOptionalValue(layer.attributes, 'alt', value.alt);
            setOptionalValue(layer.styles, 'object-position', value.objectPosition);
        } else {
            const ids = slotTextNodes(tree, layer);
            if (ids.length === 0) {
                const id = allocateId();
                layer.children.push(id);
                ids.push(id);
            }
            ids.forEach((id, index) => {
                tree.nodes[id] = { kind: 'text', text: index === 0 ? value.text : '' };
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
    { preserveParameters = true }: { preserveParameters?: boolean } = {},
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
    let localChangesKept = 0;
    if (base && preserveParameters) {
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
            if (!local || !next || (path !== '0' && own.kind === 'element' && next.kind === 'element'
                && own.tag !== next.tag && own.attributes[parameterAttribute] !== next.attributes[parameterAttribute])) continue;
            localChangesKept += keepLocalProperties(own, local, next);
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
    const alreadyMerged = base ? readSlots(replacement) : undefined;
    const merged = new Set([...slots].flatMap(([key, value]) => sameSlotValue(alreadyMerged?.get(key), value) ? [key] : []));
    const preserved = applySlots(replacement, new Map([...slots].filter(([key]) => !merged.has(key))), allocateId);
    for (const key of merged) preserved.add(key);
    const operations: DesignLayerEditV1[] = [
        { op: 'delete', nodeId: oldRootId },
        { op: 'insert_layers', ...location, layerTree: replacement },
    ];
    return {
        operations, parameters, refreshedRootIds: replacement.roots,
        localChangesKept: base ? localChangesKept + preserved.size - merged.size : preserved.size,
        preservedSlots: [...preserved].sort(), droppedSlots: [...slots.keys()].filter(name => !preserved.has(name)).sort(),
    };
}
