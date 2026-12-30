import { expect, it } from 'vitest';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { collectDesignBlockLayer, placeDesignBlock, refreshDesignBlockInstance, stampDesignBlockProvenance } from './designBlocks.js';
import { designCutoutAttribution, designMediaCreditParts, writeDesignCopiedMediaAttribution } from './designUnsplashPhoto.js';
import { importDesignHtml } from './designMarkup.js';
import { planDesignPlacementParameterEdit, planDesignPlacementParameterReset } from './designParameters.js';
import { DesignSystemV1Schema } from './designSystemV1.js';
import { collectDesignLayerSubtree, DesignLayerEditBatchV1Schema, DesignWorkV1Schema, editDesignWorkLayers, editLayers, remapDesignLayerIds,
    type DesignWorkV1 } from './designWorkV1.js';
import { compileDesignRenderDocument, compileDesignRenderSvg } from '../render/compileDesignRenderDocument.js';
import { duplicateDesignLayers } from '../ui/editor/designLayerCommands.js';

const ref = { systemId: 'system', blockId: 'hero', revision: 1 };
const elementWithSlot = (html: string, assetId: string) => {
    const tree = importDesignHtml(html);
    for (const layer of Object.values(tree.nodes)) {
        if (layer.kind === 'element' && layer.tag === 'img') layer.assetId = assetId;
    }
    return tree;
};
const baseSystem = { v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '', tokenModes: [],
    provenance: [], specimens: [], assets: [] };

it('reads legacy Systems and requires every block image to be declared in System assets', () => {
    const block = { id: 'hero', title: 'Hero', revision: 1, layerTree: elementWithSlot('<img alt="Hero">', 'hero-image') };
    expect(DesignSystemV1Schema.parse(baseSystem)).toEqual(baseSystem);
    expect(DesignSystemV1Schema.safeParse({ ...baseSystem, blocks: [block] }).success).toBe(false);
    expect(DesignSystemV1Schema.parse({ ...baseSystem, blocks: [block], assets: ['hero-image'],
        assetRoles: { 'hero-image': { role: 'background', label: 'Hero image' } } })).toMatchObject({
        blocks: [block], assetRoles: { 'hero-image': { role: 'background' } },
    });
});

it('refreshes at the same sibling position, preserves content slots and placement, and produces usable Undo edits', () => {
    const workTree = importDesignHtml('<main><i>Before</i><div id="instance" style="position:absolute;left:12px;top:20px;grid-area:hero;margin-left:4px;color:red"><h2 data-design-param="heading"><b>My</b> title</h2><img data-design-param="photo" alt="My photo" style="object-position:25% 80%"><p data-design-param="removed">Note</p></div><i>After</i></main>');
    const oldRootId = Object.entries(workTree.nodes).find(([, node]) => node.kind === 'element' && node.attributes.id === 'instance')![0];
    for (const layer of Object.values(workTree.nodes)) {
        if (layer.kind === 'element' && layer.tag === 'img') layer.assetId = 'my-image';
    }
    const template = elementWithSlot('<article style="left:99px;color:blue"><h1 data-design-param="heading">Default</h1><img data-design-param="photo" alt="Default" style="object-position:center"><p>New footer</p></article>', 'default-image');
    const originalTemplate = structuredClone(template);
    const latest = { id: 'hero', title: 'New hero', revision: 2, layerTree: template };
    const stamped = stampDesignBlockProvenance(template, { ...ref, revision: 2 });
    expect(stamped.nodes[stamped.roots[0]!]).toMatchObject({ attributes: {
        'data-design-block-system': 'system', 'data-design-block-id': 'hero', 'data-design-block-rev': '2',
    } });
    const frame = { frameId: 'frame', frameRevision: 1, layerTree: workTree, stylesheet: '', styles: {} };
    const refreshed = refreshDesignBlockInstance(workTree, oldRootId, latest, 'system');
    const edited = editLayers(frame, refreshed.operations, 2);
    const root = edited.frame.layerTree.nodes[edited.frame.layerTree.roots[0]!]!;
    expect(root.kind === 'element' && root.children[1]).toBe(refreshed.refreshedRootIds[0]);
    expect(edited.frame.layerTree.nodes[refreshed.refreshedRootIds[0]!]).toMatchObject({
        styles: { position: 'absolute', left: '12px', top: '20px', 'grid-area': 'hero', 'margin-left': '4px', color: 'blue' },
        attributes: { 'data-design-block-rev': '2' },
    });
    expect(Object.values(edited.frame.layerTree.nodes)).toEqual(expect.arrayContaining([
        { kind: 'text', text: 'My title' },
        expect.objectContaining({ assetId: 'my-image', attributes: { alt: 'My photo', 'data-design-param': 'photo' },
            styles: { 'object-position': '25% 80%' } }),
    ]));
    expect(refreshed.preservedSlots).toEqual(['heading', 'photo']);
    expect(refreshed.droppedSlots).toEqual(['removed']);
    expect(template).toEqual(originalTemplate);
    expect(editLayers(edited.frame, edited.inverse, 3).frame.layerTree).toEqual(workTree);
    const reset = refreshDesignBlockInstance(workTree, oldRootId, latest, 'system', { preserveParameters: false });
    expect(reset.preservedSlots).toEqual([]);
    expect(Object.values(editLayers(frame, reset.operations, 2).frame.layerTree.nodes)).toContainEqual({ kind: 'text', text: 'Default' });
});

it.each(['original', 'moved'] as const)('updates a copy at its %s position without counting placement as an override', position => {
    const source = importDesignHtml('<article style="position:absolute;left:12px;top:20px;color:black"><p>Original</p></article>');
    const block = { id: 'hero', title: 'Hero', revision: 1, layerTree: source };
    const placed = placeDesignBlock(block, 'system', id => `placed-${id}`).layerTree;
    const rootId = placed.roots[0]!;
    const frame = { frameId: 'frame', frameRevision: 1, layerTree: placed, stylesheet: '', styles: {} };
    const current = position === 'original' ? frame : editLayers(frame, [
        { op: 'set_styles', nodeId: rootId, styles: { left: '36px', top: null, color: 'red' } },
    ], 2).frame;
    const latest = importDesignHtml('<article style="position:relative;left:99px;top:80px;right:5px;color:blue"><p>Updated</p></article>');

    const refreshed = refreshDesignBlockInstance(current.layerTree, rootId, { ...block, revision: 2, layerTree: latest }, 'system');
    const { frame: updated } = editLayers(current, refreshed.operations, 3);

    const updatedRoot = updated.layerTree.nodes[rootId]!;
    expect.soft(updatedRoot.kind === 'element' && updatedRoot.styles).toEqual(position === 'original'
        ? { position: 'absolute', left: '12px', top: '20px', color: 'blue' }
        : { position: 'absolute', left: '36px', color: 'red' });
    expect(refreshed.localChangesKept).toBe(position === 'original' ? 0 : 1);
});

