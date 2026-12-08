import { expect, it } from 'vitest';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { refreshDesignBlockInstance, stampDesignBlockProvenance } from './designBlocks.js';
import { importDesignHtml } from './designMarkup.js';
import { DesignSystemV1Schema } from './designSystemV1.js';
import { editLayers } from './designWorkV1.js';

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
