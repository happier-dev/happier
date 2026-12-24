import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';

import type { DesignLayerTreeV1, DesignLayerV1 } from '../artifacts/designMarkup.js';
import type { DesignSystemV1, DesignTokenModeV1 } from '../artifacts/designSystemV1.js';
import { collectDesignLayerSubtree, designLayerLocation, type DesignWorkV1 } from '../artifacts/designWorkV1.js';
import { designLayerRoleName, designTokenLabel } from './editor/designWorkProjection.js';
import { say } from './designText.js';

export type DesignUpdateChangeKind = 'added' | 'removed' | 'moved' | 'changed';
export type DesignUpdateChange = Readonly<{
    id: string;
    kind: DesignUpdateChangeKind;
    title: string;
    detail?: string;
    /** The person changed the same part of their copy, so replacing it loses that edit. */
    editedToo: boolean;
}>;
type DesignBody = DesignWorkV1 | DesignSystemV1;
type Position = Readonly<{ parentId: string | null; index: number; siblings: readonly string[] }>;
type Trees = ReadonlyMap<string, Readonly<{ title: string; tree: DesignLayerTreeV1; content: unknown; position?: Position }>>;

const same = (left: unknown, right: unknown) => left === right || pluginJsonValuesEqual(left, right);
/** The person's copy holds something here that neither version does, so replacing the copy loses it. */
const loses = (saved: unknown, before: unknown, after: unknown) => !same(saved, before) && !same(saved, after);
const quoted = (text: string) => `“${text.trim()}”`;
const fromTo = (before: string, after: string) => `${before} → ${after}`;

const idsOf = (items: readonly Readonly<{ id: string }>[]) => items.map(item => item.id);

function treesOf(body: DesignBody, positions: ReadonlyMap<string, Position> | undefined): Trees {
    if (body.kind === DESIGN_WORK_ARTIFACT_KIND_V1) {
        return new Map(Object.entries(body.frames).map(([id, { frameRevision: _revision, ...frame }]) => [
            `frame:${id}`, { title: body.nodes[id]?.title ?? say('plugins.design.ui.frame', 'Frame'), tree: frame.layerTree, content: [frame, body.nodes[id]], position: positions?.get(id) },
        ]));
    }
    const specimenIds = idsOf(body.specimens);
    const blockIds = idsOf(body.blocks ?? []);
    return new Map([...body.specimens.map((item, index) => [`specimen:${item.id}`, {
        title: item.title, tree: item.layerTree, content: item, position: { parentId: null, index, siblings: specimenIds },
    }] as const),
        ...(body.blocks ?? []).map(({ revision: _revision, ...block }, index) => [
            `block:${block.id}`, { title: block.title, tree: block.layerTree, content: block, position: { parentId: null, index, siblings: blockIds } },
        ] as const)]);
}

const modesOf = (body: DesignBody): readonly DesignTokenModeV1[] =>
    body.kind === DESIGN_WORK_ARTIFACT_KIND_V1 ? body.themeModes : body.tokenModes;

function recordChanges(before: Readonly<Record<string, string>>, after: Readonly<Record<string, string>>, label = (key: string) => key) {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(key => before[key] !== after[key])
        .map(key => ({ key, text: `${label(key)} ${before[key] === undefined ? say('plugins.design.ui.added2', '{key} added', { key: after[key] })
            : after[key] === undefined ? 'removed' : fromTo(before[key], after[key])}` }));
}

function orderChange(id: string, title: string, before: readonly string[], after: readonly string[],
    saved: readonly string[] | undefined, hasBase: boolean): DesignUpdateChange[] {
    const [oldIds, newIds] = [new Set(before), new Set(after)];
    const oldOrder = before.filter(child => newIds.has(child));
    const newOrder = after.filter(child => oldIds.has(child));
    if (same(oldOrder, newOrder)) return [];
    const savedOrder = saved?.filter(child => oldIds.has(child) && newIds.has(child));
    return [{ id, title, kind: 'moved', detail: say('plugins.design.ui.newOrder', 'New order'), editedToo: hasBase && loses(savedOrder, oldOrder, newOrder) }];
}