it.each(['crop', 'picture'] as const)('merges a local %s change with independent upstream image fields', edited => {
    const source = elementWithSlot('<img data-design-param="photo" alt="Original" style="object-position:50% 50%">', 'original');
    const before = { id: 'hero', title: 'Hero', revision: 1, layerTree: source };
    const placed = placeDesignBlock(before, 'system', id => `placed-${id}`).layerTree;
    const rootId = placed.roots[0]!;
    const layer = placed.nodes[rootId]!;
    if (layer.kind !== 'element') throw new Error('Expected a photo');
    if (edited === 'crop') layer.styles['object-position'] = '0% 50%';
    else layer.assetId = 'local';
    const latest = elementWithSlot(
        `<img data-design-param="photo" alt="Updated" style="object-position:${edited === 'crop' ? '50% 50%' : '100% 50%'}">`,
        edited === 'crop' ? 'updated' : 'original',
    );
    const refresh = refreshDesignBlockInstance(placed, rootId, { ...before, revision: 2, layerTree: latest }, 'system');
    const frame = { frameId: 'frame', frameRevision: 1, layerTree: placed, stylesheet: '', styles: {} };
    const result = editLayers(frame, refresh.operations, 2);
    expect(result.frame.layerTree.nodes[rootId]).toMatchObject({
        assetId: edited === 'crop' ? 'updated' : 'local', attributes: { alt: 'Updated' },
        styles: { 'object-position': edited === 'crop' ? '0% 50%' : '100% 50%' },
    });
    expect(editLayers(result.frame, result.inverse, 3).frame.layerTree).toEqual(placed);
});

it('DESIGN-R2: does not copy a surviving sibling text into a deleted base child positionally on refresh', () => {
    const v1Tree = importDesignHtml('<section><h1 data-design-param="headline">Default</h1><p>Footer</p></section>');
    const v1Block = { id: 'card', title: 'Card', revision: 1, layerTree: v1Tree };
    let seq = 0;
    const placed = placeDesignBlock(v1Block, 'system', () => `n${++seq}`);
    const rootId = placed.layerTree.roots[0]!;
    const headingId = Object.entries(placed.layerTree.nodes).find(([, node]) => node.kind === 'element' && node.tag === 'h1')![0];
    const footerId = Object.entries(placed.layerTree.nodes).find(([, node]) => node.kind === 'element' && node.tag === 'p')![0];
    const footerTextId = placed.layerTree.nodes[footerId]!.kind === 'element' ? placed.layerTree.nodes[footerId]!.children[0]! : '';

    // Delete heading locally, keep Footer untouched
    const frame0 = { frameId: 'frame', frameRevision: 1, layerTree: placed.layerTree, stylesheet: '', styles: {} };
    const afterDelete = editLayers(frame0, [{ op: 'delete', nodeId: headingId }], 2).frame;
    const v2Block = { id: 'card', title: 'Card', revision: 2, layerTree: importDesignHtml('<section><h1 data-design-param="headline">Default v2</h1><p>Footer</p></section>') };
    const refreshed = refreshDesignBlockInstance(afterDelete.layerTree, rootId, v2Block, 'system');
    const resultTree = editLayers(afterDelete, refreshed.operations, 3).frame.layerTree;
    const textByTag = (tree: typeof resultTree, tag: string) => {
        const el = Object.values(tree.nodes).find(node => node.kind === 'element' && node.tag === tag);
        if (!el || el.kind !== 'element') return undefined;
        const child = tree.nodes[el.children[0]!];
        return child?.kind === 'text' ? child.text : undefined;
    };
    expect(textByTag(resultTree, 'h1')).toBe('Default v2');
    expect(textByTag(resultTree, 'p')).toBe('Footer');
    expect(refreshed.localChangesKept).toBe(0);

    // Delete heading locally AND customize Footer text: Footer override survives on <p>, not on <h1>
    const afterDeleteAndEdit = editLayers(afterDelete, [{ op: 'set_text', nodeId: footerTextId, text: 'Custom footer' }], 3).frame;
    const refreshedEdited = refreshDesignBlockInstance(afterDeleteAndEdit.layerTree, rootId, v2Block, 'system');
    const editedTree = editLayers(afterDeleteAndEdit, refreshedEdited.operations, 4).frame.layerTree;
    expect(textByTag(editedTree, 'h1')).toBe('Default v2');
    expect(textByTag(editedTree, 'p')).toBe('Custom footer');
    expect(refreshedEdited.localChangesKept).toBe(1);
});

it('keeps the surviving library sibling when a locally edited sibling is removed upstream', () => {
    const layerTree = importDesignHtml('<section><p>A</p><p>B</p></section>');
    const sourceRoot = layerTree.nodes[layerTree.roots[0]!]!;
    if (sourceRoot.kind !== 'element') throw new Error('Expected block root');
    const removed = collectDesignLayerSubtree(layerTree, sourceRoot.children[0]!);
    const nextTree = {
        roots: layerTree.roots,
        nodes: { ...Object.fromEntries(Object.entries(layerTree.nodes).filter(([id]) => !Object.hasOwn(removed.nodes, id))),
            [layerTree.roots[0]!]: { ...sourceRoot, children: sourceRoot.children.slice(1) } },
    };
    const block = { id: 'hero', title: 'Hero', revision: 1, layerTree };
    const placed = placeDesignBlock(block, 'system', id => `placed-${id}`);
    const frame = { frameId: 'frame', frameRevision: 1, layerTree: placed.layerTree, stylesheet: '', styles: {} };
    const editedText = Object.keys(placed.layerTree.nodes).find(id => {
        const node = placed.layerTree.nodes[id];
        return node?.kind === 'text' && node.text === 'A';
    })!;
    const edited = editLayers(frame, [{ op: 'set_text', nodeId: editedText, text: 'Local A' }], 2).frame;
    const refreshed = refreshDesignBlockInstance(edited.layerTree, placed.layerTree.roots[0]!, { ...block, revision: 2, layerTree: nextTree }, 'system');
    const applied = editLayers(edited, refreshed.operations, 3);
    expect(Object.values(applied.frame.layerTree.nodes).filter(node => node.kind === 'text')).toEqual([{ kind: 'text', text: 'B' }]);
    expect(refreshed.localChangesKept).toBe(0);
    expect(editLayers(applied.frame, applied.inverse, 4).frame.layerTree).toEqual(edited.layerTree);
});

