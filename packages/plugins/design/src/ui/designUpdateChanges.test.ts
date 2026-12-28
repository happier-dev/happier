import { describe, expect, it } from 'vitest';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';

import { importDesignHtml } from '../artifacts/designMarkup.js';
import { DesignSystemV1Schema } from '../artifacts/designSystemV1.js';
import { collectDesignLayerSubtree, DesignWorkV1Schema, editDesignWorkLayers } from '../artifacts/designWorkV1.js';
import { describeDesignUpdateChanges } from './designUpdateChanges.js';

describe('Store update changes', () => {
    it('projects changes to the order of top-level Work layers and pages', () => {
        const layerTree = importDesignHtml('<div>First</div><div>Second</div><div>Third</div>');
        const [first, second, third] = layerTree.roots;
        const [page, details, checkout] = ['page', 'details', 'checkout'] as const;
        const work = (layers: string[], pages: string[]) => DesignWorkV1Schema.parse({
            v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: pages,
            nodes: {
                [page]: { kind: 'frame', title: 'Home', children: [] },
                [details]: { kind: 'screen', title: 'Details', children: [] },
                [checkout]: { kind: 'screen', title: 'Checkout', children: [] },
            },
            frames: { [page]: { frameId: page, frameRevision: 1, layerTree: { ...layerTree, roots: layers }, stylesheet: '', styles: {} } },
            viewports: [], themeModes: [], assets: [],
        });
        expect(describeDesignUpdateChanges({
            base: work([first!, second!, third!], [page, details, checkout]),
            saved: work([second!, first!, third!], [page, details, checkout]),
            upstream: work([first!, third!, second!], [page, checkout, details]),
        })).toEqual(expect.arrayContaining([
            expect.objectContaining({ title: 'Home · Layer order', kind: 'moved', editedToo: true }),
            expect.objectContaining({ title: 'Page order', kind: 'moved', editedToo: false }),
        ]));
    });

    it('projects System block and token mode details with overlap on the same field', () => {
        const layerTree = importDesignHtml('<div>Call to action</div>');
        const system = (category: string, description: string, modeName: string, revision: number) => DesignSystemV1Schema.parse({
            v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '', assets: [], specimens: [], provenance: [],
            blocks: [{ id: 'cta', title: 'Call to action', category, description, revision, layerTree }],
            tokenModes: [{ id: 'day', name: modeName, kind: 'light', tokens: {} }],
        });
        const base = system('Navigation', 'Opens a page', 'Day', 1);
        const saved = system('My controls', 'Opens a page', 'Day', 2);
        expect(describeDesignUpdateChanges({ base, saved, upstream: system('Buttons', 'Opens settings', 'Sunlight', 3) })).toEqual([
            expect.objectContaining({ title: 'Call to action · Category', kind: 'changed', editedToo: true }),
            expect.objectContaining({ title: 'Call to action · Description', kind: 'changed', editedToo: false }),
            expect.objectContaining({ title: 'Tokens · Sunlight', kind: 'changed', editedToo: false }),
        ]);
        expect(describeDesignUpdateChanges({ base, saved, upstream: system('Navigation', 'Opens a page', 'Day', 3) })).toEqual([]);
    });

    it('projects reparenting as an overlap when a saved copy moved or removed the same node', () => {
        const layerTree = importDesignHtml('<section><p>Price</p><p>Terms</p></section><aside></aside>');
        const [section, aside] = layerTree.roots;
        const left = layerTree.nodes[section!];
        const right = layerTree.nodes[aside!];
        if (left?.kind !== 'element' || right?.kind !== 'element') throw new Error('Expected fixture containers');
        const [price, terms] = left.children;
        const work = (leftChildren: string[], rightChildren: string[], pageParent: 'landing' | 'checkout' | null) => {
            const nodes = { ...layerTree.nodes, [section!]: { ...left, children: leftChildren }, [aside!]: { ...right, children: rightChildren } };
            if (![...leftChildren, ...rightChildren].includes(price!)) {
                for (const id of Object.keys(collectDesignLayerSubtree(layerTree, price!).nodes)) delete nodes[id];
            }
            return DesignWorkV1Schema.parse({
                v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['landing', 'checkout'],
                nodes: {
                    landing: { kind: 'screen', title: 'Landing', children: pageParent === 'landing' ? ['details', 'home'] : ['home'] },
                    checkout: { kind: 'screen', title: 'Checkout', children: pageParent === 'checkout' ? ['details'] : [] },
                    home: { kind: 'frame', title: 'Home', children: [] },
                    ...(pageParent ? { details: { kind: 'variant', title: 'Details', children: [] } } : {}),
                },
                frames: { home: { frameId: 'home', frameRevision: 1, stylesheet: '', styles: {}, layerTree: {
                    ...layerTree, nodes,
                } } },
                viewports: [], themeModes: [], assets: [],
            });
        };
        const base = work([price!, terms!], [], 'landing');
        const saved = work([terms!, price!], [], null);
        const upstream = work([terms!], [price!], 'checkout');
        expect(describeDesignUpdateChanges({ base, saved, upstream })).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: `frame:home/moved/${price}`, kind: 'moved', editedToo: true }),
            expect.objectContaining({ title: 'Details', kind: 'moved', editedToo: true }),
        ]));
        const removed = work([terms!], [], null);
        expect(describeDesignUpdateChanges({ base, saved: upstream, upstream: removed })).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: `frame:home/removed/${price}`, kind: 'removed', editedToo: true }),
            expect.objectContaining({ title: 'Details', kind: 'removed', editedToo: true }),
        ]));
        expect(describeDesignUpdateChanges({ base, saved: removed, upstream: removed })).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: `frame:home/removed/${price}`, kind: 'removed', editedToo: false }),
            expect.objectContaining({ title: 'Details', kind: 'removed', editedToo: false }),
        ]));
    });

    it('flags a saved layer deletion when the upstream update adds a style to that layer', () => {
        const layerTree = importDesignHtml('<section><aside>Banner</aside><p>Body</p></section>');
        const bannerId = Object.entries(layerTree.nodes).find(([, layer]) => layer.kind === 'element' && layer.tag === 'aside')![0];
        const base = DesignWorkV1Schema.parse({
            v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['home'],
            nodes: { home: { kind: 'frame', title: 'Home', children: [] } },
            frames: { home: { frameId: 'home', frameRevision: 1, layerTree, stylesheet: '', styles: {} } },
            viewports: [], themeModes: [], assets: [],
        });
        const saved = editDesignWorkLayers(base, 'home', [{ op: 'delete', nodeId: bannerId }], 2).work;
        const upstream = editDesignWorkLayers(base, 'home', [{ op: 'set_styles', nodeId: bannerId, styles: { color: 'red' } }], 2).work;
        const change = { id: `frame:home/changed/${bannerId}`, kind: 'changed' };
        expect(describeDesignUpdateChanges({ base, saved: base, upstream })).toContainEqual(
            expect.objectContaining({ ...change, editedToo: false }),
        );
        expect(describeDesignUpdateChanges({ base, saved, upstream })).toContainEqual(
            expect.objectContaining({ ...change, editedToo: true }),
        );
    });

    it('projects System library order and local block changes lost by a removal', () => {
        const layerTree = importDesignHtml('<div>Action</div>');
        const block = (id: string, title: string, category = 'Controls', revision = 1) => ({ id, title, category, revision, layerTree });
        const card = block('card', 'Card');
        const menu = block('menu', 'Menu');
        const system = (blocks: ReturnType<typeof block>[]) => DesignSystemV1Schema.parse({
            v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '', tokenModes: [], provenance: [], specimens: [], assets: [], blocks,
        });
        const base = system([card, menu, block('cta', 'Call to action')]);
        const upstream = system([menu, card]);
        const local = (category: string) => system([card, menu, block('cta', 'Call to action', category, 2)]);
        expect(describeDesignUpdateChanges({ base, upstream, saved: local('Navigation') })).toEqual(expect.arrayContaining([
            expect.objectContaining({ title: 'Block order', kind: 'moved', editedToo: false }),
            expect.objectContaining({ title: 'Call to action', kind: 'removed', editedToo: true }),
        ]));
        expect(describeDesignUpdateChanges({ base, upstream, saved: local('Controls') })).toContainEqual(
            expect.objectContaining({ title: 'Call to action', kind: 'removed', editedToo: false }),
        );
        expect(describeDesignUpdateChanges({ base, upstream, saved: system([card, block('cta', 'Call to action'), menu]) })).toContainEqual(
            expect.objectContaining({ title: 'Call to action', kind: 'removed', editedToo: true }),
        );
    });

    it('projects removal of a group as overlapping when the saved copy ungrouped its children', () => {
        const layerTree = importDesignHtml('<section><p>Price</p><p>Terms</p></section>');
        const [groupId] = layerTree.roots;
        const group = layerTree.nodes[groupId!];
        if (group?.kind !== 'element') throw new Error('Expected fixture group');
        const version = (tree: typeof layerTree) => DesignWorkV1Schema.parse({
            v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['home'],
            nodes: { home: { kind: 'frame', title: 'Home', children: [] } },
            frames: { home: { frameId: 'home', frameRevision: 1, layerTree: tree, stylesheet: '', styles: {} } },
            viewports: [], themeModes: [], assets: [],
        });
        const nodes = { ...layerTree.nodes };
        delete nodes[groupId!];
        const base = version(layerTree);
        const saved = version({ roots: group.children, nodes });
        const upstream = version({ roots: [], nodes: {} });
        expect(describeDesignUpdateChanges({ base, saved, upstream })).toEqual([
            expect.objectContaining({ id: `frame:home/removed/${groupId}`, kind: 'removed', editedToo: true }),
        ]);
        expect(describeDesignUpdateChanges({ base, saved: upstream, upstream })).toEqual([
            expect.objectContaining({ id: `frame:home/removed/${groupId}`, kind: 'removed', editedToo: false }),
        ]);
    });
});