function changedField(changes: DesignUpdateChange[], id: string, title: string, before: unknown, after: unknown,
    saved: unknown, hasBase: boolean, detail?: string) {
    if (!same(before, after)) changes.push({ id, title, kind: 'changed', ...(detail ? { detail } : {}),
        editedToo: hasBase && loses(saved, before, after) });
}

function layerPosition(tree: DesignLayerTreeV1, id: string): Position | undefined {
    const position = designLayerLocation(tree, id);
    if (!position) return;
    const parent = position.parentId === null ? undefined : tree.nodes[position.parentId];
    return { ...position, siblings: parent?.kind === 'element' ? parent.children : tree.roots };
}

function pagePositions(body: DesignBody): ReadonlyMap<string, Position> {
    const positions = new Map<string, Position>();
    if (body.kind !== DESIGN_WORK_ARTIFACT_KIND_V1) return positions;
    const add = (parentId: string | null, siblings: readonly string[]) =>
        siblings.forEach((id, index) => positions.set(id, { parentId, index, siblings }));
    add(null, body.roots);
    for (const [id, node] of Object.entries(body.nodes)) add(id, node.children);
    return positions;
}

/** Match relative to surviving siblings so unrelated insertions do not count as an edit to this position. */
function samePosition(left: Position | undefined, right: Position | undefined) {
    if (!left || !right) return left === right;
    if (left.parentId !== right.parentId) return false;
    const leftPeers = new Set(left.siblings);
    const rightPeers = new Set(right.siblings);
    const before = new Set(left.siblings.slice(0, left.index).filter(id => rightPeers.has(id)));
    const after = right.siblings.slice(0, right.index).filter(id => leftPeers.has(id));
    return after.length === before.size && after.every(id => before.has(id));
}

function subtree(tree: DesignLayerTreeV1 | undefined, id: string) {
    return tree && Object.hasOwn(tree.nodes, id) ? collectDesignLayerSubtree(tree, id) : undefined;
}

function layerChanges(before: DesignLayerV1, after: DesignLayerV1, saved: DesignLayerV1 | undefined, hasBase: boolean) {
    if (before.kind === 'text' && after.kind === 'text') return {
        detail: before.text === after.text ? '' : fromTo(quoted(before.text), quoted(after.text)),
        editedToo: hasBase && loses(saved?.kind === 'text' ? saved.text : undefined, before.text, after.text),
    };
    if (before.kind !== 'element' || after.kind !== 'element') return {
        detail: say('plugins.design.ui.replaced', 'Replaced'), editedToo: hasBase && loses(saved, before, after),
    };
    const savedElement = saved?.kind === 'element' ? saved : undefined;
    const parts = recordChanges(before.styles, after.styles);
    const attributes = recordChanges(before.attributes, after.attributes);
    const imageChanged = before.assetId !== after.assetId;
    const element = [before.namespace, before.tag];
    const nextElement = [after.namespace, after.tag];
    const elementChanged = !same(element, nextElement);
    return {
        detail: [...parts.map(change => change.text), ...(imageChanged ? [say('plugins.design.ui.imageChanged', 'Image changed')] : []),
            ...(elementChanged ? [say('plugins.design.ui.elementChanged', 'Element changed')] : []), ...(attributes.length ? [say('plugins.design.ui.attributesChanged', 'Attributes changed')] : [])].join(', '),
        editedToo: hasBase && (parts.some(({ key }) => loses(savedElement?.styles[key], before.styles[key], after.styles[key]))
            || attributes.some(({ key }) => loses(savedElement?.attributes[key], before.attributes[key], after.attributes[key]))
            || (imageChanged && loses(savedElement?.assetId, before.assetId, after.assetId))
            || (elementChanged && loses(savedElement && [savedElement.namespace, savedElement.tag], element, nextElement))),
    };
}