it.each([
    ['studio', 'new-first'],
    ['domain', 'new-first'],
    ['studio', 'first'],
] as const)('copies only the exact placement definition through %s duplicate of %s and undoes the copy', (path, selected) => {
    const place = (root: string, revision: number, options: string[]) => placeDesignBlock({
        id: 'hero', title: 'Hero', revision,
        parameters: [{ kind: 'enum', key: 'choice', label: 'Choice', required: revision === 2, options, defaultValue: options[0] }],
        layerTree: importDesignHtml('<p style="color:var(--param-choice)">Hello</p>'),
    }, 'system', (_, isRoot) => isRoot ? root : `${root}-content`);
    const older = place('first', 1, ['red', 'blue']);
    const newer = place('new-first', 2, ['green', 'yellow']);
    const layerTree = { roots: [...older.layerTree.roots, ...newer.layerTree.roots],
        nodes: { ...older.layerTree.nodes, ...newer.layerTree.nodes } };
    const parameters = [...older.parameters, ...newer.parameters];
    const work = DesignWorkV1Schema.parse({
        v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['frame'],
        nodes: { frame: { kind: 'frame', title: 'Main', children: [] } },
        frames: { frame: { frameId: 'frame', frameRevision: 1, layerTree, stylesheet: '', styles: {} } },
        viewports: [], themeModes: [], assets: [], parameters,
    });
    const operations = path === 'studio'
        ? duplicateDesignLayers(layerTree, [selected]).operations
        : [{ op: 'duplicate' as const, nodeId: selected, parentId: null }];
    const duplicated = editDesignWorkLayers(work, 'frame', DesignLayerEditBatchV1Schema.parse(operations), 2);
    const result = DesignWorkV1Schema.parse(duplicated.work);
    const copiedRoot = result.frames.frame!.layerTree.roots.find(id => !layerTree.roots.includes(id))!;
    const source = selected === 'first' ? older : newer;
    expect(result.parameters).toEqual([...parameters, { ...source.parameters[0], key: `choice-${copiedRoot}`, token: `--param-choice-${copiedRoot}` }]);
    expect(editDesignWorkLayers(result, 'frame', duplicated.inverse, 3).work.parameters).toEqual(parameters);
});

it('remaps placement parameter bindings, base identities, and work parameters across duplicate and refresh', () => {
    const block = {
        id: 'hero',
        title: 'Hero',
        revision: 1,
        parameters: [
            { kind: 'text' as const, key: 'headline', label: 'Headline', defaultValue: 'Default' },
            { kind: 'color' as const, key: 'accent', label: 'Accent', defaultValue: '#112233' },
        ],
        layerTree: importDesignHtml('<section style="--param-accent:#112233;color:var(--param-accent)"><h1 data-design-param="headline">Default</h1></section>'),
    };
    let seq = 0;
    const placed = placeDesignBlock(block, 'system', () => `original-${++seq}`);
    const firstRoot = placed.layerTree.roots[0]!;
    const firstText = Object.keys(placed.layerTree.nodes).find(id => placed.layerTree.nodes[id]!.kind === 'text')!;
    let work: DesignWorkV1 = {
        v: 1,
        kind: DESIGN_WORK_ARTIFACT_KIND_V1,
        roots: ['frame'],
        nodes: { frame: { kind: 'frame', title: 'Main', children: [] } },
        frames: { frame: { frameId: 'frame', frameRevision: 1, layerTree: placed.layerTree, stylesheet: '', styles: {} } },
        viewports: [],
        themeModes: [],
        assets: [],
        parameters: placed.parameters,
    };

    // Customize the original headline before duplicating.
    work = editDesignWorkLayers(work, 'frame', [{ op: 'set_text', nodeId: firstText, text: 'My custom headline' }], 2).work;

    // 1. UI duplicateDesignLayers path
    const duplicated = duplicateDesignLayers(work.frames.frame!.layerTree, [firstRoot]);
    const afterUiDup = editDesignWorkLayers(work, 'frame', duplicated.operations, 3);
    work = afterUiDup.work;
    const copiedRoot = duplicated.ids[0]!;
    const bindings = Object.values(work.frames.frame!.layerTree.nodes)
        .filter(node => node.kind === 'element' && node.attributes['data-design-param'])
        .map(node => (node as Extract<typeof node, { kind: 'element' }>).attributes['data-design-param']);
    expect(bindings).toHaveLength(2);
    expect(new Set(bindings).size).toBe(2);
    expect(work.parameters?.map(p => p.key)).toEqual(expect.arrayContaining([
        `headline-${firstRoot}`,
        `accent-${firstRoot}`,
        `headline-${copiedRoot}`,
        `accent-${copiedRoot}`,
    ]));
    const copiedSection = work.frames.frame!.layerTree.nodes[copiedRoot]!;
    expect(copiedSection.kind === 'element' && copiedSection.styles.color).toContain(`--param-accent-${copiedRoot}`);

    // Refresh the duplicated placement to v2: custom headline must survive.
    const refreshed = refreshDesignBlockInstance(work.frames.frame!.layerTree, copiedRoot, { ...block, revision: 2 }, 'system');
    const nextFrame = editLayers(work.frames.frame!, refreshed.operations, 4).frame;
    const refreshedRoot = nextFrame.layerTree.nodes[copiedRoot]!;
    const refreshedHeading = refreshedRoot.kind === 'element' ? nextFrame.layerTree.nodes[refreshedRoot.children[0]!]! : undefined;
    const refreshedText = refreshedHeading?.kind === 'element' ? nextFrame.layerTree.nodes[refreshedHeading.children[0]!]! : undefined;
    expect(refreshedText).toEqual({ kind: 'text', text: 'My custom headline' });
    expect(refreshed.localChangesKept).toBeGreaterThanOrEqual(1);
    expect(refreshed.droppedSlots).toEqual([]);

    // Undo of UI duplicate restores original parameters cleanly.
    const undone = editDesignWorkLayers(work, 'frame', afterUiDup.inverse, 4).work;
    expect(undone.parameters).toEqual(placed.parameters);

    // 2. Domain op: 'duplicate' path also remaps independently and preserves overrides across refresh.
    const afterDomainDup = editDesignWorkLayers(undone, 'frame', [{ op: 'duplicate', nodeId: firstRoot, parentId: null }], 5);
    const domainCopiedRoot = afterDomainDup.work.frames.frame!.layerTree.roots.find(id => id !== firstRoot)!;
    const domainRefreshed = refreshDesignBlockInstance(afterDomainDup.work.frames.frame!.layerTree, domainCopiedRoot, { ...block, revision: 2 }, 'system');
    const domainNextFrame = editLayers(afterDomainDup.work.frames.frame!, domainRefreshed.operations, 6).frame;
    const domainRoot = domainNextFrame.layerTree.nodes[domainCopiedRoot]!;
    const domainHeading = domainRoot.kind === 'element' ? domainNextFrame.layerTree.nodes[domainRoot.children[0]!]! : undefined;
    const domainText = domainHeading?.kind === 'element' ? domainNextFrame.layerTree.nodes[domainHeading.children[0]!]! : undefined;
    expect(domainText).toEqual({ kind: 'text', text: 'My custom headline' });
    expect(domainRefreshed.localChangesKept).toBeGreaterThanOrEqual(1);
    expect(domainRefreshed.droppedSlots).toEqual([]);
});