function treeChanges(key: string, title: string, before: DesignLayerTreeV1, after: DesignLayerTreeV1,
    saved: DesignLayerTreeV1 | undefined, hasBase: boolean): DesignUpdateChange[] {
    const changes = orderChange(`${key}/roots`, say('plugins.design.ui.layerOrder', '{title} · Layer order', { title }), before.roots, after.roots, saved?.roots, hasBase);
    const add = (id: string, kind: DesignUpdateChangeKind, editedToo: boolean, detail?: string) => {
        const tree = kind === 'removed' ? before : after;
        // A text layer speaks for the element that holds it.
        const owner = tree.nodes[id]?.kind === 'text' ? designLayerLocation(tree, id)?.parentId ?? id : id;
        changes.push({ id: `${key}/${kind}/${id}`, kind, title: `${title} · ${designLayerRoleName(tree, owner)}`, detail, editedToo });
    };
    for (const [id, next] of Object.entries(after.nodes)) {
        const nextPosition = layerPosition(after, id);
        const parent = nextPosition?.parentId ?? null;
        const old = before.nodes[id];
        if (!old) {
            // Everything inside an added layer arrives with it.
            if (parent === null || before.nodes[parent]) add(id, 'added', hasBase && loses(subtree(saved, id), undefined, subtree(after, id)));
            continue;
        }
        const oldPosition = layerPosition(before, id);
        if (oldPosition?.parentId !== parent) {
            const localPosition = saved && layerPosition(saved, id);
            add(id, 'moved', hasBase && !samePosition(localPosition, oldPosition) && !samePosition(localPosition, nextPosition));
        }
        const content = layerChanges(old, next, saved?.nodes[id], hasBase);
        if (content.detail) add(id, 'changed', content.editedToo, content.detail);
        if (old.kind === 'element' && next.kind === 'element') {
            const savedLayer = saved?.nodes[id];
            changes.push(...orderChange(`${key}/order/${id}`, `${title} · ${designLayerRoleName(after, id)}`, old.children, next.children,
                savedLayer?.kind === 'element' ? savedLayer.children : undefined, hasBase));
        }
    }
    for (const id of Object.keys(before.nodes)) {
        const parent = designLayerLocation(before, id)?.parentId ?? null;
        if (!after.nodes[id] && (parent === null || after.nodes[parent])) {
            let editedToo = false;
            if (hasBase && saved) {
                const original = collectDesignLayerSubtree(before, id);
                const local = subtree(saved, id);
                editedToo = local
                    ? !same(local, original) || !samePosition(layerPosition(saved, id), layerPosition(before, id))
                    : Object.keys(original.nodes).some(child => Object.hasOwn(saved.nodes, child) && !Object.hasOwn(after.nodes, child));
            }
            add(id, 'removed', editedToo);
        }
    }
    return changes;
}

/**
 * What a Store version changes, for the person deciding whether to take it. `base` is the version their copy came from;
 * without it the list compares their copy itself and can't tell their edits from the author's.
 */