it('gives each placement its own colour however the component writes the token', () => {
    const tree = importDesignHtml('<section style="background:var( --sc-brand , #f00);border-color:var(--sc-other, var(--sc-brand));color:var(--sc-brand-soft)"><p>Card</p><svg><path d="M1 1L4 4" fill="var(--sc-brand)" stroke="var(--sc-brand, #f00)"/></svg></section>');
    const block = { id: 'card', title: 'Card', revision: 1, layerTree: tree,
        parameters: [{ key: 'brand', kind: 'color' as const, label: 'Brand', token: '--sc-brand' }] };
    let seq = 0;
    const [first, second] = [0, 1].map(() => {
        const placed = placeDesignBlock(block, 'system', () => `n${++seq}`);
        const root = placed.layerTree.nodes[placed.layerTree.roots[0]!]!;
        if (root.kind !== 'element') throw new Error('Expected component root');
        const field = placed.parameters[0]!;
        const token = 'token' in field ? field.token! : '';
        expect(root.styles).toMatchObject({ background: `var( ${token} , #f00)`, 'border-color': `var(--sc-other, var(${token}))`,
            color: 'var(--sc-brand-soft)' });
        const path = Object.values(placed.layerTree.nodes).find(layer => layer.kind === 'element' && layer.tag === 'path');
        expect.soft(path).toMatchObject({ attributes: { fill: `var(${token})`, stroke: `var(${token}, #f00)` } });
        return token;
    });
    expect(first).not.toBe(second);
});

it('renders a placed circle inside its original SVG viewport beside HTML', () => {
    const source = importDesignHtml('<div><svg width="24" height="24" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8" /></svg></div>');
    const circle = Object.keys(source.nodes).find(id => {
        const node = source.nodes[id];
        return node?.kind === 'element' && node.tag === 'circle';
    })!;
    const layerTree = collectDesignBlockLayer(source, circle);
    const block = { id: 'circle', title: 'Circle', revision: 1, layerTree };
    const placement = placeDesignBlock(block, 'system', id => `placed-${id}`).layerTree;
    const heading = importDesignHtml('<h1>Heading</h1>');
    const original = { frameId: 'frame', frameRevision: 1, layerTree: heading, stylesheet: '', styles: {} };
    const { frame } = editLayers(original, [{ op: 'insert_layers', parentId: null, index: 1, layerTree: placement }], 2);
    const reopened = DesignWorkV1Schema.shape.frames.parse({ frame }).frame!;
    const input = { frame: reopened, viewport: { width: 144, height: 96 }, tokens: {} };
    for (const rendered of [compileDesignRenderDocument(input), compileDesignRenderSvg(input)]) {
        expect(rendered).toMatch(/<svg [^>]*viewBox="0 0 24 24"[^>]*>\s*<circle\b/u);
    }
});

it('always shows a field whose switch was not saved with the component', () => {
    const block = { id: 'card', title: 'Card', revision: 1, layerTree: importDesignHtml('<h2 data-design-param="headline">Default</h2>'),
        parameters: [{ key: 'headline', kind: 'text' as const, label: 'Headline', showWhen: 'show' }] };
    // The receiving Work can have an unrelated switch called "show".
    expect(placeDesignBlock(block, 'system', id => `placed-${id}`).parameters[0]).not.toHaveProperty('showWhen');
});

it.each(['inserted', 'removed'] as const)('keeps new content separate from a local edit when the library %s a child', change => {
    const layerTree = importDesignHtml('<section><h1 data-design-param="title"><b>Blue</b><i>sky</i></h1></section>');
    const block = { id: 'hero', title: 'Hero', revision: 1, layerTree,
        parameters: [{ kind: 'text' as const, key: 'title', label: 'Title' }] };
    const placed = placeDesignBlock(block, 'system', id => `placed-${id}`).layerTree;
    const frame = { frameId: 'frame', frameRevision: 1, layerTree: placed, stylesheet: '', styles: {} };
    const childByTag = (tree: typeof layerTree, tag: string) =>
        Object.keys(tree.nodes).find(id => { const node = tree.nodes[id]!; return node.kind === 'element' && node.tag === tag; })!;
    const boldId = childByTag(layerTree, 'b');
    const bold = layerTree.nodes[boldId]!;
    if (bold.kind !== 'element') throw new Error('Expected bold text');
    const edited = editLayers(frame, [{ op: 'set_text', nodeId: `placed-${bold.children[0]}`, text: 'Local' }], 2).frame;
    const latest = editLayers({ ...frame, layerTree }, change === 'inserted'
        ? [{ op: 'insert_layers', parentId: childByTag(layerTree, 'h1'), index: 0, layerTree: importDesignHtml('<em>New badge</em>') }]
        : [{ op: 'delete', nodeId: boldId }], 2).frame.layerTree;
    const refreshed = refreshDesignBlockInstance(edited.layerTree, placed.roots[0]!, { ...block, revision: 2, layerTree: latest }, 'system');
    const applied = editLayers(edited, refreshed.operations, 3);
    const tree = applied.frame.layerTree;
    const heading = tree.nodes[childByTag(tree, 'h1')]!;
    if (heading.kind !== 'element') throw new Error('Expected a heading');
    const children = heading.children.map(id => {
        const node = tree.nodes[id]!;
        if (node.kind !== 'element') return node.text;
        const text = tree.nodes[node.children[0]!]!;
        return [node.tag, text.kind === 'text' ? text.text : undefined];
    });
    expect(children).toEqual(change === 'inserted' ? [['em', 'New badge'], ['b', 'Local'], ['i', 'sky']] : [['i', 'sky']]);
    expect(refreshed.localChangesKept).toBe(change === 'inserted' ? 1 : 0);
    expect(refreshed.droppedSlots).toHaveLength(change === 'inserted' ? 0 : 1);
    expect(editLayers(applied.frame, applied.inverse, 4).frame.layerTree).toEqual(edited.layerTree);
});

it.each(['h1', 'p'] as const)('keeps a local edit on only the %s occurrence of a repeated Library field', tag => {
    const layerTree = importDesignHtml('<section><h1 data-design-param="title">Blue</h1><p data-design-param="title">Blue</p></section>');
    const block = { id: 'hero', title: 'Hero', revision: 1, layerTree,
        parameters: [{ kind: 'text' as const, key: 'title', label: 'Title' }] };
    const placed = placeDesignBlock(block, 'system', id => `placed-${id}`).layerTree;
    const frame = { frameId: 'frame', frameRevision: 1, layerTree: placed, stylesheet: '', styles: {} };
    const source = Object.entries(layerTree.nodes).find(([, node]) => node.kind === 'element' && node.tag === tag)!;
    if (source[1].kind !== 'element') throw new Error('Expected a bound element');
    const edited = editLayers(frame, [{ op: 'set_text', nodeId: `placed-${source[1].children[0]}`, text: 'Local' }], 2).frame;
    const latest = editLayers({ ...frame, layerTree }, [{ op: 'set_styles', nodeId: source[0], styles: { color: 'blue' } }], 2).frame.layerTree;
    const refreshed = refreshDesignBlockInstance(edited.layerTree, placed.roots[0]!, { ...block, revision: 2, layerTree: latest }, 'system');
    const applied = editLayers(edited, refreshed.operations, 3);
    const tree = applied.frame.layerTree;
    for (const node of Object.values(tree.nodes)) {
        if (node.kind !== 'element' || (node.tag !== 'h1' && node.tag !== 'p')) continue;
        expect(tree.nodes[node.children[0]!]).toEqual({ kind: 'text', text: node.tag === tag ? 'Local' : 'Blue' });
        if (node.tag === tag) expect(node.styles.color).toBe('blue');
    }
    expect(refreshed.localChangesKept).toBe(1);
    expect(refreshed.droppedSlots).toEqual([]);
    expect(editLayers(applied.frame, applied.inverse, 4).frame.layerTree).toEqual(edited.layerTree);
});

it.each([
    { scenario: 'was empty in the placed revision', headings: '<h1 data-design-param="title"></h1>', variant: 'empty' },
    { scenario: 'had its text recreated by Reset', headings: '<h1 data-design-param="title">Blue</h1>', variant: 'reset' },
    { scenario: 'has no default in the new revision', headings: '<h1 data-design-param="title">Blue</h1>', variant: 'emptied' },
    { scenario: 'was repeated in a republished tree',
        headings: '<h1 data-design-param="title">Blue</h1><p data-design-param="title">Sky</p>', variant: 'republished' },
    { scenario: 'has distinct local edits in a republished tree',
        headings: '<h1 data-design-param="title">Blue</h1><p data-design-param="title">Sky</p>', variant: 'distinct' },
    { scenario: 'has one untouched occurrence in a republished tree',
        headings: '<h1 data-design-param="title">Blue</h1><p data-design-param="title">Custom</p>', variant: 'partial' },
])('updates a Library field that $scenario', ({ headings, variant }) => {
    const layerTree = importDesignHtml(`<section>${headings}</section>`);
    const block = { id: 'hero', title: 'Hero', revision: 1, layerTree,
        parameters: [{ kind: 'text' as const, key: 'title', label: 'Title' }] };
    const placed = placeDesignBlock(block, 'system', id => `placed-${id}`);
    const original: DesignWorkV1 = {
        v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['frame'],
        nodes: { frame: { kind: 'frame', title: 'Main', children: [] } },
        frames: { frame: { frameId: 'frame', frameRevision: 1, layerTree: placed.layerTree, stylesheet: '', styles: {} } },
        viewports: [], themeModes: [], assets: [], parameters: placed.parameters,
    };
    const rootId = placed.layerTree.roots[0]!;
    const key = placed.parameters[0]!.key;
    const sourceTextId = Object.keys(layerTree.nodes).find(id => layerTree.nodes[id]?.kind === 'text');
    const commit = (work: DesignWorkV1, operations: Parameters<typeof editDesignWorkLayers>[2]) =>
        editDesignWorkLayers(work, 'frame', operations, work.frames.frame!.frameRevision + 1);
    const text = (work: DesignWorkV1) => {
        const { roots, nodes } = work.frames.frame!.layerTree;
        const leaves = (id: string): string[] => {
            const node = nodes[id]!;
            return node.kind === 'text' ? [node.text] : node.children.flatMap(leaves);
        };
        return roots.flatMap(leaves);
    };
    let current = original;
    if (variant === 'reset') {
        current = commit(current, [{ op: 'delete', nodeId: `placed-${sourceTextId}` }]).work;
        current = commit(current, planDesignPlacementParameterReset(current, 'frame', rootId, key).operations).work;
        expect(text(current)).toEqual(['Blue']);
    }
    const plan = planDesignPlacementParameterEdit(current, 'frame', rootId, key, 'Custom');
    current = commit(current, plan.operations).work;
    if (variant === 'distinct') {
        const secondId = Object.keys(current.frames.frame!.layerTree.nodes).filter(id =>
            current.frames.frame!.layerTree.nodes[id]?.kind === 'text')[1]!;
        current = commit(current, [{ op: 'set_text', nodeId: secondId, text: 'Different' }]).work;
    }
    const latestLayerTree = variant === 'emptied'
        ? editLayers({ ...original.frames.frame!, layerTree }, [{ op: 'delete', nodeId: sourceTextId! }], 2).frame.layerTree
        : ['republished', 'distinct', 'partial'].includes(variant)
            ? importDesignHtml('<section><p data-design-param="title">Updated subtitle</p><h1 data-design-param="title">Updated title</h1></section>')
            : layerTree;
    const refreshed = refreshDesignBlockInstance(current.frames.frame!.layerTree, rootId,
        { ...block, revision: 2, layerTree: latestLayerTree }, 'system');
    const applied = commit(current, refreshed.operations);
    const discarded = variant === 'distinct' || variant === 'partial';
    expect(text(applied.work)).toEqual(discarded ? ['Updated subtitle', 'Updated title']
        : variant === 'republished' ? ['Custom', 'Custom'] : ['Custom']);
    expect(refreshed.localChangesKept).toBe(discarded ? 0 : variant === 'republished' ? 2 : 1);
    expect(refreshed.droppedSlots).toEqual(discarded ? ['Title'] : []);
    expect(commit(applied.work, applied.inverse).work.frames.frame!.layerTree).toEqual(current.frames.frame!.layerTree);
});

it.each(['agent replaced the heading', 'library replaced the text node'] as const)('keeps the title when the %s', change => {
    const layerTree = importDesignHtml('<section><h1 data-design-param="title">Default</h1></section>');
    const block = { id: 'hero', title: 'Hero', revision: 1, layerTree,
        parameters: [{ kind: 'text' as const, key: 'title', label: 'Title' }] };
    const placed = placeDesignBlock(block, 'system', id => `placed-${id}`);
    const frame = { frameId: 'frame', frameRevision: 1, layerTree: placed.layerTree, stylesheet: '', styles: {} };
    const heading = Object.entries(layerTree.nodes).find(([, node]) => node.kind === 'element' && node.tag === 'h1')!;
    if (heading[1].kind !== 'element') throw new Error('Expected a heading');
    const textId = heading[1].children[0]!;
    const agentEdited = change === 'agent replaced the heading';
    const local = editLayers(frame, agentEdited
        ? [{ op: 'replace_html', nodeId: `placed-${heading[0]}`, html: `<h1 data-design-param="${placed.parameters[0]!.key}">Local</h1>` }]
        : [{ op: 'set_text', nodeId: `placed-${textId}`, text: 'Local' }], 2).frame;
    const latest = agentEdited ? layerTree : editLayers({ ...frame, layerTree }, [
        { op: 'delete', nodeId: textId },
        { op: 'insert_layers', parentId: heading[0], index: 0,
            layerTree: { roots: ['new-title'], nodes: { 'new-title': { kind: 'text', text: 'Default v2' } } } },
    ], 2).frame.layerTree;
    const refreshed = refreshDesignBlockInstance(local.layerTree, frame.layerTree.roots[0]!, { ...block, revision: 2, layerTree: latest }, 'system');
    const applied = editLayers(local, refreshed.operations, 3);
    const reopened = JSON.parse(JSON.stringify(applied.frame.layerTree));
    expect(Object.values(reopened.nodes)).toContainEqual({ kind: 'text', text: agentEdited ? 'Local' : 'Local v2' });
    expect(refreshed.localChangesKept).toBe(1);
    expect(refreshed.droppedSlots).toEqual([]);
    expect(editLayers(applied.frame, applied.inverse, 4).frame.layerTree).toEqual(local.layerTree);
});