export function describeDesignUpdateChanges(versions: Readonly<{ base: DesignBody | null; saved: DesignBody; upstream: DesignBody }>): readonly DesignUpdateChange[] {
    const { base, saved, upstream } = versions;
    const before = base ?? saved;
    const changes: DesignUpdateChange[] = [];
    const hasBase = base !== null;
    const [oldPositions, newPositions, savedPositions] = [pagePositions(before), pagePositions(upstream), pagePositions(saved)];
    const [oldTrees, newTrees, savedTrees] = [treesOf(before, oldPositions), treesOf(upstream, newPositions), treesOf(saved, savedPositions)];
    for (const [id, { title, tree, content }] of newTrees) {
        const old = oldTrees.get(id);
        if (!old) changes.push({ id: `${id}/added`, kind: 'added', title,
            editedToo: hasBase && loses(savedTrees.get(id)?.content, undefined, content) });
        else changes.push(...treeChanges(id, title, old.tree, tree, savedTrees.get(id)?.tree, hasBase));
    }
    for (const [id, { title, content, position }] of oldTrees) {
        const local = savedTrees.get(id);
        if (!newTrees.has(id)) changes.push({ id: `${id}/removed`, kind: 'removed', title,
            editedToo: hasBase && local !== undefined && (!same(local.content, content) || !samePosition(local.position, position)) });
    }
    if (before.kind === DESIGN_WORK_ARTIFACT_KIND_V1 && upstream.kind === DESIGN_WORK_ARTIFACT_KIND_V1 && saved.kind === DESIGN_WORK_ARTIFACT_KIND_V1) {
        const change = (id: string, title: string, read: (work: DesignWorkV1) => unknown, detail?: string) => {
            changedField(changes, id, title, read(before), read(upstream), read(saved), hasBase, detail);
        };
        changes.push(...orderChange('pages/order', say('plugins.design.ui.pageOrder', 'Page order'), before.roots, upstream.roots, saved.roots, hasBase));
        for (const [id, node] of Object.entries(upstream.nodes)) {
            const old = before.nodes[id];
            if (!old) {
                if (!upstream.frames[id]) changes.push({ id: `page:${id}/added`, kind: 'added', title: node.title,
                    editedToo: hasBase && loses(saved.nodes[id], undefined, node) });
                continue;
            }
            const was = oldPositions.get(id);
            const now = newPositions.get(id);
            if (was?.parentId !== now?.parentId) {
                const local = savedPositions.get(id);
                changes.push({ id: `page:${id}/moved`, kind: 'moved', title: node.title,
                    detail: now?.parentId ? say('plugins.design.ui.movedTo', 'Moved to {page}', { page: upstream.nodes[now.parentId]?.title ?? say('plugins.design.ui.page', 'page') }) : say('plugins.design.ui.movedToTopLevel', 'Moved to top level'),
                    editedToo: hasBase && !samePosition(local, was) && !samePosition(local, now) });
            }
            change(`${id}/title`, node.title, work => work.nodes[id]?.title, fromTo(quoted(old.title), quoted(node.title)));
            change(`${id}/kind`, say('plugins.design.ui.pageType', '{title} · Page type', { title: node.title }), work => work.nodes[id]?.kind);
            changes.push(...orderChange(`page:${id}/order`, say('plugins.design.ui.pageOrder2', '{title} · Page order', { title: node.title }), old.children, node.children, saved.nodes[id]?.children, hasBase));
            if (before.frames[id] && upstream.frames[id]) {
                change(`${id}/stylesheet`, say('plugins.design.ui.stylesheet', '{title} · Stylesheet', { title: node.title }), work => work.frames[id]?.stylesheet);
                change(`${id}/styles`, say('plugins.design.ui.frameStyles', '{title} · Frame styles', { title: node.title }), work => work.frames[id]?.styles);
                change(`${id}/size`, say('plugins.design.ui.screenSize', '{title} · Screen size', { title: node.title }), work => work.frames[id]?.viewportId);
                change(`${id}/mode`, say('plugins.design.ui.colorMode', '{title} · Color mode', { title: node.title }), work => work.frames[id]?.modeId);
            }
        }
        for (const [id, node] of Object.entries(before.nodes)) {
            const local = saved.nodes[id];
            if (!upstream.nodes[id] && !before.frames[id]) changes.push({ id: `page:${id}/removed`, kind: 'removed', title: node.title,
                editedToo: hasBase && local !== undefined && (!same(local, node) || !samePosition(savedPositions.get(id), oldPositions.get(id))) });
        }
        change('viewports', say('plugins.design.ui.screenSizes', 'Screen sizes'), work => work.viewports);
        change('breakpoints', say('plugins.design.settings.breakpoints', 'Breakpoints'), work => work.breakpoints);
    }
    if (before.kind !== DESIGN_WORK_ARTIFACT_KIND_V1 && upstream.kind !== DESIGN_WORK_ARTIFACT_KIND_V1 && saved.kind !== DESIGN_WORK_ARTIFACT_KIND_V1) {
        const guidelines: DesignUpdateChange[] = [];
        changedField(guidelines, 'guidelines', say('plugins.design.ui.guidelines', 'Guidelines'), before.designMarkdown, upstream.designMarkdown, saved.designMarkdown, hasBase);
        changes.unshift(...guidelines);
        const change = (id: string, title: string, read: (system: DesignSystemV1) => unknown) =>
            changedField(changes, id, title, read(before), read(upstream), read(saved), hasBase);
        for (const specimen of upstream.specimens) {
            if (before.specimens.some(item => item.id === specimen.id)) {
                change(`specimen:${specimen.id}/title`, say('plugins.design.ui.name', '{title} · Name', { title: specimen.title }), system => system.specimens.find(item => item.id === specimen.id)?.title);
            }
        }
        const blocks = (system: DesignSystemV1) => new Map((system.blocks ?? []).map(block => [block.id, block]));
        changes.push(...orderChange('blocks/order', say('plugins.design.ui.blockOrder', 'Block order'), idsOf(before.blocks ?? []), idsOf(upstream.blocks ?? []), idsOf(saved.blocks ?? []), hasBase),
            ...orderChange('specimens/order', say('plugins.design.ui.specimenOrder', 'Specimen order'), idsOf(before.specimens), idsOf(upstream.specimens), idsOf(saved.specimens), hasBase));
        const oldBlocks = blocks(before);
        const savedBlocks = blocks(saved);
        for (const block of upstream.blocks ?? []) {
            const old = oldBlocks.get(block.id);
            if (!old) continue;
            const local = savedBlocks.get(block.id);
            for (const [field, label] of [['title', say('plugins.design.ui.name2', 'Name')], ['category', say('plugins.design.ui.category', 'Category')], ['description', say('plugins.design.ui.description', 'Description')], ['parameters', say('plugins.design.ui.parameters', 'Parameters')]] as const) {
                changedField(changes, `block:${block.id}/${field}`, `${block.title} · ${label}`, old[field], block[field], local?.[field], hasBase);
            }
        }
        change('asset-roles', say('plugins.design.ui.assetRoles', 'Asset roles'), system => system.assetRoles);
    }
    changedField(changes, 'assets', say('plugins.design.ui.assets', 'Assets'), before.assets, upstream.assets, saved.assets, hasBase);
    const tokens = (body: DesignBody) => new Map(modesOf(body).map(mode => [mode.id, mode]));
    const [oldModes, savedModes] = [tokens(before), tokens(saved)];
    for (const mode of modesOf(upstream)) {
        const old = oldModes.get(mode.id);
        const local = savedModes.get(mode.id);
        const title = say('plugins.design.ui.tokens', 'Tokens · {name}', { name: mode.name });
        if (!old) {
            changes.push({ id: `tokens/${mode.id}`, kind: 'added', title, editedToo: hasBase && loses(local, undefined, mode) });
            continue;
        }
        const edits = recordChanges(old.tokens, mode.tokens, designTokenLabel);
        const renamed = old.name !== mode.name;
        const kindChanged = old.kind !== mode.kind;
        const details = [...(renamed ? [fromTo(quoted(old.name), quoted(mode.name))] : []),
            ...(kindChanged ? [fromTo(old.kind, mode.kind)] : []), ...edits.map(edit => edit.text)];
        if (details.length) changes.push({ id: `tokens/${mode.id}`, kind: 'changed', title, detail: details.join(', '),
            editedToo: hasBase && ((renamed && loses(local?.name, old.name, mode.name))
                || (kindChanged && loses(local?.kind, old.kind, mode.kind))
                || edits.some(({ key }) => loses(local?.tokens[key], old.tokens[key], mode.tokens[key]))) });
    }
    for (const mode of oldModes.values()) {
        if (!modesOf(upstream).some(next => next.id === mode.id)) changes.push({ id: `tokens/${mode.id}/removed`, kind: 'removed', title: say('plugins.design.ui.tokens', 'Tokens · {name}', { name: mode.name }),
            editedToo: hasBase && loses(savedModes.get(mode.id), mode, undefined) });
    }
    return changes;
}