it.each(['plural with stable IDs', 'new title with fresh IDs', 'nested title with fresh IDs and a blank gap'] as const)('keeps the edited title beside the badge after a %s', scenario => {
    const layerTree = importDesignHtml('<h1 data-design-param="title">Sale<em>Badge</em></h1>');
    const block = { id: 'hero', title: 'Hero', revision: 1, layerTree,
        parameters: [{ kind: 'text' as const, key: 'title', label: 'Title' }] };
    const placed = placeDesignBlock(block, 'system', id => `placed-${id}`).layerTree;
    const frame = { frameId: 'frame', frameRevision: 1, layerTree: placed, stylesheet: '', styles: {} };
    const heading = layerTree.nodes[layerTree.roots[0]!]!;
    if (heading.kind !== 'element') throw new Error('Expected a heading');
    const titleId = heading.children[0]!;
    const local = editLayers(frame, [{ op: 'set_text', nodeId: `placed-${titleId}`, text: 'Launch' }], 2).frame;
    const blankGap = scenario === 'nested title with fresh IDs and a blank gap';
    const refreshedMarkup = blankGap
        ? '<h1 data-design-param="title"><span>Campaign</span> <em>Badge</em></h1>'
        : '<h1 data-design-param="title"><em>New badge</em>Campaign</h1>';
    const latest = scenario === 'plural with stable IDs'
        ? editLayers({ ...frame, layerTree }, [{ op: 'set_text', nodeId: titleId, text: 'Sales' }], 2).frame.layerTree
        : remapDesignLayerIds(importDesignHtml(refreshedMarkup), i => `fresh-${i}`);
    const refreshed = refreshDesignBlockInstance(local.layerTree, placed.roots[0]!, { ...block, revision: 2, layerTree: latest }, 'system');
    const applied = editLayers(local, refreshed.operations, 3).frame.layerTree;
    const root = applied.nodes[applied.roots[0]!]!;
    if (root.kind !== 'element') throw new Error('Expected a heading');
    const direct = root.children.find(id => applied.nodes[id]?.kind === 'text')!;
    expect.soft(applied.nodes[direct]).toEqual({ kind: 'text', text: blankGap ? ' ' : 'Launch' });
    expect(refreshed.droppedSlots).toEqual(blankGap ? ['Title'] : []);
});

it.each(['fresh import, badge first', 'fresh import, badge last', 'stable IDs'] as const)('keeps the local title and the delimiter with %s', scenario => {
    const layerTree = importDesignHtml('<h1 data-design-param="title">Default <em>Badge</em></h1>');
    const block = { id: 'hero', title: 'Hero', revision: 1, layerTree,
        parameters: [{ kind: 'text' as const, key: 'title', label: 'Title' }] };
    const placed = placeDesignBlock(block, 'system', id => `placed-${id}`).layerTree;
    const frame = { frameId: 'frame', frameRevision: 1, layerTree: placed, stylesheet: '', styles: {} };
    const rootId = layerTree.roots[0]!;
    const heading = layerTree.nodes[rootId]!;
    if (heading.kind !== 'element') throw new Error('Expected a heading');
    const [titleId, badgeId] = heading.children;
    const badge = layerTree.nodes[badgeId!]!;
    if (badge.kind !== 'element') throw new Error('Expected a badge');
    const local = editLayers(frame, [{ op: 'set_text', nodeId: `placed-${titleId}`, text: 'Local' }], 2).frame;
    const latest = scenario === 'stable IDs' ? editLayers({ ...frame, layerTree }, [
        { op: 'set_text', nodeId: titleId!, text: 'Default v2' },
        { op: 'set_text', nodeId: badge.children[0]!, text: 'New badge' },
        { op: 'move', nodeId: badgeId!, parentId: rootId, index: 0 },
    ], 2).frame.layerTree : importDesignHtml(scenario === 'fresh import, badge first'
        ? '<h1 data-design-param="title"><em>New badge</em>Default v2</h1>'
        : '<h1 data-design-param="title">Default v2<em>New badge</em></h1>');
    const refreshed = refreshDesignBlockInstance(local.layerTree, placed.roots[0]!, { ...block, revision: 2, layerTree: latest }, 'system');
    const applied = editLayers(local, refreshed.operations, 3);
    const tree = JSON.parse(JSON.stringify(applied.frame.layerTree)) as typeof latest;
    const newHeading = tree.nodes[tree.roots[0]!]!;
    if (newHeading.kind !== 'element') throw new Error('Expected a heading');
    const text = newHeading.children.map(id => {
        const node = tree.nodes[id]!;
        if (node.kind === 'text') return node.text;
        const child = tree.nodes[node.children[0]!]!;
        return child.kind === 'text' ? child.text : undefined;
    });
    expect(text).toEqual(scenario === 'fresh import, badge last' ? ['Local v2', 'New badge'] : ['New badge', 'Local v2']);
    expect(refreshed.localChangesKept).toBe(1);
    expect(refreshed.droppedSlots).toEqual([]);
    expect(editLayers(applied.frame, applied.inverse, 4).frame.layerTree).toEqual(local.layerTree);
});

it.each(['moves', 'stays'] as const)('applies the local crop once when the named picture %s', placement => {
    const layerTree = elementWithSlot('<section><img data-design-param="photo" alt="Old hero" style="object-position:50% 50%"><img alt="Old static" style="object-position:100% 50%"></section>', 'photo');
    const block = { id: 'hero', title: 'Hero', revision: 1, layerTree };
    const placed = placeDesignBlock(block, 'system', id => `placed-${id}`).layerTree;
    const frame = { frameId: 'frame', frameRevision: 1, layerTree: placed, stylesheet: '', styles: {} };
    const first = Object.entries(placed.nodes).find(([, node]) => node.kind === 'element' && node.attributes.alt === 'Old hero')!;
    const local = editLayers(frame, [{ op: 'set_styles', nodeId: first[0], styles: { 'object-position': '0% 50%' } }], 2).frame;
    const hero = '<img data-design-param="photo" alt="New hero" style="object-position:50% 50%">';
    const still = '<img alt="New static" style="object-position:100% 50%;border-radius:8px">';
    const latest = elementWithSlot(`<section>${placement === 'moves' ? still + hero : hero + still}</section>`, 'photo');
    const refreshed = refreshDesignBlockInstance(local.layerTree, placed.roots[0]!, { ...block, revision: 2, layerTree: latest }, 'system');
    const applied = editLayers(local, refreshed.operations, 3);
    const tree = JSON.parse(JSON.stringify(applied.frame.layerTree)) as typeof latest;
    const images = Object.fromEntries(Object.values(tree.nodes).flatMap(node => node.kind === 'element' && node.tag === 'img'
        ? [[node.attributes.alt, node.styles]] : []));
    expect(images['New hero']).toMatchObject({ 'object-position': '0% 50%' });
    expect(images['New static']).toMatchObject({ 'object-position': '100% 50%', 'border-radius': '8px' });
    expect(refreshed.localChangesKept).toBe(1);
    expect(refreshed.droppedSlots).toEqual([]);
    expect(editLayers(applied.frame, applied.inverse, 4).frame.layerTree).toEqual(local.layerTree);
});

it.each(['removes the first', 'moves the second before the first'] as const)(
    'keeps separate crops for a shared picture field when the Library %s', change => {
        const layerTree = elementWithSlot('<section><img data-design-param="photo" alt="A" style="object-position:50% 50%"><img data-design-param="photo" alt="B" style="object-position:50% 50%"></section>', 'photo');
        const block = { id: 'hero', title: 'Hero', revision: 1, layerTree,
            parameters: [{ kind: 'image' as const, key: 'photo', label: 'Shared photo' }] };
        const sourceRootId = layerTree.roots[0]!;
        const sourceRoot = layerTree.nodes[sourceRootId]!;
        if (sourceRoot.kind !== 'element') throw new Error('Expected the pictures’ container');
        const [first, second] = sourceRoot.children;
        if (first === undefined || second === undefined) throw new Error('Expected two pictures');
        const removed = change === 'removes the first';
        const sourceIds = Object.keys(layerTree.nodes);
        // A field may be visited in a different order with numeric or named placement IDs.
        const placedId = (id: string) => removed ? String(sourceIds.indexOf(id) + 1) : `placed-${id}`;
        const placed = placeDesignBlock(block, 'system', placedId).layerTree;
        const frame = { frameId: 'frame', frameRevision: 1, layerTree: placed, stylesheet: '', styles: {} };
        const local = editLayers(frame, [
            { op: 'set_styles', nodeId: placedId(first), styles: { 'object-position': '0% 50%' } },
            { op: 'set_styles', nodeId: placedId(second), styles: { 'object-position': '100% 50%' } },
        ], 2).frame;
        const latest = editLayers({ ...frame, layerTree }, [removed
            ? { op: 'delete', nodeId: first }
            : { op: 'move', nodeId: second, parentId: sourceRootId, index: 0 },
        ], 2).frame.layerTree;
        const refreshed = refreshDesignBlockInstance(local.layerTree, placed.roots[0]!, { ...block, revision: 2, layerTree: latest }, 'system');
        const applied = editLayers(local, refreshed.operations, 3);
        const tree = applied.frame.layerTree;
        const root = tree.nodes[tree.roots[0]!]!;
        if (root.kind !== 'element') throw new Error('Expected the updated pictures’ container');
        const pictures = root.children.map(id => {
            const picture = tree.nodes[id]!;
            if (picture.kind !== 'element' || picture.tag !== 'img') throw new Error('Expected a picture');
            return [picture.attributes.alt, picture.styles['object-position']];
        });
        expect.soft(pictures).toEqual(removed ? [['B', '100% 50%']] : [['B', '100% 50%'], ['A', '0% 50%']]);
        expect(refreshed.droppedSlots).toEqual(removed ? ['Shared photo'] : []);
        expect(editLayers(applied.frame, applied.inverse, 4).frame.layerTree).toEqual(local.layerTree);
    },
);

it.each(['removes', 'renames'] as const)('keeps the edited picture when the Library %s its field key', change => {
    const layerTree = elementWithSlot('<section><img data-design-param="photo" alt="Original" style="object-position:50% 50%"></section>', 'original-picture');
    const parameter = { kind: 'image' as const, key: 'photo', label: 'Photo' };
    const block = { id: 'hero', title: 'Hero', revision: 1, layerTree, parameters: [parameter] };
    const sourceId = Object.keys(layerTree.nodes).find(id => {
        const node = layerTree.nodes[id];
        return node?.kind === 'element' && node.tag === 'img';
    })!;
    const placed = placeDesignBlock(block, 'system', id => `placed-${id}`);
    const original: DesignWorkV1 = {
        v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['frame'],
        nodes: { frame: { kind: 'frame', title: 'Main', children: [] } },
        frames: { frame: { frameId: 'frame', frameRevision: 1, layerTree: placed.layerTree, stylesheet: '', styles: {} } },
        viewports: [], themeModes: [], assets: ['original-picture', 'local-picture'], parameters: placed.parameters,
    };
    const localId = `placed-${sourceId}`;
    const local = editDesignWorkLayers(original, 'frame', [
        { op: 'set_asset', nodeId: localId, assetId: 'local-picture' },
        { op: 'set_attributes', nodeId: localId, attributes: { alt: 'Local picture' } },
        { op: 'set_styles', nodeId: localId, styles: { 'object-position': '0% 50%' } },
    ], 2).work;
    const renamed = change === 'renames' ? 'cover' : null;
    const latest = editLayers({ ...original.frames.frame!, layerTree }, [
        { op: 'set_attributes', nodeId: sourceId, attributes: { 'data-design-param': renamed, alt: 'New default' } },
        { op: 'set_styles', nodeId: sourceId, styles: { 'object-position': '100% 50%', 'border-radius': '8px' } },
    ], 2).frame.layerTree;
    const refreshed = refreshDesignBlockInstance(local.frames.frame!.layerTree, placed.layerTree.roots[0]!, {
        ...block, revision: 2, layerTree: latest, parameters: renamed ? [{ ...parameter, key: renamed }] : [],
    }, 'system');
    const applied = editDesignWorkLayers(local, 'frame', refreshed.operations, 3);
    const reopened = DesignWorkV1Schema.parse(JSON.parse(JSON.stringify(applied.work)));
    const photo = Object.values(reopened.frames.frame!.layerTree.nodes).find(node => node.kind === 'element' && node.tag === 'img');
    expect(photo).toMatchObject({
        assetId: 'local-picture', attributes: { alt: 'Local picture' },
        styles: { 'object-position': '0% 50%', 'border-radius': '8px' },
    });
    expect(photo?.kind === 'element' && photo.attributes['data-design-param']).toBe(refreshed.parameters[0]?.key);
    expect(refreshed.localChangesKept).toBe(3);
    const undone = editDesignWorkLayers(reopened, 'frame', applied.inverse, 4).work;
    expect(undone.frames.frame!.layerTree).toEqual(local.frames.frame!.layerTree);
});

it('moves the local title with its binding and keeps the new static heading and badge', () => {
    const layerTree = importDesignHtml('<section><h1 data-design-param="title">Default</h1><p>Footer</p></section>');
    const block = { id: 'hero', title: 'Hero', revision: 1, layerTree };
    const placed = placeDesignBlock(block, 'system', id => `placed-${id}`).layerTree;
    const frame = { frameId: 'frame', frameRevision: 1, layerTree: placed, stylesheet: '', styles: {} };
    const textId = Object.keys(placed.nodes).find(id => {
        const node = placed.nodes[id];
        return node?.kind === 'text' && node.text === 'Default';
    })!;
    const edited = editLayers(frame, [{ op: 'set_text', nodeId: textId, text: 'Local' }], 2).frame;
    const latest = importDesignHtml('<section><h1>New heading</h1><p data-design-param="title">Default <em>New badge</em></p></section>');
    const refreshed = refreshDesignBlockInstance(edited.layerTree, placed.roots[0]!, { ...block, revision: 2, layerTree: latest }, 'system');
    const result = editLayers(edited, refreshed.operations, 3).frame.layerTree;
    const texts = (id: string): string => {
        const node = result.nodes[id]!;
        return node.kind === 'text' ? node.text : node.children.map(texts).join('');
    };
    const heading = Object.entries(result.nodes).find(([, node]) => node.kind === 'element' && node.tag === 'h1')!;
    const paragraph = Object.entries(result.nodes).find(([, node]) => node.kind === 'element' && node.tag === 'p')!;
    expect([texts(heading[0]), texts(paragraph[0])]).toEqual(['New heading', 'Local New badge']);
});

it('reports an unresolved Photo override when an imported update duplicates its binding after a static image', () => {
    const layerTree = elementWithSlot('<section><img data-design-param="photo" alt="Original"><p>Footer</p></section>', 'original-picture');
    const parameter = { kind: 'image' as const, key: 'photo', label: 'Photo' };
    const block = { id: 'hero', title: 'Hero', revision: 1, layerTree, parameters: [parameter] };
    const placed = placeDesignBlock(block, 'system', id => `placed-${id}`);
    const work: DesignWorkV1 = {
        v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['frame'],
        nodes: { frame: { kind: 'frame', title: 'Main', children: [] } },
        frames: { frame: { frameId: 'frame', frameRevision: 1, layerTree: placed.layerTree, stylesheet: '', styles: {} } },
        viewports: [], themeModes: [], assets: ['original-picture', 'local-picture'], parameters: placed.parameters,
    };
    const photoId = Object.keys(placed.layerTree.nodes).find(id => {
        const node = placed.layerTree.nodes[id];
        return node?.kind === 'element' && node.tag === 'img';
    })!;
    const local = editDesignWorkLayers(work, 'frame', [
        { op: 'set_asset', nodeId: photoId, assetId: 'local-picture' },
        { op: 'set_attributes', nodeId: photoId, attributes: { alt: 'My own picture' } },
        { op: 'set_styles', nodeId: photoId, styles: { 'object-position': '0% 50%' } },
    ], 2).work;
    const localTree = local.frames.frame!.layerTree;
    const latest = importDesignHtml('<section><img alt="Static" style="object-position:100% 50%"><img data-design-param="photo" alt="New first"><img data-design-param="photo" alt="New second"></section>');
    const refreshed = refreshDesignBlockInstance(localTree, placed.layerTree.roots[0]!, { ...block, revision: 2, layerTree: latest }, 'system');
    const applied = editDesignWorkLayers(local, 'frame', refreshed.operations, 3);
    const tree = applied.work.frames.frame!.layerTree;
    const root = tree.nodes[tree.roots[0]!]!;
    if (root.kind !== 'element') throw new Error('Expected the refreshed section');
    const pictures = root.children.map(id => tree.nodes[id]!).flatMap(node => node.kind === 'element' && node.tag === 'img'
        ? [[node.attributes.alt, node.assetId, node.styles['object-position']]] : []);
    expect.soft(pictures).toEqual([
        ['Static', undefined, '100% 50%'], ['New first', undefined, undefined], ['New second', undefined, undefined],
    ]);
    expect.soft(refreshed.localChangesKept).toBe(0);
    expect(refreshed.droppedSlots).toEqual(['Photo']);
    expect(editDesignWorkLayers(applied.work, 'frame', applied.inverse, 4).work.frames.frame!.layerTree).toEqual(localTree);
});

it.each([false, true])('updates a Library picture and its credit together, with a local cutout=%s', hasCutout => {
    const tree = elementWithSlot('<img data-design-param="photo" alt="Photo">', 'library-original');
    const sourceId = tree.roots[0]!;
    const original = tree.nodes[sourceId]!;
    if (original.kind !== 'element') throw new Error('Expected a picture');
    const place = (author: string, assetId: string) => ({
        ...original, assetId, attributes: { ...original.attributes, ...writeDesignCopiedMediaAttribution({
            credit: { text: author }, rights: { label: 'CC BY 4.0' },
        }, assetId) },
    });
    tree.nodes[sourceId] = place('Ada', 'library-original');
    const block = { id: 'hero', title: 'Hero', revision: 1, layerTree: tree };
    const placed = placeDesignBlock(block, 'system', id => `placed-${id}`).layerTree;
    const rootId = placed.roots[0]!;
    const frame = { frameId: 'frame', frameRevision: 1, layerTree: placed, stylesheet: '', styles: {} };
    const subject = placed.nodes[rootId]!;
    if (subject.kind !== 'element') throw new Error('Expected the placed picture');
    const work: DesignWorkV1 = {
        v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['frame'],
        nodes: { frame: { kind: 'frame', title: 'Main', children: [] } }, frames: { frame },
        viewports: [], themeModes: [], assets: ['library-original', 'local-cutout', 'library-next'],
    };
    const current = hasCutout ? editDesignWorkLayers(work, 'frame', [
        { op: 'set_asset', nodeId: rootId, assetId: 'local-cutout' },
        { op: 'set_attributes', nodeId: rootId, attributes: designCutoutAttribution(subject, 'local-cutout')! },
    ], 2).work.frames.frame! : frame;
    const latest = { ...tree, nodes: { ...tree.nodes, [sourceId]: place('Bob', 'library-next') } };
    const refreshed = refreshDesignBlockInstance(current.layerTree, rootId, { ...block, revision: 2, layerTree: latest }, 'system');
    const edited = editLayers(current, refreshed.operations, 3);
    const saved = JSON.parse(JSON.stringify(edited.frame.layerTree)) as typeof latest;
    const selected = saved.nodes[saved.roots[0]!]!;
    if (selected.kind !== 'element') throw new Error('Expected the refreshed picture');
    expect(selected.assetId).toBe(hasCutout ? 'local-cutout' : 'library-next');
    expect(designMediaCreditParts(selected).map(part => part.text).join('')).toBe(hasCutout ? 'Ada · CC BY 4.0' : 'Bob · CC BY 4.0');
    expect(editLayers(edited.frame, edited.inverse, 4).frame.layerTree).toEqual(current.layerTree);
});
